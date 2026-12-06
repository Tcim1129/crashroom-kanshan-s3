import { describe, expect, it } from "vitest";
import { buildEvidenceInfluences } from "../src/lib/evidence-influence";
import { cases } from "../scripts/gate0/prototype";
import type { ZhihuEvidence } from "../src/lib/schemas";

const constraints=cases[0].constraints;
const evidence=(excerpt:string):ZhihuEvidence=>({id:"zhihu:direct-fixture",title:"个人经历复盘",author:"合成测试作者",url:"https://zhuanlan.zhihu.com/p/123",excerpt,excerptKind:"provider_search_excerpt",selfReportCandidate:true,disclaimer:"公开个人经历参考，不代表必然发生；接口摘要不等于原帖全文，自述真实性未经独立核实。"});
const map=(label:string,excerpt:string)=>buildEvidenceInfluences(constraints,{optionA:label,optionB:"暂缓投入"},[{...evidence(excerpt),title:`${label}个人经历复盘`}]);

describe("摘要到验证机制的直接回归",()=>{
  it.each([
    ["六级备考","老师给我整理写作翻译考点与通用模板。"],
    ["六级备考","写作翻译素材和通用模板很重要，大家要提前准备。"],
    ["黑客松","这次比赛获奖名单已经公布，报名时间另行通知。"],
    ["六级备考","今天我给你讲解六级命题趋势，把重点一次讲清。"],
  ])("没有可迁移自述时不生成来源前提：%s",(label,excerpt)=>{
    expect(map(label,excerpt)).toEqual([]);
  });
  it.each([
    ["六级备考","我做完一套真题才发现听力错题最多，后来精听并逐题复盘。","diagnosis",/限时作答|错因/],
    ["跨专业二战考研","我考研先刷专业课真题，做完才发现概念不熟，后来整理错因。","diagnosis",/限时作答|错因/],
    ["黑客松","接下来一个月，我一个人把DEMO打磨成了能演示的产品。","preparation_gap",/试跑|最小交付/],
    ["独立开发","我先砍掉外围页面，只保留原型的核心流程再继续测试。","scope",/核心范围|卡点/],
    ["独立开发","我做了一个工具，但没人用，目标用户和需求一直不清楚。","feedback",/使用者|真实需求/],
    ["秋招求职","我投递一个岗位后，按面试追问重新修改简历。","requirements",/岗位门槛|材料差距/],
    ["黑客松","我没看报名条件，后来发现资格不符合。","requirements",/真实书面硬性要求/],
    ["黑客松","我赶工到最后发现时间不够，只能留下部分结果。","time_pressure",/耗时|底线/],
    ["黑客松","我当时准备时间充裕，整个过程很顺利。","capacity_baseline",/充裕准备/],
  ] as const)("%s 的经历转为 %s",(label,excerpt,mechanism,question)=>{
    const result=map(label,excerpt);expect(result).toHaveLength(1);
    expect(result[0].mechanism).toBe(mechanism);expect(result[0].userQuestion).toMatch(question);
    expect(excerpt).toContain(result[0].quote);expect(result[0].evidenceId).toBe("zhihu:direct-fixture");
    expect(result[0].side).toBe("optionA");
  });
  it("coveredSides 限定另一侧，分类不偷换成两边相同风险",()=>{
    const item={...evidence("我做完一套真题才发现听力错题最多，后来精听复盘。"),conditionMatch:{relevanceLevel:"partial" as const,sameConditions:["主题相关"],diffConditions:[],missingInfo:[],referenceQuote:"我做完一套真题",referenceTakeaway:"只参考验证方法",analysisKind:"rule_based" as const,coveredSides:["optionB" as const]}};
    const result=buildEvidenceInfluences(constraints,{optionA:"黑客松",optionB:"六级备考"},[item]);
    expect(result).toHaveLength(1);expect(result[0]).toMatchObject({side:"optionB",mechanism:"diagnosis"});
  });
  it("考研与签offer、跳槽创业与留国企的真实个人取舍片段能进入双侧证据链（2026-12-05）",()=>{
    const offerPost={
      ...evidence("我当年秋招签了互联网运营offer，考研复习到十一月发现时间被切碎，后来对照三方违约条款和专业课进度才做决定。"),
      id:"zhihu:offer-vs-grad",
      title:"秋招已经签了offer,该不该放弃考研?",
    };
    const both=buildEvidenceInfluences(
      {...constraints,category:"求职",decision:"我大四，纠结是全力备考本专业研究生，还是先签已经拿到的互联网运营岗 offer？"},
      {optionA:"全力备考本专业研究生",optionB:"签已经拿到的互联网运营岗 offer"},
      [offerPost],
    );
    expect(both.map(i=>i.side)).toEqual(["optionA","optionB"]);
    expect(both.every(i=>i.evidenceId==="zhihu:offer-vs-grad")).toBe(true);
    const startupPost={
      ...evidence("我29岁那年从国企跳槽去了创业公司做运营，入职后发现职责边界和试用期考核比预期硬得多。"),
      id:"zhihu:startup-switch",
      title:"在国企工作五年，跳槽去创业公司是什么体验",
    };
    const career=buildEvidenceInfluences(
      {...constraints,category:"求职",decision:"我在国企工作五年，纠结是跳到一家创业公司做运营负责人，还是留在国企等晋升？"},
      {optionA:"跳到一家创业公司做运营负责人",optionB:"留在国企等晋升"},
      [startupPost],
    );
    expect(career.map(i=>i.side)).toEqual(["optionA","optionB"]);
    // Process/friction sentences must outrank outcome/salary flexing sentences when both appear in the same excerpt.
    const mixedPost={
      ...evidence("可3个月后，我成功拿到了大厂运营岗的Offer，薪资是我当初考研预期的1.5倍。但当时秋招签offer后同时考研，我的复习时间被彻底切碎，三方违约风险和心态压力很大。"),
      id:"zhihu:process-first",
      title:"秋招签offer与考研复盘",
    };
    const picked=buildEvidenceInfluences(
      {...constraints,category:"求职",decision:"纠结全力备考本专业研究生还是签互联网运营岗 offer？"},
      {optionA:"全力备考本专业研究生",optionB:"签互联网运营岗 offer"},
      [mixedPost],
    );
    expect(picked[0]?.quote).toContain("切碎");
    expect(picked[0]?.quote).not.toContain("1.5倍");
  });
});
