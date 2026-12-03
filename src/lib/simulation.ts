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
import { isPresetDecision, searchQuery } from "./search-query";
import type { ParsedActionHint, PlanDraft } from "./model";
import { planDraftMatchesBounds } from "./model";
import { deriveCostDossier, derivePrerequisiteLedger } from "./analytics";
import { extractDecisionOptions } from "./premises";

export type SimulationDependencies = {
  search: (query: string) => Promise<SearchResult>;
  generate: (state: Timeline) => Promise<Narrative>;
  refineQuery?: (constraints: UserConstraints) => Promise<string | null>;
  parseAction?: (text: string, state: Timeline) => Promise<ParsedActionHint | null>;
  generatePlan?: (state: Timeline, targetPremiseId?: string) => Promise<PlanDraft | null>;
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
  if (!isPresetDecision(constraints) && constraints.decision.length >= 12 && dependencies.refineQuery) {
    const refined = await dependencies.refineQuery(constraints);
    if (refined?.trim()) query = refined.trim();
  }
  const sourceSearch = await dependencies.search(query);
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
      const parsed = await dependencies.parseAction(action.text, state);
      if (parsed && parsed.intent !== "unclear") {
        updated = applyChoice(state, runId, action, undefined, parsed.intent, kanshanReply);
      } else {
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
    unknownPremises[0] ??
    appliedPremises[0];

  const timeMinutes = Math.min(20, Math.max(1, Math.round(state.userConstraints.timeHours * 60)));

  // R3: Defense-in-depth validation of draft even when passed directly to makeActionPlan!
  const safeDraft = draft && planDraftMatchesBounds(draft, state, timeMinutes) ? draft : null;

  const defaultActionByCategory: Record<UserConstraints["category"], string> = {
    学习: `围绕当前决定，用不超过 ${timeMinutes} 分钟限时试做一组代表性真题或核对大纲，记录最卡的一处，不额外花钱。`,
    求职: `围绕当前决定，用不超过 ${timeMinutes} 分钟选 1 个真实目标岗位逐项核对硬门槛与简历缺口，不报班、不额外花钱。`,
    竞赛: `围绕当前决定，用不超过 ${timeMinutes} 分钟核对官方提交硬性规则并试跑 1 条最小核心路径，记录第一个卡点，不额外采购。`,
    项目选择: `围绕当前决定，用不超过 ${timeMinutes} 分钟把「${options.optionA.slice(0, 14)}」的核心假设写成 3 行验证清单并核对公开需求，不追加预算。`,
  };

  const defaultMinimumAction = targetPremise
    ? targetPremise.userStatus === "applies"
      ? `你已自述符合「${targetPremise.statement.slice(0, 38)}」，用不超过 ${timeMinutes} 分钟零预算补一条书面规则或实测记录留证，不提前扩大投入。`
      : `针对「${targetPremise.statement.slice(0, 40)}」，用不超过 ${timeMinutes} 分钟零预算做一次最小核对：查清书面规则或实测第一个关键步骤，不提前扩大投入。`
    : defaultActionByCategory[state.userConstraints.category];

  const defaultExpectedRecord = targetPremise
    ? "写下 1 条可观察记录：查到的书面规则/实测卡点是什么，并把这项前提标为「可行 / 不可行 / 仍不清楚」。"
    : "写下 1 条可观察记录：最卡的一处现实阻力是什么，不以主观感觉代替证据。";

  const defaultFallbackPlan = `若 ${timeMinutes} 分钟内拿不到明确信息或触发卡点，立即收窄范围或暂缓加码，守住底线：${state.userConstraints.stopLoss.slice(0, 60)}`;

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
  if (!dependencies.generatePlan) return baseline;
  const draft = await dependencies.generatePlan(state, targetPremiseId ?? baseline.targetPremiseId);
  if (!draft) return baseline;
  try {
    return makeActionPlan(state, confirmedStopLoss, now, draft, targetPremiseId);
  } catch {
    return baseline;
  }
}
