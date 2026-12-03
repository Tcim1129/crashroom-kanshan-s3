import { afterEach, describe, expect, it, vi } from "vitest";
import { createTimeline, applyChoice } from "../src/lib/timeline";
import { narrativeMatchesFacts, planDraftMatchesBounds, generateNarrative, refineSearchQuery, parseCustomAction, generateActionPlan } from "../src/lib/model";
import { makeActionPlan } from "../src/lib/simulation";
import { cases } from "../scripts/gate0/prototype";

afterEach(() => vi.unstubAllEnvs());
describe("真实模型的事实边界与稳定复用", () => {
  it("不允许叙事以牺牲已确认的休息底线解释代价", () => {
    const state = createTimeline({ ...cases[0].constraints, fallback: "保留周日休息，不借钱。", stopLoss: "保留周日休息，不借钱。" }, [], "model-rest-test");
    const value = { scene: "两条路都会挤占原本留给周日的休息。", tension: "推进和保留余量仍各有代价，结果没有保证。", evidenceIds: [] };
    expect(narrativeMatchesFacts(value, state)).toBe(false);
    expect(narrativeMatchesFacts({ ...value, scene: "不挤占周日休息，在原定窗口内比较两种行动。" }, state)).toBe(true);
  });
  it("允许复述已给的中文期限，不允许创造资源和外援", () => {
    const state = createTimeline(cases[0].constraints, [], "model-test");
    const value = { scene: "模拟中距离黑客松还有四天，六级考试还有九天，两者需要在有限窗口里取舍。", tension: "投入项目会减少复习余量，保留余量也可能错过完善项目的机会。", evidenceIds: [] };
    expect(narrativeMatchesFacts(value, state)).toBe(true);
    expect(narrativeMatchesFacts({ ...value, scene: "模拟中突然多了一万元预算，因此能完成全部任务。" }, state)).toBe(false);
    expect(narrativeMatchesFacts({ ...value, scene: "模拟中突然获得导师和团队支持，能够直接完成全部任务。" }, state)).toBe(false);
    expect(narrativeMatchesFacts({ ...value, scene: "我建议你优先选择项目，其他结果不会有问题。" }, state)).toBe(false);
    expect(narrativeMatchesFacts({ ...value, scene: "一两天内先完成两小时的最小验证，没有队友也能独自把边界看清楚。" }, state)).toBe(true);
  });

  it("相同冻结条件复用同一生成，不因请求或会话 ID 再次付出调用", async () => {
    vi.stubEnv("LLM_BASE_URL", "https://example.invalid/v1"); vi.stubEnv("LLM_API_KEY", "unit-test-placeholder"); vi.stubEnv("LLM_MODEL", "unit-test-placeholder");
    const scene = { scene: "你站在项目投入与复习准备的起点，两条路线都保留着不确定性。", tension: "更多推进会消耗缓冲，更多核对也可能错过项目窗口。", evidenceIds: [] };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ choices: [{ message: { content: JSON.stringify(scene) } }] }));
    const input = { ...cases[0].constraints, decision: "模型缓存测试专用：学习准备和竞赛投入怎样取舍" };
    const a = createTimeline(input, [], "model-cache-a"), b = createTimeline(input, [], "model-cache-b");
    expect(await generateNarrative(a, fetcher)).toEqual(await generateNarrative(b, fetcher));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("支持定制选项标签与刘看山旁白，并自动过滤不合规指令词", async () => {
    vi.stubEnv("LLM_BASE_URL", "https://example.invalid/v1"); vi.stubEnv("LLM_API_KEY", "unit-test-placeholder"); vi.stubEnv("LLM_MODEL", "unit-test-placeholder");
    const scene = {
      scene: "你坐在桌前看着黑客松倒计时和六级真题，手头资源和底线都摆在桌面上。",
      tension: "集中推进会缩小复习缓冲，收窄核对则可能来不及打磨外围功能。",
      evidenceIds: [],
      choiceLabels: { focus: "先跑通核心三幕，外围功能全砍", verify: "建议你优先选择先做核对", pause: "本季暂缓参赛，守住六级节奏" },
      kanshanLine: "两条路都会留痕，先挑一步试走看看。",
    };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ choices: [{ message: { content: JSON.stringify(scene) } }] }));
    const state = createTimeline({ ...cases[0].constraints, decision: "定制选项测试专用：黑客松和六级如何兼顾" }, [], "model-custom-choices");
    const result = await generateNarrative(state, fetcher);
    expect(result.kind).toBe("model");
    expect(result.choiceLabels?.focus).toBe("先跑通核心三幕，外围功能全砍");
    expect(result.choiceLabels?.verify).toBeUndefined();
    expect(result.choiceLabels?.pause).toBe("本季暂缓参赛，守住六级节奏");
    expect(result.kanshanLine).toBe("两条路都会留痕，先挑一步试走看看。");
  });

  it("支持 Act 1 同步提炼知乎要点、自由行动语义解析、检索词提纯与 AI 定制行动预案", async () => {
    vi.stubEnv("LLM_BASE_URL", "https://example.invalid/v1"); vi.stubEnv("LLM_API_KEY", "unit-test-placeholder"); vi.stubEnv("LLM_MODEL", "unit-test-placeholder");
    const evidence = [{
      id: "zhihu:101", title: "黑客松复盘 - 知乎", author: "答主甲",
      url: "https://zhuanlan.zhihu.com/p/101", excerpt: "我用两天先跑通核心流程，其余页面全部砍掉。",
      excerptKind: "provider_search_excerpt" as const, selfReportCandidate: true, disclaimer: "公开个人经历参考，不代表必然发生；接口摘要不等于原帖全文，自述真实性未经独立核实。" as const,
    }];
    const state = createTimeline({ ...cases[0].constraints, decision: "AI要点测试：大三项目和期末如何平衡" }, evidence, "model-highlights-test");

    // 1. Act 1 sourceHighlights (valid ID kept, fabricated ID stripped)
    const sceneFetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      choices: [{ message: { content: JSON.stringify({
        scene: "桌上是期末大纲和项目原型，时间与预算都有明确上限。",
        tension: "推进原型会压缩复习窗口，先核对范围又可能减少功能完整度。",
        evidenceIds: ["zhihu:101"],
        sourceHighlights: [
          { id: "zhihu:101", takeaway: "先用最小路径跑通核心流程，外围页面按余量裁剪。" },
          { id: "zhihu:fake", takeaway: "不应保留的伪造 ID 摘要。" },
        ],
      }) } }],
    }));
    const narrative = await generateNarrative(state, sceneFetcher);
    expect(narrative.sourceHighlights).toEqual([{ id: "zhihu:101", takeaway: "先用最小路径跑通核心流程，外围页面按余量裁剪。" }]);

    // 2. refineSearchQuery
    const queryFetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      choices: [{ message: { content: JSON.stringify({ query: "大三 独立项目 期末考试 时间分配 复盘" }) } }],
    }));
    expect(await refineSearchQuery({ ...cases[0].constraints, decision: "老板画大饼延期转正，要不要直接辞了准备秋招？" }, queryFetcher)).toBe("大三 独立项目 期末考试 时间分配 复盘");

    // 3. parseCustomAction
    const parseFetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      choices: [{ message: { content: JSON.stringify({ intent: "verify" }) } }],
    }));
    expect(await parseCustomAction("先约学长吃顿便饭摸一下岗位情况", state, parseFetcher)).toEqual({ intent: "verify" });

    // 4. generateActionPlan
    let finished = applyChoice(state, "A", { choiceId: "focus" });
    finished = applyChoice(finished, "A", { choiceId: "verify" });
    finished = applyChoice(finished, "A", { choiceId: "pause" });
    const planFetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      choices: [{ message: { content: JSON.stringify({
        prerequisites: ["确认期末各科考试时间与权重", "核对项目原型最小可演示边界"],
        minimumActionText: "用 20 分钟列出期末重点章节与项目最小验证步骤，按底线确认先后顺序。",
        closing: "两条路线已经摆开，无论推进还是暂缓，决定权都在你自己手里。",
      }) } }],
    }));
    const draft = await generateActionPlan(finished, planFetcher);
    expect(draft?.prerequisites).toHaveLength(2);
    expect(draft?.minimumActionText).toContain("20 分钟");
  });

  it("R3 回归：模型预案正文超出时间/0元预算/未声明外援或在 fallbackPlan 中追加预算时被拒绝并安全回退", async () => {
    vi.stubEnv("LLM_BASE_URL", "https://example.invalid/v1");
    vi.stubEnv("LLM_API_KEY", "unit-test-placeholder");
    vi.stubEnv("LLM_MODEL", "unit-test-placeholder");

    const tightConstraints = {
      ...cases[0].constraints,
      decision: "R3边界测试：黑客松最小验证还是直接保六级",
      timeHours: 0.25, // 15 minutes max!
      budgetCny: 0,
      fallback: "不花钱，不通宵。",
      stopLoss: "不花钱，不通宵。",
    };
    let tight = createTimeline(tightConstraints, [], "r3-tight");
    for (let i = 0; i < 3; i++) tight = applyChoice(tight, "A", { choiceId: "pause" });

    // Counterexample 1: asks to spend ¥100, use 3 hours, contact undeclared mentor, and increase budget in fallbackPlan
    const badFetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      choices: [{
        message: {
          content: JSON.stringify({
            prerequisites: ["确认比赛提交规则"],
            minimumActionText: "花100元报名课程，用3小时准备全部材料并联系一位导师。",
            expectedRecord: "记录是否完成报名",
            fallbackPlan: "资料不完整就追加预算补购题库。",
            closing: "两条路线供你参考。",
          }),
        },
      }],
    }));
    const rejectedDraft = await generateActionPlan(tight, badFetcher);
    expect(rejectedDraft).toBeNull();

    // Defense in depth: even passing a bad draft directly into makeActionPlan falls back to honest 15-min 0-budget rule plan!
    const fallbackPlan = makeActionPlan(tight, tightConstraints.stopLoss, new Date(), {
      prerequisites: ["确认比赛规则"],
      minimumActionText: "花100元报名课程，用3小时准备材料。",
      fallbackPlan: "不行就追加预算。",
      closing: "决定属于你，加油试试看吧。",
    });
    expect(fallbackPlan.generation).toBe("rule_based");
    expect(fallbackPlan.minimumAction.timeMinutes).toBe(15);
    expect(fallbackPlan.minimumAction.budgetCny).toBe(0);
    expect(fallbackPlan.minimumAction.text).toContain("15 分钟");
    expect(fallbackPlan.closing).toContain("15 分钟");
    expect(fallbackPlan.closing).not.toContain("20 分钟");

    // F1: fallbackPlan requesting 3 extra hours OR cumulative sub-steps exceeding 15 min MUST be rejected; valid "不额外花钱" passes!
    expect(planDraftMatchesBounds({
      prerequisites: ["确认比赛提交规则"],
      minimumActionText: "用10分钟核对一条书面规则并记录可观察的结果。",
      expectedRecord: "记录核对结果：可行、不可行或仍不清楚。",
      fallbackPlan: "如果仍不清楚，就继续用3小时完成剩余验证。",
      closing: "决定属于你，先做这 10 分钟核对。",
    }, tight, 15)).toBe(false);

    expect(planDraftMatchesBounds({
      prerequisites: ["确认比赛提交规则"],
      minimumActionText: "先用10分钟看规则，再用10分钟写核对清单。",
      expectedRecord: "记录卡点。",
      fallbackPlan: "无法确认则停止追加投入，记录仍未知。",
      closing: "决定属于你，先做最小核对。",
    }, tight, 15)).toBe(false);

    expect(planDraftMatchesBounds({
      prerequisites: ["确认比赛提交规则"],
      minimumActionText: "用10分钟核对一条书面规则并记录可观察的结果。",
      expectedRecord: "记录结果并标为可行/不可行/仍未知。",
      fallbackPlan: "若仍不清楚，再花10分钟继续查证。",
      closing: "决定属于你，先做最小核对。",
    }, tight, 15)).toBe(false);

    // Valid negative phrasing ("不额外花钱") & valid stop-on-block fallback MUST pass!
    const validDraft = {
      prerequisites: ["确认比赛提交规则"],
      minimumActionText: "用10分钟核对一条书面规则并记录可观察的结果，不额外花钱。",
      expectedRecord: "写下查到的规则条款，标为可行、不可行或仍不清楚。",
      fallbackPlan: "无法确认则停止追加投入，记录仍未知。",
      closing: "先用这 10 分钟补齐一条现实证据，决定属于你。",
    };
    expect(planDraftMatchesBounds(validDraft, tight, 15)).toBe(true);
    const validPlan = makeActionPlan(tight, tightConstraints.stopLoss, new Date(), validDraft);
    expect(validPlan.generation).toBe("model");
  });
});
