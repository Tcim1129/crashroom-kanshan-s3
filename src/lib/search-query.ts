import type { UserConstraints } from "./schemas";
import { extractDecisionOptions } from "./premises";

export type UserProfile = {
  role: "在职" | "在校学生" | "备考/求职中" | "未说明";
  schedule: "业余/周末" | "全职/脱产" | "短期冲刺" | "未说明";
  budgetTier: "零预算" | "低预算" | "中等预算" | "较高预算";
  teamMode: "独自推进" | "有队友/搭档" | "未说明";
  optionA: string;
  optionB: string;
};

export function extractUserProfile(constraints: UserConstraints): UserProfile {
  const options = extractDecisionOptions(constraints);
  const rawDecisionText = [constraints.decision, options.optionA, options.optionB].join(" ");
  const cleanTags = (constraints.supportTags ?? [])
    .map((t) => t.replace(/在读\/在职/gu, ""))
    .join(" ");
  const cleanStop = constraints.stopLoss.replace(/不退学不裸辞/gu, "");
  const full = [rawDecisionText, cleanStop, cleanTags].join(" ");

  const decisionStudent = /大一|大二|大三|大四|本科|研究生|六级|四级|保研|夏令营|期末|必修课|学校|校园|大学生|在校|实习/u.test(rawDecisionText);
  const decisionInService = !/刚辞职|已辞职|已经辞职|目前无业/u.test(rawDecisionText) && /在职|上班|打工|原岗位|下班|工作[一二三四五六七八九十\d]+年/u.test(rawDecisionText);
  const isInService = decisionInService || (!decisionStudent && /在职|上班|打工|原岗位|晋升|下班|工作[一二三四五六七八九十\d]+年|辞职|裸辞/u.test(full));
  const isStudent = decisionStudent || (!isInService && /大一|大二|大三|大四|本科|研究生|六级|四级|保研|夏令营|期末|必修课|退学|学校|校园|大学生/u.test(full));
  const isJobOrExam = /二战|考研|秋招|春招|应届|校招/u.test(full);
  const role: UserProfile["role"] = decisionInService
    ? "在职"
    : decisionStudent
      ? "在校学生"
      : isInService
        ? "在职"
        : isStudent
          ? "在校学生"
          : isJobOrExam
            ? "备考/求职中"
            : "未说明";

  const isWeekendOrSpare = /周末|下班|业余|兼职|课余/u.test(rawDecisionText) || (/周末|下班|业余|兼职/u.test(full) && !/暑假|寒假/u.test(rawDecisionText));
  const isFullTime = /全职|全脱产|脱产/u.test(full) && !/不(?:能|要|打算)?(?:全职|裸辞|脱产)/u.test(full);
  const isShortSprint = (constraints.horizonDays !== undefined && constraints.horizonDays <= 14) ||
    /[一二三四五六七八九十\d]+\s*天/u.test(constraints.decision);
  const schedule: UserProfile["schedule"] = isWeekendOrSpare
    ? "业余/周末"
    : isFullTime
      ? "全职/脱产"
      : isShortSprint
        ? "短期冲刺"
        : "未说明";

  const budgetTier: UserProfile["budgetTier"] =
    constraints.budgetCny === 0
      ? "零预算"
      : constraints.budgetCny <= 1000
        ? "低预算"
        : constraints.budgetCny <= 10000
          ? "中等预算"
          : "较高预算";

  const teamMode: UserProfile["teamMode"] = /没有队友|没有团队|独自|单人|一个人/u.test(full) ? "独自推进" : /有队友|组队|搭档|团队/u.test(full)
    ? "有队友/搭档"
    : /独自|单人|一个人/u.test(full)
      ? "独自推进"
      : "未说明";

  return { role, schedule, budgetTier, teamMode, optionA: options.optionA, optionB: options.optionB };
}

export function isPresetDecision(constraints: UserConstraints) {
  const text = constraints.decision;
  return (
    (/黑客松|hackathon/iu.test(text) && /六级|考试/u.test(text)) ||
    (/大三/u.test(text) && /独立开发/u.test(text)) ||
    (/在职/u.test(text) && /独立开发/u.test(text)) ||
    (/考研|二战/u.test(text) && /就业|求职|秋招|春招/u.test(text))
  );
}

/**
 * Person-aware search query builder: NEVER forces "大三" or "全职" or "大学生" onto users who didn't say so!
 */
export function searchQuery(constraints: UserConstraints) {
  const profile = extractUserProfile(constraints);
  const text = constraints.decision;

  // The two sides, including their real subjects, survive all query construction.
  const cleanSide = (s: string) =>
    s
      .normalize("NFKC")
      .replace(/[0-9零一二两三四五六七八九十百千万]+\s*(?:小时|分钟|天|周|月|年|元|块)/gu, " ")
      .replace(/优先准备|优先|后的|内的/gu," ")
      .replace(/[？?，,。！!：:（）()“”"']+/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 38);

  const tokens: string[] = [];
  if (profile.role === "在职") tokens.push("在职");
  else if (profile.role === "在校学生") tokens.push("大学生");
  if (profile.schedule === "业余/周末") tokens.push(scheduleSearchTerms(constraints,profile));
  const budgetRelevant = constraints.category === "项目选择" || /独立开发|副业|创业|工具|产品|外包|报班/u.test(text);
  if (budgetRelevant && (profile.budgetTier === "零预算" || profile.budgetTier === "低预算")) {
    tokens.push("低成本");
  }
  tokens.push(cleanSide(profile.optionA));
  if (cleanSide(profile.optionB) !== cleanSide(profile.optionA)) {
    tokens.push(cleanSide(profile.optionB));
  }
  tokens.push(...decisionSubjects(text).slice(0,4));
  tokens.push("取舍 亲身经历 复盘");
  return tokens.filter(Boolean).join(" ").replace(/\s+/g, " ").trim().slice(0, 120);
}

const subjects = [
  "黑客松", "六级", "四级", "独立开发", "外包", "晋升", "保研", "科研", "夏令营",
  "实习", "二战考研", "考研", "研究生", "读研", "秋招", "春招", "求职", "offer",
  "AI简历工具", "期末", "考公", "跳槽", "创业公司", "国企",
];

/**
 * Shared semantic topic groups used by query-preservation, Zhihu side-coverage,
 * and evidence-influence extraction. Terms inside a group may paraphrase each
 * other (e.g. 「研究生」↔「考研」, 「运营岗 offer」↔「秋招/签约/求职」), while
 * mutually-exclusive pairs (四级≠六级, 春招≠秋招) remain strictly separated.
 */
export const TOPIC_SYNONYM_GROUPS: ReadonlyArray<readonly string[]> = [
  ["二战考研", "二战"],
  ["考研", "研究生", "读研", "考硕", "硕研", "复试", "调剂"],
  ["保研", "推免", "夏令营"],
  ["科研", "论文", "实验室", "课题"],
  ["黑客松", "hackathon", "编程比赛", "竞赛"],
  ["六级", "cet6", "cet-6"],
  ["四级", "cet4", "cet-4"],
  ["考公", "公务员", "考编", "事业编", "选调"],
  ["独立开发", "个人开发", "独立产品", "工具站", "小程序", "saas"],
  ["AI简历工具", "简历工具"],
  ["外包", "接单", "私活"],
  ["秋招", "校招"],
  ["春招"],
  ["offer", "签约", "签offer", "三方", "入职", "求职", "就业", "找工作", "应聘", "运营岗", "产品岗", "研发岗", "技术岗", "职能岗"],
  ["实习"],
  ["跳槽", "换工作", "离职", "裸辞", "转行", "转岗"],
  ["创业公司", "创业", "初创"],
  ["国企", "央企", "体制内"],
  ["晋升", "升职", "留任", "涨薪"],
  ["期末", "必修课", "绩点", "课程"],
];

export function matchedTopicGroups(text: string): Array<readonly string[]> {
  const lower = text.normalize("NFKC").toLowerCase();
  return TOPIC_SYNONYM_GROUPS.filter((group) =>
    group.some((term) => lower.includes(term.toLowerCase())),
  );
}

export function matchedTopicTerms(text: string): string[] {
  return [...new Set(matchedTopicGroups(text).flat())];
}

const CORE_FILLER_WORDS = new Set([
  "全力", "已经", "拿到", "一个", "一家", "这个", "那个", "自己", "目前", "现在", "继续", "优先", "准备",
  "推进", "开始", "发展", "选择", "方案", "方向", "机会", "问题", "学习", "工作", "生活", "日常", "本专业",
]);

/**
 * Fallback noun/topic extractor when a side does not hit any predefined topic
 * group. Replaces raw `slice(-4)` (which sliced fragments like 「业研究生」).
 */
export function extractCoreTerms(side: string): string[] {
  const cleaned = side
    .normalize("NFKC")
    .replace(/[0-9零一二两三四五六七八九十百千万]+\s*(?:小时|分钟|天|周|月|年|元|块)/gu, " ")
    .replace(/(?:全力|已经|拿到|一个|一家|这个|那个|本专业|要不要|是否|优先准备|优先|先|继续|准备|推进|直接|干脆|留在|跳到|去做|去|做|签|考|冲|的|了|和|与|把|给|等)/gu, " ")
    .trim();
  const chunks = cleaned
    .split(/[^a-zA-Z0-9\u4e00-\u9fff]+/u)
    .map((c) => c.trim())
    .filter((c) => c.length >= 2 && !CORE_FILLER_WORDS.has(c));
  const out = new Set<string>();
  for (const chunk of chunks) {
    if (/^[a-zA-Z0-9]+$/.test(chunk)) {
      out.add(chunk.toLowerCase());
      continue;
    }
    out.add(chunk);
    if (chunk.length >= 4) {
      for (const stem of [chunk.slice(0, 2), chunk.slice(0, 3), chunk.slice(-2), chunk.slice(-3)]) {
        if (stem.length >= 2 && !CORE_FILLER_WORDS.has(stem)) out.add(stem);
      }
    }
  }
  return [...out];
}

export function decisionSubjects(text: string) {
  const lower = text.normalize("NFKC").toLowerCase();
  return subjects
    .filter((word) => lower.includes(word.toLowerCase()))
    .filter((word) => word !== "考研" || !lower.includes("二战考研"));
}

/** A refinement is optional. Losing a concrete side is worse than a longer query. */
export function queryPreservesDecision(query: string, constraints: UserConstraints) {
  const options = extractDecisionOptions(constraints);
  const lowerQuery = query.normalize("NFKC").toLowerCase();
  const compactQuery = lowerQuery.replace(/\s+/gu, "");
  for (const side of [options.optionA, options.optionB]) {
    const groups = matchedTopicGroups(side);
    if (groups.length > 0) {
      if (!groups.some((group) => group.some((term) => lowerQuery.includes(term.toLowerCase())))) {
        return false;
      }
    } else {
      const coreTerms = extractCoreTerms(side);
      if (coreTerms.length > 0 && !coreTerms.some((term) => compactQuery.includes(term.toLowerCase()))) {
        return false;
      }
    }
  }
  const original = `${constraints.decision} ${options.optionA} ${options.optionB}`;
  for (const [a, b] of [["四级", "六级"], ["春招", "秋招"]]) {
    if (original.includes(a) && !original.includes(b) && query.includes(b)) return false;
    if (original.includes(b) && !original.includes(a) && query.includes(a)) return false;
  }
  return true;
}

function scheduleSearchTerms(c:UserConstraints,p:UserProfile){
  return /周末/u.test(`${c.decision} ${(c.supportTags??[]).join(" ")}`)?"周末 业余":p.role==="在校学生"?"课余 业余":"业余";
}

export function buildSearchQueries(c: UserConstraints, combined=searchQuery(c)) {
  const p=extractUserProfile(c);
  const prefix=[p.role==="在职"?"在职":p.role==="在校学生"?"大学生":"",p.schedule==="业余/周末"?scheduleSearchTerms(c,p):""].filter(Boolean).join(" ");
  const sideQuery=(side:string)=>{
    const head=side.split(/[，,；;]/u)[0];
    const sideSubjects=decisionSubjects(head);
    const expandedSubjects=[...new Set(sideSubjects.flatMap(s=>/^(?:研究生|读研)$/u.test(s)?["考研",s]:[s]))];
    const cleaned=head.replace(/[\d]+\s*(?:天|小时|元)(?:后|内)?/gu," ").replace(/^(?:优先准备|优先|先|继续|准备|用周末和低预算|后|的|内)+/u,"").trim();
    const hint=/六级|四级|考研|研究生|读研|考试/u.test(head)?"考前准备 真题":/黑客松|竞赛|比赛/u.test(head)?"个人参赛 准备过程":"";
    return `${prefix} ${expandedSubjects.length?expandedSubjects.join(" "):cleaned.slice(0,38)} ${hint} 亲身经历 复盘`.trim().replace(/\s+/gu," ");
  };
  return [...new Set([combined,sideQuery(p.optionA),sideQuery(p.optionB)])].slice(0,3);
}

const promoOrNoisePattern = /报名入口|扫码报名|开放报名|报名截止|本次活动|参赛指南|百万奖金|投融资直通车|最后\s*\d+\s*天|正式开赛|落地.{0,12}社区|教育咨询|交流群.{0,6}\d{5,}|绿群|月入\s*\d+k?\+|亲测靠谱|AI普惠特性|百度秒哒|官方报名|限时免费领/iu;

export function isPromoOrInstitutionNoise(title: string, author: string, excerpt: string): string | null {
  const combined = `${title} ${author} ${excerpt}`;
  const brandMentions=author.length>=2?excerpt.split(author.trim()).length-1:0;
  if(brandMentions>=2&&/功能|诊断|系统根据|规划功能|智能推荐/u.test(excerpt)&&!/踩坑|被骗|退费|不推荐|投诉|没效果/u.test(excerpt))return "作者同名服务的连续功能推荐，存在推广利益，不能作独立求职或备考经历证据";
  const courseSignals=[/新东方|培训机构|校区/u,/专属.{0,6}学管|学管老师/u,/同步回放|专属语料|随时答疑|主讲老师/u,/我报.{0,12}班|课程.{0,15}(?:节奏|贴合|惊喜)/u].filter(p=>p.test(combined)).length;
  if(courseSignals>=2&&!/踩坑|被骗|退费|不推荐|投诉|没效果|后悔报/u.test(excerpt))return "含连续培训课程推荐与服务卖点，疑似推广，不能作独立决策证据";
  if (/教育咨询|培训机构|官方号|赛事组委会|播客|教育$|培训$|就业课$|求职课$|培训班$|招生/u.test(author)) {
    return "发布者偏向机构/咨询号，非个人当事经历";
  }
  if(/六级|四级|备考|真题/u.test(title)&&/\.cn|\.com|https?:/iu.test(excerpt)&&/主阵地换|主要用的|效率拉满|神器|推荐.{0,12}平台|我实际用到的.{0,8}功能|我把复盘挪到|错题自动记录/u.test(`${title} ${excerpt}`)&&!/踩坑|被骗|退费|不推荐|投诉|没效果|后悔/u.test(excerpt))return "以备考平台或工具推荐为主，含导流内容，不能作独立备考经历证据";
  if (/报名入口|扫码报名|开放报名|报名截止|本次活动|参赛指南|百万奖金|投融资直通车|最后\s*\d+\s*天|正式开赛|落地.{0,12}社区/iu.test(combined)) {
    return "属于赛事/活动宣传通稿，非个人复盘";
  }
  if (/交流群.{0,6}\d{5,}|绿群|月入\s*\d+k?\+|亲测靠谱|AI普惠特性|百度秒哒|可以注册个.{0,20}试试|注册个.{0,12}(?:试试|体验)|小钱不断|副业月入.{0,8}万|保姆级.{0,6}变现/iu.test(combined)) {
    return "属于引流/产品推广软文，缺少可靠条件参照";
  }
  if (promoOrNoisePattern.test(combined)) {
    return "偏宣传或模板化推广内容";
  }
  return null;
}

export function selfReportCandidate(title: string, excerpt: string, author = "") {
  if (isPromoOrInstitutionNoise(title, author, excerpt)) return false;
  if(/我结合.{0,30}(?:趋势|命题)|给你讲透|一次.{0,8}讲清|整理.{0,16}(?:PDF|MP3|资料)/iu.test(`${title} ${excerpt}`)&&!/我.{0,18}(?:参加|考了|考过|做了|备考时|练过|踩坑|失分|错了)/u.test(excerpt))return false;
  const text = `${title} ${excerpt}`;
  return /我(?:的|在|是|曾|当|就|做|从|读|大|已|开始|选择|参加|会|没有|今年|去年|当时|平时|接触|干|试|写|投|买|辞|用|花)|我们.{0,6}(?:组|做|参加|选)|本人|亲身|那年|我的.{0,12}(?:经历|复盘)|两个.{0,4}生第一次|白天上班/u.test(text);
}
