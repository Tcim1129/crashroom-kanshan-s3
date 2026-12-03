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
import { resolveAction, spendingForbidden, validateCustomActionBounds, validateDecisionOption } from "./actions";
import { assessSafety, checkScope } from "./safety";
import { deriveBufferLevel, derivePrerequisiteLedger } from "./analytics";
import { buildRiskPremises, extractDecisionOptions } from "./premises";

const topics = {
  学习: {
    work: "学习准备",
    target: "目标要求与当前基础",
    obstacle: "练习表现与预想存在差距",
    smallest: "一组代表性练习",
  },
  求职: {
    work: "岗位申请",
    target: "岗位门槛与投递窗口",
    obstacle: "岗位要求与已有材料存在缺口",
    smallest: "一个目标岗位的试投材料",
  },
  竞赛: {
    work: "竞赛原型",
    target: "提交规则与核心路径",
    obstacle: "核心路径遇到集成或范围阻力",
    smallest: "一个可演示的验证点",
  },
  项目选择: {
    work: "项目验证",
    target: "真实需求与可投入资源",
    obstacle: "需求反馈与预想存在偏差",
    smallest: "一个核心假设的验证",
  },
} as const;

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

function shortSide(text: string, max = 18) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Cost is bound to task semantics, NOT to whether a task sits in slot A or slot B (R4).
 * Pure study/exam/review/resume tasks cost ¥0 regardless of being A or B.
 */
function taskRequiresBudget(taskText: string, constraints: UserConstraints): boolean {
  if (constraints.budgetCny <= 0 || spendingForbidden(constraints)) return false;
  const explicitlyPaid = /报班|买课|教材费|报名费|外包|设备|服务器|采购|购买|付费|租金/u.test(taskText);
  if (explicitlyPaid) return true;
  const pureStudyOrZeroSpend = /复习|背单词|刷题|真题|看书|英语|数学|六级|四级|考研|课程|必修|自习|改简历|投递|简历|面试|摸底|核对|实习|求职|秋招/u.test(taskText);
  const buildOrProject = /开发|原型|黑客松|竞赛|比赛|项目|产品|硬件|设计|搭建|创业/u.test(taskText);
  if (pureStudyOrZeroSpend && !buildOrProject) return false;
  if (buildOrProject) return true;
  return constraints.category === "竞赛" || constraints.category === "项目选择";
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

function choicesFor(
  constraints: UserConstraints,
  options: DecisionOptions,
  resources: ResourceState,
  act: number,
  history: Run["history"],
  activePremise?: RiskPremise,
): Choice[] {
  const sideA = shortSide(options.optionA, 18);
  const sideB = shortSide(options.optionB, 18);
  const reserve = (ratio: number) => Math.min(resources.timeHours, Math.ceil(constraints.timeHours * ratio * 4) / 4);
  const focusTime = reserve(0.25);
  const verifyTime = reserve(0.1);
  const availableMoney = spendingForbidden(constraints) ? 0 : resources.budgetCny;
  const budgetA = taskRequiresBudget(options.optionA, constraints)
    ? Math.min(availableMoney, Math.floor(constraints.budgetCny * 0.25))
    : 0;
  const budgetB = taskRequiresBudget(options.optionB, constraints)
    ? Math.min(availableMoney, Math.floor(constraints.budgetCny * 0.25))
    : 0;
  const lastSide = history.at(-1)?.choice.targetSide;

  const nextA = fallbackAfterStep(constraints, resources.timeHours - focusTime, resources.budgetCny - budgetA);
  const nextB = fallbackAfterStep(constraints, resources.timeHours - focusTime, resources.budgetCny - budgetB);
  const nextVerify = fallbackAfterStep(constraints, resources.timeHours - verifyTime, resources.budgetCny);
  const nextPause = fallbackAfterStep(constraints, resources.timeHours, resources.budgetCny);

  const labelA =
    act === 1
      ? `推进方案 A：「${sideA}」`
      : act === 2
        ? lastSide === "optionB"
          ? `转向方案 A：投入「${sideA}」`
          : `继续推进方案 A：「${sideA}」`
        : `收尾方案 A：整理「${sideA}」成果`;

  const labelB =
    act === 1
      ? `推进方案 B：「${sideB}」`
      : act === 2
        ? lastSide === "optionA"
          ? `转向方案 B：投入「${sideB}」`
          : `继续推进方案 B：「${sideB}」`
        : `收尾方案 B：整理「${sideB}」成果`;

  const labelVerify = activePremise
    ? "低成本核对关键前提：0 预算先摸清边界"
    : "低成本做一次最小验证：0 预算先补现实证据";

  const labelPause = resources.timeHours > 0
    ? "暂缓两边加码：零新增消耗，守住现有节奏与底线"
    : "可用时间已用尽：停止推进并整理待补证清单";

  const choices: Choice[] = [
    {
      id: "focus",
      label: labelA,
      detail: nextA.bufferLevel === "警戒"
        ? `模拟预留较多时间${budgetA > 0 ? "与预算" : ""}，剩余缓冲将进入警戒线，并压缩「${sideB}」窗口。`
        : `把本幕主要窗口投向「${sideA}」，相应缩小「${sideB}」的推进空间。`,
      targetSide: "optionA",
      ...(activePremise ? { premiseId: activePremise.id } : {}),
      opportunityCost: `压缩「${sideB}」的可用时间与缓冲`,
      resourceDelta: {
        timeHours: focusTime ? -focusTime : 0,
        budgetCny: budgetA ? -budgetA : 0,
        preparation: `模拟推进方案 A（${sideA}）`,
        fallback: nextA.fallback,
        reason: nextA.bufferLevel === "警戒"
          ? `为推进「${sideA}」预留较多资源，余量进入 25% 以下警戒线；硬底线未破，但后续调整空间极窄。`
          : `为推进「${sideA}」预留本幕主要窗口，同时缩小了「${sideB}」的可分配余量。`,
      },
    },
    {
      id: "focus_b",
      label: labelB,
      detail: nextB.bufferLevel === "警戒"
        ? `模拟预留较多时间${budgetB > 0 ? "与预算" : ""}，剩余缓冲将进入警戒线，并压缩「${sideA}」窗口。`
        : `把本幕主要窗口投向「${sideB}」，相应缩小「${sideA}」的推进空间。`,
      targetSide: "optionB",
      ...(activePremise ? { premiseId: activePremise.id } : {}),
      opportunityCost: `压缩「${sideA}」的可用时间与缓冲`,
      resourceDelta: {
        timeHours: focusTime ? -focusTime : 0,
        budgetCny: budgetB ? -budgetB : 0,
        preparation: `模拟推进方案 B（${sideB}）`,
        fallback: nextB.fallback,
        reason: nextB.bufferLevel === "警戒"
          ? `为推进「${sideB}」预留较多资源，余量进入 25% 以下警戒线；硬底线未破，但后续调整空间极窄。`
          : `为推进「${sideB}」预留本幕主要窗口，同时缩小了「${sideA}」的可分配余量。`,
      },
    },
    {
      id: "verify",
      label: labelVerify,
      detail: "用少量时间与 0 预算安排一次前提核对（模拟核对不等于现实已证实），两边正式产出都会延后。",
      targetSide: "hold",
      ...(activePremise ? { premiseId: activePremise.id } : {}),
      opportunityCost: `减少「${sideA}」与「${sideB}」本幕的直接推进深度`,
      resourceDelta: {
        timeHours: verifyTime ? -verifyTime : 0,
        budgetCny: 0,
        preparation: "模拟安排 0 预算前提核对",
        fallback: nextVerify.fallback,
        reason: "将本幕范围收窄为 0 预算前提核对，保住预算与较多余量，但两边正式推进窗口相应变窄。",
      },
    },
    {
      id: "pause",
      label: labelPause,
      detail: nextPause.bufferLevel === "警戒"
        ? "停止新增模拟消耗，但无法退回已消耗时间，外部窗口仍在继续前移。"
        : "不增加模拟消耗，保留当前余量与硬底线，但两边机会窗口都会继续前移。",
      targetSide: "hold",
      ...(activePremise ? { premiseId: activePremise.id } : {}),
      opportunityCost: "外部截止与机会窗口继续前移，两边都暂未扩大产出",
      resourceDelta: {
        timeHours: 0,
        budgetCny: 0,
        preparation: "模拟暂缓投入并记录待补证项",
        fallback: nextPause.fallback,
        reason: nextPause.bufferLevel === "警戒"
          ? "停止新增投入以防继续透支，但前期消耗不可折返，缓冲仍处警戒区且机会窗口继续移动。"
          : "暂停新增投入，保留当前余量与硬底线；外部节奏不会暂停，机会窗口可能收窄。",
      },
    },
  ];

  return choices.filter((choice) => resources.timeHours > 0 || (choice.id !== "focus" && choice.id !== "focus_b"));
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

function act3Branch(
  options: DecisionOptions,
  history: Run["history"],
) {
  const intents = history.map((item) => item.choice.intent);
  const sides = history.map((item) => item.choice.targetSide);
  const focusCount = intents.filter((i) => i === "focus").length;
  const verifyCount = intents.filter((i) => i === "verify").length;
  const pauseCount = intents.filter((i) => i === "pause").length;
  const sideA = shortSide(options.optionA, 16);
  const sideB = shortSide(options.optionB, 16);
  const aFocusCount = sides.filter((s, idx) => s === "optionA" && intents[idx] === "focus").length;
  const bFocusCount = sides.filter((s, idx) => s === "optionB" && intents[idx] === "focus").length;

  if (focusCount >= 2) {
    const pushedSide = bFocusCount > aFocusCount ? `「${sideB}」` : aFocusCount > bFocusCount ? `「${sideA}」` : `「${sideA}」与「${sideB}」`;
    const otherSide = bFocusCount > aFocusCount ? `「${sideA}」` : `「${sideB}」`;
    return {
      title: "临界挤压",
      premise: `前两幕持续投入${pushedSide}后，进度虽有推进，但剩余缓冲明显收紧，${otherSide}的可用窗口已被大幅压缩。现在必须决定继续收尾还是切回保底。`,
      openQuestion: `继续推进${pushedSide}时，现实里的${otherSide}与硬底线是否还能稳住？`,
    };
  }
  if (verifyCount >= 2) {
    return {
      title: "前提渐清，窗口变窄",
      premise: `前两幕都优先安排了低成本核对，风险边界更清楚，但「${sideA}」与「${sideB}」的集中推进窗口也同步变窄。`,
      openQuestion: `窗口变窄时，你更倾向只保住哪一边的最小核心产出？`,
    };
  }
  if (pauseCount >= 2) {
    return {
      title: "余量完整，窗口移远",
      premise: `连续暂缓让你几乎完整保住了时间、预算与底线；但外部节奏没有停下，「${sideA}」与「${sideB}」的尝试窗口都在前移。`,
      openQuestion: `为了守住底线而放下这一轮窗口，你是否接受这次机会成本？`,
    };
  }
  return {
    title: "中途转向的摩擦",
    premise: `前两幕你在「${sideA}」与「${sideB}」之间调整了节奏，保住了关键底线，但前期投入无法折返；现在需决定如何收束。`,
    openQuestion: "转向后留下的未确认前提中，哪一条最值得在未来 48 小时先补齐现实证据？",
  };
}

function createFrame(
  state: Pick<Timeline, "userConstraints" | "decisionOptions" | "premises">,
  act: number,
  resources: ResourceState,
  history: Run["history"],
  narrative?: Narrative,
): Frame {
  const { userConstraints: constraints } = state;
  const options = state.decisionOptions ?? extractDecisionOptions(constraints);
  const topic = topics[constraints.category];
  const lastChoice = history.at(-1)?.choice;
  const branch3 = act === 3 ? act3Branch(options, history) : null;
  const activePremise = pickActivePremise(state.premises, act);
  const sideA = shortSide(options.optionA, 18);
  const sideB = shortSide(options.optionB, 18);

  const spanHint = constraints.horizonDays
    ? `（参考周期约 ${constraints.horizonDays} 天${constraints.deadlineDate ? `，目标日 ${constraints.deadlineDate}` : ""}，本轮聚焦下一阶段如何验证与取舍）`
    : "";
  const concernHint = constraints.topConcern ? `当前最顾虑「${constraints.topConcern}」。` : "";

  let act2Premise = "";
  if (act === 2 && lastChoice) {
    if (lastChoice.intent === "focus" && lastChoice.targetSide === "optionB") {
      act2Premise = `模拟阻力：你把上一步重心投向了「${sideB}」，该边进度推进的同时，「${sideA}」的准备窗口明显收缩；且「${sideB}」本身也遇到薄弱点或节奏偏差。`;
    } else if (lastChoice.intent === "focus" && lastChoice.targetSide === "optionA") {
      act2Premise = `模拟阻力：推进「${sideA}」时遇到预期外的卡点（${topic.obstacle}）。继续加码会压缩「${sideB}」的缓冲，转向「${sideB}」则会缩小当前产出范围。`;
    } else if (lastChoice.intent === "focus") {
      act2Premise = `模拟阻力：上一步集中推进后，部分进展落袋，但另一边的窗口同步收缩，且关键现实前提尚未取得外部证据。`;
    } else if (lastChoice.intent === "pause") {
      act2Premise = `模拟变化：你暂缓了加码，原有余量仍在；但外部时间窗口继续前移。现在可以切入「${sideA}」、推进「${sideB}」，或继续观望。`;
    } else {
      act2Premise = `模拟变化：上一步安排了低成本核对，保住了预算与大部分余量；但在现实拿到结果前未知项仍未消除，两边可用冲刺时段也略有变窄。`;
    }
  }

  const premise = act === 1
    ? `你正在权衡「${sideA}」与「${sideB}」${spanHint}。${concernHint}先决定这一步推进哪一边、低成本核对前提，还是暂缓投入。未声明的支持条件保持未知。`
    : act === 2
      ? act2Premise
      : branch3!.premise;

  const openQuestion = activePremise
    ? activePremise.statement
    : act === 1
      ? `现实中是否已核对「${sideA}」与「${sideB}」的关键硬性规则？`
      : act === 2
        ? `在扩大投入前，能否先用一次零预算小验证确认最卡的一步？`
        : branch3!.openQuestion;

  const title = act === 1 ? "初始抉择" : act === 2 ? "阻力与变化" : branch3!.title;
  const base = {
    act,
    eventId: `event-${act}-${stableHash(JSON.stringify([constraints, options, history.map((item) => item.choice)]))}`,
    title,
    premise,
    openQuestion,
    ...(activePremise ? { activePremiseId: activePremise.id } : {}),
    choices: choicesFor(constraints, options, resources, act, history, activePremise),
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
    userConstraints: constraints,
    decisionOptions: options,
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
  const partial = { userConstraints: constraints, decisionOptions: options, premises };
  return timelineSchema.parse({
    version: 1,
    id,
    revision: 0,
    phase: "active",
    userConstraints: constraints,
    decisionOptions: options,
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
  const choice = resolveAction(
    actionSchema.parse(action),
    run.current.choices,
    run.resources,
    state.userConstraints,
    intentHint,
    state.decisionOptions,
  );
  const nextTime = run.resources.timeHours + choice.resourceDelta.timeHours;
  const nextBudget = run.resources.budgetCny + choice.resourceDelta.budgetCny;
  if (nextTime < 0 || nextBudget < 0 || nextTime > state.userConstraints.timeHours || nextBudget > state.userConstraints.budgetCny) {
    throw new DomainError("constraint", "行动不能透支或增加初始时间与预算。", 422);
  }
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
  const focusCount = history.filter((item) => item.choice.intent === "focus").length;
  const verifyCount = history.filter((item) => item.choice.intent === "verify").length;
  const pauseCount = history.filter((item) => item.choice.intent === "pause").length;
  const aCount = history.filter((item) => item.choice.targetSide === "optionA" && item.choice.intent === "focus").length;
  const bCount = history.filter((item) => item.choice.targetSide === "optionB" && item.choice.intent === "focus").length;
  const squeezed = after.fallback === "受挤压" || history.some((h) => h.after.fallback === "受挤压");
  const unknownPremiseCount = ledger.unresolvedPremiseCount;

  const tradeoff = squeezed
    ? `本路线中模拟缓冲曾跌入 25% 以下警戒线，且现实中仍有 ${unknownPremiseCount} 项待确认前提；硬底线虽未突破，推进前需先补现实证据。`
    : focusCount >= 2
      ? bCount > aCount
        ? `更多模拟资源投向方案 B，该边进度更集中，但同时压缩了方案 A 窗口，且现实中仍有 ${unknownPremiseCount} 项待确认前提。`
        : `更多模拟资源投向方案 A，该边进度更集中，但同时压缩了方案 B 窗口，且现实中仍有 ${unknownPremiseCount} 项待确认前提。`
      : verifyCount >= 2
        ? `路线在模拟中安排了 ${ledger.checkedCount} 次 0 预算核对、保住了较多余量，但模拟核对不等于现实已证实，两边直接推进窗口相应收窄。`
        : pauseCount >= 2
          ? "时间、预算与底线基本完整保留，但外部窗口继续前移，本次推进机会相应减少。"
          : "中途调整保住了缓冲与底线，但前期模拟投入无法折返，现实中仍需先补齐关键证据。";

  const endingTitle = squeezed
    ? "缓冲逼近警戒线：容错空间极窄"
    : focusCount >= 2
      ? bCount > aCount
        ? "方案 B 集中推进，缓冲收紧"
        : "方案 A 集中推进，缓冲收紧"
      : verifyCount >= 2
        ? "核对优先、余量保留，推进窗口收窄"
        : pauseCount >= 2
          ? "守住余量与底线，暂放本期窗口"
          : "中途转向，留出调整缓冲";

  const endingSummary = `本路线共 ${history.length} 幕：模拟中安排核对 ${ledger.checkedCount} 次，现实中仍有 ${unknownPremiseCount} 项前提待确认${squeezed ? "，缓冲曾进入警戒区" : "，缓冲保持可控"}。以上仅为模拟估算，决定属于你。`;

  const ending = history.length === 3
    ? {
        title: endingTitle,
        summary: endingSummary,
        tradeoff,
        aiAdaptation: narrative
          ? narrativeSchema.parse(narrative)
          : { kind: "rule_based" as const, scene: endingSummary, tension: tradeoff, evidenceIds: [] },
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
  if (targetRecord.choice.id !== "custom") {
    const matchingChoice = run.current.choices.find((c) => c.id === targetRecord.choice.id);
    if (!matchingChoice) {
      return { feasible: false, reason: "当前余量不足以执行原路线这一步的推进选项，请改选其他行动。" };
    }
    const needTime = Math.abs(matchingChoice.resourceDelta.timeHours);
    const needMoney = Math.abs(matchingChoice.resourceDelta.budgetCny);
    if (needTime > run.resources.timeHours || needMoney > run.resources.budgetCny) {
      return { feasible: false, reason: `当前剩余 ${run.resources.timeHours} 小时 / ¥${run.resources.budgetCny}，不足以沿用原动作。` };
    }
    return { feasible: true, action: { choiceId: targetRecord.choice.id } };
  }
  try {
    validateCustomActionBounds(targetRecord.choice.text, run.resources, state.userConstraints);
    return { feasible: true, action: { text: targetRecord.choice.text } };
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
  const updated = {
    ...run,
    current: run.current ? { ...run.current, aiAdaptation: value } : null,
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
