import { describe, expect, it } from "vitest";
import { createTimeline, applyChoice, reloadTimeline, beginRequest, acceptResponse } from "../src/lib/timeline";
import { cases } from "../scripts/gate0/prototype";

const constraints = cases[0].constraints;
const narrative = { kind: "rule_based" as const, scene: "合成测试中的模拟情节，不是真实模型输出。", tension: "本地模拟的权衡，现实结果仍需验证。", evidenceIds: [] };

describe("正式三幕状态与读档", () => {
  it("三次行动到达终局，同条件同选择账本稳定，初始条件不变", () => {
    const initial = structuredClone(constraints);
    const a = createTimeline(constraints, [], "test-session");
    let first = a;
    let second = createTimeline(constraints, [], "another-session");
    for (let act = 1; act <= 3; act++) {
      first = applyChoice(first, "A", { choiceId: "focus" }, narrative);
      second = applyChoice(second, "A", { choiceId: "focus" }, narrative);
    }
    expect(first.runs.A.history).toHaveLength(3);
    expect(first.runs.A.current).toBeNull();
    expect(first.runs.A.ending).not.toBeNull();
    expect(first.runs.A.resources).toEqual(second.runs.A.resources);
    expect(constraints).toEqual(initial);
    expect(a.runs.A.history).toHaveLength(0);
  });

  it("从第二幕读档只复制已发生的第一幕，A 不被改写", () => {
    let state = createTimeline(constraints, [], "test-session");
    state = applyChoice(state, "A", { choiceId: "focus" }, narrative);
    state = applyChoice(state, "A", { choiceId: "focus" }, narrative);
    const before = structuredClone(state);
    const reloaded = reloadTimeline(state, "A", 2);
    expect(reloaded.runs.A).toEqual(before.runs.A);
    expect(reloaded.runs.B?.history).toEqual(before.runs.A.history.slice(0, 1));
    expect(reloaded.runs.B?.resources).toEqual(before.runs.A.history[0].after);
    expect(reloaded.runs.B?.current?.act).toBe(2);
    const alternate = applyChoice(reloaded, "B", { choiceId: "verify" }, narrative);
    expect(alternate.runs.A).toEqual(before.runs.A);
    expect(alternate.runs.B?.history[0]).toEqual(before.runs.A.history[0]);
    expect(state).toEqual(before);
  });

  it("改变路线体现不同资源代价，不使用第二次必赢标记", () => {
    let original = createTimeline(constraints, [], "test-session");
    for (let act = 0; act < 3; act++) original = applyChoice(original, "A", { choiceId: "focus" }, narrative);
    let alternate = reloadTimeline(original, "A", 1);
    for (let act = 0; act < 3; act++) alternate = applyChoice(alternate, "B", { choiceId: "verify" }, narrative);
    expect(alternate.runs.B?.resources).not.toEqual(alternate.runs.A.resources);
    expect(alternate.runs.A.ending?.tradeoff.length).toBeGreaterThan(5);
    expect(alternate.runs.B?.ending?.tradeoff.length).toBeGreaterThan(5);
    expect(alternate.runs.B?.ending).not.toHaveProperty("success");
  });

  it("时间预算不透支，不能通过自由输入增发资源", () => {
    const state = createTimeline(constraints, [], "test-session");
    const before = structuredClone(state);
    expect(() => applyChoice(state, "A", { text: "花一万元买设备并投入三十小时" }, narrative)).toThrow(/预算|时间|资源|执行/);
    expect(state).toEqual(before);
    for (const timeHours of [1, 2, 16]) for (const budgetCny of [0, 1, 500]) {
      let current = createTimeline({ ...constraints, timeHours, budgetCny }, [], "test-session");
      for (let act = 0; act < 3; act++) {
        const choice = current.runs.A.current!.choices[0];
        current = applyChoice(current, "A", { choiceId: choice.id }, narrative);
        expect(current.runs.A.resources.timeHours).toBeGreaterThanOrEqual(0);
        expect(current.runs.A.resources.timeHours).toBeLessThanOrEqual(timeHours);
        expect(current.runs.A.resources.budgetCny).toBeGreaterThanOrEqual(0);
        expect(current.runs.A.resources.budgetCny).toBeLessThanOrEqual(budgetCny);
      }
    }
  });

  it("明确且可行的自由行动进入模拟，含糊行动不会默认成功", () => {
    const state = createTimeline(constraints, [], "test-session");
    expect(applyChoice(state, "A", { text: "用2小时和100元验证项目需求" }, narrative).runs.A.history[0].choice.text).toContain("验证");
    expect(() => applyChoice(state, "A", { text: "随便搞定" }, narrative)).toThrow(/明确|说明|澄清/);
  });

  it("明确零元投入与不花钱的底线都优先于默认资源预留", () => {
    const state = createTimeline(constraints, [], "zero-money");
    expect(applyChoice(state, "A", { text: "用2小时和0元验证项目需求" }, narrative).runs.A.resources.budgetCny).toBe(500);
    const protectedState = createTimeline({ ...constraints, stopLoss: "不花钱，不放弃考试报名" }, [], "protected");
    expect(applyChoice(protectedState, "A", { choiceId: "focus" }, narrative).runs.A.resources.budgetCny).toBe(500);
    expect(() => applyChoice(protectedState, "A", { text: "用100元验证项目需求" }, narrative)).toThrow(/底线|支出/);
  });

  it("自由行动不能悄悄放弃已声明的学籍、课程或工作退路", () => {
    const state = createTimeline({ ...constraints, stopLoss: "不退学，不辞职，保留必修课" }, [], "protected-fallback");
    expect(() => applyChoice(state, "A", { text: "退学以后全职开发项目" }, narrative)).toThrow(/底线|退路/);
    expect(() => applyChoice(state, "A", { text: "先辞职再开发项目" }, narrative)).toThrow(/底线|退路/);
    expect(applyChoice(state, "A", { text: "不退学，先验证项目需求" }, narrative).runs.A.history).toHaveLength(1);
  });

  it("防止快速连续读档时迟到响应覆盖新分支", () => {
    let client: { envelope: unknown; pendingRequestId: string | null } = { envelope: null, pendingRequestId: null };
    client = beginRequest(client, "reload-old");
    client = beginRequest(client, "reload-new");
    const latest = { state: { revision: 3 }, signature: "latest" };
    const stale = { state: { revision: 2 }, signature: "stale" };
    const accepted = acceptResponse(client, { requestId: "reload-new", envelope: latest });
    expect(accepted.envelope).toEqual(latest);
    expect(acceptResponse(accepted, { requestId: "reload-old", envelope: stale })).toEqual(accepted);
  });
});
