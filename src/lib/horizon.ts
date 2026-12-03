import type { UserConstraints } from "./schemas";

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

export function todayIso(now = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

export function parseIsoLocal(iso: string): Date | null {
  const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

export function addDaysIso(baseIso: string, days: number): string {
  const base = parseIsoLocal(baseIso) ?? new Date();
  const next = new Date(base.getFullYear(), base.getMonth(), base.getDate() + Math.round(days));
  return todayIso(next);
}

export function diffDaysIso(fromIso: string, toIso: string): number {
  const a = parseIsoLocal(fromIso);
  const b = parseIsoLocal(toIso);
  if (!a || !b) return 1;
  const ms = b.getTime() - a.getTime();
  return Math.max(1, Math.round(ms / (24 * 60 * 60 * 1000)));
}

export function formatShortDate(iso: string): string {
  const d = parseIsoLocal(iso);
  if (!d) return iso;
  const now = new Date();
  const monthDay = `${d.getMonth() + 1}月${d.getDate()}日`;
  return d.getFullYear() === now.getFullYear() ? monthDay : `${d.getFullYear()}年${monthDay}`;
}

export function formatHorizonSpan(days: number): string {
  if (days >= 360) {
    const years = Number((days / 365).toFixed(1));
    return years === 1 ? "1 年" : `${years} 年`;
  }
  if (days >= 45) {
    const months = Number((days / 30).toFixed(1));
    return `${months} 个月`;
  }
  if (days >= 14 && days % 7 === 0) {
    return `${days / 7} 周`;
  }
  return `${days} 天`;
}

export function formatBudget(cny: number): string {
  const value = Math.max(0, Math.round(cny));
  if (value >= 10000) {
    const wan = value / 10000;
    return `¥${Number(wan.toFixed(wan % 1 === 0 ? 0 : 1))}万`;
  }
  return `¥${value.toLocaleString("zh-CN")}`;
}

export function formatDuration(hours: number, dailyHours?: number): string {
  const abs = Math.abs(hours);
  if (abs === 0) return "0 小时";
  if (abs < 1) return `${Math.round(abs * 60)} 分钟`;
  const roundedHours = Number(abs.toFixed(2));
  const pace = dailyHours && dailyHours > 0 ? dailyHours : abs > 48 ? 4 : 0;
  if (pace > 0 && abs >= pace * 3 && abs > 24) {
    const days = Math.round(abs / pace);
    if (days >= 45) {
      const months = Number((days / 30).toFixed(1));
      return `${months} 个月（${roundedHours}h）`;
    }
    return `${days} 天（${roundedHours}h）`;
  }
  return `${roundedHours} 小时`;
}

export function formatCompactCost(hours: number, money: number, dailyHours?: number): string {
  const absH = Math.abs(hours);
  const absM = Math.abs(money);
  if (absH === 0 && absM === 0) return "零消耗";
  const parts: string[] = [];
  if (absH > 0) {
    if (absH < 1) {
      parts.push(`-${Math.round(absH * 60)}分钟`);
    } else if (dailyHours && dailyHours > 0 && absH >= dailyHours * 3 && absH > 24) {
      parts.push(`-约${Math.round(absH / dailyHours)}天`);
    } else if (!dailyHours && absH > 48) {
      parts.push(`-约${Math.round(absH / 4)}天`);
    } else {
      parts.push(`-${Number(absH.toFixed(2))}小时`);
    }
  }
  if (absM > 0) parts.push(`-${formatBudget(absM)}`);
  return parts.join(" · ");
}

export function actCalendarMilestone(constraints: UserConstraints, act: number): string {
  const days = constraints.horizonDays;
  const deadline = constraints.deadlineDate;
  if (!days && !deadline) {
    return act === 1 ? "起点" : act === 2 ? "中段变数" : "临近收尾";
  }
  const today = todayIso();
  const totalDays = days ?? (deadline ? diffDaysIso(today, deadline) : 14);
  const endDate = deadline ?? addDaysIso(today, totalDays);
  if (act === 1) {
    return `起点 · 距截止 ${formatHorizonSpan(totalDays)}（${formatShortDate(endDate)}）`;
  }
  if (act === 2) {
    const midOffset = Math.max(1, Math.round(totalDays * 0.45));
    const remain = Math.max(1, totalDays - midOffset);
    const midDate = addDaysIso(today, midOffset);
    return `中段 · 约 ${formatShortDate(midDate)}（剩 ${formatHorizonSpan(remain)}）`;
  }
  const lateOffset = Math.max(1, Math.round(totalDays * 0.85));
  const remain = Math.max(1, totalDays - lateOffset);
  const lateDate = addDaysIso(today, lateOffset);
  return `终局 · 约 ${formatShortDate(lateDate)}（剩 ${formatHorizonSpan(remain)}）`;
}
