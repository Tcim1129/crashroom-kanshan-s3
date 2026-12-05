import type { ActionPlan } from "./contracts";
import { publicSiteUrl } from "./site";

export async function exportPlanPng(plan: ActionPlan) {
  await document.fonts.ready;
  const qr = new Image();
  qr.src = "/images/public-site-qr.png";
  await qr.decode();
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
  ctx.drawImage(qr, left, y);
  const qrTop = y;
  y += 48;
  drawText("扫码打开看山坏结局馆", 25, "#17273c", 38, "700", left + qr.width + 26, width - qr.width - 26);
  drawText(publicSiteUrl, 20, "#475569", 34, "400", left + qr.width + 26, width - qr.width - 26);
  y = Math.max(y, qrTop + qr.height);

  const output = document.createElement("canvas");
  output.width = 1080;
  output.height = y + 48;
  output.getContext("2d")!.drawImage(canvas, 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) =>
    output.toBlob(
      (value) => (value ? resolve(value) : reject(new Error("图片生成未完成，请再试一次。"))),
      "image/png",
    ),
  );
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `看山-现实行动预案-${plan.createdAt.slice(0, 10)}.png`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
