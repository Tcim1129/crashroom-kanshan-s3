import { describe, expect, it } from "vitest";
import { auditSingleSource } from "../src/lib/evidence";
import { buildRiskPremises, extractDecisionOptions } from "../src/lib/premises";
import { createTimeline, applyChoice, reloadTimeline, withNarrative, canFollowAction } from "../src/lib/timeline";
import { narrativeMatchesFacts } from "../src/lib/model";
import { presentedNarrative } from "../src/lib/narrative-facts";
import { validateDynamicChoices, validateCustomActionBounds } from "../src/lib/actions";
import { deriveSimulationFacts, isDeliveryAction } from "../src/lib/decision-context";
import { makeActionPlan } from "../src/lib/simulation";
import type { UserConstraints, ZhihuEvidence } from "../src/lib/schemas";

const c:UserConstraints={decision:"4天冲黑客松，还是准备9天后的六级考试？",category:"竞赛",timeHours:16,dailyHours:4,horizonDays:9,budgetCny:500,fallback:"保留六级考试",stopLoss:"不通宵，不借钱",supportTags:["独自推进","课余/业余抽空"]};
const source=(excerpt:string,title="我的黑客松经历"):ZhihuEvidence=>({id:"zhihu:123",title,author:"合成回归作者",url:"https://zhuanlan.zhihu.com/p/123",excerpt,excerptKind:"provider_search_excerpt",selfReportCandidate:true,disclaimer:"公开个人经历参考，不代表必然发生；接口摘要不等于原帖全文，自述真实性未经独立核实。"});

describe("实跑暴露的来源、时钟与终局一致性",()=>{
  it("黑客松期末经历只覆盖竞赛侧，明确提到 CET-6 才覆盖六级侧", () => {
    const contest = auditSingleSource(source("我参加了黑客松，期末考试落下几门课。", "大二期末和黑客松复盘"), c);
    expect(contest).toMatchObject({ kept: true, match: { coveredSides: ["optionA"] } });
    const exam = auditSingleSource(source("我备考 CET-6 时，用限时真题记录了听力错因。", "我的备考记录"), c);
    expect(exam).toMatchObject({ kept: true, match: { coveredSides: ["optionB"] } });
  });
  it("提交黑客松当前版本是发送动作，整理提交包和核对要求不是",()=>{
    expect(isDeliveryAction("提交黑客松当前版本")).toBe(true);
    expect(isDeliveryAction("整理黑客松提交包")).toBe(false);
    expect(isDeliveryAction("核对黑客松提交要求")).toBe(false);
    expect(isDeliveryAction("准备提交黑客松当前版本")).toBe(false);
  });
  it("不需要通宵和无需通宵不会误熔断，双重否定仍不能突破底线",()=>{
    const s=createTimeline(c,[],"boundary-negation");
    for(const text of ["不需要通宵，用1小时做阅读。","无需通宵，用1小时做阅读。","不用通宵，用1小时做阅读。"]){
      expect(()=>validateCustomActionBounds(text,s.runs.A.resources,c)).not.toThrow();
      expect(narrativeMatchesFacts({scene:`（模拟情景）${text}`,tension:"在已确认底线内分配本幕的安排。",evidenceIds:[]},s)).toBe(true);
    }
    for(const text of ["不得不通宵做完项目。","不可能不通宵完成项目。"]){
      expect(()=>validateCustomActionBounds(text,s.runs.A.resources,c)).toThrow();
      expect(narrativeMatchesFacts({scene:`（模拟情景）${text}`,tension:"安排已经突破原定的休息底线。",evidenceIds:[]},s)).toBe(false);
    }
  });
  it("耗时解释的跨天拆分和此前投入不重复扣费，坏选项不抹掉其他合法选项",()=>{
    let s=createTimeline(c,[],"structured-cost");s=applyChoice(s,"A",{choiceId:"focus"});
    const run=s.runs.A;
    const shared={budgetCny:0,opportunityCost:"另一侧本幕不新增准备",preparation:"保存可检查的记录"};
    const choices=[{...shared,id:"focus" as const,targetSide:"optionA" as const,label:"修复接口字段映射并复测",timeHours:5,costReason:"5小时分两天安排：第2天3小时修改，第3天2小时复测。",actionSpec:{operation:"debug" as const,scope:"stage" as const}},
      {...shared,id:"focus_b" as const,targetSide:"optionB" as const,label:"做两篇阅读并批改错因",timeHours:3,costReason:"3小时包含作答、批改和错因复盘。",actionSpec:{operation:"practice" as const,scope:"sample" as const}},
      {...shared,id:"pause" as const,targetSide:"hold" as const,label:"暂停新增投入并保留记录",timeHours:0,costReason:"此前4小时投入保留，本幕不新增投入。",actionSpec:{operation:"pause" as const,scope:"sample" as const}}];
    const facts=deriveSimulationFacts(s.decisionContext!,run.history);
    expect(validateDynamicChoices(choices,run.resources,c,facts,8)).toHaveLength(3);
    expect(validateDynamicChoices([{...choices[0],timeHours:100},...choices.slice(1)],run.resources,c,facts,8)?.map(x=>x.id)).toEqual(["focus_b","pause"]);
    expect(validateDynamicChoices([{...choices[0],label:"通宵修复接口字段映射"},...choices.slice(1)],run.resources,c,facts,8)?.map(x=>x.id)).toEqual(["focus_b","pause"]);
  });
  it("跨天安排和明确的未来风险不等于已经走到未来一天",()=>{
    let s=createTimeline(c,[],"planned-days");
    const intro={scene:"（模拟情景）若直接铺开功能，可能到第4天才发现演示路径跑不通。当前仍在起点。",tension:"先验证哪一侧，将影响后续可用的准备窗口。",evidenceIds:[]};
    expect(narrativeMatchesFacts(intro,s)).toBe(true);
    s=applyChoice(s,"A",{choiceId:"focus_b"});
    const planned={scene:"（模拟情景）第2天开始，本幕会排到第3天结束。若现在转去搭路径，第3天可能拿到故障记录。",tension:"当前时段可跨第2、第3天分配，最多8小时。",evidenceIds:[]};
    expect(narrativeMatchesFacts(planned,s)).toBe(true);
    s.runs.A.current!.aiAdaptation={kind:"model",...planned};
    expect(presentedNarrative(s,s.runs.A).kind).toBe("model");
    expect(narrativeMatchesFacts({...planned,scene:"（模拟情景）第4天结束，你已经提交了比赛作品并收到了评审结果。"},s)).toBe(false);
    s=applyChoice(s,"A",{choiceId:"focus_b"});
    const countdown={scene:"（模拟情景）第4天开始，当前六级还剩6天。到共同观察点，六级还剩5天。",tension:"当前最多安排4小时，另一侧尚有未知条件。",evidenceIds:[]};
    expect(narrativeMatchesFacts(countdown,s)).toBe(true);
    expect(narrativeMatchesFacts({...countdown,scene:"（模拟情景）第4天开始，当前六级还剩5天。"},s)).toBe(false);
  });
  it("准备一个月、考前两三个星期与用户各自的4天/9天逐侧对照",()=>{
    for(const item of [source("我是大二学生。我花三十分钟做了DEMO。于是接下来一个月，我一个人把DEMO打磨成能演示的产品。"),source("临近考试的两三个星期，我开始做真题。我精听往年六级听力。","我的六级记录")]){
      const r=auditSingleSource(item,c);expect(r.kept).toBe(true);if(!r.kept)continue;
      expect(r.match.diffConditions.join()).toMatch(/准备|窗口|天|周|月/);
      expect(r.match.conditionQuotes?.join()).toMatch(/一个月|两三个星期/);
    }
    const calendar=auditSingleSource(source("我从3月开始备考六级，做了限时真题。","我的六级经历"),c);
    expect(calendar.kept).toBe(true);if(calendar.kept)expect(calendar.match.diffConditions.join()).not.toContain("准备3月");
  });
  it("老师和学管的帮助不是未知；连续培训推荐不作为个人决策证据",()=>{
    const supported=auditSingleSource(source("我备考六级时请老师帮我批改作文，最后发现阅读更费时。","我的六级复盘"),c);
    expect(supported.kept).toBe(true);if(supported.kept){expect(supported.match.diffConditions.join()).toMatch(/老师|支持|支援/);expect(supported.match.missingInfo.join()).not.toContain("外部支援，摘要未交代");}
    const promo=auditSingleSource(source("我报的是新东方周末班，老师给我专属语料，阅读正确率提高很多。还有专属学管老师全程盯着我的学习进度，随时答疑，同步回放不会跟不上。","四六级备考实录"),c);
    expect(promo.kept).toBe(false);
  });
  it("写作考点不能变成参赛资格；来源必须留下确切的转化依据",()=>{
    const items=[source("老师给我整理写作翻译考点与通用模板。","六级备考")];
    expect(buildRiskPremises(c,extractDecisionOptions(c),items).filter(p=>p.origin==="zhihu_excerpt")).toEqual([]);
    const s=createTimeline(c,[source("我先用三十分钟做DEMO，接下来一个月，我一个人把DEMO打磨到可演示。")],"influence");
    const ctx=s.decisionContext as unknown as {evidenceInfluences?:Array<{evidenceId:string;quote:string;adaptation:string}>};
    expect(ctx.evidenceInfluences?.length).toBeGreaterThan(0);
    expect(ctx.evidenceInfluences?.[0].evidenceId).toBe("zhihu:123");
    expect(ctx.evidenceInfluences?.[0].quote).toMatch(/DEMO|一个月/);
    expect(ctx.evidenceInfluences?.[0].adaptation.length).toBeGreaterThan(10);
    const lecture=source("今天我结合2026年六级真题的命题趋势，把那些你容易踩的坑和得分点一次给你讲透。","六级重点难点讲清");
    expect(buildRiskPremises(c,extractDecisionOptions(c),[lecture]).some(p=>p.origin==="zhihu_excerpt")).toBe(false);
    expect(buildRiskPremises(c,extractDecisionOptions(c),[source("考前要养成记录时间的习惯，在试卷上记下自己听力和阅读题的做题时长。","六级建议")]).some(p=>p.origin==="zhihu_excerpt")).toBe(false);
    expect(auditSingleSource({...lecture,author:"英图教育"},c).kept).toBe(false);
    expect(auditSingleSource(source("后来我把刷题主阵地换到了在线真题平台，主要用的是某个平台（example.cn），把复盘效率拉满了。","四六级真题复盘神器"),c).kept).toBe(false);
    expect(auditSingleSource(source("前年备考六级，我做真题后错的还是那几道。后来我把复盘挪到了某工具（example.cn）上。我实际用到的三个功能：错题自动记录，查词自动进生词本。","我的六级教训"),c).kept).toBe(false);
  });
  it("暂停不会冻结日历；两线始终在共同观察时点收尾",()=>{
    let s=createTimeline(c,[],"clock");const first=s.runs.A.current!.elapsedDays!;
    s=applyChoice(s,"A",{choiceId:"pause"});expect(s.runs.A.current!.elapsedDays).toBeGreaterThan(first);
    s=applyChoice(s,"A",{choiceId:"pause"});s=applyChoice(s,"A",{choiceId:"pause"});
    const end=s.runs.A.ending as unknown as {observationTime?:string};expect(end.observationTime).toMatch(/第 4 天结束/);expect(end.observationTime).toMatch(/六级剩 5 天/);
    s=reloadTimeline(s,"A",1);for(let i=0;i<3;i++)s=applyChoice(s,"B",{choiceId:"focus_b"});
    expect((s.runs.B!.ending as unknown as {observationTime?:string}).observationTime).toBe(end.observationTime);
    expect(s.runs.B!.ending!.title).toMatch(/备考|真题|练习/);expect(s.runs.B!.ending!.title).not.toMatch(/未提交/);
  });
  it("generic work 不能绕过接口修复前置条件；交付媒介由实际动作确定",()=>{
    let s=createTimeline(c,[],"typed-work");s=withNarrative(s,"A",{kind:"model",scene:"（模拟情景）合成测试：先完成可演示原型，后续检查接口。",tension:"投入此处意味着本段没有用于备考。",evidenceIds:[],dynamicChoices:[{id:"focus",targetSide:"optionA",label:"搭出一个最小核心交互原型",timeHours:4,budgetCny:0,costReason:"预留时间用于搭建和自测",opportunityCost:"本段不做真题",preparation:"保存可演示的原型",actionSpec:{operation:"work",scope:"stage"}},{id:"pause",targetSide:"hold",label:"暂缓本段投入",timeHours:0,budgetCny:0,costReason:"没有新增消耗",opportunityCost:"日历继续前进",preparation:"保留原有状态"}]});
    s=applyChoice(s,"A",{choiceId:"focus"});
    s=withNarrative(s,"A",{kind:"model",scene:"（模拟情景）合成测试：现有原型需要对齐接口字段。",tension:"调试占用可投入时间，另一侧不推进。",evidenceIds:[],dynamicChoices:[{id:"focus",targetSide:"optionA",label:"对齐接口字段映射，修复已有核心交互",timeHours:4,budgetCny:0,costReason:"预留时间排查现有字段映射",opportunityCost:"本段不做真题",preparation:"保存修复记录",actionSpec:{operation:"work",scope:"stage"}},{id:"pause",targetSide:"hold",label:"暂缓本段投入",timeHours:0,budgetCny:0,costReason:"没有新增消耗",opportunityCost:"日历继续前进",preparation:"保留原有状态"}]});
    s=applyChoice(s,"A",{choiceId:"focus"});const original=s.runs.A.history[1];s=reloadTimeline(s,"A",1);s=applyChoice(s,"B",{choiceId:"focus_b"});expect(canFollowAction(s,"B",original).feasible).toBe(false);
  });
  it("模型不得新增具体赛制条款或把终局跳到另一天",()=>{
    let s=createTimeline(c,[],"guard");
    const prose={scene:"（模拟情景）提交说明规定必须公开访问链接，不接受本地录屏，提交后不可撤回。",tension:"这条规则改变了当前需要完成的工作。",evidenceIds:[]};expect(narrativeMatchesFacts(prose,s)).toBe(false);
    for(let i=0;i<3;i++)s=applyChoice(s,"A",{choiceId:"pause"});
    expect(narrativeMatchesFacts({scene:"（模拟情景）截止之后的第8天，你又打开此前的文件夹。",tension:"此时原有机会已完全消失，剩余资源保留。",evidenceIds:[]},s)).toBe(false);
    const wrong={kind:"model" as const,scene:"（模拟情景）四项自述前提尚未在现实确认，仍需要补齐依据。",tension:"后续由用户决定，不保证成功。",evidenceIds:[]};
    expect(narrativeMatchesFacts(wrong,s)).toBe(false);
    const snapshot=structuredClone(s);snapshot.runs.A.ending!.aiAdaptation=wrong;
    const before=JSON.stringify(snapshot);expect(presentedNarrative(snapshot,snapshot.runs.A).kind).toBe("rule_based");expect(JSON.stringify(snapshot)).toBe(before);
    // Single-act frame presentation check (ensures CrashRoom active frame path also catches bad snapshots!)
    const activeSnap=createTimeline(c,[],"frame-present-guard");
    activeSnap.runs.A.current!.aiAdaptation={kind:"model",scene:"（模拟情景）截止之后的第9天，四项自述前提已经全部失效。",tension:"此时超出观察窗口。",evidenceIds:[]};
    expect(presentedNarrative(activeSnap,activeSnap.runs.A).kind).toBe("rule_based");
  });
  it("已选公开链接提交，不被结局改成录屏提交；来源转化与共用事件读档不变",()=>{
    let s=createTimeline(c,[source("我花一个月打磨黑客松DEMO后参赛。")],"delivery-receipt");
    s=applyChoice(s,"A",{choiceId:"focus"});s=applyChoice(s,"A",{choiceId:"focus"});
    s=withNarrative(s,"A",{kind:"model",scene:"（模拟情景）模拟中核心路径已可检查，现在决定整理提交或暂停。",tension:"提交占用时间，外部评审和规则是否满足仍未知。",evidenceIds:[],dynamicChoices:[{id:"focus",targetSide:"optionA",label:"把当前版本部署成公开链接，核对说明后提交当前作品",timeHours:2,budgetCny:0,costReason:"部署和整理已有产物",opportunityCost:"本段不补练真题",preparation:"保存链接与提交记录",actionSpec:{operation:"deliver",scope:"finish"}},{id:"pause",targetSide:"hold",label:"暂停新增投入",timeHours:0,budgetCny:0,costReason:"不新增消耗",opportunityCost:"窗口照常推进",preparation:"保留现有记录"}]});
    s=applyChoice(s,"A",{choiceId:"focus"});expect(s.runs.A.ending?.gainsSummary).toContain("公开链接");expect(s.runs.A.ending?.gainsSummary).not.toContain("录屏提交");
    const ledger=structuredClone(s.decisionContext);s=reloadTimeline(s,"A",1);expect(s.decisionContext).toEqual(ledger);
  });
  it("六级路线的默认行动卡针对真实摸底，不再默认核查比赛规则",()=>{
    const references=[source("我用一个月打磨黑客松DEMO。"),{...source("我做六级真题时发现阅读总来不及，后来我先计时再对错因。","我的六级复盘"),id:"zhihu:456",url:"https://zhuanlan.zhihu.com/p/456"}];
    let s=createTimeline(c,references,"plan-target");for(let i=0;i<3;i++)s=applyChoice(s,"A",{choiceId:"focus_b"});
    const plan=makeActionPlan(s,c.stopLoss);expect(plan.minimumAction.text).toMatch(/限时|错因/);expect(plan.minimumAction.text).not.toContain("官方规则页");expect(plan.minimumAction.budgetCny).toBe(0);expect(plan.targetPremiseText).toMatch(/作答|薄弱环节/);
  });
});
