"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { ActionPlan } from "@/lib/contracts";
import type { UserConstraints } from "@/lib/schemas";
import { useCrashRoom } from "./useCrashRoom";
import { Icon } from "./Icons";
import { Kanshan, PlanCard, ResourcePanel, SourcePanel, timeLabel, TwinTimeline } from "./SceneParts";

const presets: { name: string; hint: string; value: UserConstraints }[] = [
  { name: "黑客松 × 六级", hint: "4 天冲刺，9 天后考试", value: { decision: "4天冲黑客松，还是优先准备9天后的六级考试？", category: "竞赛", timeHours: 16, budgetCny: 500, fallback: "保留六级报名和每天复习窗口；不追加预算，不通宵，核心路径跑不通就缩减功能。", stopLoss: "保留六级报名和每天复习窗口；不追加预算，不通宵，核心路径跑不通就缩减功能。" } },
  { name: "全职独立开发？", hint: "大三，要不要先走一步", value: { decision: "大三是否全职做独立开发，还是保留课程与实习准备？", category: "项目选择", timeHours: 30, budgetCny: 800, fallback: "保留课程和实习申请；不退学，不借钱，不放弃本学期必修课。", stopLoss: "保留课程和实习申请；不退学，不借钱，不放弃本学期必修课。" } },
  { name: "二战考研 × 秋招", hint: "再考一次，还是先去试试", value: { decision: "跨专业二战考研，还是先参加秋招验证就业机会？", category: "求职", timeHours: 24, budgetCny: 300, fallback: "保留简历投递机会；不借钱报班，先验证专业和岗位门槛。", stopLoss: "保留简历投递机会；不借钱报班，先验证专业和岗位门槛。" } },
];
const initial: UserConstraints = { decision: "", category: "竞赛", timeHours: 16, budgetCny: 500, fallback: "保留课程与复习安排；不借钱，不通宵。", stopLoss: "保留课程与复习安排；不借钱，不通宵。" };

export default function CrashRoom() {
  const room = useCrashRoom();
  const [form, setForm] = useState(initial), [freeAction, setFreeAction] = useState("");
  const [libraryOpen, setLibraryOpen] = useState(false), [viewedPlan, setViewedPlan] = useState<ActionPlan | null>(null);
  useEffect(() => {
    if (!libraryOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow; document.body.style.overflow = "hidden";
    const dialog = document.querySelector<HTMLElement>(".library-dialog"); dialog?.querySelector<HTMLButtonElement>("button")?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setLibraryOpen(false); setViewedPlan(null); }
      if (event.key !== "Tab" || !dialog) return;
      const items = Array.from(dialog.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], input, textarea"));
      const first = items[0], last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", keydown);
    return () => { document.body.style.overflow = overflow; document.removeEventListener("keydown", keydown); previous?.focus(); };
  }, [libraryOpen]);
  const state = room.envelope?.state, run = state?.runs[state.activeRunId];
  const frame = run?.current, ending = run?.ending;
  const busy = Boolean(room.pending), stage = room.safety ? "safety" : state ? "screening" : "opening";
  function start(event: FormEvent) { event.preventDefault(); void room.start(form); }
  async function custom(event: FormEvent) { event.preventDefault(); if (!freeAction.trim()) return; if (await room.step({ text: freeAction.trim() })) setFreeAction(""); }
  const cost = (hours: number, money: number) => hours || money ? `${timeLabel(Math.abs(hours))} · ¥${Math.abs(money)}` : "不新增投入";

  return <div className={`crashroom ${stage}`}>
    <a className="skip-link" href="#room-main">跳到主要内容</a>
    <header className="site-header"><button className="brand" onClick={room.reset} aria-label="看山坏结局馆，返回开场"><span className="brand-icon"><Icon name="film" size={23} /></span><span>看山坏结局馆<small>CRASHROOM</small></span></button>
      <div className="header-actions"><span className="screening-status"><i />S3 试映中</span><button className="library-button" onClick={() => setLibraryOpen(true)}><Icon name="folder" size={17} /><span>我的预案</span><b>{room.recent.length}</b></button></div>
    </header>

    <main id="room-main">
      {room.safety ? <section className="safety-room">
        <div className="safety-content"><span className="eyebrow"><Icon name="pause" size={18} />放映已暂停</span><h1>这一幕，<br />先停在这里。</h1><div className="support-copy">{room.safety.split("\n").map((paragraph) => <p key={paragraph}>{paragraph}</p>)}</div><button className="button button-primary" onClick={room.reset}>返回日常决策</button></div><Kanshan status="先让真实的人，陪在你身边。" />
      </section> : !state ? <section className="opening-grid">
        <div className="opening-content"><div className="intro"><div className="mobile-kanshan"><img src="/images/kanshan-official.jpg" alt="刘看山在等你开场" width="64" height="80" /></div><span className="eyebrow">一间可以读档的决策放映室</span><h1>人生没有撤回键，<br /><em>决定可以提前彩排。</em></h1><p>把一个纠结放进来。看见不同走法的代价，再把选择带回现实。</p></div>
          <div className="preset-row" aria-label="一键试玩案例">{presets.map((preset) => <button key={preset.name} className={`preset ${form.decision === preset.value.decision ? "selected" : ""}`} onClick={() => setForm(preset.value)} disabled={busy}><strong>{preset.name}</strong><span>{preset.hint}</span><Icon name="rewind" size={15} /></button>)}</div>
          <form className="decision-form" onSubmit={start}>
            <div className="form-top"><label htmlFor="decision">你正在纠结什么？</label><span>你的现实条件</span></div>
            <textarea id="decision" className="decision-input" placeholder="比如：项目想再做大一点，但考试已经越来越近……" maxLength={600} required rows={2} value={form.decision} onChange={(event) => setForm({ ...form, decision: event.target.value })} disabled={busy} />
            <div className="category-row" aria-label="决策类别">{(["学习", "求职", "竞赛", "项目选择"] as const).map((category) => <button type="button" key={category} disabled={busy} aria-pressed={form.category === category} className={form.category === category ? "selected" : ""} onClick={() => setForm({ ...form, category })}>{category}</button>)}</div>
            <div className="constraint-row"><label>可投入时间<div className="number-field"><input aria-label="可投入时间，小时" type="number" min="0.25" max="10000" step="0.25" required value={form.timeHours} onChange={(event) => setForm({ ...form, timeHours: Number(event.target.value) })} disabled={busy} /><span>小时</span></div></label><label>预算上限<div className="number-field"><span>¥</span><input aria-label="预算上限，元" type="number" min="0" max="1000000" step="1" required value={form.budgetCny} onChange={(event) => setForm({ ...form, budgetCny: Number(event.target.value) })} disabled={busy} /><span>元</span></div></label></div>
            <label className="bottom-line" htmlFor="bottom-line">退路与止损底线<textarea id="bottom-line" rows={2} maxLength={300} required value={form.stopLoss} onChange={(event) => setForm({ ...form, fallback: event.target.value, stopLoss: event.target.value })} disabled={busy} /></label>
            <button type="submit" className="button button-primary start-button" disabled={busy}><Icon name="film" size={19} />{busy ? "正在检索经历、准备开场…" : "投递决定，开始预演"}</button>
            <div className="form-foot"><span>免登录 · 三幕预演 · 随时读档</span><span>仅适用学习、求职、竞赛与项目选择</span></div>
          </form>
        </div>
        <aside className="opening-aside"><div className="projector-light" /><Kanshan status={busy ? "正在把你的决定放进银幕。" : "不用选对，先看见不同。"} /><div className="poster-note"><span>这里收藏的不是失败。</span><strong>是还来得及改变的下一步。</strong></div></aside>
      </section> : <div className="screening-layout">
        <div className="screening-main">
          <div className="screening-title"><div><span className="eyebrow">{state.activeRunId === "A" ? "原路线 A" : "读档路线 B"} · 决策预演</span><h1>{state.userConstraints.decision}</h1></div><button className="text-button" onClick={room.reset}>重新投递</button></div>
          <div className="mobile-resources"><ResourcePanel state={state} /></div>
          <ol className="act-progress" aria-label="三幕进度">{["初始抉择", "阻力与变化", "阶段后果"].map((title, index) => <li key={title} className={run!.history.length > index ? "done" : frame?.act === index + 1 ? "active" : ""}><span>{run!.history.length > index ? <Icon name="check" size={15} /> : index + 1}</span><b>{title}</b></li>)}</ol>
          {room.plan ? <PlanCard plan={room.plan} savedNotice={room.saveNotice} /> : frame ? <section className="scene-card" aria-label={`第${frame.act}幕预演`}>
            <div className="scene-topline"><span>ACT {String(frame.act).padStart(2, "0")}</span><span className={`generation-label ${frame.aiAdaptation.kind}`}>{frame.aiAdaptation.kind === "model" ? "AI 模拟改编情节" : "规则模拟情节"}</span></div>
            <h2>{frame.title}</h2><p className="scene-prose">{frame.aiAdaptation.scene}</p><div className="scene-tension"><span>这一幕的代价</span><p>{frame.aiAdaptation.tension}</p></div>
            {frame.aiAdaptation.notice && <p className="generation-notice">{frame.aiAdaptation.notice}</p>}
            {run!.history.length > 0 && <details className="last-change"><summary>上一幕为什么改变了余量？</summary><p>{run!.history.at(-1)!.resourceDelta.reason}</p></details>}
            <div className="scene-choices" aria-label="选择应对方式">{frame.choices.map((choice) => <button className="choice-button" key={choice.id} disabled={busy} onClick={() => { setFreeAction(""); void room.step({ choiceId: choice.id }); }}><span className="choice-content"><strong>{choice.label}</strong><span>{choice.detail}</span></span><span className="choice-cost">{cost(choice.resourceDelta.timeHours, choice.resourceDelta.budgetCny)}</span></button>)}</div>
            <form className="custom-action" onSubmit={custom}><label htmlFor="custom-action">或者，按你的方式来</label><div><input id="custom-action" value={freeAction} onChange={(event) => setFreeAction(event.target.value)} maxLength={600} placeholder="说说具体行动，也可以写明时间和预算" disabled={busy} /><button aria-label="提交自己的应对方式" type="submit" disabled={busy || !freeAction.trim()}><Icon name="check" size={20} /></button></div></form>
            <p className="scene-disclaimer">模拟情景，非真实因果预测。选择不会替你发生在现实里。</p>
          </section> : ending ? <section className="scene-card ending-card" aria-label="阶段结局"><div className="scene-topline"><span>本条路线 · 三幕已放映</span><span className="generation-label">{ending.aiAdaptation.kind === "model" ? "AI 模拟改编情节" : "规则模拟情节"}</span></div><h2>{ending.title}</h2><p className="scene-prose">{ending.aiAdaptation.scene}</p><div className="scene-tension"><span>留下的权衡</span><p>{ending.tradeoff}</p></div><div className="reload-options"><button className="button button-secondary" onClick={() => void room.reload("A", 1)}><Icon name="rewind" size={17} />从第一幕重选</button><button className="button button-secondary" onClick={() => void room.reload("A", 2)}><Icon name="rewind" size={17} />从第二幕重选</button></div><button className="button button-primary" disabled={busy} onClick={() => void room.makePlan()}><Icon name="check" size={18} />保留这条底线，生成行动预案</button><p className="scene-disclaimer">不保证第二次更顺利，只让不同选择的代价更清楚。</p></section> : null}
          {busy && <div className="working-message" role="status"><span className="film-spinner" />{room.pending === "reload" ? "正在回到那个选择之前…" : room.pending === "plan" ? "正在把预案带回现实…" : "正在放映这一步之后的情景…"}</div>}
          {run!.history.length > 0 && !room.plan && <div className="reload-inline"><span>想试另一种走法？</span><button className="text-button" onClick={() => void room.reload("A", 1)}><Icon name="rewind" size={14} />第一幕读档</button>{state.runs.A.history.length > 0 && <button className="text-button" onClick={() => void room.reload("A", 2)}>第二幕读档</button>}</div>}
          <TwinTimeline state={state} onReload={(id, act) => void room.reload(id, act)} />
        </div>
        <aside className="screening-sidebar"><ResourcePanel state={state} /><SourcePanel search={room.sourceSearch} /><div className="quiet-kanshan"><img src="/images/kanshan-official.jpg" alt="刘看山" width="70" height="90" /><p>看见代价，<br />再把选择交还给你。</p></div></aside>
      </div>}
      {room.error && <div className="error-message" role="alert"><p>{room.error}</p><button onClick={room.dismissError} aria-label="关闭提示"><Icon name="close" size={16} /></button></div>}
    </main>
    <footer className="site-footer"><span>看山坏结局馆 · 决策读档版</span><span>非医疗工具 · 模拟情景，非真实因果预测</span><span>知乎黑客松 S3</span></footer>

    {libraryOpen && <div className="modal-backdrop" onClick={() => { setLibraryOpen(false); setViewedPlan(null); }}><section className="library-dialog" role="dialog" aria-modal="true" aria-label="本地保存的预案" onClick={(event) => event.stopPropagation()}><button className="modal-close" aria-label="关闭本地预案" onClick={() => { setLibraryOpen(false); setViewedPlan(null); }}><Icon name="close" /></button>{viewedPlan ? <><button className="text-button library-back" onClick={() => setViewedPlan(null)}>返回预案列表</button><PlanCard plan={viewedPlan} savedNotice="这份预案保存在当前浏览器。" /></> : <><span className="eyebrow">只在这个浏览器里</span><h2>最近的现实预案</h2>{room.recent.length ? <div className="saved-plans">{room.recent.map((item) => <button key={item.id} onClick={() => setViewedPlan(item)}><span>{new Date(item.createdAt).toLocaleDateString("zh-CN")}</span><strong>{item.decision}</strong><small>查看预案</small></button>)}</div> : <div className="library-empty"><Icon name="folder" size={38} /><p>这里还没有预案。</p><span>完成三幕预演，就能把下一步留在这里。</span></div>}</>}</section></div>}
  </div>;
}
