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
import type { IntakeAnalysisResult } from "./intake";

export type SimulationDependencies = {
  search: (query: string, constraints?: UserConstraints) => Promise<SearchResult>;
  generate: (state: Timeline) => Promise<Narrative>;
  refineQuery?: (constraints: UserConstraints) => Promise<string | ModelOutcome<string> | null>;
  parseAction?: (text: string, state: Timeline) => Promise<ParsedActionHint | ModelOutcome<ParsedActionHint> | null>;
  generatePlan?: (state: Timeline, targetPremiseId?: string) => Promise<PlanDraft | ModelOutcome<PlanDraft> | null>;
  analyzeIntake?: (input: { decision: string; category?: UserConstraints["category"]; today: string }) => Promise<IntakeAnalysisResult>;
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
  const specificAction=diagnosticTarget?`在未来 48 小时内，花不超过 ${timeMinutes} 分钟限时做一小段真题并对答案，记下实际用时和最卡的一处错因（零预算）。`:artifactTarget?`在未来 48 小时内，花不超过 ${timeMinutes} 分钟试跑项目的一条最小核心路径；如果还没起头就先做最关键的一小步，记下首个卡点、用时和还缺什么（零预算）。`:undefined;
  const defaultMinimumAction = specificAction ? `${targetPremise?.userStatus==="applies"?"你选过这条符合你的现状，先顺手留一条实测记录：":""}${specificAction}` : targetPremise
    ? targetPremise.userStatus === "applies"
      ? `围绕「${clipText(targetPremise.statement, 48)}」，花不超过 ${timeMinutes} 分钟零预算补一条实测或官方依据，摸清再加码。`
      : `针对「${clipText(targetPremise.statement, 48)}」，花不超过 ${timeMinutes} 分钟零预算做一次小核对：查清官方要求或先试跑第一步。`
    : defaultActionByCategory[state.userConstraints.category];

  const defaultExpectedRecord = specificAction?diagnosticTarget?"留下一份计时小练习和错因记录，标出这件事目前是可行、太吃力还是还不确定。":"记下哪一步跑通了、卡在什么地方、实际花了多久、离能交还差什么。":targetPremise
    ? "记下查到的真实门槛或试做卡点，给这条前提标个结论：可行 / 不可行 / 仍不清楚。"
    : "记下亲手试完后最卡的一处现实阻力。";

  const defaultFallbackPlan = `若 ${timeMinutes} 分钟内拿不到明确信息或触发卡点，立即收窄范围或暂缓加码，守住底线：${clipText(state.userConstraints.stopLoss, 60)}`;

  const genuinePrereqs = unknownPremises.length > 0
    ? unknownPremises.map((p) => p.statement)
    : appliedPremises.length > 0
      ? appliedPremises.map((p) => `${p.statement}（你选过符合，推进前顺手留条依据）`)
      : allNotApplicable
        ? ["本轮预设前提你都标了「不适用」，扩大投入前建议自己补写 1 条最关键的待核对条件。"]
        : [...new Set(ledger.entries.map((e) => e.question))];

  const fallbackPrereqs = genuinePrereqs.slice(0, 3);
  if (fallbackPrereqs.length === 0) {
    fallbackPrereqs.push("结合你的止损底线，扩大投入前先补齐一条亲手验证过的依据。");
  }

  const fallbackWarning = dossier.fallbackSqueezed
    ? "这条路线里余量一度压到 25% 以下的警戒区，现实推进前记得守住底线，先小步验证再加码。"
    : undefined;

  const comparison = [state.runs.A, state.runs.B]
    .filter((run) => run?.ending)
    .map((run) => ({ runId: run!.id, tradeoff: run!.ending!.tradeoff, resources: run!.resources }));

  const defaultClosing = comparison.length > 1
    ? `首演和改选版的得失都在这了。先花 ${timeMinutes} 分钟把最关键的一件事验证清楚，最后怎么选你说了算。`
    : `这轮彩排的得失都在这了。先花 ${timeMinutes} 分钟把最关键的一件事验证清楚，最后怎么选你说了算。`;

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
