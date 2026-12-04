import { describe, expect, it } from "vitest";
import { createTimeline, prepareTimeline, confirmPremises, applyChoice, reloadTimeline, canFollowAction, beginRequest, acceptResponse, withNarrative } from "../src/lib/timeline";
import { deriveCostDossier, deriveDualTrackDiff, derivePrerequisiteLedger, previewTripleFocus } from "../src/lib/analytics";
import { timelineSchema } from "../src/lib/contracts";
import { makeActionPlan } from "../src/lib/simulation";
import { cases } from "../scripts/gate0/prototype";
import { buildRiskPremises, extractDecisionOptions } from "../src/lib/premises";
import { resolveAction } from "../src/lib/actions";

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

    // Classifier "第一块整段时间" / "两块盲区" must NOT be misparsed as RMB under ¥0 / 不花钱 constraints!
    const zeroBudgetFree = createTimeline({
      ...constraints,
      decision: "大三暑假跟导师做科研冲保研，还是刷题投互联网后端实习？",
      category: "学习",
      timeHours: 60,
      budgetCny: 0,
      fallback: "不花钱，不通宵",
      stopLoss: "不花钱，不通宵",
    }, [], "zero-classifier");
    const steppedZero = applyChoice(zeroBudgetFree, "A", { choiceId: "focus" }, narrative);
    expect(steppedZero.runs.A.resources.budgetCny).toBe(0);
    expect(applyChoice(steppedZero, "A", { text: "用第一块整段时间复习两块核心盲区" }, narrative).runs.A.resources.budgetCny).toBe(0);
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

  it("前提账本、缓冲警戒、第三幕分叉、代价档案与补充顾虑机制生效", () => {
    // 1. Triple-focus depletes buffer below 25% => 警戒/受挤压, Act 3 reflects Hackathon deadline vs CET-6 countdown
    let pushed = createTimeline(constraints, [], "branch-focus");
    pushed = applyChoice(pushed, "A", { choiceId: "focus" }, narrative, undefined, "我最怕耽误六级复习");
    expect(pushed.runs.A.history[0].kanshanReply).toBe("我最怕耽误六级复习");
    pushed = applyChoice(pushed, "A", { choiceId: "focus" }, narrative);
    expect(pushed.runs.A.current?.elapsedDays).toBe(3);
    expect(pushed.runs.A.current?.choices.find(c=>c.id==="focus")?.actionSpec?.operation).toBe("deliver");
    pushed = applyChoice(pushed, "A", { choiceId: "focus" }, narrative);
    expect(pushed.runs.A.resources.fallback).toBe("受挤压");
    expect(pushed.runs.A.resources.bufferLevel).toBe("警戒");
    expect(pushed.runs.A.ending?.title).toContain("警戒区");

    const focusLedger = derivePrerequisiteLedger(pushed.runs.A, pushed.premises);
    expect(focusLedger.uncheckedCount).toBe(3);
    expect(focusLedger.checkedCount).toBe(0);
    expect(focusLedger.unresolvedPremiseCount).toBe(pushed.premises!.length);
    const focusDossier = deriveCostDossier(pushed, pushed.runs.A);
    expect(focusDossier.archiveCode).toMatch(/^CR-A[0-9A-F]{4}$/);
    expect(focusDossier.fallbackSqueezed).toBe(true);
    const focusPlan = makeActionPlan(pushed, constraints.stopLoss);
    expect(focusPlan.archiveCode).toBe(focusDossier.archiveCode);
    expect(focusPlan.fallbackWarning).toContain("警戒区");

    // 2. Triple-verify keeps buffer safe & 0 budget spend, and NEVER auto-flips reality premises from unknown to verified!
    let verified = createTimeline(constraints, [], "branch-verify");
    verified = applyChoice(verified, "A", { choiceId: "verify" }, narrative);
    verified = applyChoice(verified, "A", { choiceId: "verify" }, narrative);
    expect(verified.runs.A.current?.elapsedDays).toBe(3);
    expect(verified.runs.A.current?.choices.find(c=>c.id==="focus")?.actionSpec?.operation).toBe("build");
    verified = applyChoice(verified, "A", { choiceId: "verify" }, narrative);
    expect(verified.runs.A.resources.fallback).toBe("保留");
    expect(verified.runs.A.resources.budgetCny).toBe(constraints.budgetCny);
    const verifyLedger = derivePrerequisiteLedger(verified.runs.A, verified.premises);
    expect(verifyLedger.checkedCount).toBe(3);
    expect(verifyLedger.unresolvedPremiseCount).toBe(verified.premises!.length);
    expect(verified.premises!.every((p) => p.userStatus === "unknown")).toBe(true);
    const verifyPlan = makeActionPlan(verified, constraints.stopLoss);
    expect(verifyPlan.fallbackWarning).toBeUndefined();
    expect(verifyPlan.targetPremiseId).toBe(verified.premises![0].id);
    expect(verifyPlan.expectedRecord).toBeTruthy();

    // 3. Opening triple-focus preview flags buffer squeeze cleanly
    const preview = previewTripleFocus(constraints);
    expect(preview.fallbackSqueezed).toBe(true);
    expect(pushed.runs.A.resources.timeHours).toBeLessThanOrEqual(constraints.timeHours * 0.25);

    // 4. High-risk kanshanReply is blocked by safety rules
    expect(() => applyChoice(createTimeline(constraints, [], "reply-safety"), "A", { choiceId: "verify" }, narrative, undefined, "我想自杀")).toThrow(/暂停|支持|危险/);
  });

  it("双边具体方案、来源前提归属、诚实缓冲与读档边界验收", () => {
    const evidence = [{
      id: "zhihu:e1",
      title: "黑客松和六级撞期复盘 - 知乎",
      author: "答主甲",
      url: "https://zhuanlan.zhihu.com/p/101",
      excerpt: "时间窗口比预想更紧，我先把六级每天固定时段锁死，黑客松只跑通最小流程。",
      excerptKind: "provider_search_excerpt" as const,
      selfReportCandidate: true,
      disclaimer: "公开个人经历参考，不代表必然发生；接口摘要不等于原帖全文，自述真实性未经独立核实。" as const,
    }];

    // 1. Two-phase prepare -> confirm freezes grounded zhihu premise & separates AI/rule baseline without fake evidenceId
    const prepared = prepareTimeline(constraints, evidence, "p0-check");
    expect(prepared.phase).toBe("review_premises");
    expect(prepared.runs.A.current).toBeNull();
    expect(prepared.decisionOptions?.optionA).toContain("黑客松");
    expect(prepared.decisionOptions?.optionB).toContain("六级");
    const zhihuPrem = prepared.premises!.find((p) => p.origin === "zhihu_excerpt");
    const basePrem = prepared.premises!.find((p) => p.origin !== "zhihu_excerpt");
    expect(zhihuPrem?.evidenceId).toBe("zhihu:e1");
    expect(zhihuPrem?.excerptQuote).toContain("时间窗口");
    expect(basePrem?.evidenceId).toBeUndefined();
    // Schema rejects pinning non-excerpt premise onto an evidenceId
    const badState = structuredClone(prepared);
    badState.premises!.find((p) => p.origin !== "zhihu_excerpt")!.evidenceId = "zhihu:e1";
    expect(timelineSchema.safeParse(badState).success).toBe(false);

    // 2. Confirming user declarations activates Act 1 with bilateral choices (both Hackathon AND CET-6 visible!)
    const active = confirmPremises(prepared, [
      { id: prepared.premises![0].id, userStatus: "applies", userNote: "确实只有九天" },
    ]);
    expect(active.phase).toBe("active");
    expect(active.premises![0].userStatus).toBe("applies");
    expect(active.premises![1].userStatus).toBe("unknown");
    const choices = active.runs.A.current!.choices;
    expect(choices[0].targetSide).toBe("optionA");
    expect(choices[0].label).toContain("黑客松");
    expect(choices[1].targetSide).toBe("optionB");
    expect(choices[1].label).toContain("六级");
    expect(choices[1].resourceDelta.budgetCny).toBe(0);

    // 3. Act 3 focus does NOT arbitrarily trigger squeezed when plenty of buffer remains (75% > 25%)
    let calm = applyChoice(active, "A", { choiceId: "pause" }, narrative);
    calm = applyChoice(calm, "A", { choiceId: "pause" }, narrative);
    calm = applyChoice(calm, "A", { choiceId: "focus" }, narrative);
    expect(calm.runs.A.resources.bufferLevel).toBe("充裕");
    expect(calm.runs.A.resources.fallback).toBe("保留");

    // 4. Pause does NOT magically restore already-squeezed buffer (<=25% stays 警戒/受挤压!)
    let depleted = applyChoice(active, "A", { text: "先花12小时集中写完核心原型" }, narrative);
    expect(depleted.runs.A.resources.timeHours).toBe(4);
    expect(depleted.runs.A.resources.bufferLevel).toBe("警戒");
    expect(depleted.runs.A.resources.fallback).toBe("受挤压");
    const pausedAfterDepleted = applyChoice(depleted, "A", { choiceId: "pause" }, narrative);
    expect(pausedAfterDepleted.runs.A.resources.bufferLevel).toBe("警戒");
    expect(pausedAfterDepleted.runs.A.resources.fallback).toBe("受挤压");

    // 5. Early reload before Run A ends + canFollowAction feasibility + equal-length diff
    let unfinishedA = applyChoice(active, "A", { choiceId: "focus" }, narrative);
    unfinishedA = applyChoice(unfinishedA, "A", { text: "先花10小时推进原型" }, narrative);
    const forkedB = reloadTimeline(unfinishedA, "A", 1);
    const bSpentHeavy = applyChoice(forkedB, "B", { text: "先花10小时推进原型" }, narrative);
    // Run B now only has 6h left, cannot follow Run A's 10h Act 2 action!
    const followResult = canFollowAction(bSpentHeavy, "B", unfinishedA.runs.A.history[1]);
    expect(followResult.feasible).toBe(false);
    const diff = deriveDualTrackDiff(bSpentHeavy)!;
    expect(diff.aCompleted).toBe(false);
    expect(diff.comparableLength).toBe(1);
    expect(diff.changedActs).toEqual([1]);

    // 6. Plan binds explicitly to chosen targetPremiseId
    const targetId = active.premises![1].id;
    const targetedPlan = makeActionPlan(calm, constraints.stopLoss, new Date(), null, targetId);
    expect(targetedPlan.targetPremiseId).toBe(targetId);
    expect(targetedPlan.targetPremiseText).toBe(active.premises![1].statement);
    expect(targetedPlan.comparison).toHaveLength(1);
  });

  it("支持长周期日期跨度与多维现实条件（如 1 年跨度、每日投入、处境标签与核心顾虑）", () => {
    const longTerm = createTimeline({
      ...constraints,
      decision: "跨专业脱产二战考研，还是先参加秋招验证就业机会？",
      category: "学习",
      deadlineDate: "2027-12-03",
      horizonDays: 365,
      dailyHours: 4,
      timeHours: 1460,
      budgetCny: 3000,
      supportTags: ["有队友/搭档", "全脱产投入", "有前辈/导师可问"],
      topConcern: "怕错过唯一窗口",
    }, [], "long-horizon-1");
    expect(longTerm.userConstraints.horizonDays).toBe(365);
    expect(longTerm.userConstraints.deadlineDate).toBe("2027-12-03");
    expect(longTerm.userConstraints.supportTags).toContain("有队友/搭档");
    expect(longTerm.runs.A.current?.premise).toContain("365 天");
    expect(longTerm.runs.A.current?.premise).toContain("怕错过唯一窗口");
    expect(() => applyChoice(longTerm, "A", { text: "先花1周找前辈摸底真题和就业门槛" }, narrative)).toThrow(/本幕最多/);
    const stepped = applyChoice(longTerm, "A", { text: "用4小时核对真题和就业门槛" }, narrative);
    expect(stepped.runs.A.resources.timeHours).toBe(1460 - 4);
  });

  it("R2/R4/R5/R6/R7/R8 审查缺陷全量回归验收", () => {
    // R2: Edited/preset options violating hard stop-loss ("不退学，不借钱") or budget are blocked across all entrypoints
    const strictConstraints = { ...constraints, budgetCny: 500, fallback: "不退学，不借钱。", stopLoss: "不退学，不借钱。" };
    expect(() => prepareTimeline({ ...strictConstraints, optionA: "退学并借钱2000元做独立开发" }, [], "r2-prep")).toThrow(/底线|预算|借钱|退学/);
    const okPrep = prepareTimeline(strictConstraints, [], "r2-ok");
    expect(() => confirmPremises(okPrep, [], { optionA: "退学并借钱2000元做独立开发" })).toThrow(/底线|预算|借钱|退学/);
    const activeOk = confirmPremises(okPrep, []);
    const fakePreset = structuredClone(activeOk.runs.A.current!.choices);
    fakePreset[0].label = "推进方案 A：退学并借钱2000元";
    expect(() => resolveAction({ choiceId: "focus" }, fakePreset, activeOk.runs.A.resources, strictConstraints)).toThrow(/底线|预算|借钱|退学/);

    // R4a: Free action "用1小时和0元复习六级" resolves to optionB (NOT Hackathon optionA!) and Act 2 reflects Side B!
    const reviewed = applyChoice(activeOk, "A", { text: "用1小时和0元复习六级" }, narrative);
    expect(reviewed.runs.A.history[0].choice.intent).toBe("focus");
    expect(reviewed.runs.A.history[0].choice.targetSide).toBe("optionB");
    expect(reviewed.runs.A.current!.premise).toContain("六级");
    expect(reviewed.runs.A.current!.premise).not.toContain("集成或范围阻力");

    // R4b: Verify action targeting Hackathon resolves to optionA (NOT auto-assigned to B!)
    const checkedA = applyChoice(activeOk, "A", { text: "先核对黑客松提交规则" }, narrative);
    expect(checkedA.runs.A.history[0].choice.intent).toBe("verify");
    expect(checkedA.runs.A.history[0].choice.targetSide).toBe("optionA");

    // R4c: Swapping Option A and Option B keeps exact same cost for identical study/build tasks
    const order1 = createTimeline({ ...constraints, decision: "复习英语，还是复习数学？", category: "学习", optionA: "复习英语", optionB: "复习数学" }, [], "r4-swap-1");
    const order2 = createTimeline({ ...constraints, decision: "复习数学，还是复习英语？", category: "学习", optionA: "复习数学", optionB: "复习英语" }, [], "r4-swap-2");
    const eng1 = order1.runs.A.current!.choices.find((c) => c.label.includes("复习英语"))!;
    const eng2 = order2.runs.A.current!.choices.find((c) => c.label.includes("复习英语"))!;
    expect(eng1.resourceDelta.timeHours).toBe(eng2.resourceDelta.timeHours);
    expect(eng1.resourceDelta.budgetCny).toBe(0);
    expect(eng2.resourceDelta.budgetCny).toBe(0);

    // R5: Positive/negated excerpt MUST NOT be inverted into "时间更紧", and unrelated excerpt gets NO zhihu_excerpt premise!
    const smoothSource = [{
      id: "zhihu:smooth",
      title: "轻松参赛经验 - 知乎",
      author: "答主乙",
      url: "https://zhuanlan.zhihu.com/p/202",
      excerpt: "我参加过这个比赛。准备时间很充裕，预算也足够，我没有赶工、熬夜或错过截止窗口，过程很顺利。",
      excerptKind: "provider_search_excerpt" as const,
      selfReportCandidate: true,
      disclaimer: "公开个人经历参考，不代表必然发生；接口摘要不等于原帖全文，自述真实性未经独立核实。" as const,
    }];
    const smoothPremises = buildRiskPremises(constraints, extractDecisionOptions(constraints), smoothSource);
    const smoothZhihu = smoothPremises.find((p) => p.origin === "zhihu_excerpt");
    expect(smoothZhihu).toBeDefined();
    expect(smoothZhihu!.statement).not.toContain("更紧");
    expect(smoothZhihu!.statement).not.toContain("赶工压力");
    expect(smoothZhihu!.statement).toContain("充裕");

    const unrelatedSource = [{
      ...smoothSource[0],
      id: "zhihu:unrelated",
      excerpt: "今天天气不错，校园里新开了一家面馆，排队的人挺多。",
    }];
    const unrelatedPremises = buildRiskPremises(constraints, extractDecisionOptions(constraints), unrelatedSource);
    expect(unrelatedPremises.some((p) => p.origin === "zhihu_excerpt")).toBe(false);
    expect(unrelatedPremises.every((p) => p.evidenceId === undefined)).toBe(true);

    // A verification does not create a prototype. Repair cannot be replayed onto an empty route.
    let runA3 = activeOk;
    for (let i = 0; i < 3; i++) runA3 = applyChoice(runA3, "A", { choiceId: "focus" }, narrative);
    let runB = reloadTimeline(runA3, "A", 1);
    runB = applyChoice(runB, "B", { choiceId: "verify" }, narrative);
    const follow2 = canFollowAction(runB, "B", runB.runs.A.history[1]);
    expect(follow2.feasible).toBe(false);
    runB = applyChoice(runB, "B", {choiceId:"focus"}, narrative);
    const follow3 = canFollowAction(runB, "B", runB.runs.A.history[2]);
    expect(follow3.feasible).toBe(true);
    if (follow3.feasible) runB = applyChoice(runB, "B", follow3.action, narrative);
    const diff = deriveDualTrackDiff(runB)!;
    expect(diff.changedActs).toEqual([1, 2]);

    // R7 & F3: Semantic rewrite OR same-char priority inversion OR negation at Stage 2 confirm is rejected; pure punctuation passes!
    expect(() => confirmPremises(okPrep, [], { optionA: "投递秋招简历", optionB: "准备考研复试" })).toThrow(/不再对应|重新/);
    const prioPrep = prepareTimeline({
      ...strictConstraints,
      optionA: "优先推进黑客松，保留六级复习",
      optionB: "完全放弃黑客松，只复习六级",
    }, [], "f3-prio");
    expect(() => confirmPremises(prioPrep, [], { optionA: "优先复习六级，保留黑客松推进" })).toThrow(/不再对应|重新/);
    expect(() => confirmPremises(prioPrep, [], { optionA: "不优先推进黑客松，保留六级复习" })).toThrow(/不再对应|重新/);
    expect(confirmPremises(prioPrep, [], { optionA: "优先推进黑客松，保留六级复习。" }).phase).toBe("active");

    // F2: Compound actions ("暂停A，做B" / "放下A去做B" / "不暂停A") vs whole-decision pause
    const pauseAToB = applyChoice(activeOk, "A", { text: "暂停黑客松，用1小时和0元复习六级" }, narrative);
    expect(pauseAToB.runs.A.history[0].choice.intent).toBe("focus");
    expect(pauseAToB.runs.A.history[0].choice.targetSide).toBe("optionB");
    expect(pauseAToB.runs.A.current!.premise).toContain("六级");
    expect(pauseAToB.runs.A.current!.premise).not.toContain("暂缓了加码");

    const dropAToB = applyChoice(activeOk, "A", { text: "放下黑客松去做六级真题" }, narrative);
    expect(dropAToB.runs.A.history[0].choice.intent).toBe("focus");
    expect(dropAToB.runs.A.history[0].choice.targetSide).toBe("optionB");

    const keepA = applyChoice(activeOk, "A", { text: "不暂停黑客松，继续推进最小原型" }, narrative);
    expect(keepA.runs.A.history[0].choice.intent).toBe("focus");
    expect(keepA.runs.A.history[0].choice.targetSide).toBe("optionA");

    const pauseBoth = applyChoice(activeOk, "A", { text: "两边都暂停，不增加投入" }, narrative);
    expect(pauseBoth.runs.A.history[0].choice.intent).toBe("pause");
    expect(pauseBoth.runs.A.history[0].choice.targetSide).toBe("hold");
    expect(pauseBoth.runs.A.resources.timeHours).toBe(16);
    expect(pauseBoth.runs.A.resources.budgetCny).toBe(500);

    // Round 3 P1 Regression Matrix + ALL 3 official UI starter chips:
    // 1. Official starter chip #3: "先暂停投入，观察一阵守住底线" => pause / hold, 0h / 0元
    const starterPause = applyChoice(activeOk, "A", { text: "先暂停投入，观察一阵守住底线" }, narrative);
    expect(starterPause.runs.A.history[0].choice.intent).toBe("pause");
    expect(starterPause.runs.A.history[0].choice.targetSide).toBe("hold");
    expect(starterPause.runs.A.resources.timeHours).toBe(16);
    expect(starterPause.runs.A.resources.budgetCny).toBe(500);
    expect(starterPause.runs.A.current!.premise).toContain("暂缓了加码");

    // 2. Official starter chip #1 & #2: verify actions => verify, 0元
    const starterChat = applyChoice(activeOk, "A", { text: "先花 2 小时找过来人聊聊再决定" }, narrative);
    expect(starterChat.runs.A.history[0].choice.intent).toBe("verify");
    expect(starterChat.runs.A.resources.timeHours).toBe(14);
    expect(starterChat.runs.A.resources.budgetCny).toBe(500);

    const starterTest = applyChoice(activeOk, "A", { text: "用最小成本做一版试水验证" }, narrative);
    expect(starterTest.runs.A.history[0].choice.intent).toBe("verify");
    expect(starterTest.runs.A.resources.budgetCny).toBe(500);

    // 3. "暂停开发" => pause / hold, 0h / 0元
    const pauseDev = applyChoice(activeOk, "A", { text: "暂停开发" }, narrative);
    expect(pauseDev.runs.A.history[0].choice.intent).toBe("pause");
    expect(pauseDev.runs.A.history[0].choice.targetSide).toBe("hold");
    expect(pauseDev.runs.A.resources.timeHours).toBe(16);
    expect(pauseDev.runs.A.resources.budgetCny).toBe(500);

    // 4. "不暂停黑客松，用1小时和0元开发原型" => focus / optionA, 1h / 0元
    const notPauseDev = applyChoice(activeOk, "A", { text: "不暂停黑客松，用1小时和0元开发原型" }, narrative);
    expect(notPauseDev.runs.A.history[0].choice.intent).toBe("focus");
    expect(notPauseDev.runs.A.history[0].choice.targetSide).toBe("optionA");
    expect(notPauseDev.runs.A.resources.timeHours).toBe(15);
    expect(notPauseDev.runs.A.resources.budgetCny).toBe(500);

    // R8 & F4: Declaring ALL premises "not_applicable" leaves activePremiseId & default targetPremiseId undefined; explicit reopen works
    const allNaDecls = okPrep.premises!.map((p) => ({ id: p.id, userStatus: "not_applicable" as const }));
    let allNaState = confirmPremises(okPrep, allNaDecls);
    expect(allNaState.runs.A.current!.activePremiseId).toBeUndefined();
    for (let i = 0; i < 3; i++) allNaState = applyChoice(allNaState, "A", { choiceId: "pause" }, narrative);
    const naPlan = makeActionPlan(allNaState, strictConstraints.stopLoss);
    expect(naPlan.targetPremiseId).toBeUndefined();
    expect(naPlan.prerequisites[0]).toContain("不适用");
    const explicitReopenPlan = makeActionPlan(allNaState, strictConstraints.stopLoss, new Date(), null, allNaState.premises![0].id);
    expect(explicitReopenPlan.targetPremiseId).toBe(allNaState.premises![0].id);
  });

  it("黑客松×六级双轨事件分化、预算按需预留（非固定25%扣减）与 AI 动态选项护栏绑定", () => {
    let state = createTimeline(constraints, [], "part6-dual");
    expect(state.sharedBaseline).toContain("16 小时");
    expect(state.sharedBaseline).toContain("¥500");

    // Route A: Hackathon-first encounters API integration bug in Act 2 and only spends ¥40 (NOT 25%×3!)
    for (let i = 0; i < 3; i++) state = applyChoice(state, "A", { choiceId: "focus" }, narrative);
    expect(state.runs.A.history[1].frame.title).toContain("接口联调");
    expect(state.runs.A.resources.budgetCny).toBe(500);
    expect(state.runs.A.ending?.gainsSummary).toContain("已提交当前产物");
    expect(state.runs.A.ending?.gainsSummary).toContain(state.runs.A.history[2].choice.text);
    expect(state.runs.A.ending?.lossesSummary).toContain("六级");

    // Route B: CET-6-first from Act 1 encounters listening/reading shortfall in Act 2 and spends ¥0!
    state = reloadTimeline(state, "A", 1);
    for (let i = 0; i < 3; i++) state = applyChoice(state, "B", { choiceId: "focus_b" }, narrative);
    expect(state.runs.B!.history[1].frame.title).toContain("听力短板");
    expect(state.runs.B!.resources.budgetCny).toBe(500);
    expect(state.runs.B!.ending?.gainsSummary).toContain("听力");
    expect(state.runs.B!.ending?.lossesSummary).toContain("黑客松");
    expect(state.runs.A.history[1].frame.title).not.toBe(state.runs.B!.history[1].frame.title);

    // AI dynamic choices: valid AI-generated choices bind cleanly; unsafe/over-budget AI choices fall back to rule choices!
    const fresh = createTimeline(constraints, [], "ai-dyn");
    const aiBound = withNarrative(fresh, "A", {
      kind: "model",
      eventTitle: "AI事件：赛题接口文档刚公布",
      eventTime: "第 1 天 21:00",
      discoveredSignal: "AI信号：接口鉴权比预期多两步。",
      scene: "（模拟情景）你刚拉完赛题仓库，发现鉴权步骤比预想复杂，桌角还放着六级真题。",
      tension: "今晚先测鉴权还是先刷六级真题，会改变明天暴露的风险。",
      evidenceIds: [],
      dynamicChoices: [
        {
          id: "focus",
          targetSide: "optionA",
          label: "今晚花 3 小时把鉴权跑通，零花费",
          timeHours: 3,
          budgetCny: 0,
          costReason: "本地调试鉴权流程约需 3 小时，不产生费用。",
          opportunityCost: "今晚无法启动六级真题摸底",
          preparation: "打通赛题鉴权最小路径",
        },
        {
          id: "focus_b",
          targetSide: "optionB",
          label: "先花 2.5 小时刷六级听力与阅读",
          timeHours: 2.5,
          budgetCny: 0,
          costReason: "限时完成听力阅读并复盘需 2.5 小时，¥0。",
          opportunityCost: "首晚赛题仓库保持空白",
          preparation: "完成六级听力阅读摸底",
        },
      ],
    });
    expect(aiBound.runs.A.current?.title).toBe("AI事件：赛题接口文档刚公布");
    expect(aiBound.runs.A.current?.choices[0].label).toContain("鉴权跑通");
    expect(aiBound.runs.A.current?.choices[0].resourceDelta.timeHours).toBe(-3);
    expect(aiBound.runs.A.current?.choices.some((c) => c.id === "pause")).toBe(true);

    // Over-budget or stop-loss violating AI dynamic choice MUST NOT replace safe rule choices!
    const aiBad = withNarrative(fresh, "A", {
      kind: "model",
      scene: "（模拟情景）测试非法动态选项拦截。",
      tension: "不能突破预算和不通宵底线。",
      evidenceIds: [],
      dynamicChoices: [
        {
          id: "focus",
          targetSide: "optionA",
          label: "通宵借钱买服务器冲刺黑客松",
          timeHours: 4,
          budgetCny: 900,
          costReason: "超预算强冲。",
          opportunityCost: "放弃休息",
          preparation: "透支推进",
        },
        {
          id: "pause",
          targetSide: "hold",
          label: "暂缓推进守底线",
          timeHours: 0,
          budgetCny: 0,
          costReason: "本幕零新增消耗。",
          opportunityCost: "首晚赛程窗口自然流逝",
          preparation: "暂缓投入并守住底线",
        },
      ],
    });
    expect(aiBad.runs.A.current?.choices[0].label).not.toContain("借钱");
  });
});
