import { narrativeExample } from "../src/lib/model-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { auditSingleSource } from "../src/lib/evidence";
import { extractDecisionOptions } from "../src/lib/premises";
import { queryPreservesDecision, searchQuery } from "../src/lib/search-query";
import { buildCalendarIcs, buildWeChatDiscussText } from "../src/lib/export-plan";
import { createTimeline, applyChoice, reloadTimeline, canFollowAction, withNarrative } from "../src/lib/timeline";
import { deriveDualTrackDiff } from "../src/lib/analytics";
import { deriveSimulationFacts } from "../src/lib/decision-context";
import { startSimulation } from "../src/lib/simulation";
import { searchZhihu } from "../src/lib/zhihu";
import { generateNarrative, refineSearchQuery } from "../src/lib/model";
import type { UserConstraints, ZhihuEvidence } from "../src/lib/schemas";

const base: UserConstraints = {decision:"4天冲黑客松，还是准备9天后的六级考试？",category:"竞赛",timeHours:16,budgetCny:500,fallback:"保留考试报名",stopLoss:"不通宵，不借钱",horizonDays:9};
afterEach(() => vi.unstubAllEnvs());
const source = (excerpt: string): ZhihuEvidence => ({id:"zhihu:123",title:"我做简历工具的经历",author:"合成夹具作者",url:"https://zhuanlan.zhihu.com/p/123",excerpt,excerptKind:"provider_search_excerpt",selfReportCandidate:true,disclaimer:"公开个人经历参考，不代表必然发生；接口摘要不等于原帖全文，自述真实性未经独立核实。"});

describe("产品审查回归：真实条件、行动与后果", () => {
  it("中文口语拆分：纠结是…还是…、前置副词还是、尾随原因都不混进方案（2026-12-05 线上走查）", () => {
    const split = (decision: string) => extractDecisionOptions({ ...base, category: "求职", decision });
    const startup = split("我在国企工作五年，纠结是跳到一家创业公司做运营负责人，还是留在国企等晋升？家里希望我稳定。");
    expect(startup.optionA).toBe("跳到一家创业公司做运营负责人");
    expect(startup.optionB).toBe("留在国企等晋升");
    const grad = split("我大四，很纠结，是全力备考本专业研究生还是先签互联网运营岗 offer，因为秋招快结束了。");
    expect(grad.optionA).toBe("全力备考本专业研究生");
    expect(grad.optionB).toBe("签互联网运营岗 offer");
    const adverb = split("我还是想稳一点，到底是考研还是工作？");
    expect(adverb).toEqual({ optionA: expect.stringContaining("考研"), optionB: expect.stringContaining("工作") });
    expect(adverb.optionA).not.toMatch(/稳一点|到底|^是/);
    const longContext = split("我很纠结，暑假家里想让我考公，我到底考研还是秋招，好焦虑不知道怎么选？");
    expect(longContext).toEqual({ optionA: "考研", optionB: "秋招" });
    const abIntro = split("我在纠结A和B，到底是去大厂还是去国企，求建议！");
    expect(abIntro).toEqual({ optionA: "去大厂", optionB: "去国企" });
    for (const option of [startup, grad, adverb, longContext, abIntro].flatMap(o => [o.optionA, o.optionB])) expect(option).not.toMatch(/纠结|家里|因为|秋招快|好焦虑|不知道怎么选|求建议/);
    // Existing phrasing stays stable.
    expect(split("4天冲黑客松，还是准备9天后的六级考试？").optionB).toBe("准备9天后的六级考试");
  });
  it("检索词守卫支持同义主题与核心词，不靠 slice(-4) 误杀自然词；来源覆盖同步认出研究生↔考研（2026-12-05）", () => {
    const gradVsOffer: UserConstraints = {
      ...base,
      category: "求职",
      decision: "我大四，纠结是全力备考本专业研究生，还是先签已经拿到的互联网运营岗 offer？家里希望我读研。",
    };
    for (const q of [
      "考研 秋招 offer 取舍 亲身经历",
      "考研还是签offer 亲身经历 复盘",
      "大学生 考研 互联网运营岗 offer 亲身经历",
      "全力备考本专业研究生 签互联网运营岗offer 秋招 亲身经历",
    ]) {
      expect(queryPreservesDecision(q, gradVsOffer)).toBe(true);
    }
    // Dropping either concrete side must still be rejected.
    expect(queryPreservesDecision("大学生 考研 亲身经历 复盘", gradVsOffer)).toBe(false);
    expect(queryPreservesDecision("大学生 秋招 互联网运营 offer 亲身经历", gradVsOffer)).toBe(false);
    // Novel non-preset decisions rely on extracted core terms, not mechanical slice(-4).
    const cafeVsShop: UserConstraints = { ...base, category: "项目选择", decision: "纠结是去大理开一家社区咖啡馆，还是回老家继承五金店？" };
    expect(queryPreservesDecision("开咖啡馆 回老家 五金店 亲身经历", cafeVsShop)).toBe(true);
    expect(queryPreservesDecision("开咖啡馆 亲身经历", cafeVsShop)).toBe(false);
    // Matched Zhihu post 「秋招已经签了offer,该不该放弃考研?」 must cover BOTH optionA (研究生) and optionB (offer),
    // and a shared 30-day horizon MUST NOT emit duplicated duration warnings across both sides.
    const post: ZhihuEvidence = {
      ...source("我当年秋招签了互联网运营offer，准备了3个月才搞定转行，备考到十一月发现时间精力被切碎，最后算清违约金与复试风险才定下来。"),
      title: "秋招已经签了offer,该不该放弃考研?",
    };
    const audited = auditSingleSource(post, { ...gradVsOffer, horizonDays: 30 });
    expect(audited.kept).toBe(true);
    if (audited.kept) {
      expect(audited.match.coveredSides).toEqual(["optionA", "optionB"]);
      const durationDiffs = audited.match.diffConditions.filter((d) => d.includes("准备3个月"));
      expect(durationDiffs).toHaveLength(1);
    }
  });
  it("非花费类决定不向模型检索词塞入零预算噪声，同类同名问答优先去重展示（2026-12-05）", async () => {
    vi.stubEnv("LLM_BASE_URL", "https://example.invalid/v1");
    vi.stubEnv("LLM_API_KEY", "test");
    vi.stubEnv("LLM_MODEL", "test");
    const gradVsOffer: UserConstraints = {
      ...base,
      category: "求职",
      budgetCny: 0,
      decision: "我大四，纠结是全力备考本专业研究生，还是先签已经拿到的互联网运营岗 offer？",
    };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({ choices: [{ message: { content: JSON.stringify({ query: "大四 考研 互联网运营offer 零预算 亲身经历" }) } }] }),
    );
    const refined = await refineSearchQuery(gradVsOffer, fetcher);
    expect(refined).toBe("大四 考研 互联网运营offer 亲身经历");
    const sentPayload = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body ?? "{}"));
    expect(sentPayload.messages[1].content).not.toContain("budgetTier");
    expect(sentPayload.messages[1].content).not.toContain("零预算");
    // Duplicate titles from different authors should not appear side-by-side when distinct titles exist.
    const { filterAndAuditEvidence } = await import("../src/lib/evidence");
    const sameTitle1: ZhihuEvidence = { ...source("我当年转行互联网运营拿了offer，自己整理简历复盘。"), id: "zhihu:t1", author: "小雨", title: "该如何零经验转行互联网运营? - 知乎" };
    const sameTitle2: ZhihuEvidence = { ...source("我零经验面了五家拿到互联网运营offer，复盘一下。"), id: "zhihu:t2", author: "慕小北", title: "该如何零经验转行互联网运营？" };
    const distinctTitle: ZhihuEvidence = { ...source("我当年秋招签了offer放弃考研，算清了违约成本。"), id: "zhihu:t3", author: "阿深", title: "秋招已经签了offer,该不该放弃考研? - 知乎" };
    const filtered = filterAndAuditEvidence([sameTitle1, sameTitle2, distinctTitle], gradVsOffer);
    expect(filtered.kept.map((e) => e.id)).not.toEqual(expect.arrayContaining(["zhihu:t1", "zhihu:t2"]));
    expect(filtered.kept.some((e) => e.id === "zhihu:t3")).toBe(true);
  });
  it("微信参谋短文案与 48 小时手机日历提醒（.ics）生成完整可用（2026-12-06）", () => {
    const samplePlan = {
      id: "plan-demo-1",
      createdAt: "2026-12-06T12:00:00.000Z",
      decision: "全力备考本专业研究生，还是签互联网运营岗 offer？",
      category: "求职" as const,
      prerequisites: ["还没核清三方违约金与报到截止日"],
      confirmedStopLoss: "不借钱、不通宵",
      minimumAction: {
        text: "花 20 分钟给 HR 发消息确认三方违约金与最晚签约日，把答复截图存档。",
        withinHours: 48 as const,
        timeMinutes: 20,
        budgetCny: 0 as const,
      },
      expectedRecord: "一份带日期和违约金数额的确认记录",
      fallbackPlan: "先查校招群往届贴记录口径",
      comparison: [
        { runId: "A" as const, tradeoff: "拿到真题摸底记录，但 offer 窗口受挤压", resources: { timeHours: 12, budgetCny: 0, preparations: [], fallback: "保留" as const } },
        { runId: "B" as const, tradeoff: "核清了岗位条款，但考研进度未推进", resources: { timeHours: 10, budgetCny: 0, preparations: [], fallback: "保留" as const } },
      ],
      closing: "先补齐最贵的一条事实，再做决定。",
      disclaimer: "模拟情景，非真实因果预测" as const,
    };
    const wechat = buildWeChatDiscussText(samplePlan);
    expect(wechat).toContain("帮我参谋一下");
    expect(wechat).toContain("走路线 A 的代价");
    expect(wechat).toContain("走路线 B 的代价");
    expect(wechat).toContain("20 分钟");
    const ics = buildCalendarIcs(samplePlan, new Date(2026, 11, 6, 14, 0, 0));
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("BEGIN:VEVENT");
    expect(ics).toContain("DTSTART:20261207T200000");
    expect(ics).toContain("DTEND:20261207T202000");
    expect(ics).toContain("BEGIN:VALARM");
    expect(ics).toContain("END:VCALENDAR");
    // RFC 5545 §3.1: every physical line must be <= 75 UTF-8 octets, and carry-forward sentence must enter userFacts cleanly without polluting A/B split.
    for (const physicalLine of ics.split("\r\n")) {
      expect(new TextEncoder().encode(physicalLine).length).toBeLessThanOrEqual(75);
    }
    const carried = "上次实测已确认：刚问了HR违约金5000。我大四，纠结考研还是签互联网运营岗 offer";
    expect(extractDecisionOptions({ ...base, category: "求职", decision: carried })).toEqual({
      optionA: "考研",
      optionB: "签互联网运营岗 offer",
    });
    const timeline = createTimeline({ ...base, category: "求职", decision: carried }, [], "carry-check");
    expect(timeline.decisionContext?.userFacts.some((f) => f.includes("违约金5000"))).toBe(true);
  });
  it("不把四级改成六级，检索保留独立开发和外包两边", () => {
    expect(searchQuery({...base,decision:"2天后黑客松截止，30天后四级，继续比赛还是复习四级？"})).not.toContain("六级");
    const q=searchQuery({...base,category:"项目选择",decision:"在职周末独立开发，还是接前端外包？"});
    expect(q).toContain("独立开发"); expect(q).toContain("外包");
  });
  it("模型精炼检索词不能删掉第二种决定", async () => {
    vi.stubEnv("LLM_BASE_URL","https://example.invalid/v1");vi.stubEnv("LLM_API_KEY","test");vi.stubEnv("LLM_MODEL","test");
    const fetcher=vi.fn<typeof fetch>().mockResolvedValue(Response.json({choices:[{message:{content:JSON.stringify({query:"在职 前端 业余 AI简历工具 亲身经历"})}}]}));
    expect(await refineSearchQuery({...base,category:"项目选择",decision:"在职前端业余做AI简历工具，还是接外包攒钱？"},fetcher)).toBeNull();
  });
  it("作者身份与合作状态必须来自作者自述，否定和产品用户不能串台", () => {
    const c={...base,category:"项目选择" as const,decision:"在职业余独立开发，还是接外包？",supportTags:["独自推进"]};
    const a=auditSingleSource(source("我是一名还在上班的程序员，业余自己写代码做了一个简历工具。我没有队友，一个人维护。很多同学是我的产品用户。"),c);
    expect(a.kept).toBe(true);if(!a.kept)return;
    expect(a.match.sameConditions.some(x=>x.includes("在职"))).toBe(true);
    expect(a.match.diffConditions.join()).not.toMatch(/在校学生|多人组队/);
  });
  it("背景与已完成进度不会混进方案名称或被剧本否认", () => {
    const c={...base,decision:"我已完成黑客松核心接口联调，已做两套真题且超过目标分。2天后黑客松截止，30天后四级考试，继续比赛还是巩固四级？",horizonDays:2,timeHours:1,budgetCny:0};
    const options=extractDecisionOptions(c); expect(options.optionA).not.toContain("已做两套");
    const frame=createTimeline(c,[],"known-facts").runs.A.current!;
    expect(JSON.stringify(frame)).not.toMatch(/六级|9 天|72 小时|尚未亲手测过|没做过最近|没拆封/);
    const state=createTimeline(c,[],"known-deadlines");
    expect(state.decisionContext!.options.optionA.deadlineDays).toBe(2);
    expect(state.decisionContext!.options.optionB.deadlineDays).toBe(30);
    expect(state.decisionContext!.windowDays).toBe(2);
  });
  it("外包不是晋升，短窗口不能演到季度", () => {
    let s=createTimeline({...base,category:"项目选择",decision:"在职周末独立开发，还是接已确认需求的前端外包？",timeHours:8,horizonDays:7},[],"freelance");
    for(let i=0;i<3;i++)s=applyChoice(s,"A",{choiceId:"focus_b"});
    expect(JSON.stringify(s.runs.A)).not.toMatch(/晋升|述职|季度|第 3 周/);
    expect(s.runs.A.history[1].frame.aiAdaptation.scene).toMatch(/外包|客户|需求|交付/);
  });
  it("放弃提交的终局如实保留未提交事实", () => {
    let s=createTimeline(base,[],"abandon");for(const id of ["focus","focus","pause"] as const)s=applyChoice(s,"A",{choiceId:id});
    expect(s.runs.A.ending!.gainsSummary).not.toMatch(/完成了正式录屏提交|拿到真实参赛交付/);
    expect(JSON.stringify(s.runs.A.ending)).toMatch(/未提交|放弃提交/);
  });
  it("中途完成模考，结局不能说从未做过", () => {
    let s=createTimeline(base,[],"mixed");for(const id of ["focus","focus_b","focus"] as const)s=applyChoice(s,"A",{choiceId:id});
    expect(s.runs.A.ending!.lossesSummary).not.toMatch(/未做过一次|首次摸底尚未|没有做过/);
  });
  it("不能用相同focus编号把修联调替换成从头搭建", () => {
    let s=createTimeline(base,[],"follow");s=applyChoice(s,"A",{choiceId:"focus"});s=applyChoice(s,"A",{choiceId:"focus"});
    const original=s.runs.A.history[1];s=reloadTimeline(s,"A",1);s=applyChoice(s,"B",{choiceId:"focus_b"});
    const follow=canFollowAction(s,"B",original);
    if(follow.feasible){s=applyChoice(s,"B",follow.action);expect(s.runs.B!.history[1].choice.text).toBe(original.choice.text);expect(s.runs.B!.history[1].resourceDelta).toEqual(original.resourceDelta);}
    else expect(follow.reason.length).toBeGreaterThan(5);
  });
  it("已提供的可选字段格式错误必须重试，不能静默忽略契约", async () => {
    vi.stubEnv("LLM_BASE_URL","https://example.invalid/v1");vi.stubEnv("LLM_API_KEY","test");vi.stubEnv("LLM_MODEL","test");
    const good=narrativeExample(true);
    const fetcher=vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({choices:[{message:{content:JSON.stringify({...good,discoveredSignal:[]})}}]}))
      .mockResolvedValueOnce(Response.json({choices:[{message:{content:JSON.stringify(good)}}]}));
    const n=await generateNarrative(createTimeline(base,[],"optional-shape"),fetcher);
    expect(n.kind).toBe("model");expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetcher.mock.calls[1][1]!.body as string).messages[1].content).toContain("discoveredSignal");
  });

  it("真实动作可沿用，原动作和资源不变；新动作不得漏记为同选", () => {
    let s=createTimeline(base,[],"exact-follow");for(const id of ["focus","focus","focus"] as const)s=applyChoice(s,"A",{choiceId:id});
    const original=structuredClone(s.runs.A);s=reloadTimeline(s,"A",1);s=applyChoice(s,"B",{choiceId:"focus"});
    for(const act of [2,3]){const check=canFollowAction(s,"B",original.history[act-1]);expect(check.feasible).toBe(true);if(check.feasible)s=applyChoice(s,"B",check.action);}
    expect(s.runs.B!.history.map(h=>h.choice)).toEqual(original.history.map(h=>h.choice));
    expect(deriveDualTrackDiff(s)?.changedActs).toEqual([]);expect(s.runs.A).toEqual(original);
  });
  it("两侧对调后任务随方案走，科研与岗位产生不同的具体记录", () => {
    const c={...base,category:"学习" as const,decision:"跟导师科研冲保研，还是刷题投后端实习？",timeHours:40,budgetCny:0,horizonDays:20};
    const a=createTimeline({...c,optionA:"跟导师做科研冲保研",optionB:"刷题投后端实习"},[],"swap-a");
    const b=createTimeline({...c,optionA:"刷题投后端实习",optionB:"跟导师做科研冲保研"},[],"swap-b");
    expect(a.runs.A.current!.choices[0].actionSpec?.operation).toBe("research");expect(b.runs.A.current!.choices[1].actionSpec?.operation).toBe("research");
    const research=applyChoice(a,"A",{choiceId:"focus"});const job=applyChoice(a,"A",{choiceId:"focus_b"});
    expect(research.runs.A.current!.title).toMatch(/实验|基线/);expect(job.runs.A.current!.title).toMatch(/岗位|试题/);
    expect(deriveSimulationFacts(research.decisionContext!,research.runs.A.history).optionA.workHours).toBeGreaterThan(0);
    expect(research.decisionContext).toEqual(job.decisionContext);
  });
  it("15分钟局部练习不变整套模考，每日时数限制也用于自由行动", () => {
    let s=createTimeline({...base,timeHours:1,dailyHours:0.25},[],"small-work");
    s=applyChoice(s,"A",{choiceId:"focus_b"});
    expect(s.runs.A.history[0].choice.actionSpec?.scope).toBe("sample");
    expect(deriveSimulationFacts(s.decisionContext!,s.runs.A.history).optionB.assessed).toBe(false);
    expect(()=>applyChoice(createTimeline({...base,dailyHours:0.25},[],"daily"),"A",{text:"用2小时0元复习六级"})).toThrow(/每日|最多|缩小/);
  });
  it("无原型的动态选项不能让用户直接提交，非法动作不留在快照", () => {
    const fresh=createTimeline(base,[],"illegal-submit");
    const state=withNarrative(fresh,"A",{kind:"model",scene:"模拟中你需要先核对当前的演示边界，再决定下一步。",tension:"不同做法仍有代价与待确认的条件。",evidenceIds:[],dynamicChoices:[{id:"focus",targetSide:"optionA",label:"直接提交原型并取得反馈",timeHours:1,budgetCny:0,costReason:"整理说明并提交",opportunityCost:"减少其他准备时间",preparation:"提交完整原型",actionSpec:{operation:"deliver",scope:"finish"}},{id:"pause",targetSide:"hold",label:"先暂停新增投入",timeHours:0,budgetCny:0,costReason:"保留原有资源",opportunityCost:"机会窗口仍推进",preparation:"保留原有资源",actionSpec:{operation:"pause",scope:"sample"}}]});
    expect(state.runs.A.current!.choices.some(c=>c.actionSpec?.operation==="deliver")).toBe(false);
    expect(state.runs.A.current!.aiAdaptation.dynamicChoices).toBeUndefined();
  });
  it("分别执行两侧查询，未覆盖的另一侧诚实留空", async () => {
    const fetcher=vi.fn<typeof fetch>().mockImplementation(async()=>Response.json({Code:0,Data:{Items:[{ContentID:"123",Title:"我的独立开发复盘",AuthorName:"夹具",Url:"https://zhuanlan.zhihu.com/p/123",ContentText:"我在职业余做独立开发，一个人花了八个月，产品还是没有用户。"}]}}));
    const c={...base,category:"项目选择" as const,decision:"在职业余做独立开发，还是接前端外包？"};
    const result=await searchZhihu(searchQuery(c),{constraints:c,fetcher,secret:"fixture"});
    const queries=fetcher.mock.calls.map(([u])=>new URL(String(u)).searchParams.get("Query"));
    expect(queries).toHaveLength(3);expect(queries.some(q=>q?.includes("外包")&&!q?.includes("独立开发"))).toBe(true);
    expect(result.coverage?.optionB).toBe(false);expect(result.message).toMatch(/方案 B/);
  });
  it("共同观察日历推进，未开始的科研不能被当成已有实验", () => {
    const c={...base,category:"学习" as const,decision:"做科研冲保研，还是投后端实习？",timeHours:40,horizonDays:30,dailyHours:2};
    let s=createTimeline(c,[],"calendar-state");
    s=applyChoice(s,"A",{choiceId:"focus_b"});
    expect(s.runs.A.current!.elapsedDays).toBe(6);
    expect(s.runs.A.current!.choices.find(x=>x.id==="focus")!.label).toMatch(/复现一个关键实验/);
    expect(s.runs.A.current!.choices.find(x=>x.id==="focus")!.label).not.toMatch(/整理实验图表|复核实验参数/);
  });
  it("一侧检索网络失败不丢掉其他路已返回的真实候选", async () => {
    const fetcher=vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('synthetic transport failure')).mockImplementation(async()=>Response.json({Code:0,Data:{Items:[{ContentID:"123",Title:"我做独立开发的经历",AuthorName:"夹具",Url:"https://zhuanlan.zhihu.com/p/123",ContentText:"我在职业余做独立开发，一个人维护网站，暂时没有收入。"}]}}));
    const c={...base,category:"项目选择" as const,decision:"在职独立开发，还是接外包？"};
    const result=await searchZhihu(searchQuery(c),{constraints:c,fetcher,secret:"fixture"});
    expect(result.status).toBe("ok");expect(result.zhihuEvidence).toHaveLength(1);expect(result.message).toMatch(/部分查询失败/);
  });
  it("查看提交规则不是提交，错误的模型动作类型不能制造提交事实", () => {
    const c={...base,decision:"我已完成黑客松原型。继续黑客松还是复习六级？"};
    const fresh=createTimeline(c,[],"submission-noun");
    const bad=withNarrative(fresh,"A",{kind:"model",scene:"模拟中你准备先看规则，记录尚未对齐的地方。",tension:"记录清单不代表已经提交，外部结果仍然未知。",evidenceIds:[],dynamicChoices:[{id:"focus",targetSide:"optionA",label:"打开提交规则页，逐条对照接口，只记录不一致清单",timeHours:0.5,budgetCny:0,costReason:"半小时查看规则",opportunityCost:"未做其他练习",preparation:"只记录，不承诺提交",actionSpec:{operation:"deliver",scope:"finish"}},{id:"pause",targetSide:"hold",label:"暂停新增投入",timeHours:0,budgetCny:0,costReason:"保留当前资源",opportunityCost:"外部窗口仍推进",preparation:"保留当前记录",actionSpec:{operation:"pause",scope:"sample"}}]});
    expect(bad.runs.A.current!.choices.some(x=>x.label.includes("打开提交规则"))).toBe(false);
    const next=applyChoice(fresh,"A",{text:"用0.5小时0元查看提交规则，只记录不一致清单"});
    expect(deriveSimulationFacts(next.decisionContext!,next.runs.A.history).optionA.submitted).toBe(false);
  });
});
