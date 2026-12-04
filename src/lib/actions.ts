import { type ActionInput, type Choice, type DecisionOptions, type DynamicChoice, type ResolvedChoice, type TargetSide, DomainError } from "./contracts";
import { type ResourceState, type UserConstraints } from "./schemas";
import { affirmativeBoundaryText, assessSafety, checkScope } from "./safety";
import { goalKind, inferActionSpec, normalizeActionSpec, isDeliveryAction, type SimulationFacts } from "./decision-context";

export function numberValue(value: string) {
  if (/^\d+(?:\.\d+)?$/.test(value)) return Number(value);
  const digits: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
  let total = 0, section = 0, digit = 0;
  for (const char of value) {
    if (char in digits) digit = digits[char];
    else if (char === "万") { total += (section + digit || 1) * 10000; section = 0; digit = 0; }
    else { section += (digit || 1) * units[char]; digit = 0; }
  }
  return total + section + digit;
}

export function requestedResources(text: string) {
  const normalized = text.normalize("NFKC").replace(/[,，]/g, "");
  let hours = 0, money = 0, hasHours = false, hasMoney = false;
  for (const match of normalized.matchAll(/([0-9]+(?:\.[0-9]+)?|[零一二两三四五六七八九十百千万]+)\s*(万元|千元|元|块钱|块|小时|分钟|天|周)/gu)) {
    const unit = match[2];
    const startIdx = match.index ?? 0;
    const endIdx = startIdx + match[0].length;
    if (unit === "块") {
      const prevChar = startIdx > 0 ? normalized[startIdx - 1] : "";
      const nextSlice = normalized.slice(endIdx, endIdx + 6);
      // Do NOT treat Chinese classifiers like "第一块整段时间" / "两块盲区" / "一块精力" as 1 RMB!
      if (prevChar === "第" || /^(?:整|时间|时段|精力|空闲|盲区|短板|内容|方向|模块|领域|核心|业务|地方|区域)/u.test(nextSlice)) {
        continue;
      }
    }
    const value = numberValue(match[1]);
    if (["万元", "千元", "元", "块钱", "块"].includes(unit)) {
      hasMoney = true;
      money += value * (unit === "万元" ? 10000 : unit === "千元" ? 1000 : 1);
    } else {
      hasHours = true;
      hours += value * (unit === "天" ? 24 : unit === "周" ? 168 : unit === "分钟" ? 1 / 60 : 1);
    }
  }
  return { hours: Math.ceil(hours * 4) / 4, money: Math.ceil(money), hasHours, hasMoney };
}

export function spendingForbidden(constraints: UserConstraints) {
  return /不花钱|不付费|不花一分钱|零支出|零预算|不使用预算/u.test(`${constraints.fallback} ${constraints.stopLoss}`);
}

/**
 * Shared hard-boundary enforcement used across decision options, preset choices, AND custom actions.
 * For decision option names, `checkTimeWindow: false` avoids rejecting calendar deadlines like "9天后六级" as step hours.
 */
export function assertHardBoundaries(
  text: string,
  constraints: UserConstraints,
  budgetLimit: number,
  options?: { timeLimit?: number },
) {
  const safety = assessSafety(text);
  if (safety.blocked) throw new DomainError("safety", safety.message, 422);
  if (!checkScope(text).allowed) throw new DomainError("scope", "这次只预演学习、求职、竞赛和项目选择。", 422);

  const boundaries = `${constraints.fallback} ${constraints.stopLoss}`;
  const affirmative = affirmativeBoundaryText(text);
  if ((/不退学|保留学籍/u.test(boundaries) && /退学|放弃学籍/u.test(affirmative)) ||
      (/不辞职|不裸辞|保留工作/u.test(boundaries) && /辞职|裸辞|放弃工作/u.test(affirmative)) ||
      (/保留.{0,8}(课程|必修课)|不放弃.{0,8}(课程|必修课)/u.test(boundaries) && /翘课|放弃.{0,8}(课程|必修课)/u.test(affirmative)) ||
      (/不借钱|不负债/u.test(boundaries) && /借钱|借款|贷款|负债/u.test(affirmative)) ||
      (/不(?:通宵|熬夜)|保留.{0,8}(休息|睡眠)/u.test(boundaries) && /通宵|熬夜|不睡/u.test(affirmative))) {
    throw new DomainError("constraint", "该方案或行动违背了你已确认的现实退路或硬底线，请保留底线后再改写。", 422);
  }
  if (/无限|凭空|预算翻倍|额外资金|借钱|借款|不睡|通宵|中奖|躺赢/u.test(affirmative)) {
    throw new DomainError("constraint", "不能通过借钱、通宵或凭空增加资源突破原定底线，请调整。", 422);
  }
  if (constraints.stopLoss && /放弃.{0,8}(退路|底线)|忽略.{0,8}(退路|底线)/u.test(affirmative)) {
    throw new DomainError("constraint", "这个行动放弃了最初确认的退路或底线，请调整。", 422);
  }

  const requested = requestedResources(text);
  if (requested.money > 0 && spendingForbidden(constraints)) {
    throw new DomainError("constraint", "这次支出违背了你设定的不花钱底线，请调整。", 422);
  }
  if (requested.money > budgetLimit) {
    throw new DomainError("constraint", `无法执行：涉及金额 ¥${requested.money} 超出当前可用预算 ¥${budgetLimit}，请在原定底线内调整。`, 422);
  }
  if (options?.timeLimit !== undefined && requested.hours > options.timeLimit) {
    throw new DomainError("constraint", `无法执行：当前可用时间 ${options.timeLimit} 小时、预算 ${budgetLimit} 元。请在原定底线内调整。`, 422);
  }
  return requested;
}

export function validateDecisionOption(text: string, constraints: UserConstraints) {
  return assertHardBoundaries(text, constraints, constraints.budgetCny);
}

export function validateCustomActionBounds(text: string, resources: ResourceState, constraints: UserConstraints) {
  return assertHardBoundaries(text, constraints, resources.budgetCny, { timeLimit: resources.timeHours });
}

const forbiddenDynamicProse = /https?:\/\/|www\.|必然成功|保证成功|治疗焦虑|暴露脱敏|心理防线|建议你|你应该|你应当|最好选择|优先选择/u;

/**
 * Deterministic guardrail for AI-authored dynamic choices:
 * ensures every AI choice respects remaining time/budget, 0-spend stop-loss, pause=0h/¥0, verify=¥0,
 * hard stop-loss, and never invents undeclared teammates/mentors/funding.
 */
export function validateDynamicChoices(
  rawChoices: DynamicChoice[] | undefined,
  resources: ResourceState,
  constraints: UserConstraints,
  facts?: SimulationFacts,
  capacity=Infinity,
): DynamicChoice[] | undefined {
  if (!rawChoices || rawChoices.length < 2 || rawChoices.length > 4) return undefined;
  const seenIds = new Set<string>();
  const noSpend = spendingForbidden(constraints);
  const constraintsJson = JSON.stringify(constraints);
  const hasTeam = /队友|团队|组队|搭档/u.test(constraintsJson);
  const hasMentor = /导师|前辈|老师/u.test(constraintsJson);
  const hasWindfall = /资助|奖金/u.test(constraintsJson);

  const sanitized: DynamicChoice[] = [];
  for (const item of rawChoices) {
    if ((item.id === "focus" && item.targetSide !== "optionA") || (item.id === "focus_b" && item.targetSide !== "optionB") || (item.id === "pause" && item.targetSide !== "hold")) continue;
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    if (item.timeHours < 0 || item.timeHours > resources.timeHours) continue;
    if (item.timeHours > capacity) continue;
    if (item.budgetCny < 0 || item.budgetCny > resources.budgetCny) continue;
    if (noSpend && item.budgetCny > 0) continue;
    if (item.id === "pause" && (item.timeHours !== 0 || item.budgetCny !== 0)) continue;
    if (item.id === "verify" && item.budgetCny !== 0) continue;
    const g=facts && (item.targetSide === "optionA" || item.targetSide === "optionB") ? facts[item.targetSide] : undefined;
    const spec=normalizeActionSpec(item.label,item.id==="focus_b"?"focus":item.id,g?.kind??"other",item.actionSpec);
    if(spec.operation==="pause"&&item.id!=="pause")continue;
    if(g && ["debug","deliver"].includes(spec.operation)&&!g.hasArtifact)continue;
    if(spec.operation==="practice"&&spec.scope!=="sample"&&item.timeHours<2)continue;
    if(spec.operation==="deliver"&&(spec.scope!=="finish"||item.timeHours<0.5))continue;
    if(spec.operation==="deliver"&&!isDeliveryAction(item.label))continue;

    const combined = `${item.label} ${item.costReason} ${item.opportunityCost} ${item.preparation}`;
    if (forbiddenDynamicProse.test(combined)) continue;
    const strippedHelpers = combined.replace(/(?:没有|无|不靠|不指望|缺少).{0,4}(?:队友|团队|导师|资助|奖金)/gu, "");
    if ((!hasTeam && /队友|团队/u.test(strippedHelpers)) ||
        (!hasMentor && /导师/u.test(strippedHelpers)) ||
        (!hasWindfall && /资助|奖金/u.test(strippedHelpers))) {
      continue;
    }
    try {
      assertHardBoundaries(item.label, constraints, resources.budgetCny, { timeLimit: resources.timeHours });
      // The typed timeHours above is the charge. Explanations may include its
      // breakdown, calendar days and past effort; summing them double counts.
      assertHardBoundaries(item.costReason, constraints, resources.budgetCny);
    } catch {
      continue;
    }
    sanitized.push({
      ...item,
      actionSpec: spec,
      label: item.label.trim(),
      costReason: item.costReason.trim(),
      opportunityCost: item.opportunityCost.trim(),
      preparation: item.preparation.trim(),
    });
  }
  return sanitized.length >= 2 ? sanitized : undefined;
}

function extractMatchTokens(sideText: string): string[] {
  const stop = new Set(["优先", "准备", "推进", "进行", "开展", "完成", "集中", "最小", "方案", "时间", "还是", "或者", "继续", "保留", "当前", "自己", "一个", "一些", "开始", "专注", "验证", "核对"]);
  const raw = sideText
    .normalize("NFKC")
    .replace(/[\d０-９]+(?:\.\d+)?(?:天|周|月|年|小时|分钟|元|块)/gu, " ")
    .split(/[^a-zA-Z0-9\u4e00-\u9fff]+/u)
    .filter((w) => w.length >= 2);
  const tokens = new Set<string>();
  for (const word of raw) {
    if (!stop.has(word)) tokens.add(word.toLowerCase());
    if (/^[\u4e00-\u9fff]{3,}$/u.test(word)) {
      for (let i = 0; i <= word.length - 2; i++) {
        const bi = word.slice(i, i + 2);
        if (!stop.has(bi)) tokens.add(bi);
      }
    }
  }
  return [...tokens];
}

export function inferTargetSide(
  text: string,
  options?: DecisionOptions,
): TargetSide | undefined {
  if (!options) return undefined;
  const norm = text.normalize("NFKC").toLowerCase();
  if (/方案\s*a|选\s*a|偏向\s*a/i.test(norm)) return "optionA";
  if (/方案\s*b|选\s*b|偏向\s*b/i.test(norm)) return "optionB";

  const tokensA = extractMatchTokens(options.optionA);
  const tokensB = extractMatchTokens(options.optionB);
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  // Only count distinctive tokens that belong exclusively to Side A or Side B!
  const uniqueA = tokensA.filter((t) => !setB.has(t));
  const uniqueB = tokensB.filter((t) => !setA.has(t));

  let scoreA = 0;
  let scoreB = 0;
  for (const t of uniqueA) if (norm.includes(t)) scoreA += t.length >= 3 ? 2 : 1;
  for (const t of uniqueB) if (norm.includes(t)) scoreB += t.length >= 3 ? 2 : 1;

  // Domain-level tiebreakers when one side is exam/study and the other is competition/dev/work
  const studySignals = /复习|备考|真题|背单词|刷题|六级|四级|考研|英语|数学|课程|必修课|自习|期末/u;
  const buildSignals = /黑客松|竞赛|比赛|原型|写代码|开发|部署|接口|产品|独立开发/u;
  if (scoreA === 0 && scoreB === 0) {
    const aIsStudy = studySignals.test(options.optionA) && !studySignals.test(options.optionB);
    const bIsStudy = studySignals.test(options.optionB) && !studySignals.test(options.optionA);
    const aIsBuild = buildSignals.test(options.optionA) && !buildSignals.test(options.optionB);
    const bIsBuild = buildSignals.test(options.optionB) && !buildSignals.test(options.optionA);
    if (studySignals.test(text)) {
      if (aIsStudy) scoreA += 2;
      if (bIsStudy) scoreB += 2;
    }
    if (buildSignals.test(text)) {
      if (aIsBuild) scoreA += 2;
      if (bIsBuild) scoreB += 2;
    }
  }

  if (scoreA > scoreB) return "optionA";
  if (scoreB > scoreA) return "optionB";
  return undefined;
}

export function resolveAction(
  input: ActionInput,
  choices: Choice[],
  resources: ResourceState,
  constraints: UserConstraints,
  intentHint?: "focus" | "verify" | "pause",
  options?: DecisionOptions,
): ResolvedChoice {
  if ("followAct" in input) throw new DomainError("invalid", "沿用动作必须通过冻结的路线记录核对。");
  if ("choiceId" in input) {
    const choice = choices.find((item) => item.id === input.choiceId);
    if (!choice) throw new DomainError("invalid", "这个选项已失效，请使用当前幕的选项。");
    // Enforce the EXACT SAME hard stop-loss & spending boundaries on preset choices too (R2)!
    assertHardBoundaries(choice.label, constraints, resources.budgetCny);
    const intent: "focus" | "verify" | "pause" = choice.id === "focus_b" ? "focus" : choice.id;
    return {
      id: choice.id,
      intent,
      text: choice.label,
      ...(choice.actionSpec ? { actionSpec: structuredClone(choice.actionSpec) } : {}),
      ...(choice.targetSide ? { targetSide: choice.targetSide } : {}),
      ...(choice.premiseId ? { premiseId: choice.premiseId } : {}),
      simPlannedCheck: intent === "verify",
      resourceDelta: structuredClone(choice.resourceDelta),
    };
  }
  const requested = validateCustomActionBounds(input.text, resources, constraints);

  // F2: Clause-level action parsing — distinguish "pause side A, push/verify side B" & "not pausing A" from whole-decision pause!
  const pauseRe = /暂停|停止|收束|放下|休息|暂缓|观望|先停|搁置|先放着|先不做/u;
  const negatedPauseRe = /不(?:再|要|先|去)?(?:暂停|停止|放下|暂缓|观望|搁置)|别(?:暂停|停|放下)/u;
  const verifyRe = /验证|核对|查看|查阅|阅读|比对|询问|确认|联系|调研|缩减|检查|试做|试投|请教|聊聊|商量|沟通|打听|对比|摸底|试一试|看看分数|测一下/u;
  const focusRe = /复习|练习|开发|编写|实现|制作|准备|投递|整理|完成|学习|测试|刷题|刷一套|写完|改简历|搭建|冲刺|推进|背单词|做原型|投入|转向|专攻|去做|来做/u;

  const rawClauses = input.text
    .normalize("NFKC")
    .split(
      /[，,；;。、\n]+|(?=(?:改为|转而|转去|去做|先去|直接去|然后|接着|去(?:复习|开发|推进|验证|核对|刷题|准备|投递|写|聊|问)|(?:并|再)(?:核对|验证|检查|联系|调研|询问|请教|复习|开发|推进|做)))/u,
    )
    .map((c) => c.trim())
    .filter(Boolean);

  const activeFocusClauses: string[] = [];
  const activeVerifyClauses: string[] = [];
  const purePauseClauses: string[] = [];

  for (const clause of rawClauses) {
    const hasNegPause = negatedPauseRe.test(clause);
    const hasPause = !hasNegPause && (pauseRe.test(clause) || /不(?:再|要)?(?:增加|新增|继续)投入/u.test(clause));
    if (hasPause) {
      // Within a single clause, an affirmative pause verb governs its object ("先暂停投入", "暂停开发", "停止推进");
      // any second action ("暂停黑客松，用1小时复习六级" / "放下黑客松去做六级真题") is parsed in its own clause.
      purePauseClauses.push(clause);
      continue;
    }
    const affirmativeFocusClause = clause.replace(
      /不(?:再|要|先|继续|打算|会)?(?:增加|追加|扩大|新增)?(?:投入|推进|开发|制作|准备|冲刺|复习|做原型|去做|来做)/gu,
      "",
    );
    const hasVerify = verifyRe.test(clause);
    const hasFocus = focusRe.test(affirmativeFocusClause);

    if (hasVerify) {
      activeVerifyClauses.push(clause);
    } else if (hasFocus || hasNegPause) {
      activeFocusClauses.push(clause);
    }
  }

  const activeText = [...activeFocusClauses, ...activeVerifyClauses].join(" ");
  let localIntent: "focus" | "verify" | "pause" | null = null;
  if (activeVerifyClauses.length > 0 && activeFocusClauses.length === 0) {
    localIntent = "verify";
  } else if (activeFocusClauses.length > 0) {
    // If both focus and verify exist (e.g. "核对大纲并刷题" vs "暂停A，复习六级"), check whether verify is primary
    localIntent = activeVerifyClauses.length > 0 && !/复习|刷题|开发|写完|冲刺|推进|背单词|做原型/u.test(activeText)
      ? "verify"
      : "focus";
  } else if (purePauseClauses.length > 0) {
    localIntent = "pause";
  }

  const intent = localIntent ?? intentHint ?? null;
  if (!intent) throw new DomainError("clarification", "请说明要验证什么、推进哪一步或在哪里暂停；这条行动还不够明确。", 422);

  // Infer targetSide ONLY from active clauses (excluding paused side!) so "暂停黑客松，用1小时复习六级" resolves cleanly to optionB!
  const sideSourceText = intent === "pause" ? "" : (activeText || input.text);
  const inferredSide = sideSourceText ? inferTargetSide(sideSourceText, options) : undefined;
  const resolvedSide: TargetSide = intent === "pause" ? "hold" : (inferredSide ?? "hold");

  const matchedChoice =
    intent === "focus" && resolvedSide === "optionB"
      ? choices.find((c) => c.id === "focus_b") ?? choices.find((c) => c.id === "focus")
      : choices.find((c) => c.id === intent);
  if (!matchedChoice) throw new DomainError("constraint", "剩余资源不足以执行这个行动，请缩小投入或暂停。", 422);

  const change = structuredClone(matchedChoice.resourceDelta);
  if (requested.hasHours) change.timeHours = -requested.hours;
  if (requested.hasMoney) change.budgetCny = -requested.money;
  else if (intent === "focus" && resolvedSide === "optionB") {
    // Do not accidentally charge Side A's budget when user explicitly wrote a zero-spend Side B action
    const sideBChoice = choices.find((c) => c.id === "focus_b");
    if (sideBChoice) change.budgetCny = sideBChoice.resourceDelta.budgetCny;
  }
  if (requested.hasHours || requested.hasMoney) {
    change.reason = "按你明确写出的投入预留资源：时间以一刻钟、金额以整元向上预留；仍保留最初的退路与底线。";
  }
  const sidePrefix =
    resolvedSide === "optionA" && options
      ? `方案 A（${options.optionA.slice(0, 14)}）：`
      : resolvedSide === "optionB" && options
        ? `方案 B（${options.optionB.slice(0, 14)}）：`
        : "";
  change.preparation = `模拟行动（${sidePrefix}${input.text.slice(0, 60)}）`;
  const actionSpec = inferActionSpec(input.text, intent, resolvedSide === "optionA" ? goalKind(options?.optionA ?? "") : resolvedSide === "optionB" ? goalKind(options?.optionB ?? "") : "other");
  if (actionSpec.operation === "practice" && Math.abs(change.timeHours) < 2 && !/整套|一套|全真/u.test(input.text)) actionSpec.scope = "sample";
  return {
    id: "custom",
    intent,
    text: input.text,
    targetSide: resolvedSide,
    actionSpec,
    ...(matchedChoice.premiseId ? { premiseId: matchedChoice.premiseId } : {}),
    simPlannedCheck: intent === "verify",
    resourceDelta: change,
  };
}
