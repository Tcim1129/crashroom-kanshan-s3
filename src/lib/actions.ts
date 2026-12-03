import { type ActionInput, type Choice, type ResolvedChoice, DomainError } from "./contracts";
import { type ResourceState, type UserConstraints } from "./schemas";
import { assessSafety, checkScope } from "./safety";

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
    const value = numberValue(match[1]);
    if (["万元", "千元", "元", "块钱", "块"].includes(match[2])) { hasMoney = true; money += value * (match[2] === "万元" ? 10000 : match[2] === "千元" ? 1000 : 1); }
    else { hasHours = true; hours += value * (match[2] === "天" ? 24 : match[2] === "周" ? 168 : match[2] === "分钟" ? 1 / 60 : 1); }
  }
  return { hours: Math.ceil(hours * 4) / 4, money: Math.ceil(money), hasHours, hasMoney };
}

export function spendingForbidden(constraints: UserConstraints) {
  return /不花钱|不付费|不花一分钱|零支出|零预算|不使用预算/u.test(`${constraints.fallback} ${constraints.stopLoss}`);
}

export function resolveAction(input: ActionInput, choices: Choice[], resources: ResourceState, constraints: UserConstraints): ResolvedChoice {
  if ("choiceId" in input) {
    const choice = choices.find((item) => item.id === input.choiceId);
    if (!choice) throw new DomainError("invalid", "这个选项已失效，请使用当前幕的选项。");
    return { id: choice.id, intent: choice.id, text: choice.label, resourceDelta: structuredClone(choice.resourceDelta) };
  }
  const safety = assessSafety(input.text);
  if (safety.blocked) throw new DomainError("safety", safety.message, 422);
  if (!checkScope(input.text).allowed) throw new DomainError("scope", "这次只预演学习、求职、竞赛和项目选择。", 422);
  const requested = requestedResources(input.text);
  const boundaries = `${constraints.fallback} ${constraints.stopLoss}`;
  const affirmative = input.text.replace(/不(?:退学|辞职|放弃(?:课程|复习|报名|秋招|实习申请|必修课))/gu, "");
  if ((/不退学|保留学籍/u.test(boundaries) && /退学|放弃学籍/u.test(affirmative)) ||
      (/不辞职|保留工作/u.test(boundaries) && /辞职|放弃工作/u.test(affirmative)) ||
      (/保留.{0,8}(课程|必修课)|不放弃.{0,8}(课程|必修课)/u.test(boundaries) && /翘课|放弃.{0,8}(课程|必修课)/u.test(affirmative))) {
    throw new DomainError("constraint", "这个行动放弃了已确认的现实退路或止损底线，请保留它们后再改写。", 422);
  }
  if (requested.money > 0 && spendingForbidden(constraints)) throw new DomainError("constraint", "这次支出违背了你设定的不花钱底线，请调整。", 422);
  if (requested.hours > resources.timeHours || requested.money > resources.budgetCny || /无限|凭空|预算翻倍|额外资金|借钱|不睡|通宵|中奖|躺赢/u.test(input.text)) {
    throw new DomainError("constraint", `无法执行：当前可用时间 ${resources.timeHours} 小时、预算 ${resources.budgetCny} 元。请在原定底线内调整。`, 422);
  }
  if (constraints.stopLoss && /放弃.{0,8}(退路|底线)|忽略.{0,8}(退路|底线)/u.test(input.text)) throw new DomainError("constraint", "这个行动放弃了最初确认的退路或底线，请调整。", 422);
  const intent = /暂停|停止|收束|放下|休息/u.test(input.text) ? "pause" : /验证|核对|询问|确认|联系|调研|缩减|检查|试做|试投|请教/u.test(input.text) ? "verify" : /复习|练习|开发|编写|实现|制作|准备|投递|整理|完成|学习|测试/u.test(input.text) ? "focus" : null;
  if (!intent) throw new DomainError("clarification", "请说明要验证什么、推进哪一步或在哪里暂停；这条行动还不够明确。", 422);
  const defaultChoice = choices.find((choice) => choice.id === intent);
  if (!defaultChoice) throw new DomainError("constraint", "剩余资源不足以执行这个行动，请缩小投入或暂停。", 422);
  const change = structuredClone(defaultChoice.resourceDelta);
  if (requested.hasHours) change.timeHours = -requested.hours;
  if (requested.hasMoney) change.budgetCny = -requested.money;
  if (requested.hasHours || requested.hasMoney) change.reason = "按你明确写出的投入预留资源：时间以一刻钟、金额以整元向上预留；仍保留最初的退路与底线。";
  change.preparation = `模拟行动：${input.text.slice(0, 80)}`;
  return { id: "custom", intent, text: input.text, resourceDelta: change };
}
