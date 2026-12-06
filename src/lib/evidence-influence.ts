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
        lesson="片段提供备考过程或学习操作线索；不把其中建议、分数与方法效果当作本人已验证事实";
        adaptation="本轮先安排可计时、可批改的小份摸底；后续只对已记录的问题追加练习，不凭空设定通过或提分";
        userQuestion=`我还缺少「${label.slice(0,35)}」最近一次限时作答与错因记录，当前薄弱环节尚不明确`;
      }else if(isExam&&examTradeoffQuote){
        mechanism="preparation_gap";quote=examTradeoffQuote;
        lesson="片段记录了当事人在备考与现实选项间的过程经验；不把作者的选择或结果当作你的必然走向";
        adaptation="把备考进度核对与另一侧的时间或违约边界分开列清；先用一次限时摸底拿到自己的底数，不预设上岸或放弃结果";
        userQuestion=`我还缺少「${label.slice(0,30)}」当前真实备考进度与两头兼顾时的硬边界核对`;
      }else if(isJob&&jobQuote){
        mechanism="requirements";quote=jobQuote;
        const hasOfferOrSwitch=/offer|签约|毁约|三方|跳槽|国企|创业公司|晋升/iu.test(`${label} ${jobQuote}`);
        lesson=hasOfferOrSwitch?"片段提供当事人在岗位、offer 或职业变动中的现实考量；不迁移作者行业、录用机会或结果":"只迁移岗位核对和材料试投的方法，不迁移作者行业、录用机会或结果";
        adaptation=hasOfferOrSwitch?`先核清「${label.slice(0,26)}」的具体条款、岗位门槛、毁约或切换代价，再用现有经历逐项对照；不预设外部回应或后续结果`:`先核对一个真实目标岗位的门槛，再用现有经历修改简历或试做代表任务${/课程|必修课/u.test(`${label} ${c.stopLoss}`)?"，同时检查与课程的时间冲突":""}；不预设投递有回复`;
        userQuestion=hasOfferOrSwitch?`我还没有核清「${label.slice(0,28)}」的关键条款、真实岗位门槛与切换代价`:`我还没有核清「${label.slice(0,30)}」的一项真实岗位门槛和现有材料差距`;
      }else if(duration&&isBuild){
        mechanism="preparation_gap";quote=duration.quote;lesson=`作者准备了${duration.label}，其已有产物与准备期不能直接迁移`;
        adaptation=`先核对「${label.slice(0,25)}」当前已有产物，再把本轮范围收窄到一条可演示路径；不把作者${duration.label}的成果压缩成用户几小时必得`;
        userQuestion=`我还没有用一次实际试跑确认「${label.slice(0,30)}」当前产物距离最小交付的差距`;
      }else if(isBuild&&scopeQuote){
        mechanism="scope";quote=scopeQuote;lesson="作者的原型或范围收缩过程可作参考，其完成速度不能直接套用";
        adaptation="把初次投入限定为一个可检查的核心路径；下一幕对这份产物做边界复查，尚未构建时不能跳到修复或提交";
        userQuestion=`我还没用最小试做核清「${label.slice(0,35)}」的核心范围和当前卡点`;
      }else if(isBuild&&productFeedbackQuote){
        mechanism="feedback";quote=productFeedbackQuote;lesson="作者做出产品与获得用户或收入是不同事实，不能从作品数量推断变现";
        adaptation="把可操作的小流程与真实需求分开验证；本轮先做最小试作、记录可触达使用者及待验证需求，不把模拟试用写成已有付费用户或收入";
        userQuestion=`我还没确认「${label.slice(0,28)}」可触达的使用者、真实需求与最小试作成本`;
      }else if(rulesQuote){
        mechanism="requirements";quote=rulesQuote;lesson="作者明确提到了自己遗漏的资格或提交要求";
        adaptation="只引出核对真实书面要求的行动，不虚构本次赛事、考试或岗位的具体规定";
        userQuestion=`我还没核实「${label.slice(0,35)}」与我相关的真实书面硬性要求`;
      }else if(feedbackQuote){
        mechanism="feedback";quote=feedbackQuote;lesson="作者遇到的外部回应或验收问题只是一例，不代表用户必然遇到";
        adaptation="阶段产物与外部认可分开记录；追加投入前安排一项低成本反馈核对，结果保持未知";
        userQuestion=`我还缺少「${label.slice(0,35)}」的一条真实外部反馈或验收依据`;
      }else if(pressureQuote){
        mechanism="time_pressure";quote=pressureQuote;lesson="作者自述存在赶工压力，不能把其违反底线的投入方式迁移过来";
        adaptation="将任务拆到本幕时段和每日上限内，暂停也按固定日历推进，不用通宵弥补差额";
        userQuestion=`我还没实际测过「${label.slice(0,35)}」最小步骤的耗时，是否会挤压底线尚不明确`;
      }else if(comfortableQuote){
        mechanism="capacity_baseline";quote=comfortableQuote;lesson="作者是在时间或资源充裕的条件下顺利推进，不能反写成赶工或失败";
        adaptation="先核对自己的资源与最小任务是否匹配；保留作者的顺利经历，不向其添加没有发生的风险";
        userQuestion=`我尚未确认「${label.slice(0,32)}」是否也具备作者所说的充裕准备条件`;
      }else continue;
      const caveats=[...(item.conditionMatch?.diffConditions??[]),...(item.conditionMatch?.missingInfo.slice(0,2)??[])];
      result.push({id:`influence-${side}-${result.length+1}`,evidenceId:item.id,side,mechanism,quote:quote.slice(0,240),lesson,adaptation,userQuestion,conditionCaveat:(caveats.join("；")||"原帖未覆盖用户当前的全部条件；只迁移验证方法，不迁移结果").slice(0,220)});
      usedEvidenceIds.add(item.id);
      break;
    }
  }
  return result;
}
