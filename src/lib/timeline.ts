import { actionSchema, DomainError, narrativeSchema, timelineSchema, type ActionInput, type Choice, type Frame, type Narrative, type Run, type Timeline } from "./contracts";
import { resourceStateSchema, userConstraintsSchema, type ResourceState, type UserConstraints, type ZhihuEvidence } from "./schemas";
import { resolveAction, spendingForbidden } from "./actions";
import { assessSafety, checkScope } from "./safety";

const topics = {
  学习: { work: "学习准备", target: "目标要求与当前基础", obstacle: "练习表现与预想存在差距", smallest: "一组代表性练习" },
  求职: { work: "岗位申请", target: "岗位门槛与投递窗口", obstacle: "岗位要求与已有材料存在缺口", smallest: "一个目标岗位的试投材料" },
  竞赛: { work: "竞赛原型", target: "提交规则与核心路径", obstacle: "核心路径遇到集成或范围阻力", smallest: "一个可演示的验证点" },
  项目选择: { work: "项目验证", target: "真实需求与可投入资源", obstacle: "需求反馈与预想存在偏差", smallest: "一个核心假设的验证" },
} as const;

function initialResources(constraints: UserConstraints): ResourceState {
  return { timeHours: constraints.timeHours, budgetCny: constraints.budgetCny, preparations: [], fallback: "保留" };
}

function choicesFor(constraints: UserConstraints, resources: ResourceState, act: number): Choice[] {
  const topic = topics[constraints.category];
  const reserve = (ratio: number) => Math.min(resources.timeHours, Math.ceil(constraints.timeHours * ratio * 4) / 4);
  const focusTime = reserve(.25), verifyTime = reserve(.1);
  const availableMoney = spendingForbidden(constraints) ? 0 : resources.budgetCny;
  return [
    { id: "focus", label: act === 3 ? `冻结${topic.work}范围并整理结果` : `优先推进${topic.work}`,
      detail: "投入更集中，缓冲与其他准备窗口会缩小。",
      resourceDelta: { timeHours: -focusTime, budgetCny: -Math.min(availableMoney, Math.floor(constraints.budgetCny * .25)), preparation: `模拟推进${topic.work}`, fallback: "保留", reason: "为实际推进和收尾预留较多资源，其他准备余量相应缩小；退路与底线继续保留。" } },
    { id: "verify", label: act === 3 ? "只保留最小结果，记录未验证的问题" : `先核对${topic.target}`,
      detail: "保留更多缓冲，也可能减少完善成果的机会。",
      resourceDelta: { timeHours: -verifyTime, budgetCny: -Math.min(availableMoney, Math.floor(constraints.budgetCny * .1)), preparation: `模拟核对${topic.target}`, fallback: "保留", reason: "将范围收窄到核对前提或最小验证，节省余量的同时减少推进和展示的机会。" } },
    { id: "pause", label: resources.timeHours ? "暂停增加投入，保留退路" : "时间余量已用尽，收束并记录",
      detail: "不增加模拟消耗，也暂时放下当前机会。",
      resourceDelta: { timeHours: 0, budgetCny: 0, preparation: "模拟收束并记录待验证问题", fallback: "保留", reason: "停止新增投入，保留余量与底线；当前机会可能随时间推移而减少。" } },
  ].filter((choice) => resources.timeHours > 0 || choice.id !== "focus").map((choice) => choice as Choice);
}

function stableHash(value: string) {
  let hash = 2166136261;
  for (const char of value) { hash ^= char.charCodeAt(0); hash = Math.imul(hash, 16777619); }
  return (hash >>> 0).toString(16);
}

export function ruleNarrative(frame: Pick<Frame, "premise" | "openQuestion">): Narrative {
  return { kind: "rule_based", scene: frame.premise, tension: frame.openQuestion, evidenceIds: [] };
}

function createFrame(state: Pick<Timeline, "userConstraints">, act: number, resources: ResourceState, history: Run["history"], narrative?: Narrative): Frame {
  const { userConstraints: constraints } = state;
  const topic = topics[constraints.category];
  const lastIntent = history.at(-1)?.choice.intent;
  const premise = act === 1
    ? `你准备围绕“${constraints.decision.slice(0, 140)}”开始预演。先决定是直接推进、核对前提，还是暂停增加投入。没有说明的支持条件保持未知。`
    : act === 2
      ? lastIntent === "focus"
        ? `模拟阻力：${topic.obstacle}。先前投入已写入账本，接下来继续推进会压缩缓冲，收窄范围则可能减少成果完整度。`
        : lastIntent === "pause"
          ? "模拟变化：你暂缓了推进，原有资源仍然保留；窗口也在移动。现在可以核对现有前提、重新收窄范围，或继续暂停。"
          : `模拟阻力：核对${topic.target}后，仍有条件没有现实证据。范围较小意味着消耗较低，也意味着${topic.work}尚未充分展开。`
      : `阶段后果：此前${history.length}次模拟行动已经形成不同的资源余量和准备记录。现在决定如何收尾；这些记录不能保证现实结果，也不会自动完成${topic.work}。`;
  const openQuestion = act === 1 ? `现实中是否已核对${topic.target}？` : act === 2 ? `能否先完成${topic.smallest}，再决定是否继续投入？` : "你愿意保留哪条止损底线，下一步用什么最小行动验证？";
  const base = { act, eventId: `event-${act}-${stableHash(JSON.stringify([constraints, history.map((item) => item.choice)]))}`,
    title: ["", "初始抉择", "阻力与变化", "阶段后果"][act], premise, openQuestion,
    choices: choicesFor(constraints, resources, act),
  };
  return { ...base, aiAdaptation: narrative ? narrativeSchema.parse(narrative) : ruleNarrative(base) };
}

export function createTimeline(input: UserConstraints, evidence: ZhihuEvidence[], id: string): Timeline {
  const safety = assessSafety(JSON.stringify(input));
  if (safety.blocked) throw new DomainError("safety", safety.message, 422);
  const constraints = userConstraintsSchema.parse(input);
  if (!checkScope(constraints.decision).allowed) throw new DomainError("scope", "当前仅支持学习、求职、竞赛和项目选择。", 422);
  const resources = initialResources(constraints);
  return timelineSchema.parse({ version: 1, id, revision: 0, userConstraints: constraints, zhihuEvidence: structuredClone(evidence), activeRunId: "A", runs: {
    A: { id: "A", forkAct: null, resources, history: [], current: createFrame({ userConstraints: constraints }, 1, resources, []), ending: null }, B: null,
  } });
}

export function applyChoice(input: Timeline, runId: "A" | "B", action: ActionInput, narrative?: Narrative): Timeline {
  const state = timelineSchema.parse(input);
  const run = state.runs[runId];
  if (runId !== state.activeRunId || !run?.current || run.ending) throw new DomainError("invalid", "这条路线已收束或不是当前分支，请使用当前幕继续。");
  const choice = resolveAction(actionSchema.parse(action), run.current.choices, run.resources, state.userConstraints);
  const after = resourceStateSchema.parse({
    timeHours: run.resources.timeHours + choice.resourceDelta.timeHours,
    budgetCny: run.resources.budgetCny + choice.resourceDelta.budgetCny,
    preparations: [...run.resources.preparations, choice.resourceDelta.preparation], fallback: choice.resourceDelta.fallback,
  });
  if (after.timeHours > state.userConstraints.timeHours || after.budgetCny > state.userConstraints.budgetCny) throw new DomainError("constraint", "行动不能增加初始时间或预算。", 422);
  const history = [...run.history, { frame: structuredClone(run.current), before: structuredClone(run.resources), choice, resourceDelta: structuredClone(choice.resourceDelta), after: structuredClone(after) }];
  const focusCount = history.filter((item) => item.choice.intent === "focus").length;
  const tradeoff = focusCount >= 2
    ? "更多资源用于推进，成果范围可能更完整，但缓冲和其他准备余量缩小；认可与结果仍不确定。"
    : "更多余量与退路得以保留，但完善成果、获得反馈或抓住窗口的机会可能减少；结果仍不确定。";
  const ending = history.length === 3 ? { title: focusCount >= 2 ? "推进之后，留好缓冲" : "保留余量，也看见机会成本",
    summary: "这条路线的三次选择已留下准备记录与资源变化。现实条件仍需要你亲自核对，模拟没有替你作出最终决定。", tradeoff,
    aiAdaptation: narrative ? narrativeSchema.parse(narrative) : { kind: "rule_based" as const, scene: "本条路线已经收束。投入和保留都有代价，现实中的后续结果仍然开放。", tension: tradeoff, evidenceIds: [] },
  } : null;
  const updated: Run = { ...run, resources: after, history, current: ending ? null : createFrame(state, history.length + 1, after, history, narrative), ending };
  return timelineSchema.parse({ ...state, revision: state.revision + 1, runs: { ...state.runs, [runId]: updated } });
}

export function reloadTimeline(input: Timeline, fromRun: "A" | "B", fromAct: 1 | 2): Timeline {
  const state = timelineSchema.parse(input);
  const source = state.runs[fromRun];
  if (!source || source.history.length + 1 < fromAct) throw new DomainError("invalid", "只能从已经到达的第一幕或第二幕读档。");
  const frame = source.history[fromAct - 1]?.frame ?? (source.current?.act === fromAct ? source.current : null);
  if (!frame) throw new DomainError("invalid", "没有找到这个读档点。");
  const history = structuredClone(source.history.slice(0, fromAct - 1));
  const resources = history.at(-1)?.after ?? initialResources(state.userConstraints);
  const alternate: Run = { id: "B", forkAct: fromAct, resources: structuredClone(resources), history, current: structuredClone(frame), ending: null };
  return timelineSchema.parse({ ...state, revision: state.revision + 1, activeRunId: "B", runs: { A: structuredClone(state.runs.A), B: alternate } });
}

export function withNarrative(input: Timeline, runId: "A" | "B", narrative: Narrative): Timeline {
  const state = timelineSchema.parse(input), run = state.runs[runId];
  if (!run) throw new DomainError("invalid", "没有找到当前分支。");
  const value = narrativeSchema.parse(narrative);
  const updated = { ...run, current: run.current ? { ...run.current, aiAdaptation: value } : null, ending: run.ending ? { ...run.ending, aiAdaptation: value } : null };
  return timelineSchema.parse({ ...state, runs: { ...state.runs, [runId]: updated } });
}

export function beginRequest<T>(state: { envelope: T; pendingRequestId: string | null }, requestId: string) {
  return { ...state, pendingRequestId: requestId };
}

export function acceptResponse<T>(state: { envelope: T; pendingRequestId: string | null }, response: { requestId: string; envelope: T }) {
  return state.pendingRequestId !== response.requestId ? state : { ...state, envelope: response.envelope, pendingRequestId: null };
}
