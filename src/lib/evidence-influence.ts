import { z } from "zod";
import type { UserConstraints, ZhihuEvidence } from "./schemas";
import { authorConditions } from "./conditions";
import type { Timeline } from "./contracts";
import { matchedTopicTerms } from "./search-query";

export const evidenceInfluenceSchema=z.strictObject({
  id:z.string().max(180),evidenceId:z.string().max(150),side:z.enum(["optionA","optionB"]),
  mechanism:z.enum(["preparation_gap","scope","diagnosis","feedback","requirements","time_pressure","capacity_baseline"]),
  quote:z.string().min(4).max(240),lesson:z.string().max(180),adaptation:z.string().max(220),
  userQuestion:z.string().max(200),conditionCaveat:z.string().max(220),
});
export type EvidenceInfluence=z.infer<typeof evidenceInfluenceSchema>;
export function recommendPremise(state:Timeline){
  const available=(state.premises??[]).filter(p=>p.userStatus!=="not_applicable");
  const unknown=available.filter(p=>p.userStatus==="unknown");
  const run=state.runs[state.activeRunId];
  const hours={optionA:0,optionB:0};
  for(const h of run?.history??[])if(h.choice.targetSide==="optionA"||h.choice.targetSide==="optionB")hours[h.choice.targetSide]+=Math.abs(h.choice.resourceDelta.timeHours);
  const side=hours.optionB>hours.optionA?"optionB":"optionA";
  const preferred=(state.decisionContext?.evidenceInfluences??[]).find(i=>i.side===side);
  const label=state.decisionOptions?.[side]??state.decisionContext?.options[side].label;
  return unknown.find(p=>p.statement===preferred?.userQuestion)??unknown.find(p=>label&&p.statement.includes(label.slice(0,20)))??unknown[0]??available[0];
}
type Options={optionA:string;optionB:string};
const words=["黑客松","六级","四级","考研","科研","保研","实习","求职","外包","独立开发","晋升","期末","简历","产品","开发"];

const FRICTION_SIGNAL = /违约|三方|时间|精力|压力|纠结|卡|错题|复习|进度|面试|改.{0,4}简历|门槛|试用期|切碎|权衡|代价|风险|跟不上|落差|取舍|冲突|顾此失彼|条款|加班|熬夜|犹豫|难度/u;
const OUTCOME_FLEX = /薪资|年薪|月入|逆袭|成功拿到|翻倍|\d+(?:\.\d+)?倍|上岸了|拿到大厂|拿到腾讯|拿到阿里/u;
function pickBestProcessQuote(candidates: string[]): string | undefined {
  if (candidates.length <= 1) return candidates[0];
  let best = candidates[0];
  let bestScore = -999;
  for (const s of candidates) {
    let score = 0;
    if (FRICTION_SIGNAL.test(s)) score += 5;
    if (OUTCOME_FLEX.test(s) && !FRICTION_SIGNAL.test(s)) score -= 5;
    else if (OUTCOME_FLEX.test(s)) score -= 2;
    if (s.length >= 16 && s.length <= 120) score += 1;
    if (score > bestScore) { bestScore = score; best = s; }
  }
  return best;
}

/** A quote supports a transferable question, not a claim about the user or an
 * invented official rule. This mapping is frozen before either route begins. */
export function buildEvidenceInfluences(c:UserConstraints,options:Options,evidence:ZhihuEvidence[]):EvidenceInfluence[]{
  const result:EvidenceInfluence[]=[];
  const usedEvidenceIds=new Set<string>();
  for(const side of ["optionA","optionB"] as const){
    const label=options[side];
    const terms=[...new Set([...words.filter(t=>label.includes(t)),...matchedTopicTerms(label)])];
    // Prefer an evidence item not already consumed by the other side, then fall back to shared posts covering both sides.
    const ordered=[...evidence.filter(e=>!usedEvidenceIds.has(e.id)),...evidence.filter(e=>usedEvidenceIds.has(e.id))];
    for(const item of ordered){
      const hay=`${item.title} ${item.excerpt}`.toLowerCase();
      const contestAlias=/黑客松|竞赛|比赛/u.test(label)&&/比赛|参赛/u.test(item.title);
      if(item.conditionMatch?.coveredSides ? !item.conditionMatch.coveredSides.includes(side) : !terms.some(t=>hay.includes(t.toLowerCase()))&&!contestAlias)continue;
      const sentences=item.excerpt.split(/[。！？!?；;\n]/u).map(s=>s.trim()).filter(s=>s.length>=8);
      const duration=authorConditions(item.excerpt).durations[0];
      const isExam=/六级|四级|考研|研究生|读研|考硕|考公|考编|考试|备考|期末/u.test(label);
      const isBuild=/独立开发|开发|产品|黑客松|竞赛|比赛|小程序|网站|工具/u.test(label);
      const isJob=!isBuild&&/实习|求职|秋招|春招|校招|就业|岗位|运营岗|产品岗|研发岗|技术岗|offer|签约|入职|跳槽|国企|体制内|晋升|升职|创业公司|简历|投递/iu.test(label);
      const notLecture=(s:string)=>!/给你讲|结合.{0,18}(?:趋势|命题)|一次讲清|获奖名单|另行通知/u.test(s);
      const scopeQuote=sentences.find(s=>/DEMO|原型|核心功能|核心流程|最小(?:版本|流程|产品)|(?:功能|提交|交付|任务)范围|砍掉.{0,8}(?:功能|页面)|打磨.{0,8}(?:产品|DEMO)/iu.test(s)&&/我|自己|当时|后来|于是|接下来/u.test(s));
      let diagnosisQuote=sentences.find(s=>/我|起初做真题|做的第一项任务/u.test(s)&&/真题|精听|错题|错因|阅读|听力|限时|刷题|专业课/u.test(s)&&/做|练|刷|复盘|精听|错|挣扎|痛点|批改|定位|不熟|不明白/u.test(s)&&notLecture(s));
      if(isExam&&!diagnosisQuote){
        const anchor=item.excerpt.search(/(?:我|本人)[^\n。]{0,30}(?:二战|考研|备考)[^\n。]{0,25}(?:流程|复习|刷题|规划)/u);
        const context=anchor<0?"":item.excerpt.slice(anchor,anchor+240).trimEnd();
        if(/刷题|错题|复盘|真题|数学|专业课/u.test(context))diagnosisQuote=context;
      }
      const examTradeoffQuote=pickBestProcessQuote(sentences.filter(s=>notLecture(s)&&/我|我的|本人|当年|那年|当时|后来|自己|毕业/u.test(s)&&/考研|读研|研究生|放弃考研|备考|复习|复试|调剂|二战/u.test(s)&&/offer|秋招|工作|签约|毁约|三方|精力|进度|心态|放弃|选择|代价|压力|时间|上岸|落榜/iu.test(s)));
      const jobQuote=pickBestProcessQuote(sentences.filter(s=>notLecture(s)&&/我|我的|本人|于是|入学|刚开始实习|当年|那年|当时|后来|身边|毕业|岁/u.test(s)&&/投递|面试|改.{0,4}简历|岗位|刚开始实习|找工作|offer|签约|签了|毁约|三方|入职|跳槽|国企|创业公司|晋升|降薪|涨薪|试用期|辞职|离职/iu.test(s)));
      const productFeedbackQuote=sentences.find(s=>/我|项目|产品|网站|论坛|工具/u.test(s)&&/没挣|没赚|没人用|收入|目标用户|流量|需求/u.test(s)&&/做|开发|关闭|少|不|没|有限/u.test(s));
      const rulesQuote=sentences.find(s=>/我.{0,20}(?:没看|遗漏|不符合).{0,15}(?:报名条件|提交要求|资格)|(?:报名条件|提交要求|资格).{0,12}(?:不符合|遗漏|没看)/u.test(s));
      const feedbackQuote=sentences.find(s=>/我.{0,30}(?:没人用|没收到反馈|投递没回复|尾款|验收|客户新增)/u.test(s));
      const pressureQuote=sentences.find(s=>/我.{0,40}(?:来不及|时间不够|熬夜|赶工|返工)/u.test(s)&&!/没有.{0,8}(?:熬夜|赶工|返工)|不.{0,5}来不及/u.test(s));
      const comfortableQuote=sentences.find(s=>/(?:准备|时间|预算).{0,8}(?:充裕|充足|足够)|过程很顺利/u.test(s)&&!/(?:不|并非).{0,5}(?:充裕|充足|足够|顺利)/u.test(s));
      let mechanism:EvidenceInfluence["mechanism"],quote:string,lesson:string,adaptation:string,userQuestion:string;
      if(isExam&&diagnosisQuote){
        mechanism="diagnosis";quote=diagnosisQuote;
        if(/^.{0,12}建议/u.test(quote)){
          const self=quote.search(/我(?:们)?|本人/u);if(self>=0)quote=quote.slice(self);
        }
        lesson="答主分享了摸底查漏的做法，具体分数和进度以你自己测出来的为准";
        adaptation="先安排一次计时小摸底，后续只补自己卡壳的地方，不盲目估分";
        userQuestion=`我还缺「${label.slice(0,35)}」最近一次限时作答和错因，还不清楚短板在哪`;
      }else if(isExam&&examTradeoffQuote){
        mechanism="preparation_gap";quote=examTradeoffQuote;
        lesson="答主经历过类似的两难，可参考他的权衡角度，具体怎么选还是看你的底数";
        adaptation="把备考进度摸底和另一边的时间/违约红线分开理清，先拿到自己的底数";
        userQuestion=`我还没摸清「${label.slice(0,30)}」现在的真实备考进度，以及两头兼顾的底线`;
      }else if(isJob&&jobQuote){
        mechanism="requirements";quote=jobQuote;
        const hasOfferOrSwitch=/offer|签约|毁约|三方|跳槽|国企|创业公司|晋升/iu.test(`${label} ${jobQuote}`);
        lesson=hasOfferOrSwitch?"答主提到了求职或 offer 里的现实考量，可以拿来对照自己的条款和门槛":"可以参考答主核对岗位和改简历的思路，具体门槛看你要投的岗位";
        adaptation=hasOfferOrSwitch?`先核清「${label.slice(0,26)}」的具体条款、岗位门槛和切换代价，再用现有经历逐项对照`:`先盯一个真实目标岗位核对门槛，再用现有经历改简历或试做一题${/课程|必修课/u.test(`${label} ${c.stopLoss}`)?"，顺手看下和课程撞不撞时间":""}`;
        userQuestion=hasOfferOrSwitch?`我还没核清「${label.slice(0,28)}」的关键条款、岗位门槛和切换代价`:`我还没核清「${label.slice(0,30)}」的真实岗位门槛和材料差距`;
      }else if(duration&&isBuild){
        mechanism="preparation_gap";quote=duration.quote;lesson=`对方准备了${duration.label}，前期积累不能直接照搬`;
        adaptation=`先盘清「${label.slice(0,25)}」手头已经做好的部分，再把这轮范围缩到一条能演示的核心路径`;
        userQuestion=`我还没实际试跑「${label.slice(0,30)}」，不清楚离最小交付还差多少`;
      }else if(isBuild&&scopeQuote){
        mechanism="scope";quote=scopeQuote;lesson="可以参考对方砍功能、保核心的思路，但速度得按自己的来";
        adaptation="先把第一次投入缩成一条能跑通的核心路径，下一幕再专门查卡点";
        userQuestion=`我还没动手试做「${label.slice(0,35)}」的核心范围，卡点还不清楚`;
      }else if(isBuild&&productFeedbackQuote){
        mechanism="feedback";quote=productFeedbackQuote;lesson="做出来和有人愿意用是两回事，早点找真人试比埋头加功能更重要";
        adaptation="把做小流程和找真实用户分开验证，先做出最小试作再找人试";
        userQuestion=`我还没确认「${label.slice(0,28)}」能找到谁试用、真实需求和试作成本`;
      }else if(rulesQuote){
        mechanism="requirements";quote=rulesQuote;lesson="答主踩过没看清报名或提交要求的坑";
        adaptation="动手前先把白纸黑字的资格和提交要求翻一遍";
        userQuestion=`我还没翻过「${label.slice(0,35)}」的真实书面硬性要求`;
      }else if(feedbackQuote){
        mechanism="feedback";quote=feedbackQuote;lesson="外部回应慢或不顺很常见，最好提前留个低成本试探步骤";
        adaptation="先做个低成本小试探拿外部反馈，别一下子把筹码全压进去";
        userQuestion=`我还缺「${label.slice(0,35)}」的一条真实外部反馈或验收依据`;
      }else if(pressureQuote){
        mechanism="time_pressure";quote=pressureQuote;lesson="答主后期赶工压力很大，提前拆小步骤能避免踩你的熬夜底线";
        adaptation="把任务拆到每天上限里，宁可少做一块也别靠通宵硬补";
        userQuestion=`我还没实测过「${label.slice(0,35)}」最小一步要花多久，会不会挤爆底线`;
      }else if(comfortableQuote){
        mechanism="capacity_baseline";quote=comfortableQuote;lesson="答主是在时间资源比较宽裕的前提下顺下来的，得对照下你自己的条件";
        adaptation="先核对你的时间和资源能不能撑起这一步，再决定步子迈多大";
        userQuestion=`我还没确认「${label.slice(0,32)}」有没有答主那么宽裕的充裕准备条件`;
      }else continue;
      const caveats=[...(item.conditionMatch?.diffConditions??[]),...(item.conditionMatch?.missingInfo.slice(0,2)??[])];
      result.push({id:`influence-${side}-${result.length+1}`,evidenceId:item.id,side,mechanism,quote:quote.slice(0,240),lesson,adaptation,userQuestion,conditionCaveat:(caveats.join("；")||"原帖条件和你不完全一样，主要参考思路").slice(0,220)});
      usedEvidenceIds.add(item.id);
      break;
    }
  }
  return result;
}
