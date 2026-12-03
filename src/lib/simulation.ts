import { randomUUID } from "node:crypto";
import { DomainError, narrativeSchema, planSchema, type ActionInput, type ActionPlan, type Narrative, type Timeline } from "./contracts";
import { applyChoice, createTimeline, reloadTimeline, withNarrative } from "./timeline";
import type { SearchResult, UserConstraints } from "./schemas";
import { searchQuery } from "./search-query";

export type SimulationDependencies = {
  search: (query: string) => Promise<SearchResult>;
  generate: (state: Timeline) => Promise<Narrative>;
};

export async function startSimulation(constraints: UserConstraints, dependencies: SimulationDependencies) {
  // Validate scope and safety before any service access.
  const initial = createTimeline(constraints, [], randomUUID());
  const sourceSearch = await dependencies.search(searchQuery(constraints));
  let state = { ...initial, zhihuEvidence: structuredClone(sourceSearch.zhihuEvidence) };
  state = withNarrative(state, "A", narrativeSchema.parse(await dependencies.generate(state)));
  return { state, sourceSearch };
}

export async function stepSimulation(state: Timeline, runId: "A" | "B", action: ActionInput, dependencies: SimulationDependencies) {
  const updated = applyChoice(state, runId, action);
  return withNarrative(updated, runId, narrativeSchema.parse(await dependencies.generate(updated)));
}

export const reloadSimulation = reloadTimeline;

export function makeActionPlan(state: Timeline, confirmedStopLoss: string, now = new Date()): ActionPlan {
  const active = state.runs[state.activeRunId];
  if (!active?.ending) throw new DomainError("invalid", "先完成当前路线的三幕，再收下行动预案。");
  if (confirmedStopLoss.trim() !== state.userConstraints.stopLoss) throw new DomainError("constraint", "请使用开场时填写的止损底线，先确认这条底线再生成预案。", 422);
  const actions: Record<UserConstraints["category"], string> = {
    学习: "挑一组最接近目标的练习，限时试做并记录最卡的一处，用结果调整下一次复习。",
    求职: "选一个真实目标岗位，将岗位要求与现有简历逐项对照，列出一个可以补证据的缺口。",
    竞赛: "核对官方提交要求，只跑通并记录一个最小核心路径，留下可复现的结果再决定是否扩展。",
    项目选择: "写下项目最关键的一个假设，向一位能够提供实际反馈的人核对；若无人可联系，先检查公开需求证据。",
  };
  const questions = [...new Set(active.history.map((item) => item.frame.openQuestion))];
  return planSchema.parse({
    id: `plan-${state.id}-${state.revision}`, createdAt: now.toISOString(), decision: state.userConstraints.decision, category: state.userConstraints.category,
    prerequisites: questions.slice(0, 2), confirmedStopLoss: state.userConstraints.stopLoss,
    minimumAction: { text: actions[state.userConstraints.category], withinHours: 48, timeMinutes: Math.min(20, state.userConstraints.timeHours * 60), budgetCny: 0 },
    comparison: [state.runs.A, state.runs.B].filter((run) => run?.ending).map((run) => ({ runId: run!.id, tradeoff: run!.ending!.tradeoff, resources: run!.resources })),
    closing: "看山把两条路放在这里。行动、调整或暂停，都由你决定；先用一个小验证补上现实证据。",
    disclaimer: "模拟情景，非真实因果预测",
  });
}
