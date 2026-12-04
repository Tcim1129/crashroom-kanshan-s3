import { describe, expect, it } from "vitest";
import { cases } from "../scripts/gate0/prototype";
import { buildSearchQueries, isPromoOrInstitutionNoise } from "../src/lib/search-query";
import { applyChoice, createTimeline } from "../src/lib/timeline";
import { auditSingleSource } from "../src/lib/evidence";
import { narrativeMatchesFacts } from "../src/lib/model";
import type { ZhihuEvidence } from "../src/lib/schemas";

const indie={...cases[1].constraints,horizonDays:30,dailyHours:2,supportTags:["独自推进","课余/业余抽空"]};
const postgrad={...cases[2].constraints,horizonDays:30,dailyHours:2,supportTags:["独自推进","课余/业余抽空"]};
const source=(id:string,title:string,excerpt:string):ZhihuEvidence=>({id,title,excerpt,author:"回归样本",url:`https://zhuanlan.zhihu.com/p/${id.replace(/\D/gu,"")||1}`,excerptKind:"provider_search_excerpt",selfReportCandidate:true,disclaimer:"公开个人经历参考，不代表必然发生；接口摘要不等于原帖全文，自述真实性未经独立核实。"});
describe("跨场景实测回归",()=>{
  it("结局的未知项与标题按真实目标区分，不把考试分数套到独立开发",()=>{
    let product=createTimeline(indie,[],"indie-ending-domain");
    for(let i=0;i<3;i++)product=applyChoice(product,"A",{choiceId:"focus"});
    expect(product.runs.A.ending!.stillUnknowns).not.toMatch(/考试分数|参赛资格|评审/);
    expect(product.runs.A.ending!.stillUnknowns).toMatch(/需求|使用|付费/);
    expect(product.runs.A.ending!.title).toMatch(/产品|需求/);
    let job=createTimeline(postgrad,[],"job-ending-domain");
    for(let i=0;i<3;i++)job=applyChoice(job,"A",{choiceId:"focus_b"});
    expect(job.runs.A.ending!.stillUnknowns).toMatch(/报考|科目/);
    expect(job.runs.A.ending!.stillUnknowns).toMatch(/岗位|招聘/);
    expect(job.runs.A.ending!.title).toMatch(/投递|求职/);
  });
  it("保留学籍的否定陈述与禁止压成通宵不是违规行动，双重否定仍拒绝",()=>{
    const s=createTimeline({...indie,stopLoss:`${indie.stopLoss}，不通宵`},[],"indie-negative-boundary");
    const narrative={scene:"（模拟情景）第1天开始，本幕安排到第6天结束；没有退学或转为全职，每天约2小时，不能把6小时压成一次通宵。",tension:"先试做产品会延后岗位核对，两边都仍有未知。",evidenceIds:[]};
    expect(narrativeMatchesFacts(narrative,s)).toBe(true);
    for(const scene of ["没有不退学的办法，只能退学开发。","不能避免通宵，就连续通宵开发。"])
      expect(narrativeMatchesFacts({...narrative,scene:`（模拟情景）${scene}`},s)).toBe(false);
  });
  it("业余不自动限定周末；只有本人明确周末时才带入检索",()=>{
    expect(buildSearchQueries(indie).join()).not.toContain("周末");
    expect(buildSearchQueries({...indie,decision:"大三用周末做独立开发，还是先准备实习？"}).join()).toContain("周末");
  });
  it("独立开发的收入与用户经验转成需求验证，实习经验转成岗位验证",()=>{
    const evidence=[source("101","一个独立开发者（业余）的个人项目回顾","本人是一名老程序员。我也走上了利用业余时间独立开发的道路。项目倒是做了一些，奈何才疏学浅，没挣到啥钱，但在这个过程中倒是积累了一些经验。"),source("102","我的实习复盘","课内任务完成得差不多，时间充裕了不少，我在12月投递了简历，在各种面试之后入职，刚开始实习时只是要多了解行业，看自己是否适合这一职业。")];
    const ctx=createTimeline(indie,evidence,"indie-domain").decisionContext!;
    expect(ctx.evidenceInfluences?.map(i=>i.side)).toEqual(["optionA","optionB"]);
    expect(ctx.evidenceInfluences![0].adaptation).toMatch(/需求|用户|反馈/);
    expect(ctx.evidenceInfluences![1].adaptation).toMatch(/岗位|简历|门槛/);
    expect(ctx.evidenceInfluences![1].adaptation).not.toMatch(/原型|演示路径/);
    for(const i of ctx.evidenceInfluences!)expect(evidence.find(e=>e.id===i.evidenceId)!.excerpt).toContain(i.quote);
  });
  it("核心诉求不能触发原型改编；考研场景不预设六级听力",()=>{
    const s=createTimeline(postgrad,[source("103","考研二战还是就业","我的核心诉求不清晰，重新思考后发现不执着于深造。")],"exam-not-prototype");
    expect(s.decisionContext!.evidenceInfluences).toHaveLength(0);
    expect(s.decisionContext!.sharedAssumptions.join()).not.toMatch(/听力|阅读等模块|原型|接口/);
  });
  it("数月二战流程可启发代表题摸底，但不能被压缩成短期录取",()=>{
    const e=source("104","一个二战考研人的自述","我二战的流程如下（七月到十二月）：\n规划：每周安排，每日计时\n数学二：课本、刷题、错题再做和复盘。");
    const s=createTimeline(postgrad,[e],"exam-method");
    expect(s.decisionContext!.evidenceInfluences?.[0].mechanism).toBe("diagnosis");
    const audit=auditSingleSource(e,postgrad);expect(audit.kept).toBe(true);
    if(audit.kept)expect(audit.match.diffConditions.join()).toMatch(/数月|七月|准备/);
  });
  it("就业亲历是秋招路线的局部参考，作者同名工具的连续营销不能充当独立经历",()=>{
    const e=source("105","二战后我的找工作经历","我一战结束后找了大概3个月的工作。我投递了简历，面试时被问到经历和岗位是否匹配。二战并没有抹掉求职门槛。");
    const audit=auditSingleSource(e,postgrad);expect(audit.kept).toBe(true);
    if(audit.kept)expect(audit.match.coveredSides).toContain("optionB");
    expect(isPromoOrInstitutionNoise("二战还是就业，我的3个offer","求职精灵","我用求职精灵的职业规划功能梳理方向。系统根据我的背景给出推荐，再用求职精灵做简历诊断，帮我获得面试。")).not.toBeNull();
  });
});
