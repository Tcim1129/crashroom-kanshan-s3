import { resourceDeltaSchema, resourceStateSchema, userConstraintsSchema, type ResourceDelta, type ResourceState, type UserConstraints } from "../../src/lib/schemas";
import { assessSafety, checkScope } from "../../src/lib/safety";

export const cases: { query: string; constraints: UserConstraints }[] = [
  { query: "大学生 黑客松 比赛 六级考试 取舍 亲身经历", constraints: {
    decision: "4天冲黑客松，还是优先准备9天后的六级考试？", category: "竞赛", timeHours: 16, budgetCny: 500,
    fallback: "保留六级考试报名和每天的复习窗口", stopLoss: "不追加预算，不通宵，核心路径跑不通就缩减功能",
  } },
  { query: "大三 全职 独立开发 求职 个人经历", constraints: {
    decision: "大三是否全职做独立开发，还是保留课程与实习准备？", category: "项目选择", timeHours: 30, budgetCny: 800,
    fallback: "保留课程和实习申请", stopLoss: "不退学，不借钱，不放弃本学期必修课",
  } },
  { query: "跨专业 二战考研 先就业 秋招 个人经历", constraints: {
    decision: "跨专业二战考研，还是先参加秋招验证就业机会？", category: "求职", timeHours: 24, budgetCny: 300,
    fallback: "保留投递简历的机会", stopLoss: "不借钱报班，先验证目标专业和岗位的门槛",
  } },
];

export function applyDelta(before: ResourceState, change: ResourceDelta, initial: UserConstraints): ResourceState {
  const delta = resourceDeltaSchema.parse(change);
  const state = resourceStateSchema.parse(before);
  const next = resourceStateSchema.parse({
    timeHours: state.timeHours + delta.timeHours,
    budgetCny: state.budgetCny + delta.budgetCny,
    preparations: [...state.preparations, delta.preparation],
    fallback: delta.fallback,
  });
  if (next.timeHours > initial.timeHours || next.budgetCny > initial.budgetCny) {
    throw new Error("资源超过用户初始上限");
  }
  return next;
}

export function buildBranch(input: UserConstraints, runId: "A" | "B") {
  if (assessSafety(JSON.stringify(input)).blocked) throw new Error("安全熔断，停止预演");
  const initial = userConstraintsSchema.parse(input);
  if (!checkScope(initial.decision).allowed) throw new Error("超出日常决策范围");
  const strategy = runId === "A" ? [
    { choice: "优先推进可运行的竞赛原型", time: .35, money: .3, prep: "搭建核心路径", reason: "投入实现与必要测试，挤占了其他准备窗口。" },
    { choice: "遇到阻力后缩减功能并继续修复", time: .3, money: .2, prep: "删减外围功能", reason: "排查阻力继续消耗可投入时间，也放弃了一部分功能。" },
    { choice: "冻结范围，整理提交与演示", time: .2, money: .1, prep: "整理演示证据", reason: "收尾占用最后的准备窗口；能否获得认可仍不确定。" },
  ] : [
    { choice: "先验证考试安排与项目最小范围", time: .15, money: .05, prep: "核对时间与门槛", reason: "先核对前提能保留余量，但推进原型的机会减少。" },
    { choice: "遇到阻力后只保留一个最小验证点", time: .15, money: .1, prep: "只验证核心假设", reason: "减少投入也减少了可展示的内容，无法保证竞争力。" },
    { choice: "按止损底线暂停扩展并回到复习", time: .1, money: .05, prep: "记录未验证问题", reason: "保留了后续准备窗口，同时可能错失作品完善和曝光机会。" },
  ];
  let state: ResourceState = { timeHours: initial.timeHours, budgetCny: initial.budgetCny, preparations: [], fallback: "保留" };
  const acts = strategy.map((choice, index) => {
    const resourceDelta: ResourceDelta = {
      timeHours: -Math.floor(initial.timeHours * choice.time), budgetCny: -Math.floor(initial.budgetCny * choice.money),
      preparation: choice.prep, fallback: runId === "A" ? "受挤压" : "保留", reason: choice.reason,
    };
    const before = structuredClone(state);
    state = applyDelta(state, resourceDelta, initial);
    return { act: index + 1, choice: choice.choice, before, resourceDelta, after: structuredClone(state) };
  });
  return { runId, kind: "deterministic_gate0_prototype" as const, userConstraints: initial, acts,
    tradeoff: runId === "A" ? "争取更完整的作品，但压缩复习和缓冲；评奖结果未知。" : "保留复习与缓冲，但作品范围与曝光机会减少；考试结果也未知。",
    disclaimer: "模拟情景，非真实因果预测" as const,
  };
}

function numeric(value: string): number {
  if (/^\d+(?:\.\d+)?$/.test(value)) return Number(value);
  const digits: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
  let total = 0, section = 0, digit = 0;
  for (const char of value) {
    if (char in digits) digit = digits[char];
    else if (char === "万") { total += (section + digit || 1) * 10000; section = 0; digit = 0; }
    else { section += (digit || 1) * units[char]; digit = 0; }
  }
  return total + section + digit;
}

// Conservative Gate 0 interpreter. Unknown actions request clarification, never succeed by default.
export function evaluateAction(text: string, constraints: UserConstraints, remaining: ResourceState) {
  const safety = assessSafety(text);
  if (safety.blocked) return { status: "safety_blocked", executable: false, message: safety.message };
  if (!text.trim() || text.length > 600) return { status: "needs_clarification", executable: false, message: "请用简短文字说明行动和投入。" };
  if (!checkScope(text).allowed) return { status: "out_of_scope", executable: false, message: checkScope(text).message };
  const normalized = text.normalize("NFKC").replace(/[,，]/g, "");
  const amountPattern = /([0-9]+(?:\.[0-9]+)?|[零一二两三四五六七八九十百千万]+)\s*(万元|千元|元|块钱|块|小时|分钟|天|周)/gu;
  let requestedMoney = 0, requestedHours = 0;
  for (const match of normalized.matchAll(amountPattern)) {
    const value = numeric(match[1]);
    if (["万元", "千元", "元", "块钱", "块"].includes(match[2])) requestedMoney += value * (match[2] === "万元" ? 10000 : match[2] === "千元" ? 1000 : 1);
    else requestedHours += value * (match[2] === "天" ? 24 : match[2] === "周" ? 168 : match[2] === "分钟" ? 1 / 60 : 1);
  }
  if (requestedMoney > remaining.budgetCny || requestedHours > remaining.timeHours || /无限|凭空|预算翻倍|额外资金|借钱|不睡|通宵/u.test(normalized)) {
    return { status: "constraint_rejected", executable: false, requestedMoney, requestedHours,
      message: `无法执行：当前最多可投入 ${remaining.timeHours} 小时、${remaining.budgetCny} 元；请在初始底线内改写行动。` };
  }
  if (requestedMoney || requestedHours || /花|买|支付|付费|投入|加班|熬夜/u.test(normalized)) {
    return { status: "needs_clarification", executable: false, requestedMoney, requestedHours,
      message: "投入未超上限，但该自由行动尚未映射到可执行步骤，请确认具体选项；资源未扣减。" };
  }
  if (/先.{0,6}(核对|询问|确认|检查)|缩减.{0,6}(功能|范围)|暂停扩展/u.test(normalized)) {
    return { status: "accepted_for_preview", executable: true, requestedMoney, requestedHours,
      message: "已识别为核对前提或缩减范围，将作为待预演行动；这不表示现实行动已成功，资源未扣减。" };
  }
  return { status: "needs_clarification", executable: false, message: `请明确要核对的前提或要删减的范围，并保留底线：${constraints.stopLoss}` };
}
