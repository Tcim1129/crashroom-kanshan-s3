import type { FilteredCandidateNote, SourceConditionMatch, UserConstraints, ZhihuEvidence } from "./schemas";
import { extractCoreTerms, extractUserProfile, isPromoOrInstitutionNoise, matchedTopicTerms, type UserProfile } from "./search-query";
import { authorConditions } from "./conditions";
import { makeDecisionContext } from "./decision-context";
import { extractDecisionOptions } from "./premises";

const genericWords = new Set([
  "经历", "复盘", "取舍", "选择", "建议", "经验", "分享", "个人", "亲身", "方法", "问题", "时间", "预算",
  "如何", "怎么", "要不要", "是否", "还是", "优先", "准备", "推进", "保留", "继续", "开始", "发展", "机会",
  "项目", "学习", "工作", "生活", "日常", "方案", "方向", "成本", "低成本", "副业", "创业",
]);

function extractDomainTerms(text: string): string[] {
  const normalized = text
    .normalize("NFKC")
    .replace(/[0-9零一二两三四五六七八九十百千万]+\s*(?:小时|分钟|天|周|月|年|元|块)/gu, " ");
  const chunks = normalized.split(/[^a-zA-Z0-9\u4e00-\u9fff]+/u).filter((w) => w.length >= 2);
  const terms = new Set<string>();
  for (const w of chunks) {
    const lw = w.toLowerCase();
    if (!genericWords.has(lw)) terms.add(lw);
    // Add meaningful 2-char Chinese domain terms (e.g. 六级, 考研, 秋招, 保研, 实习, 外包, 教材)
    if (w.length >= 3) {
      for (const kw of [
        "黑客松", "六级", "四级", "考试", "独立开发", "程序员", "写代码", "工具站", "网站", "小程序", "软件", "开发",
        "晋升", "考研", "研究生", "读研", "二战", "秋招", "春招", "校招", "实习", "offer", "签约", "运营",
        "跳槽", "创业公司", "国企", "保研", "科研", "夏令营", "外包", "接单", "二手", "教材", "校园", "全栈", "产品", "原型", "简历", "AI",
      ]) {
        if (w.toLowerCase().includes(kw.toLowerCase())) terms.add(kw.toLowerCase());
      }
    }
  }
  for (const syn of matchedTopicTerms(text)) {
    const ls = syn.toLowerCase();
    if (!genericWords.has(ls)) terms.add(ls);
  }
  if (terms.size <= 1) {
    for (const core of extractCoreTerms(text)) {
      if (!genericWords.has(core.toLowerCase())) terms.add(core.toLowerCase());
    }
  }
  return [...terms];
}

function pickBestReferenceSentence(excerpt: string, domainTerms: string[]): string {
  const cleaned = excerpt.replace(/\s+/g, " ").trim();
  const sentences = cleaned
    .split(/(?<=[。！？!?；;])/u)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);
  if (!sentences.length) return cleaned.slice(0, 150);

  let best = sentences[0];
  let bestScore = -999;
  for (const s of sentences) {
    let score = 0;
    const low = s.toLowerCase();
    for (const t of domainTerms) if (low.includes(t)) score += 3;
    if (/我|我们|两个|白天|周末|复赛|冲突|熬夜|上线|收入|翻车|毁约|时间|预算|砍掉/u.test(s)) score += 2;
    if (/美金|几毛钱|成的是零|没赚到|失败|冲突|路演|淘汰|拖尾款|卡在|超时|UV|广告|压力|不够/u.test(s)) score += 4;
    if(/真题|精听|错因|打磨|DEMO|原型|正确率|定位|返工/iu.test(s))score+=5;
    if(/我.{0,20}(?:后悔|发现|放弃|失误|保证|花了|每天|一天)|代价|取舍|赶工|没时间/u.test(s))score+=5;
    if(/^(?:四级考试总结|四级考试在|六级考试在)|^\d{4}[.年/-]|\d{1,2}[.月]\d{1,2}日?记录|昨天.{0,12}考试结束/u.test(s))score-=15;
    if (/^(?:分享个|先交代背景|大家好|作为一个|这两天|以下是我|先说背景)/u.test(s)) score -= 6;
    if (s.length < 18) score -= 2;
    if (s.length > 180) score -= 1;
    if (score > bestScore) {
      bestScore = score;
      best = s;
    }
  }
  return best.length > 180 ? `${best.slice(0, 176)}…` : best;
}

export function auditSingleSource(
  item: ZhihuEvidence,
  constraints: UserConstraints,
  profile: UserProfile = extractUserProfile(constraints),
): { kept: true; match: SourceConditionMatch; score: number } | { kept: false; reason: string } {
  const noiseReason = isPromoOrInstitutionNoise(item.title, item.author, item.excerpt);
  if (noiseReason) return { kept: false, reason: noiseReason };

  const text = `${item.title} ${item.excerpt}`;
  const lower = text.toLowerCase();

  const termsA = extractDomainTerms(profile.optionA);
  const termsB = extractDomainTerms(profile.optionB);
  const allTerms = [...new Set([...termsA, ...termsB])];

  // Special semantic guard: software/indie-dev queries MUST match software/code/web/app/product terms, NOT PPT gig or offline vision clinic!
  const userIsTechBuild = /独立开发|小程序|全栈|黑客松|hackathon|原型|外包|写代码|软件|SaaS|开发/iu.test(
    `${constraints.decision} ${profile.optionA} ${profile.optionB}`,
  );
  const sourceHasTechBuild = /独立开发|程序员|写代码|代码|开发|黑客松|hackathon|vibe coding|网站|工具站|小程序|saas|uniapp|前端|后端|全栈|原型|软件|app|外包|接单|技术栈|接口/iu.test(text);
  const sourceHasOffTopicBusiness = /视力矫正|近视|信用卡催收|接PPT单|发传单|代取快递|刷单/iu.test(text);

  if (sourceHasOffTopicBusiness && userIsTechBuild) {
    return { kept: false, reason: "领域不符（原帖为非软件开发类的线下/接单副业）" };
  }

  const cet6 = /英语六级|六级|\bcet[-\s]?6\b/iu;
  function sideHits(label: string, terms: string[]) {
    if (cet6.test(label)) return cet6.test(text.normalize("NFKC")) ? ["六级"] : [];
    const hits = terms.filter(term => lower.includes(term));
    if(/实习|求职|秋招|春招|校招|就业|岗位|运营岗|产品岗|研发岗|技术岗|offer|签约|入职|跳槽|简历|投递/iu.test(label)&&!/独立开发|做.{0,8}工具/u.test(label)&&/我.{0,50}(?:找工作|投递|面试|简历|入职|应聘|签.{0,4}offer|拿.{0,4}offer|跳槽)|我的.{0,12}(?:实习|求职|offer)|实习的经历/iu.test(text)&&!hits.length)hits.push("求职经历");
    return hits;
  }
  const hitsA = sideHits(profile.optionA, termsA);
  const hitsB = sideHits(profile.optionB, termsB);
  const totalDomainHits = new Set([...hitsA, ...hitsB]).size;

  // Reject candidates that match ZERO domain terms of either option!
  if (totalDomainHits === 0 && !(userIsTechBuild && sourceHasTechBuild)) {
    return { kept: false, reason: "与你的两种具体做法均缺少直接主题交集，避免硬凑" };
  }

  // If user is asking specifically about indie software dev, require actual tech/product relevance (not generic career pep-talk)
  if (/独立开发/u.test(constraints.decision) && !sourceHasTechBuild) {
    return { kept: false, reason: "原帖未涉及软件/网站独立开发实践，仅属泛副业或泛职业讨论" };
  }

  const sameConditions: string[] = [];
  const diffConditions: string[] = [];
  const missingInfo: string[] = [];
  if(/跨专业|跨考/u.test(constraints.decision))missingInfo.push("跨专业的具体目标、前置科目与报考资格是否相同，摘要不足以证明，仍需核对");
  if(([profile.optionA,profile.optionB].some(label=>/秋招/u.test(label)))&&!/秋招/u.test(text)&&(hitsA.includes("求职经历")||hitsB.includes("求职经历")))missingInfo.push("仅能作求职主题参考；原帖是否对应秋招及当前招聘窗口尚未确认");

  // 1. Domain overlap
  if (hitsA.length > 0 && hitsB.length > 0) {
    sameConditions.push(`摘要同时提到「${hitsA[0]}」与「${hitsB[0]}」，不等于经历了相同取舍`);
  } else if (hitsA.length > 0) {
    sameConditions.push(`主题同样涉及「${hitsA.slice(0, 2).join(" / ")}」`);
  } else if (hitsB.length > 0) {
    sameConditions.push(`主题同样涉及「${hitsB.slice(0, 2).join(" / ")}」`);
  } else if (sourceHasTechBuild) {
    sameConditions.push("同属技术/产品开发类个人实践");
  }

  // 2. Role comparison (ONLY from explicit author mentions!)
  const author = authorConditions(item.excerpt);
  const authorInService = Boolean(author.employed);
  const authorStudent = Boolean(author.student);
  if (authorInService) {
    if (profile.role === "在职") sameConditions.push("同为在职状态，需要兼顾本职工作");
    else if (profile.role === "在校学生") diffConditions.push("作者为在职人士，与你在校学生处境不同");
  } else if (authorStudent) {
    if (profile.role === "在校学生") sameConditions.push("同为在校学生背景");
    else if (profile.role === "在职") diffConditions.push("作者为在校学生，与你在职处境不同");
  } else {
    missingInfo.push("作者当前身份（在职或在校），摘要未明确交代");
  }

  // 3. Schedule & time-horizon comparison
  const authorSpare = Boolean(author.spare);
  const authorFullTime = Boolean(author.fullTime);
  const authorLongTerm = Boolean(author.longTerm);
  const authorSprint = Boolean(author.sprint);

  if (authorSpare) {
    if (profile.schedule === "业余/周末") sameConditions.push("同样利用下班/周末业余时间推进");
    else if (profile.schedule === "全职/脱产") diffConditions.push("作者仅用业余时间推进，而你考虑全职/脱产投入");
  } else if (authorFullTime) {
    if (profile.schedule === "全职/脱产") sameConditions.push("同为全职/脱产推进节奏");
    else if (profile.schedule === "业余/周末") diffConditions.push("作者是全职/裸辞投入，而你只在周末业余试水");
  }
  const context=makeDecisionContext(constraints,extractDecisionOptions(constraints));
  for(const duration of author.durations){
    const sides=(["optionA","optionB"] as const).filter(side=>(side==="optionA"?hitsA:hitsB).length);
    const exceeded=sides
      .map(side=>({side,goal:context.options[side],window:context.options[side].deadlineDays??constraints.horizonDays}))
      .filter((entry):entry is {side:"optionA"|"optionB";goal:typeof context.options.optionA;window:number}=>Boolean(entry.window&&duration.minDays>entry.window));
    if(exceeded.length===2&&exceeded[0].window===exceeded[1].window){
      diffConditions.push(`作者自述准备${duration.label}；你本轮设定仅有${exceeded[0].window}天，不能直接照搬其准备条件`);
    }else{
      for(const entry of exceeded){
        diffConditions.push(`作者自述准备${duration.label}；你这一侧「${entry.goal.label.slice(0,22)}」仅有${entry.window}天，不能直接照搬其准备条件`);
      }
    }
    if(sides.some(side=>!(context.options[side].deadlineDays??constraints.horizonDays))){
      missingInfo.push(`作者自述准备${duration.label}；你给的是${constraints.timeHours}小时总投入，准备跨度未说明，不能认定相同`);
    }
  }
  if (authorLongTerm && !author.durations.length && (constraints.horizonDays ?? 30) <= 30 && constraints.timeHours <= 48) {
    diffConditions.push("作者自述长期持续投入；你设定的是短期准备窗口");
  } else if (authorSprint && profile.schedule === "短期冲刺") {
    sameConditions.push("同样面临极短时间窗口下的集中交付压力");
  }
  const dailyQuote=author.assertions.find(s=>/(?:每天|一天|日均).{0,12}\d+(?:\.\d+)?\s*小时/u.test(s));
  if(dailyQuote){
    const hours=Number(dailyQuote.match(/(?:每天|一天|日均).{0,12}?(\d+(?:\.\d+)?)\s*小时/u)?.[1]);
    if(hours>0&&((constraints.dailyHours&&hours>constraints.dailyHours)||hours>constraints.timeHours))diffConditions.push(`作者自述每天约 ${hours} 小时；你${constraints.dailyHours?`每天约 ${constraints.dailyHours} 小时`:`本轮共 ${constraints.timeHours} 小时`}，投入强度不同`);
  }

  // 4. Team vs Solo comparison
  const authorTeam = Boolean(author.team);
  const authorSolo = Boolean(author.solo);
  if (authorTeam) {
    if (profile.teamMode === "独自推进") diffConditions.push("作者为多人组队合作，而你目前独自推进");
    else if (profile.teamMode === "有队友/搭档") sameConditions.push("同样有队友协作分担");
    else missingInfo.push("作者自述多人协作；你尚未说明协作条件");
  } else if (authorSolo && profile.teamMode === "独自推进") {
    sameConditions.push("同为单人独自推进");
  } else if (!author.support) {
    missingInfo.push("是否有人协作或外部支援，摘要未交代");
  }
  if(author.support){
    if(profile.teamMode==="独自推进")diffConditions.push("作者有老师、学管或辅导支持；你设定独自推进，不能默认得到同等外援");
    else missingInfo.push("作者有老师或辅导支持；你是否具备同等条件尚未说明");
  }
  const artifactQuote=author.assertions.find(s=>/我.{0,30}(?:带着.{0,12}(?:项目|作品)|已有.{0,12}(?:DEMO|原型|作品)|做(?:了|好).{0,12}(?:DEMO|原型))/iu.test(s));
  if(artifactQuote&&hitsA.length&&["competition","product"].includes(context.options.optionA.kind)&&!context.options.optionA.hasArtifact)missingInfo.unshift("原帖已带着DEMO或作品推进；你尚未说明现有产物，不能默认相同起点");
  if(artifactQuote&&hitsB.length&&["competition","product"].includes(context.options.optionB.kind)&&!context.options.optionB.hasArtifact)missingInfo.unshift("原帖已带着DEMO或作品推进；你尚未说明现有产物，不能默认相同起点");

  // 5. Hard bottom-line conflict (e.g. author pulled all-nighters vs user's "不通宵")
  if (/熬夜|通宵|加班加点/u.test(text) && /不通宵|不熬夜|保留.{0,6}休息/u.test(constraints.stopLoss)) {
    diffConditions.push("作者通过连续熬夜赶工推进，与你「不通宵」的硬底线冲突");
  }

  // 6. Missing budget & missing Side B coverage (honest gaps!)
  if (!author.assertions.some(s=>/(?:我.{0,12}(?:花了|花费|投入|预算|成本)|^在职状态.{0,30}投入).{0,16}(?:元|块|美金|美元|预算|零成本)/u.test(s))) {
    missingInfo.push("实际资金投入与隐性费用，原摘要未交代");
  }
  if(/(?:我|自己).{0,20}(?:写了|开发了|做了).{0,25}(?:工具|产品|网站)/u.test(item.excerpt)&&/https?:|\.cn|\.com/u.test(item.excerpt)) missingInfo.push("作者介绍自有产品，存在推广利益；其效果与收入未经独立核实");
  const clipLabel = (s: string, max: number) =>
    s.length <= max ? s : `${s.slice(0, max - 1).replace(/[，,、；;：:\s]+$/u, "")}…`;
  if (hitsA.length > 0 && hitsB.length === 0) {
    missingInfo.push(`是否同时兼顾「${clipLabel(profile.optionB, 22)}」及相互挤压，摘要未提及`);
  } else if (hitsB.length > 0 && hitsA.length === 0) {
    missingInfo.push(`原帖未覆盖你另一边「${clipLabel(profile.optionA, 22)}」的冲突情况`);
  }

  // Ensure at least one honest missing-info reminder (excerpt != full post)
  if (missingInfo.length === 0) {
    missingInfo.push("接口仅提供公开摘要片段，完整前因后果与个人基础需点开原帖核对");
  }

  const referenceQuote = pickBestReferenceSentence(item.excerpt, allTerms);
  const relevanceLevel: "high" | "partial" =
    hitsA.length > 0 && hitsB.length > 0 && sameConditions.length >= 2 && diffConditions.length === 0 ? "high" : "partial";

  const referenceTakeaway =
    diffConditions.length > 0
      ? `可对照原片段中的实际过程，但务必扣掉差异条件（${diffConditions[0]}），不要直接照搬结论。`
      : `这只是局部经历参考；未交代的条件仍未知，请核对它是否支持你当前要验证的具体前提。`;

  const score =
    totalDomainHits * 4 +
    sameConditions.length * 3 -
    diffConditions.length +
    (relevanceLevel === "high" ? 3 : 0);

  return {
    kept: true,
    score,
    match: {
      relevanceLevel,
      sameConditions: sameConditions.slice(0, 4),
      diffConditions: diffConditions.slice(0, 4),
      missingInfo: missingInfo.slice(0, 4),
      referenceQuote,
      referenceTakeaway,
      analysisKind: "rule_based",
      coveredSides: [...(hitsA.length ? ["optionA" as const] : []), ...(hitsB.length ? ["optionB" as const] : [])],
      conditionQuotes: [...new Set([...author.durations.map(d=>d.quote),artifactQuote,author.support,author.employed,author.student,dailyQuote,author.solo,author.team,author.spare,author.fullTime,author.longTerm].filter((s):s is string=>Boolean(s)))].slice(0,4).map(s=>s.slice(0,200)),
    },
  };
}

export function filterAndAuditEvidence(
  items: ZhihuEvidence[],
  constraints: UserConstraints,
): { kept: ZhihuEvidence[]; filteredOutNotes: FilteredCandidateNote[] } {
  const profile = extractUserProfile(constraints);
  const scored: { item: ZhihuEvidence; score: number; idx: number }[] = [];
  const filteredOutNotes: FilteredCandidateNote[] = [];

  items.forEach((item, idx) => {
    const audited = auditSingleSource(item, constraints, profile);
    if (!audited.kept) {
      filteredOutNotes.push({
        title: item.title.replace(/\s*-\s*知乎$/, "").slice(0, 80),
        author: item.author.slice(0, 40),
        reason: audited.reason,
      });
      return;
    }
    scored.push({
      item: { ...item, conditionMatch: audited.match },
      score: audited.score,
      idx,
    });
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const seenAuthors = new Set<string>();
  const seenTitles = new Set<string>();
  const normTitle = (title: string) =>
    title.replace(/\s*-\s*知乎$/u, "").replace(/[\s？?！!。，,：:（）()「」""''·]+/gu, "").toLowerCase();
  const kept: ZhihuEvidence[] = [];
  // Reserve the best available reference for each side before filling remaining slots.
  const reserved=["optionA","optionB"].map(side=>scored.find(e=>e.item.conditionMatch?.coveredSides?.includes(side as "optionA"|"optionB"))).filter((e):e is typeof scored[number]=>Boolean(e));
  const pool = [...reserved, ...scored];
  // Pass 1: distinct authors AND distinct question/article titles to avoid side-by-side identical titles.
  for (const entry of pool) {
    const authorKey = entry.item.author.trim().toLowerCase();
    const titleKey = normTitle(entry.item.title);
    if (seenAuthors.has(authorKey) || (titleKey && seenTitles.has(titleKey))) continue;
    seenAuthors.add(authorKey);
    if (titleKey) seenTitles.add(titleKey);
    kept.push(entry.item);
    if (kept.length >= 4) break;
  }
  // Pass 2: if fewer than 2 distinct-title posts exist, allow another author under the same question.
  if (kept.length < 2) {
    for (const entry of pool) {
      const authorKey = entry.item.author.trim().toLowerCase();
      if (seenAuthors.has(authorKey)) continue;
      seenAuthors.add(authorKey);
      kept.push(entry.item);
      if (kept.length >= 2) break;
    }
  }

  return { kept, filteredOutNotes: filteredOutNotes.slice(0, 10) };
}
