import type { RiskPremise, Run, Timeline, ResolvedChoice } from "./contracts";
import type { UserConstraints } from "./schemas";
import { spendingForbidden } from "./actions";

export function sameAction(a: ResolvedChoice, b: ResolvedChoice) {
  if(a.intent!==b.intent || a.targetSide!==b.targetSide || a.resourceDelta.timeHours!==b.resourceDelta.timeHours || a.resourceDelta.budgetCny!==b.resourceDelta.budgetCny) return false;
  if(a.id==="custom" || b.id==="custom" || !a.actionSpec || !b.actionSpec) return a.text.trim()===b.text.trim();
  return a.actionSpec.operation===b.actionSpec.operation && a.actionSpec.scope===b.actionSpec.scope;
}

export type PrerequisiteStatus = "checked_in_sim" | "assumed" | "deferred";

export type PrerequisiteEntry = {
  act: number;
  premiseId?: string;
  question: string;
  intent: "focus" | "verify" | "pause";
  status: PrerequisiteStatus;
  statusLabel: string;
  realityStillUnknown: boolean;
};

export type PrerequisiteLedger = {
  entries: PrerequisiteEntry[];
  /** Number of steps where the user simulated planning a check (NOT verified in reality!). */
  checkedCount: number;
  /** Number of steps that pushed forward without simulating a check. */
  uncheckedCount: number;
  /** Number of steps that paused. */
  deferredCount: number;
  /** Unique reality premises still declared "unknown" (never auto-cleared by simulation clicks!). */
  unresolvedPremises: RiskPremise[];
  unresolvedPremiseCount: number;
};

export type CostDossier = {
  archiveCode: string;
  totalTimeSpent: number;
  totalBudgetSpent: number;
  maxStepTimeHours: number;
  maxStepBudgetCny: number;
  lowestTimeHours: number;
  lowestBudgetCny: number;
  /** Unique unknown premises needing real-world confirmation (falls back to step ledger when premises absent). */
  uncheckedCount: number;
  /** Steps where simulation scheduled a verification attempt (still unverified in reality). */
  checkedCount: number;
  fallbackSqueezed: boolean;
  bufferLevel: "充裕" | "收紧" | "警戒";
  postureLabel: string;
};

export type DualTrackDiff = {
  commonPrefixActs: number[];
  forkAct: number | null;
  changedActs: number[];
  comparableLength: number;
  aCompleted: boolean;
  bCompleted: boolean;
  bothCompleted: boolean;
  aTimeAtComparable: number;
  bTimeAtComparable: number;
  aBudgetAtComparable: number;
  bBudgetAtComparable: number;
  timeDelta: number;
  budgetDelta: number;
};

export type TripleFocusPreview = {
  remainingTimeHours: number;
  remainingBudgetCny: number;
  fallbackSqueezed: boolean;
  totalTimeSpent: number;
  totalBudgetSpent: number;
};

function shortHash(value: string) {
  let hash = 2166136261;
  for (const char of value) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).toUpperCase().padStart(8, "0").slice(0, 4);
}

export function derivePrerequisiteLedger(
  run: Pick<Run, "history">,
  premises?: RiskPremise[],
): PrerequisiteLedger {
  const premiseMap = new Map((premises ?? []).map((p) => [p.id, p]));
  const entries: PrerequisiteEntry[] = run.history.map((record) => {
    const intent = record.choice.intent;
    const status: PrerequisiteStatus =
      intent === "verify" ? "checked_in_sim" : intent === "focus" ? "assumed" : "deferred";
    const boundPremise = record.choice.premiseId ? premiseMap.get(record.choice.premiseId) : undefined;
    const realityStillUnknown = boundPremise ? boundPremise.userStatus === "unknown" : true;
    const statusLabel =
      status === "checked_in_sim"
        ? "模拟中安排了核对（现实仍待确认）"
        : status === "assumed"
          ? "未安排核对，带着假设推进"
          : "本幕暂缓，待后续补齐";
    return {
      act: record.frame.act,
      premiseId: record.choice.premiseId ?? record.frame.activePremiseId,
      question: boundPremise?.statement ?? record.frame.openQuestion,
      intent,
      status,
      statusLabel,
      realityStillUnknown,
    };
  });

  // Unique reality-unknown premises (simulation choices NEVER flip userStatus from "unknown" to verified!)
  const unresolvedPremises = (premises ?? []).filter((p) => p.userStatus === "unknown");

  return {
    entries,
    checkedCount: entries.filter((e) => e.status === "checked_in_sim").length,
    uncheckedCount: entries.filter((e) => e.status === "assumed").length,
    deferredCount: entries.filter((e) => e.status === "deferred").length,
    unresolvedPremises,
    unresolvedPremiseCount: premises
      ? unresolvedPremises.length
      : new Set(entries.filter((e) => e.status !== "checked_in_sim").map((e) => e.question)).size,
  };
}

export function deriveBufferLevel(
  constraints: Pick<UserConstraints, "timeHours" | "budgetCny">,
  resources: { timeHours: number; budgetCny: number },
): "充裕" | "收紧" | "警戒" {
  const timeLow = resources.timeHours <= constraints.timeHours * 0.25;
  const budgetLow = constraints.budgetCny > 0 && resources.budgetCny <= constraints.budgetCny * 0.25;
  if (timeLow || budgetLow) return "警戒";
  const timeTight = resources.timeHours <= constraints.timeHours * 0.5;
  const budgetTight = constraints.budgetCny > 0 && resources.budgetCny <= constraints.budgetCny * 0.5;
  if (timeTight || budgetTight) return "收紧";
  return "充裕";
}

export function deriveCostDossier(state: Pick<Timeline, "userConstraints" | "premises">, run: Run): CostDossier {
  const ledger = derivePrerequisiteLedger(run, state.premises);
  const initTime = state.userConstraints.timeHours;
  const initBudget = state.userConstraints.budgetCny;
  let maxStepTimeHours = 0;
  let maxStepBudgetCny = 0;
  let lowestTimeHours = initTime;
  let lowestBudgetCny = initBudget;
  let fallbackSqueezed = run.resources.fallback === "受挤压";

  for (const record of run.history) {
    const spentTime = Math.abs(record.resourceDelta.timeHours);
    const spentBudget = Math.abs(record.resourceDelta.budgetCny);
    if (spentTime > maxStepTimeHours) maxStepTimeHours = spentTime;
    if (spentBudget > maxStepBudgetCny) maxStepBudgetCny = spentBudget;
    if (record.after.timeHours < lowestTimeHours) lowestTimeHours = record.after.timeHours;
    if (record.after.budgetCny < lowestBudgetCny) lowestBudgetCny = record.after.budgetCny;
    if (record.after.fallback === "受挤压") fallbackSqueezed = true;
  }

  const bufferLevel = run.resources.bufferLevel ?? deriveBufferLevel(state.userConstraints, run.resources);
  const intents = run.history.map((r) => r.choice.intent);
  const aFocusCount = run.history.filter((r) => r.choice.intent === "focus" && r.choice.targetSide === "optionA").length;
  const bFocusCount = run.history.filter((r) => r.choice.intent === "focus" && r.choice.targetSide === "optionB").length;
  const focusCount = intents.filter((i) => i === "focus").length;
  const verifyCount = intents.filter((i) => i === "verify").length;
  const pauseCount = intents.filter((i) => i === "pause").length;
  const postureLabel =
    aFocusCount >= 2 && aFocusCount > bFocusCount
      ? "方案 A 优先型"
      : bFocusCount >= 2 && bFocusCount > aFocusCount
        ? "方案 B 优先型"
        : focusCount >= 2
          ? "双边切换推进型"
          : verifyCount >= 2
            ? "低成本核对型"
            : pauseCount >= 2
              ? "守底暂缓型"
              : "中途调整型";

  const seed = JSON.stringify([state.userConstraints.category, state.userConstraints.decision, run.id, intents]);
  return {
    archiveCode: `CR-${run.id}${shortHash(seed)}`,
    totalTimeSpent: Number((initTime - run.resources.timeHours).toFixed(2)),
    totalBudgetSpent: initBudget - run.resources.budgetCny,
    maxStepTimeHours: Number(maxStepTimeHours.toFixed(2)),
    maxStepBudgetCny,
    lowestTimeHours: Number(lowestTimeHours.toFixed(2)),
    lowestBudgetCny,
    uncheckedCount: state.premises ? ledger.unresolvedPremiseCount : ledger.uncheckedCount + ledger.deferredCount,
    checkedCount: ledger.checkedCount,
    fallbackSqueezed,
    bufferLevel,
    postureLabel,
  };
}

export function deriveDualTrackDiff(state: Timeline): DualTrackDiff | null {
  const a = state.runs.A;
  const b = state.runs.B;
  if (!b) return null;
  const comparableLength = Math.min(a.history.length, b.history.length);
  const commonPrefixActs: number[] = [];
  const changedActs: number[] = [];
  let inPrefix = true;

  for (let i = 0; i < comparableLength; i++) {
    const recA = a.history[i];
    const recB = b.history[i];
    // R6: Compare stable action semantics (choice.id + targetSide + intent), NOT narrative transition wording!
    const same = sameAction(recA.choice, recB.choice);
    if (same && inPrefix && (!b.forkAct || i + 1 < b.forkAct)) {
      commonPrefixActs.push(i + 1);
    } else {
      inPrefix = false;
      if (!same) changedActs.push(i + 1);
    }
  }
  // If B has progressed further than A (when A was not completed), list B's extra acts as divergent too
  for (let i = comparableLength; i < b.history.length; i++) {
    changedActs.push(i + 1);
  }

  const aAtComp = comparableLength > 0 ? a.history[comparableLength - 1].after : {
    timeHours: state.userConstraints.timeHours,
    budgetCny: state.userConstraints.budgetCny,
  };
  const bAtComp = comparableLength > 0 ? b.history[comparableLength - 1].after : {
    timeHours: state.userConstraints.timeHours,
    budgetCny: state.userConstraints.budgetCny,
  };

  return {
    commonPrefixActs,
    forkAct: b.forkAct,
    changedActs,
    comparableLength,
    aCompleted: Boolean(a.ending),
    bCompleted: Boolean(b.ending),
    bothCompleted: Boolean(a.ending && b.ending),
    aTimeAtComparable: aAtComp.timeHours,
    bTimeAtComparable: bAtComp.timeHours,
    aBudgetAtComparable: aAtComp.budgetCny,
    bBudgetAtComparable: bAtComp.budgetCny,
    timeDelta: Number((bAtComp.timeHours - aAtComp.timeHours).toFixed(2)),
    budgetDelta: bAtComp.budgetCny - aAtComp.budgetCny,
  };
}

export function previewTripleFocus(constraints: UserConstraints): TripleFocusPreview {
  const initTime = Math.max(0.25, Number(constraints.timeHours) || 0.25);
  const initBudget = Math.max(0, Math.floor(Number(constraints.budgetCny) || 0));
  const noSpend = spendingForbidden(constraints);
  let time = initTime;
  let budget = initBudget;
  let fallbackSqueezed = false;

  for (let act = 1; act <= 3; act++) {
    const spendTime = Math.min(time, Math.ceil(initTime * 0.25 * 4) / 4);
    const spendBudget = noSpend ? 0 : Math.min(budget, Math.floor(initBudget * 0.25));
    time = Number(Math.max(0, time - spendTime).toFixed(2));
    budget = Math.max(0, budget - spendBudget);
    if (time <= initTime * 0.25 || (initBudget > 0 && spendBudget > 0 && budget <= initBudget * 0.25)) {
      fallbackSqueezed = true;
    }
  }

  return {
    remainingTimeHours: time,
    remainingBudgetCny: budget,
    fallbackSqueezed,
    totalTimeSpent: Number((initTime - time).toFixed(2)),
    totalBudgetSpent: initBudget - budget,
  };
}
