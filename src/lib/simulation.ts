import { recommendPremise } from "./evidence-influence";
import { randomUUID } from "node:crypto";
import {
  DomainError,
  narrativeSchema,
  planSchema,
  type ActionInput,
  type ActionPlan,
  type Narrative,
  type PremiseDeclaration,
  type Timeline,
} from "./contracts";
import { applyChoice, confirmPremises, createTimeline, prepareTimeline, reloadTimeline, withNarrative } from "./timeline";
import type { SearchResult, UserConstraints } from "./schemas";
import { isPresetDecision, searchQuery, queryPreservesDecision } from "./search-query";
import type { ParsedActionHint, PlanDraft } from "./model";
import { planDraftMatchesBounds } from "./model";
import { deriveCostDossier, derivePrerequisiteLedger } from "./analytics";
import { extractDecisionOptions } from "./premises";
import { normalizeModelOutcome, type ModelOutcome } from "./model-policy";

export type SimulationDependencies = {
  search: (query: string, constraints?: UserConstraints) => Promise<SearchResult>;
  generate: (state: Timeline) => Promise<Narrative>;
  refineQuery?: (constraints: UserConstraints) => Promise<string | ModelOutcome<string> | null>;
  parseAction?: (text: string, state: Timeline) => Promise<ParsedActionHint | ModelOutcome<ParsedActionHint> | null>;
  generatePlan?: (state: Timeline, targetPremiseId?: string) => Promise<PlanDraft | ModelOutcome<PlanDraft> | null>;
};

export async function startSimulation(
  constraints: UserConstraints,
  dependencies: SimulationDependencies,
  options?: { prepareOnly?: boolean },
) {
  // Validate scope and safety before any service access.
  const id = randomUUID();
  createTimeline(constraints, [], id);
  let query = searchQuery(constraints);
  let queryRefinementNotice: string | undefined;
  if (!isPresetDecision(constraints) && constraints.decision.length >= 12 && dependencies.refineQuery) {
    const result = normalizeModelOutcome(await dependencies.refineQuery(constraints));
    if (result.ok && result.value.trim() && queryPreservesDecision(result.value.trim(),constraints)) query = result.value.trim();
    else queryRefinementNotice = `${result.ok ? "AI 检索词未保留两项真实决策，已弃用。" : result.failure.notice}本次使用按用户条件生成的规则检索词。`;
  }
  const sourceSearch = await dependencies.search(query, constraints);
  if (queryRefinementNotice) sourceSearch.queryRefinementNotice = queryRefinementNotice;
  if (options?.prepareOnly) {
    const prepared = prepareTimeline(constraints, sourceSearch.zhihuEvidence, id);
    return { state: prepared, sourceSearch };
  }
  let state = createTimeline(constraints, sourceSearch.zhihuEvidence, id);
  state = withNarrative(state, "A", narrativeSchema.parse(await dependencies.generate(state)));
  return { state, sourceSearch };
}

export async function confirmSimulation(
  state: Timeline,
  declarations: PremiseDeclaration[],
  optionEdits: { optionA?: string; optionB?: string } | undefined,
  dependencies: SimulationDependencies,
) {
  const activated = confirmPremises(state, declarations, optionEdits);
  return withNarrative(activated, "A", narrativeSchema.parse(await dependencies.generate(activated)));
}

export async function stepSimulation(
  state: Timeline,
  runId: "A" | "B",
  action: ActionInput,
  dependencies: SimulationDependencies,
  kanshanReply?: string,
) {
  let updated: Timeline;
  try {
    updated = applyChoice(state, runId, action, undefined, undefined, kanshanReply);
  } catch (error) {
    if (error instanceof DomainError && error.kind === "clarification" && "text" in action && dependencies.parseAction) {
      const result = normalizeModelOutcome(await dependencies.parseAction(action.text, state));
      if (result.ok && result.value.intent !== "unclear") {
        updated = applyChoice(state, runId, action, undefined, result.value.intent, kanshanReply);
      } else {
        if (!result.ok) throw new DomainError("clarification", `${error.message} ${result.failure.notice}请补充具体动作与可投入时间。`, 422);
        throw error;
      }
    } else {
      throw error;
    }
  }
  return withNarrative(updated, runId, narrativeSchema.parse(await dependencies.generate(updated)));
}

export const reloadSimulation = reloadTimeline;

export function makeActionPlan(
  state: Timeline,
  confirmedStopLoss: string,
  now = new Date(),
  draft?: PlanDraft | null,
  targetPremiseId?: string,
): ActionPlan {
  const active = state.runs[state.activeRunId];
  if (!active?.ending) throw new DomainError("invalid", "先完成当前路线的三幕，再收下行动预案。");
  if (confirmedStopLoss.trim() !== state.userConstraints.stopLoss) {
    throw new DomainError("constraint", "请使用开场时填写的止损底线，先确认这条底线再生成预案。", 422);
  }

  const options = state.decisionOptions ?? extractDecisionOptions(state.userConstraints);
  const ledger = derivePrerequisiteLedger(active, state.premises);
  const dossier = deriveCostDossier(state, active);

  // R8: Separate unknown / applies / all-not-applicable honestly! Never force a "not_applicable" premise as "unknown"!
  const allPremises = state.premises ?? [];
  const unknownPremises = allPremises.filter((p) => p.userStatus === "unknown");
  const appliedPremises = allPremises.filter((p) => p.userStatus === "applies");
  const allNotApplicable = allPremises.length > 0 && unknownPremises.length === 0 && appliedPremises.length === 0;
  const targetPremise =
    (targetPremiseId ? allPremises.find((p) => p.id === targetPremiseId) : undefined) ??
    recommendPremise(state);

  const timeMinutes = Math.min(20, Math.max(1, Math.round(state.userConstraints.timeHours * 60)));

  // R3: Defense-in-depth validation of draft even when passed directly to makeActionPlan!
  const safeDraft = draft && planDraftMatchesBounds(draft, state, timeMinutes) ? draft : null;

  const clipText = (s: string, max: number) =>
    s.length <= max ? s : `${s.slice(0, max - 1).replace(/[，,、；;：:\s]+$/u, "")}…`;
  const defaultActionByCategory: Record<UserConstraints["category"], string> = {
    学习: `围绕当前决定，用不超过 ${timeMinutes} 分钟限时试做一组代表性真题或核对大纲，记录最卡的一处，不额外花钱。`,
    求职: `围绕当前决定，用不超过 ${timeMinutes} 分钟选 1 个真实目标岗位逐项核对硬门槛与简历缺口，不报班、不额外花钱。`,
    竞赛: `围绕当前决定，用不超过 ${timeMinutes} 分钟核对官方提交硬性规则并试跑 1 条最小核心路径，记录第一个卡点，不额外采购。`,
    项目选择: `围绕当前决定，用不超过 ${timeMinutes} 分钟把「${clipText(options.optionA, 22)}」的核心假设写成 3 行验证清单并核对公开需求，不追加预算。`,
  };

  const influence=state.decisionContext?.evidenceInfluences?.find(i=>i.evidenceId===targetPremise?.evidenceId&&i.userQuestion===targetPremise?.statement);
  const diagnosticTarget=influence?.mechanism==="diagnosis"||/限时作答|薄弱环节|错因/u.test(targetPremise?.statement??"");
  const artifactTarget=["scope","preparation_gap"].includes(influence?.mechanism??"")||/最小试做|最小交付|现有产物/u.test(targetPremise?.statement??"");
  const specificAction=diagnosticTarget?`在未来48小时内，用不超过 ${timeMinutes} 分钟限时做一小段已有真题并对答案，记下实际用时和最卡的一处错因；这不是整套模考，也不据此推断分数，零预算。`:artifactTarget?`在未来48小时内，用不超过 ${timeMinutes} 分钟试跑当前项目的一条最小核心路径；没有现成产物就只做一个局部步骤，记录首个卡点、实际用时及尚缺材料，零预算，不宣称已可提交。`:undefined;
  const defaultMinimumAction = specificAction ? `${targetPremise?.userStatus==="applies"?"你已自述符合这项前提，接下来补一条现实记录：":""}${specificAction}` : targetPremise
    ? targetPremise.userStatus === "applies"
      ? `你已自述符合「${clipText(targetPremise.statement, 48)}」，用不超过 ${timeMinutes} 分钟零预算补一条书面规则或实测记录留证，不提前扩大投入。`
      : `针对「${clipText(targetPremise.statement, 48)}」，用不超过 ${timeMinutes} 分钟零预算做一次最小核对：查清书面规则或实测第一个关键步骤，不提前扩大投入。`
    : defaultActionByCategory[state.userConstraints.category];

  const defaultExpectedRecord = specificAction?diagnosticTarget?"保留一份计时小练习与错因记录，注明样本范围；把基础是否足够标为可行、不可行或仍不清楚。":"保留一段试跑记录：哪一步可复现、首个卡点是什么、实际用了多久、最小交付还差什么；没有产物就如实记为尚未形成。":targetPremise
    ? "写下 1 条可观察记录：查到的书面规则/实测卡点是什么，并把这项前提标为「可行 / 不可行 / 仍不清楚」。"
    : "写下 1 条可观察记录：最卡的一处现实阻力是什么，不以主观感觉代替证据。";

  const defaultFallbackPlan = `若 ${timeMinutes} 分钟内拿不到明确信息或触发卡点，立即收窄范围或暂缓加码，守住底线：${clipText(state.userConstraints.stopLoss, 60)}`;

  const genuinePrereqs = unknownPremises.length > 0
    ? unknownPremises.map((p) => p.statement)
    : appliedPremises.length > 0
      ? appliedPremises.map((p) => `${p.statement}（你已自述符合，现实仍建议留存书面或实测记录）`)
      : allNotApplicable
        ? ["本轮预设前提均被你标为「不适用」；扩大投入前建议自行写下 1 条最影响当前决定的待核对现实条件。"]
        : [...new Set(ledger.entries.map((e) => e.question))];

  const fallbackPrereqs = genuinePrereqs.slice(0, 3);
  if (fallbackPrereqs.length === 0) {
    fallbackPrereqs.push("结合你的止损底线，在扩大投入前先补齐一条可观察的现实证据。");
  }

  const fallbackWarning = dossier.fallbackSqueezed
    ? "模拟路线中缓冲曾跌入 25% 以下警戒区；现实推进前请重新确认止损底线，先做小验证再扩大投入。"
    : undefined;

  const comparison = [state.runs.A, state.runs.B]
    .filter((run) => run?.ending)
    .map((run) => ({ runId: run!.id, tradeoff: run!.ending!.tradeoff, resources: run!.resources }));

  const defaultClosing = comparison.length > 1
    ? `看山把两条模拟路线的代价差异放在这里。模拟消耗不等于现实支出，先用这 ${timeMinutes} 分钟补齐关键证据，决定属于你。`
    : `看山把本轮单线推演的代价放在这里。模拟消耗不等于现实支出，先用这 ${timeMinutes} 分钟补齐关键证据，决定属于你。`;

  return planSchema.parse({
    id: `plan-${state.id}-${state.revision}${targetPremise ? `-${targetPremise.id}` : ""}`,
    createdAt: now.toISOString(),
    decision: state.userConstraints.decision,
    category: state.userConstraints.category,
    prerequisites: safeDraft?.prerequisites?.length ? safeDraft.prerequisites.slice(0, 3) : fallbackPrereqs,
    confirmedStopLoss: state.userConstraints.stopLoss,
    minimumAction: {
      text: safeDraft?.minimumActionText || defaultMinimumAction,
      withinHours: 48,
      timeMinutes,
      budgetCny: 0,
    },
    ...(targetPremise
      ? {
          targetPremiseId: targetPremise.id,
          targetPremiseText: targetPremise.statement,
          targetPremiseOrigin: targetPremise.origin,
        }
      : {}),
    expectedRecord: safeDraft?.expectedRecord || defaultExpectedRecord,
    fallbackPlan: safeDraft?.fallbackPlan || defaultFallbackPlan,
    comparison,
    closing: safeDraft?.closing || defaultClosing,
    disclaimer: "模拟情景，非真实因果预测",
    generation: safeDraft ? "model" : "rule_based",
    archiveCode: dossier.archiveCode,
    ...(fallbackWarning ? { fallbackWarning } : {}),
  });
}

export async function makeActionPlanAsync(
  state: Timeline,
  confirmedStopLoss: string,
  dependencies: SimulationDependencies,
  now = new Date(),
  targetPremiseId?: string,
): Promise<ActionPlan> {
  // Validate preconditions synchronously before spending any AI call.
  const baseline = makeActionPlan(state, confirmedStopLoss, now, undefined, targetPremiseId);
  if (!dependencies.generatePlan) return { ...baseline, generationNotice: "未配置 AI 预案生成，本次展示规则动作。" };
  const result = normalizeModelOutcome(await dependencies.generatePlan(state, targetPremiseId ?? baseline.targetPremiseId));
  if (!result.ok) return { ...baseline, generationNotice: `${result.failure.notice}本次展示规则动作，未冒充 AI 定制。` };
  try {
    const plan = makeActionPlan(state, confirmedStopLoss, now, result.value, targetPremiseId);
    return plan.generation === "model" ? plan : { ...plan, generationNotice: "AI 预案未通过现实条件复核，本次展示规则动作。" };
  } catch {
    return { ...baseline, generationNotice: "AI 预案未通过结构或现实条件复核，本次展示规则动作。" };
  }
}
