"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import type {
  ActionPlan,
  Choice,
  DecisionOptions,
  PremiseDeclaration,
  PremiseOrigin,
  PremiseStatus,
  RiskPremise,
  Run,
  Timeline,
} from "@/lib/contracts";
import type { SearchResult } from "@/lib/schemas";
import { deriveBufferLevel, deriveCostDossier, deriveDualTrackDiff, derivePrerequisiteLedger, sameAction } from "@/lib/analytics";
import {
  buildWeChatDiscussText,
  downloadCalendarReminder,
  renderPlanPng,
  triggerBlobDownload,
  type RenderedPlanImage,
} from "@/lib/export-plan";
import { presentedNarrative } from "@/lib/narrative-facts";
import { stepCapacity, observationLabel } from "@/lib/decision-context";
import {
  actCalendarMilestone,
  formatBudget,
  formatDuration,
  formatShortDate,
} from "@/lib/horizon";
import type { FollowUpStatus, PlanReview } from "./useCrashRoom";
import { Icon } from "./Icons";

export type KanshanMood = "opening" | "loading" | "runA" | "rewind" | "lowResource" | "ending" | "plan" | "safety";

export const timeLabel = (value: number, dailyHours?: number) => formatDuration(value, dailyHours);

export function KanshanResponse({ run, line }: { run: Run; line?: string }) {
  const concern = run.history.at(-1)?.kanshanReply;
  if (!concern) return null;
  return (
    <aside className="conversation-note" aria-label="看山回应">
      <p><strong>你刚才说</strong> {concern}</p>
      <p><strong>刘看山</strong> {line ?? "这次没有生成回应，你的话已留在本轮记录里。"}</p>
    </aside>
  );
}

export const reviewLabels: Record<FollowUpStatus, string> = {
  done: "已做这一步",
  adjusted: "调整了动作",
  deferred: "暂缓",
};

export const premiseOriginLabels: Record<PremiseOrigin, string> = {
  zhihu_excerpt: "知乎摘要线索",
  ai_hypothesis: "AI 补充假设",
  rule_baseline: "通用核对项",
};

export const premiseStatusLabels: Record<PremiseStatus, string> = {
  applies: "我确实这样",
  not_applicable: "不是我情况",
  unknown: "还没摸清",
};

const FOCUSABLE_SELECTOR = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function useDialogFocusTrap(containerRef: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const node = containerRef.current;
    if (!node) return;
    const previous = document.activeElement as HTMLElement | null;
    const focusables = () => Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => el.offsetParent !== null);
    const initial = focusables()[0] ?? node;
    initial.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const items = focusables();
      if (!items.length) {
        event.preventDefault();
        node.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey) {
        if (document.activeElement === first || !node.contains(document.activeElement)) {
          event.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !node.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    };
    node.addEventListener("keydown", onKeyDown);
    return () => {
      node.removeEventListener("keydown", onKeyDown);
      previous?.focus({ preventScroll: true });
    };
  }, [containerRef, active]);
}

const PHASE_STEPS: Record<"start" | "confirm" | "step" | "reload" | "plan", [string, string, string]> = {
  start: [
    "正在提炼关键词，去知乎找真实个人复盘…",
    "正在按你的处境过滤无关帖与推广内容…",
    "正在整理开演前最值得先核对的 3 件事…",
  ],
  confirm: [
    "正在锁定本轮知乎线索与你的底线…",
    "正在对照同款处境的常见卡点…",
    "刘看山正在排演第 1 幕场景（通常 12–18 秒）…",
  ],
  step: [
    "正在记下你刚才的选择与剩余时间账本…",
    "正在结合知乎线索与上一步变化推演阻力…",
    "刘看山正在排演下一幕场景（通常 12–18 秒）…",
  ],
  reload: [
    "正在完整保留首演记录…",
    "正在切回同起点分支，准备改选另一条路…",
    "即将进入改选版…",
  ],
  plan: [
    "正在核对选中的未确认项与你的止损红线…",
    "正在拆一件 48 小时内 0 预算可落地的补证小事…",
    "即将生成可转发、可加日历的行动卡片…",
  ],
};

export function PendingProgress({
  kind,
  note,
  inline = false,
  onCancel,
}: {
  kind: "start" | "confirm" | "step" | "reload" | "plan";
  note?: string;
  inline?: boolean;
  onCancel?: () => void;
}) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    setElapsed(0);
    const id = window.setInterval(() => setElapsed((prev) => prev + 1), 1000);
    return () => window.clearInterval(id);
  }, [kind]);
  const steps = PHASE_STEPS[kind];
  const stageIdx = elapsed < 3 ? 0 : elapsed < 8 ? 1 : 2;
  return (
    <div className={`working-message phased ${inline ? "inline-wait" : ""}`} role="status" aria-live="polite">
      <div className="wm-top">
        <span className="film-spinner" />
        <strong className="wm-headline">{steps[stageIdx]}</strong>
        {elapsed >= 2 && <em className="wm-timer">已等待 {elapsed}s</em>}
        {onCancel && (
          <button type="button" className="wm-cancel-btn" onClick={onCancel}>
            取消等待
          </button>
        )}
      </div>
      <div className="wm-dots" aria-hidden="true">
        {steps.map((label, idx) => (
          <span key={label} className={idx < stageIdx ? "done" : idx === stageIdx ? "active" : ""}>
            {idx + 1}. {label.replace(/（.*?）|…/g, "")}
          </span>
        ))}
      </div>
      {note && <small className="wm-note">{note}</small>}
    </div>
  );
}

const searchStatusNotes: Record<SearchResult["status"], string> = {
  ok: "已检索到知乎公开摘要线索",
  no_match: "未匹配到高度相关的知乎公开帖",
  not_configured: "当前环境未配置知乎检索密钥",
  timeout: "知乎检索接口响应超时",
  auth_error: "知乎检索鉴权未通过",
  rate_limited: "知乎检索免费余量不足，未发起付费调用",
  upstream_error: "知乎检索上游服务暂时不可用",
  invalid_response: "知乎检索返回格式异常",
  safety_blocked: "安全规则已停止检索",
};

export type FlowStepStatus = "pending" | "active" | "done" | "skipped";

export function MainFlowBar({
  statuses,
  stepHints,
  clickableSteps,
  onNavigate,
}: {
  statuses: Record<1 | 2 | 3 | 4, FlowStepStatus>;
  stepHints?: Partial<Record<1 | 2 | 3 | 4, string>>;
  clickableSteps: Record<1 | 2 | 3 | 4, boolean>;
  onNavigate: (target: 1 | 2 | 3 | 4) => void;
}) {
  const items = [
    { num: 1 as const, label: "写下纠结" },
    { num: 2 as const, label: "先核 3 件事" },
    { num: 3 as const, label: "三幕彩排" },
    { num: 4 as const, label: "带走小事" },
  ];
  return (
    <nav className="main-flow-bar" aria-label="体验主线">
      <ol>
        {items.map((item) => {
          const st = statuses[item.num];
          const clickable = clickableSteps[item.num];
          const hint = stepHints?.[item.num];
          const inner = (
            <>
              <span>{st === "done" ? <Icon name="check" size={12} /> : item.num}</span>
              <b>{item.label}</b>
              {hint && <em className="flow-hint">{hint}</em>}
            </>
          );
          return (
            <li
              key={item.num}
              className={`${st} ${clickable ? "clickable" : ""}`}
              aria-current={st === "active" ? "step" : undefined}
            >
              {clickable ? (
                <button
                  type="button"
                  className="flow-step-btn"
                  onClick={() => onNavigate(item.num)}
                  title={item.num === 1 ? "查看本轮已冻结条件" : `切换到${item.label}`}
                >
                  {inner}
                </button>
              ) : (
                <div className="flow-step-static">{inner}</div>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export function Kanshan({
  compact = false,
  mood = "opening",
  status = "定好你要比较的两边，先演一遍。",
}: {
  compact?: boolean;
  mood?: KanshanMood;
  status?: string;
}) {
  return (
    <figure className={`kanshan-poster mood-${mood} ${compact ? "compact" : ""}`}>
      <div className="poster-top">
        <span className="poster-role">
          <i />
          放映员 · 刘看山
        </span>
        <span className="poster-stamp">知乎 IP</span>
      </div>
      <div className="poster-image">
        <img
          src="/images/kanshan-official.jpg"
          width="1280"
          height="1707"
          alt="知乎官方刘看山形象"
        />
      </div>
      <figcaption>
        <span className="poster-caption">{status}</span>
      </figcaption>
    </figure>
  );
}

export function CompactResourceBar({ state }: { state: Timeline }) {
  const run = state.runs[state.activeRunId]!;
  const original = state.userConstraints;
  const timePct = original.timeHours > 0 ? Math.max(0, Math.min(100, (run.resources.timeHours / original.timeHours) * 100)) : 0;
  const budgetPct = original.budgetCny > 0 ? Math.max(0, Math.min(100, (run.resources.budgetCny / original.budgetCny) * 100)) : 0;
  const bufferLevel = run.resources.bufferLevel ?? deriveBufferLevel(original, run.resources);
  const squeezed = bufferLevel === "警戒" || run.resources.fallback === "受挤压";
  const inWindow=state.decisionContext?Math.min(run.resources.timeHours,stepCapacity(state.decisionContext,run.current?.act??3,original.dailyHours,run.history)):run.resources.timeHours;
  // Users enter month-scale budgets (e.g. 120h) but one round only rehearses the first
  // windowDays. Say so plainly instead of implying the remainder is usable or wasted.
  const windowDays=state.decisionContext?.windowDays;
  const windowCapacity=windowDays&&original.dailyHours?windowDays*original.dailyHours:undefined;
  const beyondWindow=windowCapacity!==undefined&&original.timeHours>windowCapacity?original.timeHours-windowCapacity:0;

  return (
    <div className={`compact-resources ${squeezed ? "squeezed" : ""}`} aria-label="当前模拟剩余资源">
      <div className="cr-item">
        <span className="cr-label">
          本轮剩余可用时间
        </span>
        <strong>{formatDuration(run.resources.timeHours, original.dailyHours)}</strong>
        {run.current && inWindow<run.resources.timeHours && <small>
          {windowDays ? `本轮只演前 ${windowDays} 天` : "本轮只演一段时间"}{original.dailyHours ? `，按每天 ${original.dailyHours} 小时` : ""}，这一幕最多安排 {formatDuration(inWindow)}。
          {beyondWindow>0 ? `你填的 ${original.timeHours} 小时里，约 ${beyondWindow} 小时属于更后面的日子，留在账本里，不算浪费，也不会自动完成。` : "没排满的时间留在账本里，不会自动完成。"}
        </small>}
        <div className={`cr-bar ${timePct <= 25 ? "warn" : ""}`}>
          <i style={{ width: `${timePct}%` }} />
        </div>
      </div>
      {original.budgetCny > 0 && (
        <div className="cr-item">
          <span className="cr-label">本轮剩余预算（按需使用）</span>
          <strong>{formatBudget(run.resources.budgetCny)}</strong>
          <div className={`cr-bar budget`}>
            <i style={{ width: `${budgetPct}%` }} />
          </div>
        </div>
      )}
      <div className="cr-status">
        <span className={`fallback-pill ${squeezed ? "squeezed" : bufferLevel === "收紧" ? "tight" : "safe"}`}>
          <Icon name={squeezed ? "pause" : "check"} size={13} />
          {squeezed ? "余量紧张 (≤25%)" : bufferLevel === "收紧" ? "余量收紧" : "余量充裕"}
        </span>
      </div>
    </div>
  );
}

/* Stage 2: Light, Grounded Premise Review */
export function PremiseReviewStage({
  state,
  search,
  busy,
  headingRef,
  onConfirm,
  onBackToEdit,
  onCancel,
}: {
  state: Timeline;
  search: SearchResult | null;
  busy: boolean;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  onConfirm: (declarations: PremiseDeclaration[]) => void;
  onBackToEdit: () => void;
  onCancel?: () => void;
}) {
  const premises = state.premises ?? [];
  const evidenceMap = new Map(state.zhihuEvidence.map((item) => [item.id, item]));
  const [declMap, setDeclMap] = useState<Record<string, { userStatus: PremiseStatus; userNote: string }>>(() =>
    Object.fromEntries(premises.map((p) => [p.id, { userStatus: p.userStatus, userNote: p.userNote ?? "" }])),
  );
  const [openNotes, setOpenNotes] = useState<Record<string, boolean>>({});

  const influenceIds=(state.decisionContext?.evidenceInfluences??[]).map(i=>i.evidenceId);
  const orderedSources=[...state.zhihuEvidence].sort((a,b)=>{
    const rank=(id:string)=>influenceIds.includes(id)?influenceIds.indexOf(id):99;
    return rank(a.id)-rank(b.id);
  });
  const hasZhihu = state.zhihuEvidence.length > 0;
  const searchStatusText = search ? searchStatusNotes[search.status] : "当前未获取外部来源";

  function updateStatus(id: string, userStatus: PremiseStatus) {
    setDeclMap((prev) => ({ ...prev, [id]: { ...prev[id], userStatus } }));
  }

  function updateNote(id: string, userNote: string) {
    setDeclMap((prev) => ({ ...prev, [id]: { ...prev[id], userNote } }));
  }

  function handleSubmit() {
    const declarations: PremiseDeclaration[] = premises.map((p) => {
      const entry = declMap[p.id] ?? { userStatus: "unknown" as const, userNote: "" };
      return {
        id: p.id,
        userStatus: entry.userStatus,
        ...(entry.userNote.trim() ? { userNote: entry.userNote.trim() } : {}),
      };
    });
    onConfirm(declarations);
  }

  return (
    <section className="premise-review-stage" aria-label="核对风险前提">
      <div className="pr-head">
        <div>
          <span className="eyebrow">第 2 步 · 动手前先核 3 件事</span>
          <h1 ref={headingRef} tabIndex={-1}>
            先看清要比较的两边，再标出哪几件事还没摸清
          </h1>
          <p className="pr-sub">
            不用读完所有原帖；拿不准的保持「还没摸清」就能直接开演。开演后会锁定这批来源与条件，方便两条路同起点对照。
          </p>
        </div>
        <button type="button" className="text-button back-setup-btn" disabled={busy} onClick={onBackToEdit}>
          <Icon name="back" size={14} />
          修改方案或条件（重新检索）
        </button>
      </div>

      {/* Read-only frozen bilateral sides (R7: semantic edits go back to Stage 1 to re-fetch matching premises!) */}
      <div className="bilateral-box">
        <div className="bilateral-head-row">
          <span className="bilateral-label">本轮已围绕以下两边检索线索并生成前提</span>
          <button type="button" className="clear-link" disabled={busy} onClick={onBackToEdit}>
            改写两边方案
          </button>
        </div>
        <div className="bilateral-readonly">
          <div className="bilateral-side-card a">
            <em className="side-tag a">方案 A</em>
            <strong>{state.decisionOptions?.optionA}</strong>
          </div>
          <span className="bilateral-vs">VS</span>
          <div className="bilateral-side-card b">
            <em className="side-tag b">方案 B</em>
            <strong>{state.decisionOptions?.optionB}</strong>
          </div>
        </div>
      </div>

      {/* Honest Source Status Strip + Filtered-Out Transparency */}
      <div className={`source-status-strip ${hasZhihu ? "has-source" : "no-source"}`}>
        <span className="zhihu-mark">{hasZhihu ? "知" : "!"}</span>
        <div className="sss-body">
          <strong>
            {search?.message || (hasZhihu ? `已筛出 ${state.zhihuEvidence.length} 条与你处境相关的知乎经历摘要` : searchStatusText)}
          </strong>
          <small>
            {search?.query ? `本次实际检索词：「${search.query}」 · ` : ""}
            {hasZhihu
              ? "主题用于召回；准备时长、已有进度与外部支持按原句核对。方法可以参考，差异条件与原帖结果不能直接套用。"
              : "未强行保留无关帖，也未虚构任何答主经历。你可以直接以无来源假设进入推演。"}
          </small>
          {search?.queryRefinementNotice && <small role="status">{search.queryRefinementNotice}</small>}
          {search?.queries && search.queries.length > 1 && (
            <details className="filtered-out-drawer">
              <summary>查看两侧分别检索与共同检索的实际查询</summary>
              <ul>{search.queries.map(q=><li key={q}>{q}</li>)}</ul>
            </details>
          )}
          {search?.filteredOutNotes && search.filteredOutNotes.length > 0 && (
            <details className="filtered-out-drawer">
              <summary>查看已诚实过滤的 {search.filteredOutNotes.length} 条无关/宣传帖与原因</summary>
              <ul>
                {search.filteredOutNotes.map((note, idx) => (
                  <li key={`${note.title}-${idx}`}>
                    <b>{note.title}</b>
                    <em>（{note.author}）</em>
                    <span>— {note.reason}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </div>

      {/* 4-Dimension Zhihu Condition Comparison Cards (Part IV) */}
      {hasZhihu && (
        <div className="zhihu-audit-section" aria-label="知乎经历条件对照">
          <div className="zas-head">
            <strong>知乎经历与你的条件对照（共 {state.zhihuEvidence.length} 条）</strong>
            <span>原文来自知乎公开摘要 · 条件拆解为规则比对，不把答主没说过的条件挂在答主名下</span>
          </div>
          <div className="zhihu-audit-list">
            {orderedSources.map((src) => {
              const cm = src.conditionMatch;
              const bridge=state.decisionContext?.evidenceInfluences?.find(i=>i.evidenceId===src.id);
              const card = (
                <article key={src.id} className="zhihu-audit-card">
                  <div className="zac-top">
                    <div className="zac-title-wrap">
                      <span className={`zac-rel ${cm?.relevanceLevel === "high" ? "high" : "partial"}`}>
                        {cm?.relevanceLevel === "high" ? "条件较相近" : "部分可对照"}
                      </span>
                      <h3>{src.title.replace(/\s*-\s*知乎$/, "")}</h3>
                      <small>答主：{src.author}</small>
                    </div>
                    <a className="zac-link" href={src.url} target="_blank" rel="noopener noreferrer">
                      核对知乎原帖
                      <Icon name="external" size={13} />
                    </a>
                  </div>

                  {cm && <div className="source-brief">
                    <p><b>条件差异：</b>{cm.diffConditions.length?cm.diffConditions.slice(0,2).join("；"):"摘要未发现明确冲突，未说明的条件仍未知"}</p>
                    <p><b>{bridge?"用于本轮的原帖片段：":"原帖片段："}</b>“{bridge?.quote??cm.referenceQuote}”</p>
                    {cm.missingInfo[0]&&<p><b>仍不清楚：</b>{cm.missingInfo[0]}</p>}
                    <p><b>用于本轮：</b>{state.decisionContext?.evidenceInfluences?.find(i=>i.evidenceId===src.id)?.adaptation??"仅作独立参考；未找到可忠实转化的片段，不据此生成用户前提或剧情规则。"}</p>
                  </div>}
                  <details className="source-full-audit"><summary>展开完整条件比对与自述依据</summary>
                  {cm ? (
                    <div className="zac-grid">
                      <div className="zac-cell same">
                        <span className="zac-label">✓ 哪些条件相同</span>
                        <ul>
                          {cm.sameConditions.length > 0
                            ? cm.sameConditions.map((line) => <li key={line}>{line}</li>)
                            : <li>仅主题相近，具体背景差异较大</li>}
                        </ul>
                      </div>
                      <div className="zac-cell diff">
                        <span className="zac-label">△ 哪些条件不同</span>
                        <ul>
                          {cm.diffConditions.length > 0
                            ? cm.diffConditions.map((line) => <li key={line}>{line}</li>)
                            : <li>当前摘要未出现与你硬底线或身份直接冲突的条件</li>}
                        </ul>
                      </div>
                      <div className="zac-cell missing">
                        <span className="zac-label">? 原帖没交代什么</span>
                        <ul>
                          {cm.missingInfo.map((line) => <li key={line}>{line}</li>)}
                        </ul>
                      </div>
                      <div className="zac-cell quote">
                        <span className="zac-label">❝ 值得参考的一段（知乎摘要原文）</span>
                        <blockquote>“{cm.referenceQuote}”</blockquote>
                        <p className="zac-takeaway">{cm.referenceTakeaway}</p>
                        {!!cm.conditionQuotes?.length && <details><summary>条件判断所依据的作者自述</summary>{cm.conditionQuotes.map(q=><blockquote key={q}>“{q}”</blockquote>)}</details>}
                      </div>
                    </div>
                  ) : (
                    <p className="zac-fallback-excerpt">“{src.excerpt.slice(0, 180)}”</p>
                  )}
                  </details>
                </article>
              );
              return bridge ? card : <details key={src.id} className="source-reference-only"><summary>{src.title.replace(/\s*-\s*知乎$/u,"")} · 仅作主题参考，未用于剧情</summary>{card}</details>;
            })}
          </div>
        </div>
      )}

      {/* 2–3 Lean Premise Cards */}
      <div className="premise-card-list">
        {premises.map((p, index) => {
          const entry = declMap[p.id] ?? { userStatus: "unknown" as const, userNote: "" };
          const src = p.evidenceId ? evidenceMap.get(p.evidenceId) : undefined;
          const noteOpen = Boolean(openNotes[p.id] || entry.userNote.trim());
          return (
            <article key={p.id} className={`premise-card origin-${p.origin}`}>
              <div className="pc-top">
                <span className="pc-index">核对项 0{index + 1}</span>
                <span className={`pc-origin ${p.origin}`}>{premiseOriginLabels[p.origin]}</span>
              </div>

              <h3>{p.statement}</h3>
              <p className="pc-relevance">关联判断：{p.relevance}</p>

              {src && p.excerptQuote && (
                <details className="pc-evidence">
                  <summary>
                    查看知乎摘要片段（{src.author} · {src.title.replace(/\s*-\s*知乎$/, "")}）
                  </summary>
                  <div className="pc-evidence-body">
                    <blockquote>“{p.excerptQuote}”</blockquote>
                    <a href={src.url} target="_blank" rel="noopener noreferrer">
                      打开知乎原帖核对全文
                      <Icon name="external" size={13} />
                    </a>
                  </div>
                </details>
              )}

              <div className="pc-declare">
                <div className="pc-status-group" role="group" aria-label={`前提 ${index + 1} 适用性声明`}>
                  {(["applies", "not_applicable", "unknown"] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      disabled={busy}
                      aria-pressed={entry.userStatus === st}
                      className={`pc-status-btn status-${st} ${entry.userStatus === st ? "active" : ""}`}
                      onClick={() => updateStatus(p.id, st)}
                    >
                      {premiseStatusLabels[st]}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="pc-note-toggle"
                  disabled={busy}
                  onClick={() => setOpenNotes((prev) => ({ ...prev, [p.id]: !noteOpen }))}
                >
                  {noteOpen ? "收起依据" : "+ 补一句依据（可选）"}
                </button>
              </div>

              {noteOpen && (
                <input
                  type="text"
                  className="pc-note-input"
                  aria-label="这条前提的依据"
                  maxLength={160}
                  value={entry.userNote}
                  onChange={(e) => updateNote(p.id, e.target.value)}
                  placeholder="例如：我已经查过比赛截止日 / 还没测过六级真题…"
                  disabled={busy}
                />
              )}
            </article>
          );
        })}
      </div>

      <div className="pr-footer">
        <button type="button" className="button button-primary pr-start-btn" disabled={busy} onClick={handleSubmit}>
          <Icon name="film" size={18} />
          {busy ? "正在排演第 1 幕，请稍候…" : hasZhihu ? "按这些条件开始彩排 →" : "不依赖来源，直接开始彩排 →"}
        </button>
        {busy && <PendingProgress kind="confirm" inline onCancel={onCancel} />}
        <small>
          提示：选「我确实这样 / 不是我情况」只代表你的自述，不等于现实已核实；标为「还没摸清」的项会进入最后的 48 小时补证清单。
        </small>
      </div>
    </section>
  );
}

export function FirstActComparison({
  state, sectionRef, pendingChoice, busy, onResume,
}: {
  state: Timeline;
  sectionRef: RefObject<HTMLElement | null>;
  pendingChoice: Choice | null;
  busy: boolean;
  onResume: (run: "A" | "B") => void;
}) {
  const firstA = state.runs.A.history[0];
  const b = state.runs.B;
  if (!firstA || !b || b.forkAct !== 1) return null;
  const firstB = b.history[0];
  const cards = (["A", "B"] as const).map(id => {
    const run = state.runs[id]!;
    const record = id === "A" ? firstA : firstB;
    const preview = id === "B" && !record ? pendingChoice : null;
    const text = record?.choice.text ?? preview?.label;
    const hours = record ? record.before.timeHours - record.after.timeHours : preview ? Math.abs(preview.resourceDelta.timeHours) : null;
    const tradeoff = record
      ? record.frame.choices.find(choice => choice.id === record.choice.id)?.opportunityCost
      : preview?.opportunityCost;
    return { id, run, text, hours, tradeoff, preview };
  });
  return (
    <section ref={sectionRef} tabIndex={-1} className="first-act-comparison" aria-label="第一幕双轨对比">
      <h2>第一幕 · 同起点对比</h2>
      <p className="first-act-caption">
        {firstB && sameAction(firstA.choice, firstB.choice)
          ? "两边第一幕选了同一个动作。"
          : "只比较这一幕的选择与模拟投入。"}
        {" "}两条路线走完后可看完整结局。
      </p>
      <div className="first-act-grid">
        {cards.map(({ id, run, text, hours, tradeoff, preview }) => (
          <article key={id} className={`first-act-route route-${id.toLowerCase()}`}>
            <h3>{id === "A" ? "首演" : "改选版"}</h3>
            {text && hours !== null ? (
              <dl>
                <div><dt>做了什么</dt><dd>{text}</dd></div>
                <div><dt>{preview ? "预计用时" : "本幕用时"}</dt><dd>{hours} 小时</dd></div>
                <div><dt>暂时放下</dt><dd>{tradeoff || "本次行动未记录具体机会成本。"}</dd></div>
              </dl>
            ) : <p>选完改选版第一步，这里会显示这一幕的代价。</p>}
            {preview && <small role="status">正在确认选择并生成下一幕…</small>}
            {run.current && state.activeRunId !== id && (
              <button type="button" className="text-button" disabled={busy} onClick={() => onResume(id)}>
                继续{id === "A" ? "首演" : "改选版"}第 {run.current.act} 幕
              </button>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}

export function DualTrackMiniRail({ state }: { state: Timeline }) {
  const a = state.runs.A;
  const b = state.runs.B;
  if (!b) return null;
  const currentAct = b.current?.act ?? 4;
  const daily = state.userConstraints.dailyHours;

  return (
    <section className="dual-mini-rail" aria-label="A/B 双轨实时进度对照">
      <div className="rail-row track-a">
        <span className="rail-label">首演</span>
        <div className="rail-nodes">
          {[0, 1, 2].map((idx) => {
            const rec = a.history[idx];
            return (
              <div key={idx} className={`rail-node ${idx + 1 === currentAct ? "align-now" : ""}`}>
                <b>{idx + 1}</b>
                <span>{rec ? rec.choice.text : "未推进"}</span>
              </div>
            );
          })}
        </div>
        <span className="rail-end">
          {a.ending ? `剩 ${formatDuration(a.resources.timeHours, daily)}` : "未走完"}
        </span>
      </div>
      <div className="rail-row track-b">
        <span className="rail-label rewind">改选版</span>
        <div className="rail-nodes">
          {[0, 1, 2].map((idx) => {
            const rec = b.history[idx];
            const isNow = idx + 1 === currentAct;
            const isFork = b.forkAct === idx + 1;
            const isInherited = Boolean(rec && b.forkAct && idx + 1 < b.forkAct);
            return (
              <div
                key={idx}
                className={`rail-node ${isNow ? "now" : rec ? (isInherited ? "inherited" : "changed") : "pending"}`}
              >
                <b>{idx + 1}</b>
                <span>
                  {isNow
                    ? isFork
                      ? "正在此处改选…"
                      : "当前选择中…"
                    : rec
                      ? rec.choice.text
                      : "待推进"}
                </span>
              </div>
            );
          })}
        </div>
        <span className="rail-end rewind">
          剩 {formatDuration(b.resources.timeHours, daily)}
        </span>
      </div>
    </section>
  );
}

export function StoryGrounding({state}:{state:Timeline}){
  const run=state.runs[state.activeRunId]!;
  const context=state.decisionContext;
  const influences=(context?.evidenceInfluences??[]).filter(i=>!run.current||run.current.evidenceInfluenceIds?.includes(i.id));
  return <details className="story-grounding-compact" aria-label="本幕来源如何影响剧情">
    <summary>
      <span>来源与模拟设定溯源</span>
      <small>{influences.length?`关联 ${influences.length} 条知乎线索 · 点击展开核对`:"纯用户条件模拟 · 点击查看共用设定"}</small>
    </summary>
    <div className="sgc-body">
      <p className="sgc-method"><b>本幕验证方法：</b>{influences.length?influences.map(i=>i.adaptation).join("；"):"依据用户条件做小步验证；没有合适片段时，不挂靠知乎来源。"}</p>
      {influences.map(i=>{const source=state.zhihuEvidence.find(s=>s.id===i.evidenceId);const choice=run.current?.choices.find(c=>c.targetSide===i.side);return <article key={i.id}>
        <strong>知乎自述参考 · {source?.author}</strong><blockquote>“{i.quote}”</blockquote>
        <p>条件限制：{i.conditionCaveat}</p><p>本轮模拟改编：{i.adaptation}</p>
        {choice&&<p>对应本幕动作：{choice.label}</p>}
        <p>用户现实仍待核对：{i.userQuestion}</p>
      </article>;})}
      <strong>两条路线共用的模拟设定</strong>
      <ul>{(context?.sharedEvents??[]).map(e=><li key={e.id}>{e.text}（AI模拟设定，非知乎原帖事实）</li>)}</ul>
      <p className="sgc-disclaimer">未核实的真实赛制、考试规则和外部结果保持未知。具体观察只属于本路线模拟，不表示已在现实发生。</p>
    </div>
  </details>;
}

export function SourcePanel({
  search,
  premises = [],
  highlightedId = null,
}: {
  search: SearchResult | null;
  premises?: RiskPremise[];
  highlightedId?: string | null;
}) {
  const evidence = search?.zhihuEvidence || [];
  const premiseByEvidence = new Map(premises.filter((p) => p.evidenceId).map((p) => [p.evidenceId!, p]));
  const statusNote = search ? searchStatusNotes[search.status] : "本次无外部检索";

  return (
    <section className="source-panel" aria-label="知乎参考线索">
      <div className="section-label">
        <span>知乎公开摘要线索</span>
        <span className="zhihu-mark">知</span>
      </div>
      {!evidence.length ? (
        <div className="empty-source">
          <strong>{statusNote}</strong>
          <p>本次为无来源假设模拟，未构造任何知乎经历。</p>
        </div>
      ) : (
        <div className="source-list">
          {evidence.map((source) => {
            const domId = `source-${source.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
            const isHighlighted = highlightedId === source.id;
            const linkedPremise = premiseByEvidence.get(source.id);
            return (
              <details
                id={domId}
                className={`source-item ${isHighlighted ? "highlighted" : ""}`}
                key={source.id}
              >
                <summary>
                  <span className="source-title-preview">{source.title.replace(/\s*-\s*知乎$/, "")}</span>
                  {linkedPremise && (
                    <p className="source-takeaway-line">
                      关联前提（{premiseStatusLabels[linkedPremise.userStatus]}）：{linkedPremise.statement}
                    </p>
                  )}
                  <div className="source-summary-foot">
                    <span>{source.author}</span>
                    <span className="source-expand" aria-hidden="true" />
                  </div>
                </summary>
                <div className="source-body">
                  {source.conditionMatch && (
                    <div className="source-mini-audit">
                      {source.conditionMatch.sameConditions[0] && (
                        <span className="sma-chip same">同：{source.conditionMatch.sameConditions[0]}</span>
                      )}
                      {source.conditionMatch.diffConditions[0] && (
                        <span className="sma-chip diff">异：{source.conditionMatch.diffConditions[0]}</span>
                      )}
                      <blockquote className="sma-quote">“{source.conditionMatch.referenceQuote}”</blockquote>
                    </div>
                  )}
                  <p className="source-excerpt">{source.excerpt}</p>
                  <a href={source.url} target="_blank" rel="noopener noreferrer">
                    打开知乎原帖
                    <Icon name="external" size={13} />
                  </a>
                </div>
              </details>
            );
          })}
        </div>
      )}
    </section>
  );
}

/* Target Premise Picker shared between Ending & DualTrackShowcase (R8: honors all-not-applicable!) */
export function TargetPremisePicker({
  premises,
  selectedId,
  onSelect,
}: {
  premises: RiskPremise[];
  selectedId: string | undefined;
  onSelect: (id: string | undefined) => void;
}) {
  if (!premises.length) return null;
  const unknowns = premises.filter((p) => p.userStatus === "unknown");
  const applied = premises.filter((p) => p.userStatus === "applies");
  const allNotApplicable = unknowns.length === 0 && applied.length === 0;
  const pool = unknowns.length > 0 ? unknowns : applied;

  if (allNotApplicable) {
    return (
      <div className="target-premise-picker all-na" aria-label="本轮前提状态说明">
        <div className="tpp-head">
          <strong>你已将本轮所有预设前提标为「不适用」</strong>
          <span>不会强行把「不适用」项当作未知</span>
        </div>
        <p className="tpp-na-copy">
          直接点击下方按钮将生成一条针对当前决定的通用 0 预算最小核对动作；你也可以展开下方列表，手动挑回其中 1 项重新复核。
        </p>
        <details className="tpp-na-reopen">
          <summary>手动挑回 1 项已标「不适用」的前提重新复核（可选）</summary>
          <div className="tpp-list">
            <button
              type="button"
              className={`tpp-item ${!selectedId ? "active" : ""}`}
              onClick={() => onSelect(undefined)}
            >
              <span className="tpp-dot" />
              <div className="tpp-text">
                <b>不绑定预设前提，直接生成针对本决定的通用小验证</b>
                <small>默认推荐</small>
              </div>
            </button>
            {premises.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`tpp-item ${selectedId === p.id ? "active" : ""}`}
                onClick={() => onSelect(p.id)}
              >
                <span className="tpp-dot" />
                <div className="tpp-text">
                  <b>{p.statement}</b>
                  <small>{premiseOriginLabels[p.origin]} · 你曾标为「不是我情况」，点此可重新复核</small>
                </div>
              </button>
            ))}
          </div>
        </details>
      </div>
    );
  }

  return (
    <div className="target-premise-picker" role="radiogroup" aria-label="选择要优先验证的一项前提">
      <div className="tpp-head">
        <strong>
          {unknowns.length > 0
            ? "挑 1 件还没摸清的事，生成未来 48 小时能落地的补证小事"
            : "本轮都已自述确认 · 可挑 1 项「我确实这样」留存现实书面/实测记录"}
        </strong>
        <span>默认按当前路线推荐，可点选切换</span>
      </div>
      <div className="tpp-list">
        {pool.map((p, idx) => {
          const active = selectedId ? selectedId === p.id : idx === 0;
          return (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={active}
              className={`tpp-item ${active ? "active" : ""}`}
              onClick={() => onSelect(p.id)}
            >
              <span className="tpp-dot" />
              <div className="tpp-text">
                <b>{p.statement}</b>
                <small>
                  {premiseOriginLabels[p.origin]} · 当前状态：{premiseStatusLabels[p.userStatus]}
                </small>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function DualTrackShowcase({
  state,
  busy,
  selectedPremiseId,
  onSelectPremise,
  onReload,
  onMakePlan,
  onInspectConditions,
}: {
  state: Timeline;
  busy: boolean;
  selectedPremiseId: string | undefined;
  onSelectPremise: (id: string | undefined) => void;
  onReload: (run: "A" | "B", act: 1 | 2) => void;
  onMakePlan: (targetPremiseId?: string) => void;
  onInspectConditions: () => void;
}) {
  const a = state.runs.A;
  const b = state.runs.B!;
  const diff = deriveDualTrackDiff(state)!;
  const uc = state.userConstraints;
  const initTime = uc.timeHours || 1;
  const initBudget = uc.budgetCny;
  const aTimePct = Math.max(0, Math.min(100, (diff.aTimeAtComparable / initTime) * 100));
  const bTimePct = Math.max(0, Math.min(100, (diff.bTimeAtComparable / initTime) * 100));
  const aBudgetPct = initBudget > 0 ? Math.max(0, Math.min(100, (diff.aBudgetAtComparable / initBudget) * 100)) : 0;
  const bBudgetPct = initBudget > 0 ? Math.max(0, Math.min(100, (diff.bBudgetAtComparable / initBudget) * 100)) : 0;
  const aDossier = deriveCostDossier(state, a);
  const bDossier = deriveCostDossier(state, b);

  const changedDesc = diff.changedActs.length === 0
    ? "两条路线选择完全相同，同条件同选择得到相同估算结果"
    : diff.changedActs.length === 1
      ? `共改选 1 处（第 ${diff.changedActs[0]} 幕）`
      : `共改选 ${diff.changedActs.length} 处（第 ${diff.changedActs.join("、")} 幕）· 差异为多处改选综合结果`;

  const rowCount = Math.max(a.history.length, b.history.length);

  return (
    <section className="dual-showcase" aria-label="同样条件下两条路线的模拟差异">
      <div className="dual-hero-head">
        <div>
          <span className="eyebrow rewind-pill">
            同条件模拟对照 · {changedDesc}
          </span>
          <h2>同样条件下，两条路线的模拟差异</h2>
        </div>
        <div className="dual-delta-pill">
          {diff.bothCompleted ? "终局模拟估算差：" : `前 ${diff.comparableLength} 幕同长度估算差：`}
          改选版{diff.timeDelta >= 0 ? "多留出" : "多预留"}{" "}
          <strong>{formatDuration(Math.abs(diff.timeDelta), uc.dailyHours)}</strong>
          {initBudget > 0 && (
            <>
              {" · "}
              {diff.budgetDelta >= 0 ? "多留出" : "多预留"} <strong>{formatBudget(Math.abs(diff.budgetDelta))}</strong>
            </>
          )}
        </div>
      </div>

      {!diff.bothCompleted && (
        <div className="plan-warning" role="status">
          首演当前未走完三幕（仅完成 {a.history.length} 幕），下方仅对双方共同完成的第 1–{diff.comparableLength} 幕进行同长度估算对比，不补造未完成结局。
        </div>
      )}

      {/* Compact Outcome & Cost Tradeoff Cards */}
      <div className="versus-grid">
        {([
          { run: a, dossier: aDossier, kind: "original" as const, tag: a.ending ? "首演" : "首演（未走完）", timePct: aTimePct, budgetPct: aBudgetPct, compTime: diff.aTimeAtComparable, compBudget: diff.aBudgetAtComparable },
          { run: b, dossier: bDossier, kind: "alternate" as const, tag: "改选版", timePct: bTimePct, budgetPct: bBudgetPct, compTime: diff.bTimeAtComparable, compBudget: diff.bBudgetAtComparable },
        ]).map(({ run, dossier, kind, tag, timePct, budgetPct, compTime, compBudget }) => (
          <article key={run.id} className={`versus-card ${kind}`}>
            <div className="versus-card-head">
              <span className={`versus-badge ${kind}`}>{tag}</span>
              <span className="versus-code">{dossier.archiveCode}</span>
              <span className={`fallback-pill ${dossier.fallbackSqueezed ? "squeezed" : dossier.bufferLevel === "收紧" ? "tight" : "safe"}`}>
                {dossier.fallbackSqueezed ? "余量紧张" : dossier.bufferLevel === "收紧" ? "余量收紧" : "余量充裕"}
              </span>
            </div>

            <p className="observation-clock">{run.ending?.observationTime}</p>
            <h3>{run.ending ? run.ending.title : `停在第 ${run.history.length} 幕（未走完）`}</h3>
            {run.ending && <KanshanResponse run={run} line={presentedNarrative(state, run).kanshanReplyLine} />}
            {run.ending && presentedNarrative(state,run).notice && <p className="honest-fallback-note">{presentedNarrative(state,run).notice}</p>}
            {run.ending && presentedNarrative(state,run).kind === "model" && <details open><summary>本路线的 AI 情景复盘（可收起）</summary><p className="versus-story">{presentedNarrative(state,run).scene}</p></details>}
            {run.ending?.gainsSummary || run.ending?.lossesSummary ? (
              <div className="versus-gls">
                {run.ending.gainsSummary && (
                  <p className="vgls-row gain">
                    <b>得到：</b>
                    {run.ending.gainsSummary}
                  </p>
                )}
                {run.ending.lossesSummary && (
                  <p className="vgls-row loss">
                    <b>失去 / 代价：</b>
                    {run.ending.lossesSummary}
                  </p>
                )}
                {run.ending.stillUnknowns && (
                  <p className="vgls-row unknown">
                    <b>仍未知：</b>
                    {run.ending.stillUnknowns}
                  </p>
                )}
              </div>
            ) : (
              <p className="versus-story">
                {run.ending
                  ? run.ending.tradeoff
                  : "该路线在走完三幕前即发起了读档，仅保留前段选择与资源事实作为对照基线。"}
              </p>
            )}

            {run.ending?.outlook && <p className="ending-outlook">{run.ending.outlook}</p>}
            <div className="versus-meters">
              <div className="vm-row">
                <span>未投入时数</span>
                <div className="bar-track">
                  <i className={`bar-fill ${kind === "original" ? "a" : "b"}`} style={{ width: `${timePct}%` }} />
                </div>
                <strong>{formatDuration(compTime, uc.dailyHours)}</strong>
              </div>
              {initBudget > 0 && (
                <div className="vm-row">
                  <span>模拟余款</span>
                  <div className="bar-track">
                    <i className={`bar-fill ${kind === "original" ? "a" : "b"}`} style={{ width: `${budgetPct}%` }} />
                  </div>
                  <strong>{formatBudget(compBudget)}</strong>
                </div>
              )}
            </div>

            <div className="versus-foot">
              <span>现实待确认前提：{dossier.uncheckedCount} 项</span>
              <span>模拟安排核对：{dossier.checkedCount} 次</span>
            </div>
          </article>
        ))}
      </div>

      {/* Synchronized Act-by-Act Horizontal Diff Matrix */}
      <div className="sync-diff-section" aria-label="逐幕同步对照">
        <div className="sync-diff-header">
          <strong>逐幕改选清单（模拟估算）</strong>
          <span>节约余量也可能意味着少做或错失窗口；多投入也不自动代表坏选择</span>
        </div>
        <div className="sync-diff-rows">
          {Array.from({ length: rowCount }, (_, idx) => {
            const recA = a.history[idx];
            const recB = b.history[idx];
            const isFork = b.forkAct === idx + 1;
            const isDiff = Boolean(
              recA && recB
                ? !sameAction(recA.choice, recB.choice)
                : true,
            );
            const milestone = recA?.frame.eventTime && recB?.frame.eventTime && recA.frame.eventTime !== recB.frame.eventTime
              ? "两线时点随实际投入分别推进"
              : recA?.frame.eventTime ?? recB?.frame.eventTime ?? actCalendarMilestone(uc, idx + 1);
            return (
              <div key={idx} className={`sync-row ${isFork ? "is-fork" : isDiff ? "is-diff" : ""}`}>
                <div className="sync-act-meta">
                  <span className="sync-act-num">第 {idx + 1} 幕</span>
                  <small>{milestone}</small>
                  {idx < 2 && a.history.length >= idx + 1 && (
                    <button
                      type="button"
                      className="vp-rewind"
                      disabled={busy}
                      onClick={() => onReload("A", (idx + 1) as 1 | 2)}
                    >
                      替换改选版 · 从这幕重选
                    </button>
                  )}
                </div>
                <div className="sync-pair">
                  <div className="sync-cell a">
                    <span className="sync-cell-tag">首演</span>
                    {recA?.frame.eventTime && <small>时点：{recA.frame.eventTime}</small>}
                    {recA && <em className="sync-event-title">遭遇：{recA.frame.title}</em>}
                    {recA?.frame.discoveredSignal && (
                      <p className="sync-event-signal">{recA.frame.discoveredSignal}</p>
                    )}
                    <b>选择：{recA ? recA.choice.text : "（首演未走到本幕）"}</b>
                    <small>
                      {recA
                        ? `本幕预留 ${Math.abs(recA.resourceDelta.timeHours)}h / ¥${Math.abs(recA.resourceDelta.budgetCny)} → 剩 ${formatDuration(recA.after.timeHours, uc.dailyHours)}${initBudget > 0 ? ` · ${formatBudget(recA.after.budgetCny)}` : ""}`
                        : "—"}
                    </small>
                  </div>
                  <div className="sync-mid">
                    <span className={`sync-mid-pill ${isFork ? "fork" : isDiff ? "diff" : "same"}`}>
                      {isFork ? "★ 首次分叉" : isDiff ? "过程分化" : "同选"}
                    </span>
                  </div>
                  <div className="sync-cell b">
                    <span className="sync-cell-tag rewind">改选版</span>
                    {recB?.frame.eventTime && <small>时点：{recB.frame.eventTime}</small>}
                    {recB && <em className="sync-event-title">遭遇：{recB.frame.title}</em>}
                    {recB?.frame.discoveredSignal && (
                      <p className="sync-event-signal">{recB.frame.discoveredSignal}</p>
                    )}
                    <b>选择：{recB ? recB.choice.text : "（改选版未走到本幕）"}</b>
                    <small>
                      {recB
                        ? `本幕预留 ${Math.abs(recB.resourceDelta.timeHours)}h / ¥${Math.abs(recB.resourceDelta.budgetCny)} → 剩 ${formatDuration(recB.after.timeHours, uc.dailyHours)}${initBudget > 0 ? ` · ${formatBudget(recB.after.budgetCny)}` : ""}`
                        : "—"}
                    </small>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Pick 1 Unknown Premise & Confirm Stop-Loss to Generate Action Plan */}
      <div className="dual-next-box">
        <TargetPremisePicker
          premises={state.premises ?? []}
          selectedId={selectedPremiseId}
          onSelect={onSelectPremise}
        />
        <div className="stoploss-confirm-line">
          <span>将保留开场底线：</span>
          <b>{uc.stopLoss}</b>
        </div>
        <div className="dual-cta-bar">
          <button
            type="button"
            className="button button-primary dual-main-cta"
            disabled={busy}
            onClick={() => onMakePlan(selectedPremiseId)}
          >
            <Icon name="check" size={18} />
            保留这条底线，生成现实验证动作 →
          </button>
          <div className="dual-secondary-rewinds">
            <button type="button" className="text-button" disabled={busy} onClick={onInspectConditions}>
              <Icon name="sliders" size={14} />
              查看本轮条件 / 开新局
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

export function SingleEndingStats({ state, run }: { state: Timeline; run: Run }) {
  const dossier = deriveCostDossier(state, run);
  const ledger = derivePrerequisiteLedger(run, state.premises);
  const daily = state.userConstraints.dailyHours;
  return (
    <div className="single-stats">
      <div className="stat-pills">
        <span className="stat-pill code">馆藏 {dossier.archiveCode}</span>
        <span className="stat-pill">
          估算剩 {formatDuration(run.resources.timeHours, daily)}{state.userConstraints.budgetCny > 0 ? ` · ${formatBudget(run.resources.budgetCny)}` : ""}
        </span>
        <span className={`stat-pill ${dossier.fallbackSqueezed ? "warn" : "safe"}`}>
          {dossier.fallbackSqueezed ? "余量紧张" : dossier.bufferLevel === "收紧" ? "余量收紧" : "余量充裕"}
        </span>
        <span className="stat-pill">现实待确认前提 {dossier.uncheckedCount} 项</span>
      </div>
      <details className="ledger-compact">
        <summary>展开本路线 3 步记录（模拟消耗不等于现实支出）</summary>
        <ul>
          {run.history.map((rec, i) => {
            const entry = ledger.entries[i];
            return (
              <li key={i}>
                <strong>第 {i + 1} 幕 · {rec.choice.text}</strong>
                <span>{entry?.status === "checked_in_sim" ? "模拟安排核对（现实仍未知）" : "未安排核对"}</span>
              </li>
            );
          })}
        </ul>
      </details>
    </div>
  );
}

export function PlanCard({
  plan,
  premises,
  busy,
  headingRef,
  savedNotice,
  review,
  onSwitchPremise,
  onReview,
  onBackToDiff,
}: {
  plan: ActionPlan;
  premises?: RiskPremise[];
  busy?: boolean;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  savedNotice?: string | null;
  review?: PlanReview;
  onSwitchPremise?: (premiseId: string) => void;
  onReview?: (status: FollowUpStatus, note?: string) => void;
  onBackToDiff?: () => void;
}) {
  const [exporting, setExporting] = useState(false);
  const [previewPng, setPreviewPng] = useState<RenderedPlanImage | null>(null);
  const pngDialogRef = useRef<HTMLElement | null>(null);
  useDialogFocusTrap(pngDialogRef, Boolean(previewPng));
  const [copiedMode, setCopiedMode] = useState<"wechat" | "full" | null>(null);
  const [calendarSaved, setCalendarSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [findingNote, setFindingNote] = useState(review?.note ?? "");

  // Keep local note input in sync when switching saved plans or target premises!
  useEffect(() => {
    setFindingNote(review?.note ?? "");
  }, [plan.id, review?.note]);

  useEffect(() => {
    if (!previewPng) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        setPreviewPng(null);
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKey, true);
    };
  }, [previewPng]);

  async function openPngPreview() {
    setExporting(true);
    setError(null);
    try {
      const rendered = await renderPlanPng(plan);
      setPreviewPng(rendered);
    } catch {
      setError("图片暂未生成，请稍后再试或先复制文字发给朋友。");
    } finally {
      setExporting(false);
    }
  }

  async function copyText(text: string, mode: "wechat" | "full") {
    setError(null);
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(text);
      } else {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.top = "-9999px";
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(area);
        if (!ok) throw new Error("copy failed");
      }
      setCopiedMode(mode);
      setTimeout(() => setCopiedMode((prev) => (prev === mode ? null : prev)), 2400);
    } catch {
      setError("当前浏览器禁止自动复制，请点「保存 PNG 卡片」长按保存发给朋友。");
    }
  }

  function copyWeChatDiscuss() {
    void copyText(buildWeChatDiscussText(plan), "wechat");
  }

  function copyPlainText() {
    const lines = [
      `【看山坏结局馆 · 现实验证预案${plan.archiveCode ? ` ${plan.archiveCode}` : ""}】`,
      `决定：${plan.decision}`,
      ...(plan.fallbackWarning ? [`提醒：${plan.fallbackWarning}`] : []),
      "",
      ...(plan.targetPremiseText ? [`本次优先验证的前提：${plan.targetPremiseText}`] : []),
      `未来 48 小时最小验证动作（最多 ${plan.minimumAction.timeMinutes} 分钟 · 0 预算）：`,
      plan.minimumAction.text,
      ...(plan.expectedRecord ? [`做完后留下记录：${plan.expectedRecord}`] : []),
      ...(plan.fallbackPlan ? [`做不到时如何收窄：${plan.fallbackPlan}`] : []),
      "",
      "本轮待确认前提：",
      ...plan.prerequisites.map((p, i) => `${i + 1}. ${p}`),
      "",
      `确认保留的止损底线：${plan.confirmedStopLoss}`,
      "",
      plan.comparison.length > 1 ? "本预案参考了 A/B 双轨模拟差异。" : "本预案基于单线模拟生成（未进行双轨读档）。",
      plan.closing,
      "模拟情景，非真实因果预测；模拟消耗不等于现实支出。",
    ];
    void copyText(lines.join("\n"), "full");
  }

  function addCalendarAlert() {
    try {
      downloadCalendarReminder(plan);
      setCalendarSaved(true);
      setTimeout(() => setCalendarSaved(false), 3000);
    } catch {
      setError("当前浏览器暂不支持直接导入日历文件，可以先复制文案到微信文件传输助手。");
    }
  }

  const switchablePremises = (premises ?? []).filter((p) => p.userStatus !== "not_applicable");
  const showSwitcher = Boolean(onSwitchPremise && switchablePremises.length > 1);
  const matchedPremise = plan.targetPremiseId ? premises?.find((p) => p.id === plan.targetPremiseId) : undefined;
  const targetPrefix = matchedPremise?.userStatus === "applies"
    ? "针对你自述符合的前提（建议现实留证）："
    : matchedPremise?.userStatus === "not_applicable"
      ? "你主动选回重新复核的前提："
      : "针对待确认前提：";

  return (
    <section className="plan-card" aria-label="现实验证预案卡">
      <div className="plan-topline">
        <span>现实验证预案{plan.archiveCode ? ` · ${plan.archiveCode}` : ""}</span>
        <div className="plan-topline-right">
          {onBackToDiff && (
            <button type="button" className="text-button" onClick={onBackToDiff}>
              ← 回看对照
            </button>
          )}
          <span className={`generation-label ${plan.generation === "model" ? "model" : "rule_based"}`}>
            {plan.generation === "model" ? "AI 定制动作" : "规则动作"}
          </span>
        </div>
      </div>

      <h2 ref={headingRef} tabIndex={-1}>
        带回现实的一步补证动作
      </h2>
      <p className="plan-decision">{plan.decision}</p>
      {plan.generationNotice && <p role="status" className="source-note">{plan.generationNotice}</p>}

      {showSwitcher && (
        <div className="plan-premise-switcher">
          <span>切换本次优先验证的前提：</span>
          <div className="chip-group">
            {switchablePremises.map((p, idx) => (
              <button
                key={p.id}
                type="button"
                disabled={busy}
                className={`pick-chip compact ${plan.targetPremiseId === p.id ? "active" : ""}`}
                onClick={() => onSwitchPremise?.(p.id)}
              >
                前提 0{idx + 1}：{p.statement.slice(0, 18)}…
              </button>
            ))}
          </div>
        </div>
      )}

      {plan.fallbackWarning && (
        <div className="plan-warning" role="status">
          {plan.fallbackWarning}
        </div>
      )}

      <div className="plan-block minimum-action">
        <span className="plan-label">
          未来 48 小时最小验证动作
          {plan.targetPremiseOrigin ? ` · 对应「${premiseOriginLabels[plan.targetPremiseOrigin]}」` : ""}
        </span>
        {plan.targetPremiseText && <p className="plan-target-quote">{targetPrefix}{plan.targetPremiseText}</p>}
        <p>{plan.minimumAction.text}</p>
        {plan.expectedRecord && (
          <p className="plan-detail-line">
            <strong>留下什么记录：</strong>
            {plan.expectedRecord}
          </p>
        )}
        {plan.fallbackPlan && (
          <p className="plan-detail-line">
            <strong>做不到或遇阻时：</strong>
            {plan.fallbackPlan}
          </p>
        )}
        <span className="plan-meta">
          最多 {plan.minimumAction.timeMinutes} 分钟 · 0 预算 · 模拟消耗不等于现实支出
        </span>
      </div>

      <div className="plan-two-col">
        <div className="plan-block">
          <span className="plan-label">本轮待确认前提</span>
          <ul>
            {plan.prerequisites.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
        <div className="plan-block">
          <span className="plan-label">确认保留的止损底线</span>
          <p>{plan.confirmedStopLoss}</p>
          <span className="plan-scope-note">
            参考范围：{plan.comparison.length > 1 ? "A/B 双轨模拟差异" : "单线推演（未进行双轨读档）"}
          </span>
        </div>
      </div>

      <p className="plan-closing">{plan.closing}</p>

      <div className="plan-actions-row">
        <button type="button" className="button button-ink" onClick={openPngPreview} disabled={exporting}>
          <Icon name="download" size={17} />
          {exporting ? "生成卡片中…" : "生成 PNG 卡片（长按存图）"}
        </button>
        <button type="button" className="button button-outline" onClick={copyWeChatDiscuss}>
          <Icon name="check" size={16} />
          {copiedMode === "wechat" ? "已复制，直接发微信吧" : "复制给朋友参谋"}
        </button>
        <button type="button" className="button button-outline" onClick={addCalendarAlert}>
          <Icon name="calendar" size={16} />
          {calendarSaved ? "已导出日历提醒 (.ics)" : "加到手机日历 (48h)"}
        </button>
        <button type="button" className="text-button" onClick={copyPlainText}>
          {copiedMode === "full" ? "已复制完整清单" : "复制完整文字"}
        </button>
      </div>

      {onReview && (() => {
        const trimmedNote = findingNote.trim();
        const savedNote = review?.note ?? "";
        const canSaveNote = trimmedNote !== savedNote && (Boolean(trimmedNote) || Boolean(review));
        return (
          <div className="followup-bar" aria-label="行动回访记录">
            <div className="followup-head">
              <span>做完后记一句实际发现（会自动留在首页，方便下次带进新彩排）</span>
              {review && <small>已记为「{reviewLabels[review.status]}」</small>}
            </div>
            <div className="followup-buttons">
              {(["done", "adjusted", "deferred"] as const).map((status) => (
                <button
                  key={status}
                  type="button"
                  className={review?.status === status ? "selected" : ""}
                  aria-pressed={review?.status === status}
                  onClick={() => onReview(status, trimmedNote || undefined)}
                >
                  {reviewLabels[status]}
                </button>
              ))}
            </div>
            <div className="followup-note-row">
              <input
                type="text"
                aria-label="行动回访的实际发现"
                maxLength={160}
                value={findingNote}
                onChange={(e) => setFindingNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && canSaveNote) {
                    e.preventDefault();
                    onReview(review?.status ?? "done", trimmedNote || undefined);
                  }
                }}
                placeholder="记下你的实际发现：比如“刚问了 HR 毁约金 5000”或“真题听力超时”…"
              />
              {canSaveNote && (
                <button
                  type="button"
                  className="button-mini-primary"
                  onClick={() => onReview(review?.status ?? "done", trimmedNote || undefined)}
                >
                  保存记录
                </button>
              )}
            </div>
          </div>
        );
      })()}

      {previewPng && (
        <div
          className="modal-backdrop png-preview-backdrop"
          onClick={() => setPreviewPng(null)}
        >
          <section
            ref={pngDialogRef}
            tabIndex={-1}
            className="png-preview-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="预案卡片长按保存"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ppd-head">
              <div>
                <strong>手机 / 微信请长按下方图片保存或转发给朋友</strong>
                <small>电脑用户可直接点下方“下载 PNG 文件”</small>
              </div>
              <button type="button" className="modal-close" aria-label="关闭卡片预览" onClick={() => setPreviewPng(null)}>
                <Icon name="close" size={18} />
              </button>
            </div>
            <div className="ppd-image-wrap">
              <img src={previewPng.dataUrl} alt="看山现实行动预案卡片，长按保存到相册" />
            </div>
            <div className="ppd-actions">
              <button
                type="button"
                className="button button-ink"
                onClick={() => triggerBlobDownload(previewPng.blob, previewPng.filename)}
              >
                <Icon name="download" size={16} />
                下载 PNG 文件
              </button>
              <button type="button" className="button button-outline" onClick={() => setPreviewPng(null)}>
                完成关闭
              </button>
            </div>
          </section>
        </div>
      )}

      {savedNotice && <p className="plan-save">{savedNotice}</p>}
      {error && (
        <p className="plan-save" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/* Read-Only Conditions Inspector Modal (Never silently resets!) */
export function ConditionsInspectorModal({
  state,
  onClose,
  onStartNewSession,
}: {
  state: Timeline;
  onClose: () => void;
  onStartNewSession: () => void;
}) {
  const uc = state.userConstraints;
  const opts = state.decisionOptions;
  const dialogRef = useRef<HTMLElement | null>(null);
  useDialogFocusTrap(dialogRef, true);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="library-dialog inspector-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="查看本轮已冻结条件"
        onClick={(e) => e.stopPropagation()}
      >
        <button className="modal-close" aria-label="关闭条件查看" onClick={onClose}>
          <Icon name="close" size={18} />
        </button>
        <span className="eyebrow">本轮已冻结条件 · 只读</span>
        <h2>当前预演基线</h2>
        <p className="inspector-lead">
          为保证双轨对比在相同条件下进行，当前会话的条件已冻结；直接关闭不会丢失任何进度。
        </p>

        <dl className="inspector-grid">
          <div>
            <dt>纠结决定</dt>
            <dd>{uc.decision}</dd>
          </div>
          {opts && (
            <div>
              <dt>对比两边</dt>
              <dd>
                <strong>方案 A：</strong>{opts.optionA}
                <br />
                <strong>方案 B：</strong>{opts.optionB}
              </dd>
            </div>
          )}
          <div>
            <dt>初始资源上限</dt>
            <dd>
              总计 {formatDuration(uc.timeHours, uc.dailyHours)} · 预算 {formatBudget(uc.budgetCny)}
              {uc.deadlineDate ? ` · 目标日 ${uc.deadlineDate}` : ""}
            </dd>
          </div>
          <div>
            <dt>硬底线 / 退路</dt>
            <dd>{uc.stopLoss}</dd>
          </div>
          {uc.supportTags && uc.supportTags.length > 0 && (
            <div>
              <dt>补充处境</dt>
              <dd>{uc.supportTags.join(" · ")}{uc.topConcern ? `（最担心：${uc.topConcern}）` : ""}</dd>
            </div>
          )}
          {state.premises && state.premises.length > 0 && (
            <div>
              <dt>本轮前提声明</dt>
              <dd>
                <ul className="inspector-premises">
                  {state.premises.map((p) => (
                    <li key={p.id}>
                      <span>[{premiseStatusLabels[p.userStatus]}]</span> {p.statement}
                      {p.userNote ? `（依据：${p.userNote}）` : ""}
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          )}
        </dl>

        <div className="inspector-actions">
          <button type="button" className="button button-primary" onClick={onClose}>
            继续当前预演
          </button>
          <button type="button" className="button button-outline danger-outline" onClick={onStartNewSession}>
            修改条件，开启新一场预演（不沿用当前路线）
          </button>
        </div>
      </section>
    </div>
  );
}
