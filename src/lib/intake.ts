import type { UserConstraints } from "./schemas";
import { numberValue } from "./actions";
import { goalKind, type GoalKind } from "./decision-context";
import { addDaysIso } from "./horizon";
import { extractDecisionOptions, splitDecisionSentence } from "./premises";

export type IntakeDimension = "baseline" | "timeline" | "budget" | "stoploss" | "choices";

export type IntakeOptionPatch = {
  timeHours?: number;
  dailyHours?: number;
  horizonDays?: number;
  budgetCny?: number;
  stopLoss?: string;
  supportTag?: string;
  topConcern?: string;
};

export type IntakeQuestionOption = {
  label: string;
  factText: string;
  patch?: IntakeOptionPatch;
};

export type IntakeQuestion = {
  id: string;
  dimension: IntakeDimension;
  question: string;
  placeholder?: string;
  options: IntakeQuestionOption[];
};

export type ParsedSpokenIntake = {
  category?: UserConstraints["category"];
  optionA?: string;
  optionB?: string;
  hasExplicitChoices: boolean;
  horizonDays?: number;
  deadlineDate?: string;
  dailyHours?: number;
  timeHours?: number;
  budgetCny?: number;
  budgetMentioned: boolean;
  stopLoss?: string;
  supportTags: string[];
  topConcern?: string;
  hasCurrentBaseline: boolean;
  detectedLabels: string[];
};

export type IntakeSufficiency = {
  ready: boolean;
  score: number;
  missing: IntakeDimension[];
  reason: string;
};

export type IntakeAnalysisResult = {
  extracted: Partial<{
    category: UserConstraints["category"];
    optionA: string;
    optionB: string;
    horizonDays: number;
    deadlineDate: string;
    dailyHours: number;
    timeHours: number;
    budgetCny: number;
    budgetMentioned: boolean;
    stopLoss: string;
    supportTags: string[];
    topConcern: string;
  }>;
  detectedLabels: string[];
  sufficiency: "ready" | "needs_context";
  missing: IntakeDimension[];
  kanshanNote: string;
  questions: IntakeQuestion[];
  generation: "model" | "rule_based";
};

function clampQuarterHours(raw: number): number {
  const safe = Number.isFinite(raw) ? raw : 1;
  const rounded = Math.round(safe * 4) / 4;
  return Math.max(0.25, Math.min(20000, rounded));
}

function parseChineseHours(raw: string): number {
  const clean = raw.trim();
  if (!clean) return 0;
  if (clean === "半") return 0.5;
  const halfMatch = clean.match(/^([0-9]+|[一二两三四五六七八九十]+)\s*个?半$/u);
  if (halfMatch) {
    return numberValue(halfMatch[1]) + 0.5;
  }
  return numberValue(clean);
}

function parseMoneyAmount(numRaw: string, unitRaw?: string): number {
  const base = /^\d+(?:\.\d+)?$/.test(numRaw) ? Number(numRaw) : numberValue(numRaw);
  if (!Number.isFinite(base) || base < 0) return 0;
  const u = (unitRaw ?? "").toLowerCase();
  const mult = u === "万" || u === "w" ? 10000 : u === "千" || u === "k" ? 1000 : 1;
  return Math.max(0, Math.min(1000000, Math.round(base * mult)));
}

function daysUntilNextWeekday(todayIsoStr: string, targetDay: number, nextWeek: boolean): number {
  const parsed = new Date(`${todayIsoStr}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return nextWeek ? 7 : 3;
  const current = parsed.getUTCDay(); // 0=Sun..6=Sat
  const currentMon = current === 0 ? 7 : current; // 1=Mon..7=Sun
  const targetMon = targetDay === 0 ? 7 : targetDay;
  if (nextWeek) {
    return Math.max(1, 7 - currentMon + targetMon);
  }
  const diff = targetMon - currentMon;
  return diff > 0 ? diff : diff + 7;
}

export function inferCategoryFromText(text: string): UserConstraints["category"] | undefined {
  const normalized = text.normalize("NFKC");
  if (/黑客松|hackathon|竞赛|比赛|挑战杯|蓝桥杯|大创|数模|数学建模/iu.test(normalized)) {
    return "竞赛";
  }
  const hasStudy = /考研|二战|保研|夏令营|科研|论文|六级|四级|雅思|托福|考公|考编|期末|读研|留学|刷题|备考|选课|转专业/u.test(normalized);
  const hasJob = /求职|跳槽|转行|转岗|秋招|春招|校招|实习|offer|离职|辞职|裸辞|面试|简历|留原岗|晋升|大厂|创业公司|找工作/iu.test(normalized);
  const hasProject = /副业|外包|接单|独立开发|创业|做产品|小程序|做工具|自媒体|做项目|变现|独立产品/u.test(normalized);
  if (hasProject && !hasStudy) return "项目选择";
  if (hasStudy && hasJob) {
    const studyIdx = normalized.search(/考研|二战|保研|夏令营|科研|论文|六级|四级|雅思|托福|考公|考编|期末|读研|留学/u);
    const jobIdx = normalized.search(/求职|跳槽|转行|秋招|春招|校招|实习|offer|离职|辞职|裸辞|找工作/iu);
    return jobIdx >= 0 && (studyIdx < 0 || jobIdx < studyIdx) ? "求职" : "学习";
  }
  if (hasJob) return "求职";
  if (hasStudy) return "学习";
  if (hasProject) return "项目选择";
  return undefined;
}

function extractHorizonDays(normalized: string, todayIsoStr: string): number | undefined {
  const candidates: number[] = [];

  for (const m of normalized.matchAll(/([0-9]+|[一二两三四五六七八九十]+)\s*天(?:后|内|之内|冲|截止|倒计时|时间|准备|左右|里)/gu)) {
    const n = numberValue(m[1]);
    if (n >= 1 && n <= 1825) candidates.push(n);
  }
  for (const m of normalized.matchAll(/(?:还有|还剩|剩|只剩|距离?.{0,10})\s*([0-9]+|[一二两三四五六七八九十]+)\s*天/gu)) {
    const n = numberValue(m[1]);
    if (n >= 1 && n <= 1825) candidates.push(n);
  }
  for (const m of normalized.matchAll(/([0-9]+|[一二两三四五六七八九十]+)\s*(?:个?周|星期|礼拜)(?:后|内|之内|左右|截止|时间)?/gu)) {
    const prev = normalized.slice(Math.max(0, (m.index ?? 0) - 4), m.index ?? 0);
    if (/每|一$/u.test(prev) && /小时|h/iu.test(normalized.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 12))) {
      continue;
    }
    const n = numberValue(m[1]);
    if (n >= 1 && n <= 104) candidates.push(n * 7);
  }
  if (/半个?月/u.test(normalized)) candidates.push(15);
  for (const m of normalized.matchAll(/([0-9]+|[一二两三四五六七八九十]+)\s*个?月(?:后|内|之内|左右|截止|时间)?/gu)) {
    const prev = normalized.slice(Math.max(0, (m.index ?? 0) - 6), m.index ?? 0);
    if (/工资|薪资|房租|月薪|入职|干了|做了|工作了/u.test(prev)) continue;
    const n = numberValue(m[1]);
    if (n >= 1 && n <= 36) candidates.push(n * 30);
  }
  if (/半年(?:后|内|之内|左右|时间|考|准备)?/u.test(normalized)) candidates.push(180);
  for (const m of normalized.matchAll(/([0-9]+|[一二两三四五六七八九十]+)\s*年(?:后|内|之内|左右|倒计时)/gu)) {
    const prev = normalized.slice(Math.max(0, (m.index ?? 0) - 8), m.index ?? 0);
    if (/在职|工作|毕业|干了|做了|待了|读了|从业|经验|大[一二三四]|研[一二三]/u.test(prev)) continue;
    const n = numberValue(m[1]);
    if (n >= 1 && n <= 5) candidates.push(n * 365);
  }

  const weekdayMap: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
  for (const m of normalized.matchAll(/(这|本|下)个?(?:周|星期|礼拜)([一二三四五六日天])/gu)) {
    candidates.push(daysUntilNextWeekday(todayIsoStr, weekdayMap[m[2]], m[1] === "下"));
  }
  if (/这周末|本周末/u.test(normalized)) {
    candidates.push(daysUntilNextWeekday(todayIsoStr, 0, false));
  } else if (/下周|下星期|下礼拜/u.test(normalized) && candidates.length === 0) {
    candidates.push(7);
  }
  if (/下个?月/u.test(normalized) && !candidates.some((d) => d >= 25)) {
    candidates.push(30);
  }
  if (/月底|本月底/u.test(normalized)) {
    const parsed = new Date(`${todayIsoStr}T00:00:00Z`);
    if (!Number.isNaN(parsed.getTime())) {
      const endOfMonth = new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth() + 1, 0));
      const diff = Math.max(2, Math.round((endOfMonth.getTime() - parsed.getTime()) / 86400000));
      candidates.push(diff);
    }
  }
  if (/暑假|寒假/u.test(normalized) && candidates.length === 0) candidates.push(60);
  if (/秋招|春招/u.test(normalized) && candidates.length === 0) candidates.push(90);
  if (/年底/u.test(normalized) && candidates.length === 0) {
    const parsed = new Date(`${todayIsoStr}T00:00:00Z`);
    if (!Number.isNaN(parsed.getTime())) {
      const endOfYear = new Date(Date.UTC(parsed.getUTCFullYear(), 11, 31));
      const diff = Math.round((endOfYear.getTime() - parsed.getTime()) / 86400000);
      candidates.push(diff >= 7 ? diff : 30);
    }
  }

  if (!candidates.length) return undefined;
  return Math.max(1, Math.min(1825, Math.max(...candidates)));
}

function extractDailyAndTotalHours(normalized: string, horizonDays?: number): { dailyHours?: number; timeHours?: number } {
  let dailyHours: number | undefined;
  let timeHours: number | undefined;

  const dailyMatch =
    normalized.match(/(?:每天|每日|每晚|晚自习|下班后?|工作日|一天)(?:大概|大约|最多|至多|能|只能|可|可以|抽|挤|挤出|腾出|学|投入|安排|花|用|也就|大概能|最多能|只能抽|能抽|每天能){0,3}\s*(半|(?:[0-9]+(?:\.[0-9]+)?|[一二两三四五六七八九十]+)(?:\s*个?半)?)\s*(?:个?小时|h|H)/u)
    ?? normalized.match(/(半|(?:[0-9]+(?:\.[0-9]+)?|[一二两三四五六七八九十]+)(?:\s*个?半)?)\s*(?:个?小时|h|H)\s*(?:\/|每)\s*天/u);

  if (dailyMatch) {
    const val = parseChineseHours(dailyMatch[1]);
    if (val >= 0.25 && val <= 16) {
      dailyHours = Math.round(val * 4) / 4;
    }
  }

  // Weekly pace: e.g. "每周抽 10 小时" / "一周 14h"
  const weeklyMatch = normalized.match(/(?:每周|每星期|一星期|一个?礼拜|一周)(?:大概|大约|最多|至多|能|只能|可|可以|抽|挤|挤出|投入|花|用){0,3}\s*(半|(?:[0-9]+(?:\.[0-9]+)?|[一二两三四五六七八九十]+)(?:\s*个?半)?)\s*(?:个?小时|h|H)/u);
  if (weeklyMatch) {
    const weekly = parseChineseHours(weeklyMatch[1]);
    if (weekly >= 1 && weekly <= 112) {
      if (!dailyHours) {
        dailyHours = Math.max(0.25, Math.min(16, Math.round((weekly / 7) * 4) / 4));
      }
      const weeks = Math.min(2, Math.max(1, (horizonDays ?? 14) / 7));
      timeHours = clampQuarterHours(weekly * weeks);
    }
  }

  // Explicit total hours: e.g. "总共 20 小时" / "一共 16h" / "只剩 12 小时"
  const totalMatch = normalized.match(/(?:总共|一共|合计|共计|只有|只剩|能挤出|能拿出|可投入|总投入|预留)\s*(?:大约|大概|最多|也就|不到)?\s*(半|(?:[0-9]+(?:\.[0-9]+)?|[一二两三四五六七八九十]+)(?:\s*个?半)?)\s*(?:个?小时|h|H)/u);
  if (totalMatch) {
    const idx = totalMatch.index ?? 0;
    const prev = normalized.slice(Math.max(0, idx - 4), idx);
    if (!/每天|每日|每晚|一天|每周/u.test(prev)) {
      const val = parseChineseHours(totalMatch[1]);
      if (val >= 0.25 && val <= 20000) {
        timeHours = clampQuarterHours(val);
      }
    }
  }

  // If user gave dailyHours (or horizonDays with dailyHours) but no explicit total, compute window-aligned hours cleanly!
  if (!timeHours && dailyHours) {
    const windowDays = Math.min(14, horizonDays ?? 14);
    timeHours = clampQuarterHours(dailyHours * windowDays);
  } else if (!timeHours && horizonDays && horizonDays <= 10) {
    timeHours = clampQuarterHours(horizonDays * 2);
  }

  return { dailyHours, timeHours };
}

function extractBudget(normalized: string): { budgetCny?: number; budgetMentioned: boolean } {
  if (/零预算|0\s*预算|不花钱|不想花钱|不掏钱|不花一分钱|0\s*元预算|预算\s*(?:为|是)?\s*0/u.test(normalized)) {
    return { budgetCny: 0, budgetMentioned: true };
  }

  // Guard against salary/penalty/income numbers being mistaken for spendable budget
  const strippedNonBudget = normalized.replace(
    /(?:月薪|年薪|薪资|工资|底薪|涨薪|降薪|时薪|违约金|毁约金|赔偿|赔付|奖金|房租|月供|房贷|负债|欠款|欠债)\s*(?:大约|约|有|是|大概)?\s*[0-9一二两三四五六七八九十百千万.wWkK]+\s*(?:万元|千元|元|块钱|块)?/gu,
    " ",
  );

  // Explicit budget cue before amount: "预算500", "最多花2000块", "手头2万", "手里准备了1.5w预算", "成本800", "报班3000"
  const cueFirst = strippedNonBudget.match(
    /(?:预算(?:上限)?|最多(?:能)?花|能花|愿意花|打算花|计划花|花|掏|投入资金|成本|费用|开销|经费|报班|学费|存款|手头(?:有|能拿出|准备了?|最多|大概)?|手里(?:有|能拿出|准备了?|最多|大概)?|准备了)\s*(?:大约|大概|约|在|也就|最多|不超过|至多|一共|总共)?\s*([0-9]+(?:\.[0-9]+)?|[一二两三四五六七八九十百千]+)\s*(万|w|W|千|k|K)?\s*(?:元|块钱|块)?/u,
  );
  if (cueFirst) {
    const hasUnit = Boolean(cueFirst[2]) || /(?:元|块钱|块)/u.test(cueFirst[0]);
    const isStrongCue = /预算|最多(?:能)?花|能花|报班|学费|成本|存款|经费/u.test(cueFirst[0]);
    // Avoid matching "花 2 小时" as 2 RMB!
    const afterText = strippedNonBudget.slice((cueFirst.index ?? 0) + cueFirst[0].length, (cueFirst.index ?? 0) + cueFirst[0].length + 4);
    if (!/^(?:个?小时|分钟|天|周|月|年|h|H)/u.test(afterText) && (hasUnit || isStrongCue)) {
      const amount = parseMoneyAmount(cueFirst[1], cueFirst[2]);
      if (amount > 0) return { budgetCny: amount, budgetMentioned: true };
    }
  }

  // Amount followed by money unit or w/k + budget hint: "500块以内", "2000元预算", "1.5w预算"
  const unitFirst = strippedNonBudget.match(
    /([0-9]+(?:\.[0-9]+)?|[一二两三四五六七八九十百千]+)\s*(?:(万|w|W|千|k|K)\s*(?:元|块钱|块)?(?=\s*(?:预算|以内|以下|左右|成本|经费|试水|封顶|左右|[，,。；;\s]|$))|(万|w|W|千|k|K)?\s*(?:元|块钱|块)(?:\s*(?:以内|以下|左右|预算|成本|经费|试水|封顶))?)/u,
  );
  if (unitFirst) {
    const idx = unitFirst.index ?? 0;
    const afterText = strippedNonBudget.slice(idx + unitFirst[0].length, idx + unitFirst[0].length + 6);
    const prevChar = idx > 0 ? strippedNonBudget[idx - 1] : "";
    const unitScale = unitFirst[2] ?? unitFirst[3];
    const isClassifier = unitFirst[0].endsWith("块") && !unitScale && (prevChar === "第" || /^(?:整|时间|时段|精力|空闲|盲区|短板|内容|方向|模块|领域)/u.test(afterText));
    if (!isClassifier) {
      const amount = parseMoneyAmount(unitFirst[1], unitScale);
      if (amount > 0) return { budgetCny: amount, budgetMentioned: true };
    }
  }

  return { budgetMentioned: false };
}

function extractStopLoss(normalized: string): string | undefined {
  const nonQuestion = normalized.replace(/(?:要不要|该不该|是不是|有没有|能不能)/gu, "");
  const parts: string[] = [];
  if (/(?:不|别|不能|绝不|怕|担心|避免).{0,4}(?:通宵|熬夜)|保证睡眠|不透支身体/u.test(nonQuestion)) parts.push("不通宵熬夜");
  if (/(?:不|别|不能|绝不|不想|怕|避免).{0,4}(?:借钱|负债|贷款|网贷)/u.test(nonQuestion)) parts.push("不借钱负债");
  if (/(?:不|别|不能|绝不|不想|怕).{0,4}(?:裸辞|辞职)|保住(?:主业|本职|工作|饭碗)|不影响(?:主业|本职|工作)/u.test(nonQuestion)) parts.push("不裸辞，保住主业");
  if (/(?:不|别|不能|绝不|怕|担心|影响).{0,6}(?:挂科|期末|绩点|GPA)|不退学|保住(?:绩点|GPA|必修|学业|期末)/iu.test(nonQuestion)) parts.push("不挂科，保住学业");
  if (/不超预算|不多花钱|不花大钱|不报高价班|不乱花钱/u.test(nonQuestion)) parts.push("不超预算");

  const explicit = nonQuestion.match(/(?:底线(?:是)?|红线(?:是)?|绝对不能|绝不能)[：:\s]*([^，,。；;！？!?]{3,36})/u);
  if (explicit) {
    const clause = explicit[1].trim();
    if (clause && !parts.some((p) => clause.includes(p) || p.includes(clause))) {
      parts.push(clause);
    }
  }

  if (!parts.length) return undefined;
  return `${parts.slice(0, 3).join("，")}。`;
}

function extractSupportTags(normalized: string): string[] {
  const tags: string[] = [];
  if (/大[一二三四]|研[一二三]|在校|学生|上课|课业|期末|宿舍/u.test(normalized)) tags.push("课余抽空");
  else if (/在职|上班|打工人|下班|全职工作|有工作|本职|工作[了\d一二三四五六七八九十]|职场/u.test(normalized)) tags.push("下班后推进");
  if (/一个人|独自|单干|自己做|没队友/u.test(normalized)) tags.push("独自推进");
  else if (/队友|组队|搭档|团队|合伙/u.test(normalized)) tags.push("有队友协作");
  if (/存款不多|没存款|缺钱|经济压力|房贷|房租|手头紧|资金紧/u.test(normalized)) tags.push("预算敏感");
  if (/家人|父母|对象|照顾家里|孩子|带娃/u.test(normalized)) tags.push("需兼顾家人");
  return tags;
}

function extractTopConcern(normalized: string): string | undefined {
  const m = normalized.match(/(?:最怕|最担心|就怕|怕的是|一直担心|顾虑的是|最顾虑)\s*([^，,。；;！？!?]{3,36})/u);
  if (!m) return undefined;
  return m[1].trim().replace(/^[的是：:]+/u, "").slice(0, 40) || undefined;
}

export function parseSpokenDecision(text: string, todayIsoStr: string): ParsedSpokenIntake {
  const clean = text.trim().replace(/\s+/g, " ");
  const normalized = clean.normalize("NFKC");
  const category = inferCategoryFromText(normalized);
  const split = splitDecisionSentence(clean);
  const hasYn = /(?:要不要|是否|该不该).{2,}/u.test(clean);
  const options = clean.length >= 4
    ? extractDecisionOptions({ decision: clean, category: category ?? "学习" })
    : undefined;
  const isFallbackDefaultOption = Boolean(
    options && /^(?:集中推进竞赛最小可演示原型|推进新项目最小验证版|转向新岗位\/机会冲刺准备|全力冲刺当前备考\/学习目标)$/u.test(options.optionA),
  );
  const hasExplicitChoices = Boolean(split || hasYn || (options && !isFallbackDefaultOption));

  const horizonDays = extractHorizonDays(normalized, todayIsoStr);
  const deadlineDate = horizonDays ? addDaysIso(todayIsoStr, horizonDays) : undefined;
  const { dailyHours, timeHours } = extractDailyAndTotalHours(normalized, horizonDays);
  const { budgetCny, budgetMentioned } = extractBudget(normalized);
  const stopLoss = extractStopLoss(normalized);
  const supportTags = extractSupportTags(normalized);
  const topConcern = extractTopConcern(normalized);

  const hasCurrentBaseline =
    /大[一二三四]|研[一二三]|博士|应届|毕业|在职|工作\s*[0-9一二两三四五六七八九十]+\s*年|全职|脱产|裸辞|转行|跨考|二战|已经|已有|做过|考过|拿了|拿到|保底|offer|原型|初稿|真题|模考|分数|绩点|存款|月薪|收入|粉丝|客户|导师|实习经历|课业重|基础/iu.test(normalized);

  const detectedLabels: string[] = [];
  if (category) detectedLabels.push(category);
  if (horizonDays) detectedLabels.push(`${horizonDays} 天内`);
  if (dailyHours && timeHours) detectedLabels.push(`每天 ${dailyHours}h · 共 ${timeHours}h`);
  else if (timeHours) detectedLabels.push(`共 ${timeHours}h`);
  else if (dailyHours) detectedLabels.push(`每天 ${dailyHours}h`);
  if (budgetMentioned && budgetCny !== undefined) {
    detectedLabels.push(budgetCny === 0 ? "零预算" : `预算 ¥${budgetCny}`);
  }
  if (stopLoss) detectedLabels.push(`底线：${stopLoss.replace(/。$/u, "").slice(0, 16)}`);
  if (topConcern) detectedLabels.push(`顾虑：${topConcern.slice(0, 14)}`);
  if (supportTags.length) detectedLabels.push(supportTags.slice(0, 2).join(" / "));

  return {
    ...(category ? { category } : {}),
    ...(options && hasExplicitChoices ? { optionA: options.optionA, optionB: options.optionB } : {}),
    hasExplicitChoices,
    ...(horizonDays ? { horizonDays, deadlineDate } : {}),
    ...(dailyHours ? { dailyHours } : {}),
    ...(timeHours ? { timeHours } : {}),
    ...(budgetMentioned && budgetCny !== undefined ? { budgetCny } : {}),
    budgetMentioned,
    ...(stopLoss ? { stopLoss } : {}),
    supportTags,
    ...(topConcern ? { topConcern } : {}),
    hasCurrentBaseline,
    detectedLabels,
  };
}

export function assessIntakeSufficiency(
  decision: string,
  parsed: ParsedSpokenIntake,
  manualOverrides?: { time?: boolean; budget?: boolean; deadline?: boolean; stopLoss?: boolean },
): IntakeSufficiency {
  const clean = decision.trim();
  const hasChoices = parsed.hasExplicitChoices;
  const hasTimeline = Boolean(parsed.horizonDays || parsed.dailyHours || parsed.timeHours || manualOverrides?.time || manualOverrides?.deadline);
  const hasBaseline = parsed.hasCurrentBaseline;
  const hasStakes = Boolean(parsed.budgetMentioned || parsed.stopLoss || parsed.topConcern || manualOverrides?.budget || manualOverrides?.stopLoss);

  const missing: IntakeDimension[] = [];
  if (!hasChoices) missing.push("choices");
  if (!hasBaseline) missing.push("baseline");
  if (!hasTimeline) missing.push("timeline");
  if (!hasStakes) missing.push("stoploss");

  const score = 4 - missing.length;
  // Ready when >= 3 of 4 anchors are present, OR >= 2 anchors and user already wrote a concrete paragraph (>= 26 chars) with baseline + choices.
  const ready = score >= 3 || (score >= 2 && clean.length >= 26 && hasChoices && (hasBaseline || hasTimeline));

  if (ready) {
    return { ready: true, score, missing, reason: "背景够具体了，可以直接找知乎经历并开演。" };
  }
  const missingNames: Record<IntakeDimension, string> = {
    choices: "具体要比较哪两个做法",
    baseline: "你目前的阶段或进度",
    timeline: "大概有多少时间和截止节点",
    budget: "手头预算或成本上限",
    stoploss: "最怕踩的坑或不能碰的底线",
  };
  const topMissing = missing.slice(0, 2).map((m) => missingNames[m]).join("、");
  return {
    ready: false,
    score,
    missing,
    reason: `目前信息偏少（还没提到${topMissing}），直接演容易太空。花 5 秒点 2–3 下补实，故事会贴近你很多。`,
  };
}

function primaryKindForFallback(decision: string, category?: UserConstraints["category"]): GoalKind {
  const detected = goalKind(decision);
  if (detected !== "other") return detected;
  if (category === "竞赛") return "competition";
  if (category === "求职") return "job";
  if (category === "项目选择") return "product";
  return "exam";
}

export function buildFallbackIntakeQuestions(
  decision: string,
  parsed: ParsedSpokenIntake,
  missing: IntakeDimension[],
): IntakeQuestion[] {
  const kind = primaryKindForFallback(decision, parsed.category);
  const questions: IntakeQuestion[] = [];

  if (missing.includes("baseline") || questions.length === 0) {
    if (kind === "job" || kind === "promotion") {
      questions.push({
        id: "q-baseline",
        dimension: "baseline",
        question: "你现在处于什么阶段？",
        options: [
          { label: "在职骑驴找马", factText: "目前在职，打算业余准备。", patch: { supportTag: "下班后推进" } },
          { label: "应届生/刚毕业", factText: "目前是应届生，正赶校招窗口。", patch: { supportTag: "课余抽空" } },
          { label: "已有保底 offer", factText: "手里已经有一个保底 offer，在犹豫要不要继续冲。" },
          { label: "已离职/空窗期", factText: "目前处于离职空窗期，需要尽快定去向。" },
        ],
      });
    } else if (kind === "product" || kind === "freelance") {
      questions.push({
        id: "q-baseline",
        dimension: "baseline",
        question: "这件事你目前做到哪一步了？",
        options: [
          { label: "刚有想法，还没动手", factText: "目前还在想法阶段，还没做出原型。" },
          { label: "有最小原型，还没用户", factText: "已经搭出最小原型，但还没拿到真实用户反馈。" },
          { label: "已有零星收入/客户", factText: "已经有少量客户或收入，在纠结要不要加码。" },
          { label: "在职想试水副业", factText: "目前有全职工作，只能下班抽空试水。", patch: { supportTag: "下班后推进" } },
        ],
      });
    } else if (kind === "competition") {
      questions.push({
        id: "q-baseline",
        dimension: "baseline",
        question: "比赛项目目前做到哪一步了？",
        options: [
          { label: "还没写代码，刚定题", factText: "目前刚定下方向，还没搭出可跑原型。" },
          { label: "有半成品，还没联调完", factText: "已经搭出核心页面，但接口和演示还没跑顺。" },
          { label: "独自参赛，时间很碎", factText: "目前独自推进，课余时间比较零碎。", patch: { supportTag: "独自推进" } },
          { label: "有队友分工合作", factText: "目前有队友一起分工推进。", patch: { supportTag: "有队友协作" } },
        ],
      });
    } else {
      questions.push({
        id: "q-baseline",
        dimension: "baseline",
        question: "你现在的阶段和基础大概怎样？",
        options: [
          { label: "在校学生，课业不轻", factText: "目前在校，平时课业和考试压力不小。", patch: { supportTag: "课余抽空" } },
          { label: "还没正式做过真题/试水", factText: "目前还没完整测过真题或动手试做，不太清楚真实差距。" },
          { label: "已经推进了一段，有点卡", factText: "已经投入了一段时间，但感觉效率或方向有点卡住。" },
          { label: "在职抽空，时间很紧", factText: "目前在职，只能下班后挤时间准备。", patch: { supportTag: "下班后推进" } },
        ],
      });
    }
  }

  if (missing.includes("timeline")) {
    questions.push({
      id: "q-timeline",
      dimension: "timeline",
      question: "最近有多久窗口？每天能稳定抽几小时？",
      options: [
        { label: "1 周内救急 · 每天 3h", factText: "窗口只有 1 周左右，每天最多抽 3 小时。", patch: { horizonDays: 7, dailyHours: 3, timeHours: 21 } },
        { label: "1 个月内 · 每天 2h", factText: "大概还有 1 个月，每天稳定抽 2 小时。", patch: { horizonDays: 30, dailyHours: 2, timeHours: 28 } },
        { label: "3 个月中期 · 每天 2h", factText: "大概有 3 个月准备期，每天能抽 2 小时。", patch: { horizonDays: 90, dailyHours: 2, timeHours: 28 } },
        { label: "半年以上 · 每天 1.5h", factText: "拉长到半年准备，平时每天能挤 1.5 小时。", patch: { horizonDays: 180, dailyHours: 1.5, timeHours: 21 } },
      ],
    });
  }

  if (missing.includes("stoploss") || missing.includes("budget")) {
    const budgetRelevant = kind === "product" || kind === "freelance" || /副业|报班|留学|培训|买课|创业|花钱|辞职|脱产/u.test(decision);
    questions.push(
      budgetRelevant
        ? {
            id: "q-stakes",
            dimension: "budget",
            question: "手头预算和不能踩的底线是？",
            options: [
              { label: "零预算试水 · 不裸辞", factText: "预算 0 元先零成本试水，绝不裸辞、不借钱。", patch: { budgetCny: 0, stopLoss: "不裸辞，不借钱负债，先零成本试水。" } },
              { label: "¥500 内试错 · 不熬夜", factText: "最多花 500 元试错，底线是不通宵熬夜。", patch: { budgetCny: 500, stopLoss: "预算不超过 500 元，不通宵熬夜。" } },
              { label: "¥2000 内 · 设止损线", factText: "最多拿 2000 元试水，跑不出反馈就及时停手。", patch: { budgetCny: 2000, stopLoss: "预算不超过 2000 元，超期及时止损。" } },
              { label: "¥5000+ · 怕沉没成本", factText: "愿意投入 5000 元左右，但最怕投入打水漂。", patch: { budgetCny: 5000, stopLoss: "不借钱负债，按节点验收不盲目追加。", topConcern: "怕投入时间和钱打水漂" } },
            ],
          }
        : {
            id: "q-stakes",
            dimension: "stoploss",
            question: "你最怕踩的坑或绝对不能碰的底线是？",
            options: [
              { label: "不能挂科/影响主线", factText: "底线是绝不能影响主线学业或挂科，也不通宵。", patch: { stopLoss: "不挂科，保住主线学业，不通宵熬夜。", topConcern: "怕两边都没顾上导致主线翻车" } },
              { label: "不裸辞/保住稳定退路", factText: "底线是不裸辞、不借钱，先保住眼前的退路。", patch: { stopLoss: "不裸辞，保住主业，不借钱负债。", topConcern: "怕放弃退路后两头落空" } },
              { label: "怕浪费时间错过窗口", factText: "最怕押错方向白耗时间，错失最关键的窗口期。", patch: { stopLoss: "不通宵熬夜，超期及时止损。", topConcern: "怕押错方向白耗时间错过窗口" } },
              { label: "预算敏感，不想花冤枉钱", factText: "预算有限，不想报高价班或借钱负债。", patch: { budgetCny: 0, stopLoss: "零预算优先，不借钱负债，不通宵熬夜。", supportTag: "预算敏感" } },
            ],
          },
    );
  }

  return questions.slice(0, 3);
}

export function buildLocalIntakeAnalysis(
  decision: string,
  todayIsoStr: string,
  preferredCategory?: UserConstraints["category"],
): IntakeAnalysisResult {
  const parsed = parseSpokenDecision(decision, todayIsoStr);
  const category = parsed.category ?? preferredCategory;
  const sufficiency = assessIntakeSufficiency(decision, parsed);
  const questions = sufficiency.ready ? [] : buildFallbackIntakeQuestions(decision, { ...parsed, category }, sufficiency.missing);
  const kanshanNote = sufficiency.ready
    ? "背景已经挺清楚了，我帮你把时间、预算和底线都自动填好了，可以直接开演。"
    : `只看「${decision.trim().slice(0, 24)}${decision.trim().length > 24 ? "…" : ""}」这一句，演出来的故事会太空。点两下把现状补实，我再帮你找同款知乎经历开演。`;

  return {
    extracted: {
      ...(category ? { category } : {}),
      ...(parsed.optionA ? { optionA: parsed.optionA } : {}),
      ...(parsed.optionB ? { optionB: parsed.optionB } : {}),
      ...(parsed.horizonDays ? { horizonDays: parsed.horizonDays, deadlineDate: parsed.deadlineDate } : {}),
      ...(parsed.dailyHours ? { dailyHours: parsed.dailyHours } : {}),
      ...(parsed.timeHours ? { timeHours: parsed.timeHours } : {}),
      ...(parsed.budgetMentioned && parsed.budgetCny !== undefined ? { budgetCny: parsed.budgetCny, budgetMentioned: true } : {}),
      ...(parsed.stopLoss ? { stopLoss: parsed.stopLoss } : {}),
      ...(parsed.supportTags.length ? { supportTags: parsed.supportTags } : {}),
      ...(parsed.topConcern ? { topConcern: parsed.topConcern } : {}),
    },
    detectedLabels: parsed.detectedLabels,
    sufficiency: sufficiency.ready ? "ready" : "needs_context",
    missing: sufficiency.missing,
    kanshanNote,
    questions,
    generation: "rule_based",
  };
}

export function mergeIntakeReplyIntoConstraints(
  base: UserConstraints,
  selectedOptions: IntakeQuestionOption[],
  freeReply: string,
  todayIsoStr: string,
): UserConstraints {
  let next: UserConstraints = {
    ...base,
    supportTags: [...(base.supportTags ?? [])],
  };

  const extraFacts: string[] = [];
  for (const opt of selectedOptions) {
    if (opt.factText.trim()) extraFacts.push(opt.factText.trim());
    const p = opt.patch;
    if (!p) continue;
    if (p.horizonDays) {
      next.horizonDays = p.horizonDays;
      next.deadlineDate = addDaysIso(todayIsoStr, p.horizonDays);
    }
    if (p.dailyHours) next.dailyHours = p.dailyHours;
    if (p.timeHours) next.timeHours = clampQuarterHours(p.timeHours);
    if (p.budgetCny !== undefined) next.budgetCny = p.budgetCny;
    if (p.stopLoss) {
      next.stopLoss = p.stopLoss;
      next.fallback = p.stopLoss;
    }
    if (p.supportTag && !next.supportTags!.includes(p.supportTag)) {
      next.supportTags = [...next.supportTags!, p.supportTag].slice(0, 8);
    }
    if (p.topConcern) next.topConcern = p.topConcern;
  }

  const replyClean = freeReply.trim();
  if (replyClean) {
    extraFacts.push(replyClean);
    const replyParsed = parseSpokenDecision(replyClean, todayIsoStr);
    if (replyParsed.horizonDays) {
      next.horizonDays = replyParsed.horizonDays;
      next.deadlineDate = replyParsed.deadlineDate;
    }
    if (replyParsed.dailyHours) next.dailyHours = replyParsed.dailyHours;
    if (replyParsed.timeHours) next.timeHours = replyParsed.timeHours;
    if (replyParsed.budgetMentioned && replyParsed.budgetCny !== undefined) {
      next.budgetCny = replyParsed.budgetCny;
    }
    if (replyParsed.stopLoss) {
      next.stopLoss = replyParsed.stopLoss;
      next.fallback = replyParsed.stopLoss;
    }
    if (replyParsed.topConcern) next.topConcern = replyParsed.topConcern;
    for (const tag of replyParsed.supportTags) {
      if (!next.supportTags!.includes(tag)) {
        next.supportTags = [...next.supportTags!, tag].slice(0, 8);
      }
    }
  }

  if (extraFacts.length) {
    const baseClean = next.decision.trim().replace(/[。！？!?]+$/u, "");
    const suffix = extraFacts.map((s) => s.replace(/[。]+$/u, "")).join("；");
    next.decision = `${baseClean}。${suffix}。`.slice(0, 600);
  }
  return next;
}
