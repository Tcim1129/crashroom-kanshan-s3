import type { ActionPlan } from "./contracts";

export async function exportPlanPng(plan: ActionPlan) {
  await document.fonts.ready;
  const canvas = document.createElement("canvas"); canvas.width = 1080; canvas.height = 6000;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("当前浏览器暂不支持图片导出。");
  ctx.fillStyle = "#f3efe5"; ctx.fillRect(0, 0, 1080, 6000);
  const left = 80, width = 920;
  let y = 90;
  function line(text: string, size = 27, color = "#33352e", gap = 43) {
    ctx!.font = `${size}px 'Microsoft YaHei', 'PingFang SC', sans-serif`; ctx!.fillStyle = color;
    let row = "";
    for (const char of text) {
      if (char === "\n" || ctx!.measureText(row + char).width > width) { ctx!.fillText(row, left, y); y += gap; row = char === "\n" ? "" : char; }
      else row += char;
    }
    if (row) { ctx!.fillText(row, left, y); y += gap; }
  }
  function divider() { y += 14; ctx!.strokeStyle = "#c6bca9"; ctx!.beginPath(); ctx!.moveTo(left, y); ctx!.lineTo(1000, y); ctx!.stroke(); y += 54; }
  line("CRASHROOM  /  看山坏结局馆", 24, "#806848"); y += 28;
  line("现实行动预案", 60, "#22241e", 78); y += 14;
  line(plan.decision, 32, "#484b40", 48); divider();
  line("01  待补齐的前提", 28, "#8f6328"); y += 8;
  plan.prerequisites.forEach((text, index) => { line(`${index + 1}. ${text}`, 26); y += 10; }); divider();
  line("02  我确认的止损底线", 28, "#8f6328"); y += 8; line(plan.confirmedStopLoss, 28); divider();
  line("03  未来 48 小时，只做一件小事", 28, "#8f6328"); y += 8;
  line(plan.minimumAction.text, 29, "#252920", 45);
  line(`预留 ${plan.minimumAction.timeMinutes} 分钟 · 不增加预算`, 23, "#716b5d");
  if (plan.comparison.length > 1) { divider(); line("两条路，各有代价", 27, "#8f6328");
    for (const run of plan.comparison) line(`${run.runId === "A" ? "原路线" : "读档路线"}：${run.tradeoff}`, 23, "#55594f", 36);
  }
  divider(); line(plan.closing, 25, "#55594f", 39); y += 10;
  line("模拟情景，非真实因果预测。决定仍然属于你。", 21, "#7f7c71", 34);
  const output = document.createElement("canvas"); output.width = 1080; output.height = y + 45;
  output.getContext("2d")!.drawImage(canvas, 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) => output.toBlob((value) => value ? resolve(value) : reject(new Error("图片生成未完成，请再试一次。")), "image/png"));
  const url = URL.createObjectURL(blob), link = document.createElement("a");
  link.href = url; link.download = `看山-现实行动预案-${plan.createdAt.slice(0, 10)}.png`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
