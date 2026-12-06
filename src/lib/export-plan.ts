import type { ActionPlan } from "./contracts";
import { publicSiteUrl } from "./site";

export type RenderedPlanImage = {
  dataUrl: string;
  blob: Blob;
  filename: string;
};

export async function renderPlanPng(plan: ActionPlan): Promise<RenderedPlanImage> {
  await document.fonts.ready;
  let qr: HTMLImageElement | null = null;
  try {
    const img = new Image();
    img.src = "/images/public-site-qr.png";
    await img.decode();
    qr = img;
  } catch {
    qr = null;
  }
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 6000;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("当前浏览器暂不支持图片导出。");

  // Clean editorial paper background + top Zhihu Cobalt-to-Amber cinema bar
  ctx.fillStyle = "#fffdf9";
  ctx.fillRect(0, 0, 1080, 6000);
  const bar = ctx.createLinearGradient(0, 0, 1080, 0);
  bar.addColorStop(0, "#0066ff");
  bar.addColorStop(0.6, "#2563eb");
  bar.addColorStop(1, "#ea580c");
  ctx.fillStyle = bar;
  ctx.fillRect(0, 0, 1080, 16);

  const left = 84;
  const width = 912;
  let y = 100;

  function wrapLines(text: string, size: number, weight = "400", maxWidth = width) {
    ctx!.font = `${weight} ${size}px 'PingFang SC', 'Microsoft YaHei UI', 'Microsoft YaHei', sans-serif`;
    const rows: string[] = [];
    let row = "";
    for (const char of text) {
      if (char === "\n") {
        rows.push(row);
        row = "";
      } else if (ctx!.measureText(row + char).width > maxWidth) {
        rows.push(row);
        row = char;
      } else {
        row += char;
      }
    }
    if (row) rows.push(row);
    return rows;
  }

  function drawText(text: string, size = 27, color = "#1e293b", gap = 44, weight = "400", x = left, maxWidth = width) {
    ctx!.font = `${weight} ${size}px 'PingFang SC', 'Microsoft YaHei UI', 'Microsoft YaHei', sans-serif`;
    ctx!.fillStyle = color;
    for (const row of wrapLines(text, size, weight, maxWidth)) {
      ctx!.fillText(row, x, y);
      y += gap;
    }
  }

  function divider() {
    y += 14;
    ctx!.strokeStyle = "#e2ddd1";
    ctx!.lineWidth = 2;
    ctx!.beginPath();
    ctx!.moveTo(left, y);
    ctx!.lineTo(1080 - left, y);
    ctx!.stroke();
    y += 50;
  }

  const topTag = plan.archiveCode
    ? `CRASHROOM  ·  看山坏结局馆  ·  馆藏 ${plan.archiveCode}`
    : "CRASHROOM  ·  看山坏结局馆";
  drawText(topTag, 22, "#0066ff", 34, "700");
  y += 14;
  drawText("现实行动预案", 56, "#0f172a", 72, "800");
  y += 8;
  drawText(plan.decision, 30, "#334155", 46, "500");
  drawText(plan.generation === "model" ? "AI 定制动作" : "规则动作", 22, "#475569", 34, "600");
  if (plan.generationNotice) drawText(plan.generationNotice, 22, "#475569", 34);
  if (plan.fallbackWarning) {
    y += 6;
    drawText(`提醒：${plan.fallbackWarning}`, 23, "#c2410c", 36, "600");
  }
  divider();

  drawText("01  待补齐的前提", 24, "#0066ff", 38, "700");
  y += 6;
  plan.prerequisites.forEach((text, index) => {
    drawText(`${index + 1}. ${text}`, 26, "#1e293b", 42);
    y += 8;
  });
  divider();

  drawText("02  我确认的止损底线", 24, "#0066ff", 38, "700");
  y += 6;
  drawText(plan.confirmedStopLoss, 27, "#1e293b", 44);
  y += 16;

  // Tinted callout card for Section 03
  const targetLine = plan.targetPremiseText ? `针对待确认前提：${plan.targetPremiseText}` : "";
  const targetRows = targetLine ? wrapLines(targetLine, 22, "600", width - 64) : [];
  const actionRows = wrapLines(plan.minimumAction.text, 28, "600", width - 64);
  const recordRows = plan.expectedRecord ? wrapLines(`留下记录：${plan.expectedRecord}`, 22, "400", width - 64) : [];
  const fallbackRows = plan.fallbackPlan ? wrapLines(`做不到时：${plan.fallbackPlan}`, 22, "400", width - 64) : [];
  const boxHeight =
    52 + 44 +
    (targetRows.length ? targetRows.length * 34 + 10 : 0) +
    actionRows.length * 44 +
    (recordRows.length ? recordRows.length * 34 + 8 : 0) +
    (fallbackRows.length ? fallbackRows.length * 34 + 8 : 0) +
    46;
  ctx.fillStyle = "#eef4ff";
  ctx.strokeStyle = "#bfdbfe";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(left - 16, y - 16, width + 32, boxHeight, 20);
  ctx.fill();
  ctx.stroke();

  y += 32;
  drawText("03  未来 48 小时，只做一件补证小事", 24, "#0052cc", 42, "700", left + 16, width - 32);
  if (targetLine) {
    drawText(targetLine, 22, "#475569", 34, "600", left + 16, width - 32);
    y += 10;
  }
  drawText(plan.minimumAction.text, 28, "#0f172a", 44, "600", left + 16, width - 32);
  if (plan.expectedRecord) {
    y += 6;
    drawText(`留下记录：${plan.expectedRecord}`, 22, "#334155", 34, "400", left + 16, width - 32);
  }
  if (plan.fallbackPlan) {
    y += 6;
    drawText(`做不到时：${plan.fallbackPlan}`, 22, "#475569", 34, "400", left + 16, width - 32);
  }
  drawText(`最多预留 ${plan.minimumAction.timeMinutes} 分钟 · 0 预算（模拟消耗不等于现实支出）`, 21, "#0066ff", 34, "600", left + 16, width - 32);
  y += 34;

  if (plan.comparison.length > 0) {
    divider();
    drawText(plan.comparison.length > 1 ? "同样条件下，两条模拟路线的代价" : "本轮单线推演参考（未进行双轨读档）", 24, "#ea580c", 40, "700");
    y += 4;
    for (const run of plan.comparison) {
      drawText(
        `${run.runId === "A" ? "首次路线 A" : "改选路线 B"}：${run.tradeoff}`,
        23,
        "#475569",
        38,
        "400",
      );
      y += 12;
    }
  }

  divider();
  drawText(plan.closing, 25, "#334155", 40, "600");
  y += 8;
  drawText("模拟情景，非真实因果预测。决定仍然属于你。", 19, "#566579", 32);
  y += 12;
  if (qr) {
    ctx.drawImage(qr, left, y);
    const qrTop = y;
    y += 48;
    drawText("微信长按保存或转发给朋友参谋", 25, "#17273c", 38, "700", left + qr.width + 26, width - qr.width - 26);
    drawText(`扫码体验 · ${publicSiteUrl}`, 20, "#475569", 34, "400", left + qr.width + 26, width - qr.width - 26);
    y = Math.max(y, qrTop + qr.height);
  } else {
    drawText(`看山坏结局馆 · ${publicSiteUrl}`, 20, "#475569", 34, "400");
  }

  const output = document.createElement("canvas");
  output.width = 1080;
  output.height = y + 48;
  output.getContext("2d")!.drawImage(canvas, 0, 0);
  const dataUrl = output.toDataURL("image/png");
  const blob = await new Promise<Blob>((resolve, reject) =>
    output.toBlob(
      (value) => (value ? resolve(value) : reject(new Error("图片生成未完成，请再试一次。"))),
      "image/png",
    ),
  );
  return {
    dataUrl,
    blob,
    filename: `看山-现实行动预案-${plan.createdAt.slice(0, 10)}.png`,
  };
}

export function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export async function exportPlanPng(plan: ActionPlan) {
  const rendered = await renderPlanPng(plan);
  triggerBlobDownload(rendered.blob, rendered.filename);
  return rendered;
}

/** Short, natural WeChat-ready snippet for asking a friend/partner for a second opinion. */
export function buildWeChatDiscussText(plan: ActionPlan): string {
  const lines = [
    `帮我参谋一下：我最近在纠结「${plan.decision}」`,
    ...plan.comparison.map((run) =>
      `${run.runId === "A" ? "走路线 A 的代价" : "走路线 B 的代价"}：${run.tradeoff}`,
    ),
    `底线是：${plan.confirmedStopLoss}`,
    `我打算 48 小时内先花 ${plan.minimumAction.timeMinutes} 分钟（¥0）做件小事拿实证：${plan.minimumAction.text}`,
    ...(plan.expectedRecord ? [`做完想留下：${plan.expectedRecord}`] : []),
    `你觉得我漏掉什么关键坑没？（用看山坏结局馆提前彩排的：${publicSiteUrl}）`,
  ];
  return lines.join("\n");
}

function escapeIcsText(raw: string): string {
  return raw
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

/** Fold lines exceeding 75 UTF-8 octets per RFC 5545 §3.1 so iOS/macOS Calendar never truncates Chinese descriptions. */
function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;
  const parts: string[] = [];
  let current = "";
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const chBytes = encoder.encode(ch).length;
    if (bytes + chBytes > limit && current) {
      parts.push(current);
      current = ch;
      bytes = chBytes;
      limit = 74; // Continuation line begins with 1 ASCII space octet
    } else {
      current += ch;
      bytes += chBytes;
    }
  }
  if (current) parts.push(current);
  return parts.join("\r\n ");
}

function formatIcsLocalDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}T${pad(date.getHours())}${pad(date.getMinutes())}00`;
}

/** Pure client-side RFC 5545 calendar reminder scheduled inside the 48-hour action window. */
export function buildCalendarIcs(plan: ActionPlan, now: Date = new Date()): string {
  const start = new Date(now.getTime());
  start.setDate(start.getDate() + 1);
  start.setHours(20, 0, 0, 0);
  const durationMins = Math.max(15, Math.min(60, Math.round(plan.minimumAction.timeMinutes)));
  const end = new Date(start.getTime() + durationMins * 60 * 1000);
  const stamp = formatIcsLocalDate(now);
  const uid = `${plan.id.replace(/[^A-Za-z0-9_-]/g, "")}@crashroom.local`;
  const summary = `看山48小时小事：${plan.minimumAction.text.slice(0, 36)}`;
  const desc = [
    `纠结决定：${plan.decision}`,
    `48小时最小验证（${durationMins}分钟 · ¥0）：${plan.minimumAction.text}`,
    ...(plan.expectedRecord ? [`留下记录：${plan.expectedRecord}`] : []),
    ...(plan.fallbackPlan ? [`遇阻收窄：${plan.fallbackPlan}`] : []),
    `止损底线：${plan.confirmedStopLoss}`,
    `做完后可回看山记录发现：${publicSiteUrl}`,
  ].join("\n");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//CrashRoom//Kanshan 48h Action//ZH",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${formatIcsLocalDate(start)}`,
    `DTEND:${formatIcsLocalDate(end)}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `DESCRIPTION:${escapeIcsText(desc)}`,
    "BEGIN:VALARM",
    "TRIGGER:-PT30M",
    "ACTION:DISPLAY",
    `DESCRIPTION:准备花${durationMins}分钟做完这件补证小事`,
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ].map(foldIcsLine).join("\r\n");
}

export function downloadCalendarReminder(plan: ActionPlan, now: Date = new Date()) {
  const ics = buildCalendarIcs(plan, now);
  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
  triggerBlobDownload(blob, `看山48小时提醒-${plan.createdAt.slice(0, 10)}.ics`);
}
