"use client";

import { useState } from "react";
import type { ActionPlan, Timeline } from "@/lib/contracts";
import type { SearchResult } from "@/lib/schemas";
import { exportPlanPng } from "@/lib/export-plan";
import { Icon } from "./Icons";

export const timeLabel = (value: number) => value < 1 ? `${Math.round(value * 60)} 分钟` : `${Number(value.toFixed(2))} 小时`;

export function Kanshan({ compact = false, status = "等你投递一个决定" }: { compact?: boolean; status?: string }) {
  return <figure className={`kanshan-poster ${compact ? "compact" : ""}`}>
    <div className="poster-top"><span>CRASHROOM</span><span>放映员 · 刘看山</span></div>
    <div className="poster-image"><img src="/images/kanshan-official.jpg" width="1280" height="1707" alt="知乎官方刘看山形象，安静地站在银幕前" /></div>
    <figcaption><span className="poster-caption">{status}</span><span className="poster-stamp">OFFICIAL IP</span></figcaption>
  </figure>;
}

export function ResourcePanel({ state }: { state: Timeline }) {
  const run = state.runs[state.activeRunId]!;
  const original = state.userConstraints;
  return <section className="resource-panel" aria-label="模拟资源状态">
    <div className="section-label"><span>手上的余量</span><span className="muted">模拟资源</span></div>
    <div className="resource-main"><div><span className="resource-name">剩余时间</span><strong>{timeLabel(run.resources.timeHours)}</strong><div className="resource-meter"><i style={{ width: `${run.resources.timeHours / original.timeHours * 100}%` }} /></div></div>
      <div><span className="resource-name">预算余量</span><strong>¥ {run.resources.budgetCny}</strong><div className="resource-meter"><i style={{ width: `${original.budgetCny ? run.resources.budgetCny / original.budgetCny * 100 : 0}%` }} /></div></div></div>
    <div className="resource-small"><span><Icon name="check" size={15} /> 退路保留</span><span>{run.resources.preparations.length} 项模拟准备记录</span></div>
    <details className="conditions"><summary>你填写的现实条件</summary><p>{original.fallback}</p><p>止损底线：{original.stopLoss}</p></details>
    <p className="tiny muted">模拟消耗不会扣减你的现实资源。</p>
  </section>;
}

export function SourcePanel({ search }: { search: SearchResult | null }) {
  const evidence = search?.zhihuEvidence || [];
  return <section className="source-panel" aria-label="知乎经历参考">
    <div className="section-label"><span>别人的来路</span><span className="zhihu-mark">知</span></div>
    <p className="source-intro">知乎公开经历线索 · {evidence.length} 条</p>
    {!evidence.length ? <div className="empty-source"><strong>未检索到匹配来源</strong><p>{search?.message || "本次情景将明确作为无来源模拟。"}</p></div> : evidence.map((source, index) => <details className="source-item" key={source.id}>
      <summary><span className="source-index">{String(index + 1).padStart(2, "0")}</span><span>{source.author}</span><span className="source-expand">展开</span></summary>
      <a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}<Icon name="external" size={14} /></a>
      <p className="source-excerpt">{source.excerpt}</p><span className="tiny muted">知乎接口摘要 · 自述真实性未经独立核实</span>
    </details>)}
    <p className="tiny muted source-disclaimer">公开个人经历参考，不代表必然发生。摘要不等于原帖全文。</p>
  </section>;
}

export function TwinTimeline({ state, onReload }: { state: Timeline; onReload: (run: "A" | "B", act: 1 | 2) => void }) {
  const a = state.runs.A, b = state.runs.B;
  if (!b) return null;
  return <section className="timeline-panel" aria-label="双轨时间线对照">
    <div className="section-heading"><div><span className="eyebrow">TIMELINE DIFF</span><h2>同一个起点，两种走法。</h2></div><Icon name="rewind" size={26} /></div>
    <div className="timeline-head"><div><span className="track-mark">A</span><strong>原路线</strong><small>{a.ending ? "已收束" : "已保留"}</small></div><div><span className="track-mark active">B</span><strong>读档路线</strong><small>{b.ending ? "已收束" : "进行中"}</small></div></div>
    {[0, 1, 2].map((index) => <div className="timeline-row" key={index}>{[a, b].map((run) => {
      const record = run.history[index];
      return <div className={`timeline-cell ${run.id === "A" ? "original" : "alternate"}`} key={run.id}>
        <span className="timeline-act">第 {index + 1} 幕{run.id === "B" && index < (b.forkAct || 1) - 1 ? " · 共同事实" : ""}</span>
        <p>{record?.choice.text || (run.current?.act === index + 1 ? "停在这里，等你选择。" : "尚未发生")}</p>
        {record && <p className="timeline-event">{record.frame.aiAdaptation.scene}</p>}
        {record && <span className="timeline-cost">余量 {timeLabel(record.after.timeHours)} · ¥{record.after.budgetCny}</span>}
        {index < 2 && (record || run.current?.act === index + 1) && <button className="text-button" onClick={() => onReload(run.id, index + 1 as 1 | 2)}><Icon name="rewind" size={13} />从这里重选</button>}
      </div>;
    })}</div>)}
    {a.ending && b.ending && <div className="timeline-endings">{[a, b].map((run) => <div key={run.id} className={run.id === "A" ? "original" : "alternate"}><span>{run.id === "A" ? "原路线结局" : "读档路线结局"}</span><p>{run.ending!.aiAdaptation.scene}</p><small>{run.ending!.tradeoff}</small></div>)}</div>}
    {a.ending && b.ending && <div className="timeline-diff"><strong>读档路线{b.resources.timeHours >= a.resources.timeHours ? "多保留" : "多投入"} {timeLabel(Math.abs(b.resources.timeHours - a.resources.timeHours))}，{b.resources.budgetCny >= a.resources.budgetCny ? "多保留" : "多投入"} ¥{Math.abs(b.resources.budgetCny - a.resources.budgetCny)}。</strong><p>{b.ending.tradeoff}</p></div>}
    <p className="tiny muted">模拟情景，非真实因果预测。不同选择改变投入与机会，不保证改变现实结果。</p>
  </section>;
}

export function PlanCard({ plan, savedNotice }: { plan: ActionPlan; savedNotice?: string | null }) {
  const [exporting, setExporting] = useState(false), [error, setError] = useState<string | null>(null);
  async function download() { setExporting(true); setError(null); try { await exportPlanPng(plan); } catch { setError("图片暂未生成，请稍后再试。预案仍保留在这里。"); } finally { setExporting(false); } }
  return <section className="plan-card" aria-label="现实行动预案卡">
    <div className="plan-topline"><span>CRASHROOM · 带回现实</span><Icon name="film" size={22} /></div>
    <h2>现实行动预案</h2><p className="plan-decision">{plan.decision}</p>
    <div className="plan-block"><span className="plan-label">待补齐的前提</span><ul>{plan.prerequisites.map((item) => <li key={item}>{item}</li>)}</ul></div>
    <div className="plan-block"><span className="plan-label">我确认的止损底线</span><p>{plan.confirmedStopLoss}</p></div>
    <div className="plan-block minimum-action"><span className="plan-label">未来 48 小时，只做一件小事</span><p>{plan.minimumAction.text}</p><span className="plan-meta">预留 {plan.minimumAction.timeMinutes} 分钟 · 不增加预算</span></div>
    <p className="plan-closing">{plan.closing}</p><p className="plan-disclaimer">模拟情景，非真实因果预测。</p>
    <button className="button button-ink" onClick={download} disabled={exporting}><Icon name="download" size={18} />{exporting ? "正在生成图片…" : "导出 PNG 预案"}</button>
    {savedNotice && <p className="plan-save">{savedNotice}</p>}{error && <p className="plan-save" role="alert">{error}</p>}
  </section>;
}
