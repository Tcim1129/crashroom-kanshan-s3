import { narrativeExample } from "../src/lib/model-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTimeline, applyChoice } from "../src/lib/timeline";
import { narrativeMatchesFacts, planDraftMatchesBounds, generateNarrative, refineSearchQuery, parseCustomAction, generateActionPlan } from "../src/lib/model";
import { makeActionPlan } from "../src/lib/simulation";
import { cases } from "../scripts/gate0/prototype";

afterEach(() => vi.unstubAllEnvs());
describe("真实模型的事实边界与稳定复用", () => {
  it("行动预案的总时长不是第三项动作，分步超时不能用总计掩盖",()=>{
    const s=createTimeline(cases[0].constraints,[],"plan-total-duration");
    const draft={prerequisites:["确认有一段可以严格计时的空闲时段。"],minimumActionText:"在48小时内限时15分钟作答，结束后用5分钟标注错因，总时长控制在20分钟内。",expectedRecord:"留下一份题型、用时与错因记录。",fallbackPlan:"无法完成则缩小题量，遇阻暂停并记录。",closing:"这份记录用来确认下一步，行动或暂停由你决定。"};
    expect(planDraftMatchesBounds(draft,s,20)).toBe(true);
    expect(planDraftMatchesBounds({...draft,minimumActionText:"先用15分钟作答，接着10分钟批改，合计20分钟。"},s,20)).toBe(false);
    expect(planDraftMatchesBounds({...draft,minimumActionText:"先用15分钟作答，再用5分钟批改，合计20分钟，然后再花10分钟复盘。"},s,20)).toBe(false);
  });
  it("火山故事调用为完整 JSON 留足输出空间，并关闭默认深度思考", async () => {
    vi.stubEnv("LLM_BASE_URL", "https://ark.cn-beijing.volces.com/api/plan/v3");
    vi.stubEnv("LLM_API_KEY", "unit-test-placeholder");
    vi.stubEnv("LLM_MODEL", "doubao-seed-2-1-turbo-260628");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ choices: [{ message: { content: JSON.stringify({
      ...narrativeExample(true),
      tension: "有限时段内的安排会改变准备的进度，外部结果仍未知。", evidenceIds: [],
    }) } }] }));
    const state = createTimeline({ ...cases[0].constraints, decision: "火山完整故事请求验证：4天黑客松还是9天后六级" }, [], "volc-json-budget");
    expect((await generateNarrative(state, fetcher)).kind).toBe("model");
    const request = JSON.parse(fetcher.mock.calls[0][1]!.body as string);
    expect(request.max_tokens).toBeGreaterThanOrEqual(2800);
    expect(request.thinking).toEqual({ type: "disabled" });
    expect(request.response_format).toEqual({ type: "json_object" });
  });
  it("不允许叙事以牺牲已确认的休息底线解释代价", () => {
    const state = createTimeline({ ...cases[0].constraints, fallback: "保留周日休息，不借钱。", stopLoss: "保留周日休息，不借钱。" }, [], "model-rest-test");
    const value = { scene: "（模拟情景）两条路都会挤占原本留给周日的休息。", tension: "推进和保留余量仍各有代价，结果没有保证。", evidenceIds: [] };
    expect(narrativeMatchesFacts(value, state)).toBe(false);
    expect(narrativeMatchesFacts({ ...value, scene: "（模拟情景）不挤占周日休息，在原定窗口内比较两种行动。" }, state)).toBe(true);
  });
  it("允许复述已给的中文期限，不允许创造资源和外援", () => {
    const state = createTimeline(cases[0].constraints, [], "model-test");
    const value = { scene: "（模拟情景）模拟中距离黑客松还有四天，六级考试还有九天，两者需要在有限窗口里取舍。", tension: "投入项目会减少复习余量，保留余量也可能错过完善项目的机会。", evidenceIds: [] };
    expect(narrativeMatchesFacts(value, state)).toBe(true);
    expect(narrativeMatchesFacts({ ...value, scene: "（模拟情景）模拟中突然多了一万元预算，因此能完成全部任务。" }, state)).toBe(false);
    expect(narrativeMatchesFacts({ ...value, scene: "（模拟情景）模拟中突然获得导师和团队支持，能够直接完成全部任务。" }, state)).toBe(false);
    expect(narrativeMatchesFacts({ ...value, scene: "（模拟情景）我建议你优先选择项目，其他结果不会有问题。" }, state)).toBe(false);
    expect(narrativeMatchesFacts({ ...value, scene: "（模拟情景）一两天内先完成两小时的最小验证，没有队友也能独自把边界看清楚。" }, state)).toBe(true);
  });

  it("相同冻结条件复用同一生成，不因请求或会话 ID 再次付出调用", async () => {
    vi.stubEnv("LLM_BASE_URL", "https://example.invalid/v1"); vi.stubEnv("LLM_API_KEY", "unit-test-placeholder"); vi.stubEnv("LLM_MODEL", "unit-test-placeholder");
    const scene = { ...narrativeExample(true), tension: "更多推进会消耗缓冲，更多核对也可能错过项目窗口。", evidenceIds: [] };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ choices: [{ message: { content: JSON.stringify(scene) } }] }));
    const input = { ...cases[0].constraints, decision: "模型缓存测试专用：学习准备和竞赛投入怎样取舍" };
    const a = createTimeline(input, [], "model-cache-a"), b = createTimeline(input, [], "model-cache-b");
    expect(await generateNarrative(a, fetcher)).toEqual(await generateNarrative(b, fetcher));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("只在有刚发送的留言时保留看山的回应，缺失时使用同一轮重试", async () => {
    vi.stubEnv("LLM_BASE_URL", "https://example.invalid/v1");
    vi.stubEnv("LLM_API_KEY", "unit-test-placeholder");
    vi.stubEnv("LLM_MODEL", "unit-test-placeholder");
    const full = narrativeExample(true);
    const line = "你担心的是听力错题没时间再听一遍。";
    const response = (value: typeof full) => Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });
    const seed = createTimeline(cases[0].constraints, [], "kanshan-reply");
    const next = applyChoice(seed, "A", { choiceId: "pause" }, undefined, undefined, "担心听力错题来不及复听。");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response(full)).mockResolvedValueOnce(response({ ...full, kanshanReplyLine: line }));
    expect((await generateNarrative(next, fetcher)).kanshanReplyLine).toBe(line);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const noMessage = vi.fn<typeof fetch>().mockResolvedValue(response({ ...full, kanshanReplyLine: line }));
    expect((await generateNarrative(seed, noMessage)).kanshanReplyLine).toBeUndefined();
  });

  it("有可用时段时，缺少 B 线的模型动作会在原有重试预算内补齐", async () => {
    vi.stubEnv("LLM_BASE_URL", "https://example.invalid/v1");
    vi.stubEnv("LLM_API_KEY", "unit-test-placeholder");
    vi.stubEnv("LLM_MODEL", "unit-test-placeholder");
    const full = narrativeExample(true);
    const partial = { ...full, dynamicChoices: full.dynamicChoices!.filter(choice => choice.id !== "focus_b") };
    const response = (value: typeof full) => Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response(partial)).mockResolvedValueOnce(response(full));
    const state = createTimeline({ ...cases[0].constraints, decision: "路线动作回归：黑客松还是六级" }, [], "repair-b");
    const value = await generateNarrative(state, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body)).messages[1].content).toContain("缺少可执行的 focus_b");
    expect(value.dynamicChoices?.some(choice => choice.id === "focus_b")).toBe(true);
  });

  it("支持契约内的动态选项与刘看山旁白，旧标签字段会触发具体重试", async () => {
    vi.stubEnv("LLM_BASE_URL", "https://example.invalid/v1"); vi.stubEnv("LLM_API_KEY", "unit-test-placeholder"); vi.stubEnv("LLM_MODEL", "unit-test-placeholder");
    const good = narrativeExample(true);
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: JSON.stringify({ ...good, choiceLabels: { focus: "无效的旧字段" } }) } }] }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: JSON.stringify(good) } }] }));
    const state = createTimeline({ ...cases[0].constraints, decision: "定制选项测试专用：黑客松和六级如何兼顾" }, [], "model-custom-choices");
    const result = await generateNarrative(state, fetcher);
    expect(result.kind).toBe("model");
    expect(result.dynamicChoices?.map(choice => choice.id)).toContain("focus_b");
    expect(result.choiceLabels).toBeUndefined();
    expect(result.kanshanLine).toBe(good.kanshanLine);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetcher.mock.calls[1][1]!.body as string).messages[1].content).toContain("choiceLabels");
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
        ...narrativeExample(true),
        tension: "推进原型会压缩复习窗口，先核对范围又可能减少功能完整度。",
        evidenceIds: ["zhihu:101"],
        sourceHighlights: [
          { id: "zhihu:101", takeaway: "先用最小路径跑通核心流程，外围页面按余量裁剪。" },
          { id: "zhihu:fake", takeaway: "不应保留的伪造来源摘要内容。" },
        ],
      }) } }],
    }));
    const narrative = await generateNarrative(state, sceneFetcher);
    expect(narrative.sourceHighlights).toEqual([{ id: "zhihu:101", takeaway: "先用最小路径跑通核心流程，外围页面按余量裁剪。" }]);

    // 2. refineSearchQuery: preserves user persona AND rejects hallucinated student/full-time persona onto in-service user!
    const queryFetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      choices: [{ message: { content: JSON.stringify({ query: "在职 延期转正 裸辞 秋招 复盘" }) } }],
    }));
    expect(await refineSearchQuery({ ...cases[0].constraints, decision: "老板画大饼延期转正，要不要直接辞了准备秋招？" }, queryFetcher)).toBe("在职 延期转正 裸辞 秋招 复盘");

    const mismatchedPersonaFetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      choices: [{ message: { content: JSON.stringify({ query: "大三 全职 独立开发 求职 个人经历" }) } }],
    }));
    expect(await refineSearchQuery({
      ...cases[0].constraints,
      decision: "在职、周末、低预算做独立开发，还是先在原岗位深耕拿晋升？",
      budgetCny: 300,
    }, mismatchedPersonaFetcher)).toBeNull();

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

  it("直答免费余量不足时诚实回退事件剧本且不发付费调用；合法 AI 动态回合正常透传", async () => {
    vi.stubEnv("LLM_BASE_URL", "");
    vi.stubEnv("LLM_API_KEY", "");
    vi.stubEnv("LLM_MODEL", "");
    vi.stubEnv("ZHIHU_ACCESS_SECRET", "unit-test-placeholder");
    const quotaLowFetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({ Code: 0, Data: [{ APIID: "zhida_openai", TotalQuota: 100, TotalUsed: 99, RemainingQuota: 1 }] }),
    );
    const lowQuotaState = createTimeline({ ...cases[0].constraints, decision: "免费余量熔断测试：黑客松还是六级？" }, [], "quota-guard");
    const lowRes = await generateNarrative(lowQuotaState, quotaLowFetcher);
    expect(lowRes.kind).toBe("rule_based");
    expect(lowRes.notice).toContain("免费余量不足");
    expect(lowRes.notice).toContain("未切换付费通道");
    expect(quotaLowFetcher).toHaveBeenCalledTimes(1);

    // Authorized generic endpoint returning concrete event + dynamicChoices
    vi.stubEnv("LLM_BASE_URL", "https://example.invalid/v1");
    vi.stubEnv("LLM_API_KEY", "unit-test-placeholder");
    vi.stubEnv("LLM_MODEL", "unit-test-placeholder");
    const dynFetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      choices: [{
        message: {
          content: JSON.stringify({
            discoveredSignal: "两边尚未动手，今晚选择会决定明天先遇到什么卡点。",
            ...narrativeExample(true),
            eventTitle: "第 1 天晚上：接口联调与真题开卷",
            tension: "先写主干会推迟六级摸底，先刷真题会少掉首晚开发窗。",
            evidenceIds: [],
            dynamicChoices: [
              {
                id: "focus",
                targetSide: "optionA",
                label: "今晚花 4 小时跑通最小接口",
                timeHours: 4,
                budgetCny: 0,
                costReason: "本地联调使用现有环境无需花费预算。",
                opportunityCost: "六级真题在本时段没有新增练习。",
                preparation: "留下一份最小接口运行记录",
              },
              {
                id: "pause",
                targetSide: "hold",
                label: "今晚先休整并整理底线",
                timeHours: 0,
                budgetCny: 0,
                costReason: "本时段暂停推进，保留现有资源余量。",
                opportunityCost: "当前比赛准备窗口暂时没有利用。",
                preparation: "保留当前记录与止损底线",
              },
            ],
          }),
        },
      }],
    }));
    const dynState = createTimeline({ ...cases[0].constraints, decision: "动态AI回合测试：黑客松与六级取舍" }, [], "dyn-model");
    const dynRes = await generateNarrative(dynState, dynFetcher);
    expect(dynRes.kind).toBe("model");
    expect(dynRes.eventTitle).toBe("第 1 天晚上：接口联调与真题开卷");
    expect(dynRes.eventTime).toBeUndefined();
    expect(dynRes.dynamicChoices).toHaveLength(2);
    expect(dynRes.dynamicChoices?.[0].budgetCny).toBe(0);
  });
});
