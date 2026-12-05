import {
  actionSchema,
  DomainError,
  narrativeSchema,
  premiseDeclarationSchema,
  timelineSchema,
  type ActionInput,
  type Choice,
  type DecisionOptions,
  type Frame,
  type Narrative,
  type PremiseDeclaration,
  type RiskPremise,
  type Run,
  type Timeline,
} from "./contracts";
import { resourceStateSchema, userConstraintsSchema, type ResourceState, type UserConstraints, type ZhihuEvidence } from "./schemas";
import { assertHardBoundaries, resolveAction, validateCustomActionBounds, validateDecisionOption, validateDynamicChoices } from "./actions";
import { assessSafety, checkScope } from "./safety";
import { deriveBufferLevel, derivePrerequisiteLedger } from "./analytics";
import { buildRiskPremises, extractDecisionOptions } from "./premises";
import { buildScenarioAct, buildScenarioEnding, buildSharedBaseline } from "./scenarios";
import { makeDecisionContext, deriveSimulationFacts, inferActionSpec, normalizeActionSpec, elapsedForAct, stepCapacity } from "./decision-context";

function fallbackAfterStep(
  constraints: UserConstraints,
  nextTime: number,
  nextBudget: number,
): { fallback: "保留" | "受挤压"; bufferLevel: "充裕" | "收紧" | "警戒" } {
  const bufferLevel = deriveBufferLevel(constraints, { timeHours: nextTime, budgetCny: nextBudget });
  return {
    fallback: bufferLevel === "警戒" ? "受挤压" : "保留",
    bufferLevel,
  };
}

function initialResources(constraints: UserConstraints): ResourceState {
  return {
    timeHours: constraints.timeHours,
    budgetCny: constraints.budgetCny,
    preparations: [],
    fallback: "保留",
    bufferLevel: "充裕",
  };
}

function pickActivePremise(premises: RiskPremise[] | undefined, act: number): RiskPremise | undefined {
  if (!premises?.length) return undefined;
  const unknowns = premises.filter((p) => p.userStatus === "unknown");
  if (unknowns.length > 0) return unknowns[(act - 1) % unknowns.length] ?? unknowns[0];
  const applied = premises.filter((p) => p.userStatus === "applies");
  if (applied.length > 0) return applied[(act - 1) % applied.length] ?? applied[0];
  // R8: If user explicitly marked ALL premises "not_applicable", do NOT force one back as active/unknown!
  return undefined;
}

function stableHash(value: string) {
  let hash = 2166136261;
  for (const char of value) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

export function ruleNarrative(frame: Pick<Frame, "premise" | "openQuestion">): Narrative {
  return { kind: "rule_based", scene: frame.premise, tension: frame.openQuestion, evidenceIds: [] };
}

function createFrame(
  state: Pick<Timeline, "userConstraints" | "decisionOptions" | "premises" | "decisionContext">,
  act: number,
  resources: ResourceState,
  history: Run["history"],
  narrative?: Narrative,
): Frame {
  const { userConstraints: constraints } = state;
  const options = state.decisionOptions ?? extractDecisionOptions(constraints);
  const activePremise = pickActivePremise(state.premises, act);
  const blueprint = buildScenarioAct(constraints, options, act, resources, history, activePremise, state.decisionContext);
  const base = {
    act,
    eventId: `event-${act}-${stableHash(JSON.stringify([constraints, options, history.map((item) => item.choice)]))}`,
    title: blueprint.title,
    eventTime: blueprint.eventTime,
    elapsedDays: blueprint.elapsedDays,
    discoveredSignal: blueprint.discoveredSignal,
    premise: blueprint.premise,
    openQuestion: blueprint.openQuestion,
    ...(activePremise ? { activePremiseId: activePremise.id } : {}),
    evidenceInfluenceIds:(state.decisionContext?.evidenceInfluences??[]).filter(i=>!history.length||i.side===history.at(-1)?.choice.targetSide).map(i=>i.id),
    sharedEventIds:(state.decisionContext?.sharedEvents??[]).map(e=>e.id),
    choices: blueprint.choices,
  };
  return { ...base, aiAdaptation: narrative ? narrativeSchema.parse(narrative) : ruleNarrative(base) };
}

function normalizeOptionText(value: string): string {
  return value.normalize("NFKC").replace(/[\s，,。！？!?；;：:、"'“”‘’（）()\[\]【】\-—·]+/gu, "");
}

export function prepareTimeline(
  input: UserConstraints,
  evidence: ZhihuEvidence[],
  id: string,
  aiTakeaways?: { id: string; takeaway: string }[],
): Timeline {
  const safety = assessSafety(JSON.stringify(input));
  if (safety.blocked) throw new DomainError("safety", safety.message, 422);
  const constraints = userConstraintsSchema.parse(input);
  if (!checkScope(constraints.decision).allowed) throw new DomainError("scope", "当前仅支持学习、求职、竞赛和项目选择。", 422);
  const options = extractDecisionOptions(constraints);
  // Enforce hard stop-loss & budget boundaries on extracted/supplied options (R2)
  validateDecisionOption(options.optionA, constraints);
  validateDecisionOption(options.optionB, constraints);
  const premises = buildRiskPremises(constraints, options, evidence, aiTakeaways);
  const resources = initialResources(constraints);
  return timelineSchema.parse({
    version: 1,
    id,
    revision: 0,
    phase: "review_premises",
    sharedBaseline: buildSharedBaseline(constraints, options),
    userConstraints: constraints,
    decisionOptions: options,
    decisionContext: makeDecisionContext(constraints, options, evidence),
    zhihuEvidence: structuredClone(evidence),
    premises,
    activeRunId: "A",
    runs: {
      A: { id: "A", forkAct: null, resources, history: [], current: null, ending: null },
      B: null,
    },
  });
}

export function confirmPremises(
  input: Timeline,
  declarations: PremiseDeclaration[],
  optionEdits?: { optionA?: string; optionB?: string },
): Timeline {
  const state = timelineSchema.parse(input);
  if (state.phase !== "review_premises") {
    throw new DomainError("invalid", "当前会话已经进入推演阶段，如需修改前提请开启新预演。");
  }
  const parsedDecls = premiseDeclarationSchema.array().max(4).parse(declarations);
  const textToCheck = [
    ...parsedDecls.map((d) => d.userNote ?? ""),
    optionEdits?.optionA ?? "",
    optionEdits?.optionB ?? "",
  ].join("\n");
  if (textToCheck.trim()) {
    const safety = assessSafety(textToCheck);
    if (safety.blocked) throw new DomainError("safety", safety.message, 422);
    if (!checkScope(textToCheck).allowed) throw new DomainError("scope", "当前仅支持学习、求职、竞赛和项目选择。", 422);
  }

  const baseOptions = state.decisionOptions ?? extractDecisionOptions(state.userConstraints);
  const nextOptions: DecisionOptions = {
    optionA: optionEdits?.optionA?.trim() || baseOptions.optionA,
    optionB: optionEdits?.optionB?.trim() || baseOptions.optionB,
  };

  // R2: Reject edited options that violate user's hard stop-loss or budget!
  validateDecisionOption(nextOptions.optionA, state.userConstraints);
  validateDecisionOption(nextOptions.optionB, state.userConstraints);

  // F3: Do NOT rely on character overlap! Any wording change beyond punctuation/whitespace may flip priority or meaning
  // (e.g. "优先推进黑客松，保留六级" -> "优先复习六级，保留黑客松"), which invalidates already-retrieved premises.
  const changedA = normalizeOptionText(nextOptions.optionA) !== normalizeOptionText(baseOptions.optionA);
  const changedB = normalizeOptionText(nextOptions.optionB) !== normalizeOptionText(baseOptions.optionB);
  if (changedA || changedB) {
    throw new DomainError(
      "constraint",
      "修改对比方案内容会使当前已检索的来源与前提不再对应；请返回上一步修改方案并重新检索前提。",
      422,
    );
  }

  const declMap = new Map(parsedDecls.map((d) => [d.id, d]));
  const existingPremises = state.premises ?? [];
  for (const id of declMap.keys()) {
    if (!existingPremises.some((p) => p.id === id)) {
      throw new DomainError("invalid", "包含不属于本轮会话的前提编号。");
    }
  }

  // R1: NEVER assign `userNote: undefined`! Omit the property cleanly when empty so JSON round-trip preserves exact signature!
  const nextPremises: RiskPremise[] = existingPremises.map((p) => {
    const decl = declMap.get(p.id);
    if (!decl) return p;
    const note = decl.userNote?.trim();
    const { userNote: _prevNote, ...rest } = p;
    return note
      ? { ...rest, userStatus: decl.userStatus, userNote: note }
      : { ...rest, userStatus: decl.userStatus };
  });

  const nextBase = {
    ...state,
    revision: state.revision + 1,
    phase: "active" as const,
    decisionOptions: nextOptions,
    premises: nextPremises,
  };
  const act1 = createFrame(nextBase, 1, state.runs.A.resources, []);
  return timelineSchema.parse({
    ...nextBase,
    runs: {
      A: { ...state.runs.A, current: act1, ending: null },
      B: null,
    },
  });
}

export function createTimeline(input: UserConstraints, evidence: ZhihuEvidence[], id: string): Timeline {
  const safety = assessSafety(JSON.stringify(input));
  if (safety.blocked) throw new DomainError("safety", safety.message, 422);
  const constraints = userConstraintsSchema.parse(input);
  if (!checkScope(constraints.decision).allowed) throw new DomainError("scope", "当前仅支持学习、求职、竞赛和项目选择。", 422);
  const options = extractDecisionOptions(constraints);
  validateDecisionOption(options.optionA, constraints);
  validateDecisionOption(options.optionB, constraints);
  const premises = buildRiskPremises(constraints, options, evidence);
  const resources = initialResources(constraints);
  const decisionContext = makeDecisionContext(constraints, options, evidence);
  const partial = { userConstraints: constraints, decisionOptions: options, premises, decisionContext };
  return timelineSchema.parse({
    version: 1,
    id,
    revision: 0,
    phase: "active",
    sharedBaseline: buildSharedBaseline(constraints, options),
    userConstraints: constraints,
    decisionOptions: options,
    decisionContext,
    zhihuEvidence: structuredClone(evidence),
    premises,
    activeRunId: "A",
    runs: {
      A: { id: "A", forkAct: null, resources, history: [], current: createFrame(partial, 1, resources, []), ending: null },
      B: null,
    },
  });
}

export function applyChoice(
  input: Timeline,
  runId: "A" | "B",
  action: ActionInput,
  narrative?: Narrative,
  intentHint?: "focus" | "verify" | "pause",
  kanshanReply?: string,
): Timeline {
  const state = timelineSchema.parse(input);
  if (state.phase === "review_premises") {
    throw new DomainError("invalid", "请先在前提核对页确认条件后再进入第一幕。");
  }
  const run = state.runs[runId];
  if (runId !== state.activeRunId || !run?.current || run.ending) {
    throw new DomainError("invalid", "这条路线已收束或不是当前分支，请使用当前幕继续。");
  }
  const cleanReply = kanshanReply?.trim() || undefined;
  if (cleanReply) {
    const replySafety = assessSafety(cleanReply);
    if (replySafety.blocked) throw new DomainError("safety", replySafety.message, 422);
  }
  const parsedAction = actionSchema.parse(action);
  let choice;
  if ("followAct" in parsedAction) {
    const original = state.runs.A.history[parsedAction.followAct - 1];
    if (runId !== "B" || !original) throw new DomainError("invalid", "没有可沿用的原路线动作。");
    const check = canFollowAction(state, "B", original);
    if (!check.feasible) throw new DomainError("constraint", check.reason, 422);
    choice = structuredClone(original.choice);
  } else choice = resolveAction(
    parsedAction,
    run.current.choices,
    run.resources,
    state.userConstraints,
    intentHint,
    state.decisionOptions,
  );
  const context = state.decisionContext ?? makeDecisionContext(state.userConstraints, state.decisionOptions ?? extractDecisionOptions(state.userConstraints));
  const currentFacts = deriveSimulationFacts(context, run.history);
  if(state.userConstraints.dailyHours){
    const capacity=stepCapacity(context,run.current.act,state.userConstraints.dailyHours,run.history);
    if(Math.abs(choice.resourceDelta.timeHours)>capacity)throw new DomainError("constraint",`按当前每日安排，本幕最多可预留 ${capacity} 小时；请缩小本步投入或先调整现实条件。`,422);
  }
  const side = choice.targetSide;
  if (side === "optionA" || side === "optionB") {
    const g = currentFacts[side];
    choice.actionSpec = normalizeActionSpec(choice.text, choice.intent, g.kind, choice.actionSpec);
    if ((choice.actionSpec.operation === "debug" || choice.actionSpec.operation === "deliver") && !g.hasArtifact) {
      throw new DomainError("constraint", "当前路线还没有可调试或交付的产物，请先搭出局部样例，不能跳过前置步骤。", 422);
    }
    const hours = Math.abs(choice.resourceDelta.timeHours);
    if (choice.actionSpec.operation === "practice" && choice.actionSpec.scope !== "sample" && hours < 2) {
      throw new DomainError("constraint", "这段投入不足以按整套模考计算，请缩成一道题或一段听力后再试。", 422);
    }
  }
  const nextTime = run.resources.timeHours + choice.resourceDelta.timeHours;
  const nextBudget = run.resources.budgetCny + choice.resourceDelta.budgetCny;
  if (nextTime < 0 || nextBudget < 0 || nextTime > state.userConstraints.timeHours || nextBudget > state.userConstraints.budgetCny) {
    throw new DomainError("constraint", "行动不能透支或增加初始时间与预算。", 422);
  }
  const calendarLeft=stepCapacity(context,run.current.act,state.userConstraints.dailyHours,run.history)-Math.abs(choice.resourceDelta.timeHours);
  const { fallback: dynamicFallback, bufferLevel } = fallbackAfterStep(state.userConstraints, nextTime, nextBudget);
  choice.resourceDelta.fallback = dynamicFallback;
  if (bufferLevel === "警戒" && !choice.resourceDelta.reason.includes("警戒")) {
    choice.resourceDelta.reason = `${choice.resourceDelta.reason} 当前剩余缓冲已低于 25% 警戒线（硬底线仍保留，但后续容错空间极窄）。`;
  }
  const after = resourceStateSchema.parse({
    timeHours: nextTime,
    budgetCny: nextBudget,
    preparations: [...run.resources.preparations, choice.resourceDelta.preparation],
    fallback: dynamicFallback,
    bufferLevel,
  });
  const history = [
    ...run.history,
    {
      frame: structuredClone(run.current),
      before: structuredClone(run.resources),
      choice,
      resourceDelta: structuredClone(choice.resourceDelta),
      after: structuredClone(after),
      ...(cleanReply ? { kanshanReply: cleanReply } : {}),
    },
  ];
  const ledger = derivePrerequisiteLedger({ history }, state.premises);
  const options = state.decisionOptions ?? extractDecisionOptions(state.userConstraints);
  const unknownPremiseCount = ledger.unresolvedPremiseCount;
  const endingBlueprint = history.length === 3
    ? buildScenarioEnding(state.userConstraints, options, history, after, unknownPremiseCount, ledger.checkedCount, context)
    : null;

  const ending = endingBlueprint
    ? {
        title: endingBlueprint.title,
        summary: endingBlueprint.summary,
        tradeoff: endingBlueprint.tradeoff,
        gainsSummary: endingBlueprint.gainsSummary,
        lossesSummary: endingBlueprint.lossesSummary,
        stillUnknowns: endingBlueprint.stillUnknowns,
        observationTime:endingBlueprint.observationTime,
        outlook:endingBlueprint.outlook,
        aiAdaptation: narrative
          ? narrativeSchema.parse(narrative)
          : { kind: "rule_based" as const, scene: endingBlueprint.summary, tension: endingBlueprint.tradeoff, evidenceIds: [] },
      }
    : null;

  const updated: Run = {
    ...run,
    resources: after,
    history,
    current: ending ? null : createFrame(state, history.length + 1, after, history, narrative),
    ending,
  };
  return timelineSchema.parse({ ...state, revision: state.revision + 1, runs: { ...state.runs, [runId]: updated } });
}

export function resumeTimelineRun(state: Timeline, runId: "A" | "B"): Timeline {
  if (state.phase === "review_premises" || !state.runs[runId]?.current) {
    throw new DomainError("invalid", "只能继续已经开启且尚未走完的路线。");
  }
  if (state.activeRunId === runId) return state;
  return timelineSchema.parse({ ...state, revision: state.revision + 1, activeRunId: runId });
}

export function reloadTimeline(input: Timeline, fromRun: "A" | "B", fromAct: 1 | 2): Timeline {
  const state = timelineSchema.parse(input);
  if (state.phase === "review_premises") {
    throw new DomainError("invalid", "请先进入预演后再使用读档。");
  }
  const source = state.runs[fromRun];
  if (!source || source.history.length + 1 < fromAct) throw new DomainError("invalid", "只能从已经到达的第一幕或第二幕读档。");
  const frame = source.history[fromAct - 1]?.frame ?? (source.current?.act === fromAct ? source.current : null);
  if (!frame) throw new DomainError("invalid", "没有找到这个读档点。");
  const history = structuredClone(source.history.slice(0, fromAct - 1));
  const resources = history.at(-1)?.after ?? initialResources(state.userConstraints);
  const alternate: Run = {
    id: "B",
    forkAct: fromAct,
    resources: structuredClone(resources),
    history,
    current: structuredClone(frame),
    ending: null,
  };
  return timelineSchema.parse({
    ...state,
    revision: state.revision + 1,
    activeRunId: "B",
    runs: { A: structuredClone(state.runs.A), B: alternate },
  });
}

export function canFollowAction(
  state: Timeline,
  runId: "B",
  targetRecord: Run["history"][number],
): { feasible: true; action: ActionInput } | { feasible: false; reason: string } {
  const run = state.runs[runId];
  if (!run?.current) return { feasible: false, reason: "当前路线已收束。" };
  const original = state.runs.A.history[targetRecord.frame.act - 1];
  if (!original || original.frame.act !== run.current.act || JSON.stringify(original.choice) !== JSON.stringify(targetRecord.choice)) return {feasible:false,reason:"只能沿用当前幕对应的、已冻结在 A 线的原动作。"};
  const context = state.decisionContext ?? makeDecisionContext(state.userConstraints, state.decisionOptions ?? extractDecisionOptions(state.userConstraints));
  const facts = deriveSimulationFacts(context, run.history);
  const side = original.choice.targetSide;
  const spec = side === "optionA" || side === "optionB" ? normalizeActionSpec(original.choice.text,original.choice.intent,facts[side].kind,original.choice.actionSpec) : original.choice.actionSpec;
  if (side === "optionA" || side === "optionB") {
    if (spec && ["debug", "deliver"].includes(spec.operation) && !facts[side].hasArtifact) return {feasible:false,reason:"原动作需要已经形成的原型/产物，当前路线还没有，不能把从头搭建算成沿用修复或提交。"};
  }
  const needTime = Math.abs(original.resourceDelta.timeHours), needMoney = Math.abs(original.resourceDelta.budgetCny);
  if (needTime > run.resources.timeHours || needMoney > run.resources.budgetCny) return {feasible:false,reason:`当前剩余 ${run.resources.timeHours} 小时 / ¥${run.resources.budgetCny}，不足以原样沿用该动作。`};
  try {
    if(original.choice.id === "custom") validateCustomActionBounds(original.choice.text, run.resources, state.userConstraints);
    else assertHardBoundaries(original.choice.text, state.userConstraints, run.resources.budgetCny);
    return { feasible: true, action: { followAct: original.frame.act } };
  } catch (err) {
    return {
      feasible: false,
      reason: err instanceof Error ? err.message : "当前剩余资源不足以沿用原路线的自定义动作。",
    };
  }
}

export function withNarrative(input: Timeline, runId: "A" | "B", narrative: Narrative): Timeline {
  const state = timelineSchema.parse(input);
  const run = state.runs[runId];
  if (!run) throw new DomainError("invalid", "没有找到当前分支。");
  const value = narrativeSchema.parse(narrative);
  let nextCurrent = run.current ? { ...run.current, aiAdaptation: value } : null;

  // Bind validated AI-authored event metadata & dynamic situational choices onto current frame (guardrails enforce bounds!)
  if (nextCurrent && value.kind === "model") {
    if (value.eventTitle) nextCurrent = { ...nextCurrent, title: value.eventTitle };
    // The clock belongs to the shared simulation state, never to free-form prose.
    if (value.discoveredSignal) nextCurrent = { ...nextCurrent, discoveredSignal: value.discoveredSignal };
    const context=state.decisionContext??makeDecisionContext(state.userConstraints,state.decisionOptions??extractDecisionOptions(state.userConstraints));
    const safeDynamic = validateDynamicChoices(value.dynamicChoices, run.resources, state.userConstraints, deriveSimulationFacts(context,run.history),stepCapacity(context,run.current!.act,state.userConstraints.dailyHours,run.history));
    if(value.dynamicChoices&&!safeDynamic) {
      delete value.dynamicChoices;
      nextCurrent.aiAdaptation={...value,notice:"动态选项未通过资源或前置事实校验，保留本幕可执行的规则选项。"};
    }
    if (safeDynamic && safeDynamic.length >= 2) {
      const boundChoices: Choice[] = safeDynamic.map((dc) => {
        const next = fallbackAfterStep(
          state.userConstraints,
          run.resources.timeHours - dc.timeHours,
          run.resources.budgetCny - dc.budgetCny,
        );
        return {
          id: dc.id,
          targetSide: dc.targetSide,
          actionSpec: dc.actionSpec ?? inferActionSpec(dc.label, dc.id === "focus_b" ? "focus" : dc.id, dc.targetSide === "optionA" || dc.targetSide === "optionB" ? (state.decisionContext ?? makeDecisionContext(state.userConstraints, state.decisionOptions ?? extractDecisionOptions(state.userConstraints))).options[dc.targetSide].kind : "other"),
          label: dc.label,
          detail: dc.costReason,
          ...(nextCurrent!.activePremiseId ? { premiseId: nextCurrent!.activePremiseId } : {}),
          opportunityCost: dc.opportunityCost,
          resourceDelta: {
            timeHours: dc.timeHours ? -dc.timeHours : 0,
            budgetCny: dc.budgetCny ? -dc.budgetCny : 0,
            preparation: dc.preparation,
            fallback: next.fallback,
            reason: next.bufferLevel === "警戒"
              ? `${dc.costReason}（此步后模拟余量跌入 25% 以下警戒区，后续容错极窄）`
              : dc.costReason,
          },
        };
      });
      for(const id of ["focus","focus_b","verify","pause"] as const){
        if(boundChoices.length>=4)break;
        if(!boundChoices.some(c=>c.id===id)){
          const rule=nextCurrent.choices.find(c=>c.id===id);
          if(rule)boundChoices.push(rule);
        }
      }
      nextCurrent = { ...nextCurrent, choices: boundChoices };
    }
  }

  const updated = {
    ...run,
    current: nextCurrent,
    ending: run.ending ? { ...run.ending, aiAdaptation: value } : null,
  };
  return timelineSchema.parse({ ...state, runs: { ...state.runs, [runId]: updated } });
}

export function beginRequest<T>(state: { envelope: T; pendingRequestId: string | null }, requestId: string) {
  return { ...state, pendingRequestId: requestId };
}

export function acceptResponse<T>(state: { envelope: T; pendingRequestId: string | null }, response: { requestId: string; envelope: T }) {
  return state.pendingRequestId !== response.requestId ? state : { ...state, envelope: response.envelope, pendingRequestId: null };
}
