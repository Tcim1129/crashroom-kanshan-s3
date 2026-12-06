"use client";

import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { ActionPlan, Choice, PremiseDeclaration } from "@/lib/contracts";
import type { UserConstraints } from "@/lib/schemas";
import { canFollowAction } from "@/lib/timeline";
import { derivePrerequisiteLedger } from "@/lib/analytics";
import { extractDecisionOptions } from "@/lib/premises";
import { presentedNarrative } from "@/lib/narrative-facts";
import { recommendPremise } from "@/lib/evidence-influence";
import {
  assessIntakeSufficiency,
  mergeIntakeReplyIntoConstraints,
  parseSpokenDecision,
  type IntakeAnalysisResult,
  type IntakeQuestionOption,
} from "@/lib/intake";
import {
  actCalendarMilestone,
  addDaysIso,
  diffDaysIso,
  formatBudget,
  formatCompactCost,
  formatDuration,
  formatHorizonSpan,
  formatShortDate,
  todayIso,
} from "@/lib/horizon";
import { useCrashRoom } from "./useCrashRoom";
import { Icon } from "./Icons";
import {
  cleanStoryProse,
  CompactResourceBar,
  ConditionsInspectorModal,
  DualTrackMiniRail,
  DualTrackShowcase,
  FirstActComparison,
  Kanshan,
  KanshanResponse,
  MainFlowBar,
  PendingProgress,
  PlanCard,
  PremiseReviewStage,
  premiseOriginLabels,
  premiseStatusLabels,
  reviewLabels,
  SingleEndingStats,
  SourcePanel,
  StoryGrounding,
  TargetPremisePicker,
  useDialogFocusTrap,
  type FlowStepStatus,
  type KanshanMood,
} from "./SceneParts";

type CategoryGuide = {
  category: UserConstraints["category"];
  label: string;
  shortDesc: string;
  angles: string[];
  placeholder: string;
  exampleText: string;
};

const CATEGORY_GUIDES: CategoryGuide[] = [
  {
    category: "学习",
    label: "学习 / 备考",
    shortDesc: "考试、考研、科研、课程冲突",
    angles: ["目前基础或复习进度", "想对比的两种安排", "最近的考试或截止日期"],
    placeholder: "写下你的真实纠结，比如：大三课业重，暑假是跟导师做科研冲保研，还是刷题投后端实习？",
    exampleText: "大三课业重，暑假是跟导师做科研冲击保研夏令营，还是刷题投互联网后端实习？",
  },
  {
    category: "求职",
    label: "求职 / 转行",
    shortDesc: "秋招、跳槽、留原岗、二战取舍",
    angles: ["当前阶段（应届或在职几年）", "犹豫的两个去向", "最怕错过的招聘或晋升窗口"],
    placeholder: "写下你的真实纠结，比如：跨专业二战考研，还是先参加秋招投简历验证就业机会？",
    exampleText: "跨专业二战考研，还是先参加秋招验证就业机会？",
  },
  {
    category: "竞赛",
    label: "竞赛 / 活动",
    shortDesc: "黑客松、学科竞赛与主线撞期",
    angles: ["赛程时长与必交要求", "冲突的主线任务（考试/工作）", "单人还是组队、有无基础"],
    placeholder: "写下你的真实纠结，比如：4天冲一场黑客松，还是把时间留给 9 天后的英语六级考试？",
    exampleText: "4天冲黑客松，还是优先准备9天后的六级考试？",
  },
  {
    category: "项目选择",
    label: "项目 / 副业",
    shortDesc: "独立开发、副业试水、主业取舍",
    angles: ["身份与可用时段（在职周末/在校课余）", "想做的方向 vs 原先稳妥路线", "能承受的最高试错预算"],
    placeholder: "写下你的真实纠结，比如：在职、周末、低预算做独立开发，还是先在原岗位深耕拿晋升？",
    exampleText: "在职、周末、低预算做独立开发，还是先在原岗位深耕拿晋升？",
  },
];

const QUICK_HOURS = [8, 16, 40, 120, 360] as const;

const QUICK_SPANS = [
  { label: "3 天", days: 3 },
  { label: "1 周", days: 7 },
  { label: "1 个月", days: 30 },
  { label: "3 个月", days: 90 },
  { label: "半年", days: 180 },
  { label: "1 年", days: 365 },
  { label: "2 年", days: 730 },
] as const;

const DAILY_PACES = [
  { label: "1h/天", hours: 1 },
  { label: "2h/天", hours: 2 },
  { label: "4h/天", hours: 4 },
  { label: "8h/天", hours: 8 },
] as const;

const BUDGET_PRESETS = [
  { label: "¥0", value: 0 },
  { label: "¥500", value: 500 },
  { label: "¥2,000", value: 2000 },
  { label: "¥1万", value: 10000 },
] as const;

const CONTEXT_PAIRS: [string, string][] = [
  ["独自推进", "有队友/搭档"],
  ["课余/业余抽空", "全脱产投入"],
  ["从零起步", "已有基础/作品"],
];

const EXTRA_CONTEXT_TAGS = ["有前辈/导师可问", "经济压力较大"] as const;

const CONCERN_OPTIONS = [
  "怕耽误主线考试/工作",
  "怕时间精力白费",
  "怕预算打水漂",
  "怕错过唯一窗口",
  "怕身体熬不住",
] as const;

const STOPLOSS_CHIPS = [
  "不通宵熬夜",
  "不借钱负债",
  "不退学不裸辞",
  "保留主线考试",
  "不追加超额预算",
  "超期及时止损",
] as const;

const CUSTOM_ACTION_STARTERS = [
  "先花 2 小时找过来人聊聊再决定",
  "用最小成本做一版试水验证",
  "先暂停投入，观察一阵守住底线",
] as const;

function clampQuarterHours(raw: number): number {
  const safe = Number.isFinite(raw) ? raw : 1;
  const rounded = Math.round(safe * 4) / 4;
  return Math.max(0.25, Math.min(20000, rounded));
}

function buildInitialForm(baseIso: string): UserConstraints {
  return {
    decision: "",
    category: "学习",
    deadlineDate: addDaysIso(baseIso, 30),
    horizonDays: 30,
    dailyHours: 2,
    timeHours: 16,
    budgetCny: 0,
    fallback: "不通宵熬夜，不借钱负债。",
    stopLoss: "不通宵熬夜，不借钱负债。",
    supportTags: [],
  };
}

const DEFAULT_TODAY = "2026-12-03";

type BrowserSpeechRecognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

type SpeechWindow = Window & {
  SpeechRecognition?: new () => BrowserSpeechRecognition;
  webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
};

export default function CrashRoom() {
  const room = useCrashRoom();
  const [today, setToday] = useState(DEFAULT_TODAY);
  const [form, setForm] = useState<UserConstraints>(() => buildInitialForm(DEFAULT_TODAY));
  const [timeInput, setTimeInput] = useState<string>("16");
  const [budgetInput, setBudgetInput] = useState<string>("0");
  const [dailyInput, setDailyInput] = useState<string>("2");
  const [manualFields, setManualFields] = useState<{
    category?: boolean;
    time?: boolean;
    daily?: boolean;
    budget?: boolean;
    deadline?: boolean;
    stopLoss?: boolean;
    tags?: boolean;
  }>({});
  const [intakeSession, setIntakeSession] = useState<IntakeAnalysisResult | null>(null);
  const [intakePicks, setIntakePicks] = useState<Record<string, IntakeQuestionOption>>({});
  const [intakeFreeReply, setIntakeFreeReply] = useState("");
  const [speechSupported, setSpeechSupported] = useState(false);
  const [listeningTarget, setListeningTarget] = useState<"decision" | "reply" | null>(null);
  const speechRef = useRef<BrowserSpeechRecognition | null>(null);
  const [conditionsOpen, setConditionsOpen] = useState(false);
  const [extrasOpen, setExtrasOpen] = useState(false);
  const [dismissedFindingId, setDismissedFindingId] = useState<string | null>(null);
  const [freeAction, setFreeAction] = useState("");
  const [pendingCustomConfirm, setPendingCustomConfirm] = useState<{ text: string; defaultHours: number } | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [kanshanReply, setKanshanReply] = useState("");
  const [pendingFirstChoice, setPendingFirstChoice] = useState<Choice | null>(null);
  const firstCompareRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (pendingFirstChoice) {
      firstCompareRef.current?.focus({ preventScroll: true });
      firstCompareRef.current?.scrollIntoView({ block: "start", behavior: "instant" });
    }
  }, [pendingFirstChoice]);
  const latestFinding = room.recent
    .map(plan => ({ plan, review: room.reviews[plan.id] }))
    .filter(entry => Boolean(entry.review?.note?.trim()))
    .sort((a, b) => b.review.updatedAt.localeCompare(a.review.updatedAt))[0];
  const [manualPremise, setManualPremise] = useState<{ set: boolean; id: string | undefined }>({ set: false, id: undefined });
  const [showPlanView, setShowPlanView] = useState(true);
  const [showSkipPlanPicker, setShowSkipPlanPicker] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [pendingOverwriteReload, setPendingOverwriteReload] = useState<{ fromRun: "A" | "B"; fromAct: 1 | 2 } | null>(null);
  const [editSidesOpen, setEditSidesOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [viewedPlan, setViewedPlan] = useState<ActionPlan | null>(null);
  const libraryDialogRef = useRef<HTMLElement | null>(null);
  useDialogFocusTrap(libraryDialogRef, libraryOpen);
  const sceneHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const prevStageScrollKeyRef = useRef<string>("opening");

  useEffect(() => {
    const localToday = todayIso();
    setToday(localToday);
    setForm((prev) => (prev.horizonDays ? { ...prev, deadlineDate: addDaysIso(localToday, prev.horizonDays) } : prev));
    const sw = window as SpeechWindow;
    setSpeechSupported(Boolean(sw.SpeechRecognition || sw.webkitSpeechRecognition));
    return () => {
      try { speechRef.current?.stop(); } catch { /* ignore */ }
    };
  }, []);

  const state = room.envelope?.state;
  const isReviewPremises = state?.phase === "review_premises";
  const run = state?.runs[state.activeRunId];
  const frame = !isReviewPremises && run?.current && state ? {...run.current,aiAdaptation:presentedNarrative(state,run)} : null;
  const ending = !isReviewPremises && run?.ending && state ? {...run.ending,aiAdaptation:presentedNarrative(state,run)} : null;
  const busy = Boolean(room.pending);
  const stage = room.safety ? "safety" : state ? "screening" : "opening";

  const bothRunsEnded = Boolean(state?.runs.A.ending && state.runs.B?.ending);
  const inDualCompare = Boolean(state && !isReviewPremises && bothRunsEnded && (!room.plan || !showPlanView));
  const hasFirstActComparison = Boolean(state?.runs.A.history[0] && state.runs.B?.forkAct === 1);
  const otherRun = state?.runs[state.activeRunId === "A" ? "B" : "A"];
  const inPlan = Boolean(room.plan && showPlanView);

  // F4: Separate automatic recommendation from explicit user selection so "all not_applicable" NEVER carries a stale prem-1 ID!
  useEffect(() => {
    setManualPremise({ set: false, id: undefined });
  }, [state?.id, state?.phase]);

  const autoRecommendedPremiseId = state?recommendPremise(state)?.id:undefined;

  const selectedPremiseId = manualPremise.set ? manualPremise.id : autoRecommendedPremiseId;

  function handleSelectPremise(id: string | undefined) {
    setManualPremise({ set: true, id });
  }

  useEffect(() => {
    if (room.plan) {
      setShowPlanView(true);
      setShowSkipPlanPicker(false);
    }
  }, [room.plan]);

  // R9: Scroll to top & focus primary heading on MAJOR phase/act/run transitions (not on local premise switches or toggles!)
  const stageScrollKey = room.safety
    ? "safety"
    : !state
      ? "opening"
      : isReviewPremises
        ? `review-${state.id}`
        : inPlan
          ? `plan-${state.id}-${state.activeRunId}`
          : inDualCompare
            ? `compare-${state.id}-${state.runs.B?.history.length ?? 0}`
            : `act-${state.id}-${state.activeRunId}-${frame?.act ?? "ending"}`;

  useEffect(() => {
    if (prevStageScrollKeyRef.current === stageScrollKey) return;
    const previousKey = prevStageScrollKeyRef.current;
    prevStageScrollKeyRef.current = stageScrollKey;
    setNoteOpen(false);
    setKanshanReply("");
    setPendingCustomConfirm(null);
    setPendingOverwriteReload(null);
    if (stageScrollKey === "opening") return;
    const firstComparisonJustConfirmed = hasFirstActComparison
      && stageScrollKey.endsWith("-B-2") && previousKey === stageScrollKey.replace(/-2$/, "-1");
    if (firstComparisonJustConfirmed) {
      firstCompareRef.current?.focus({ preventScroll: true });
      firstCompareRef.current?.scrollIntoView({ block: "start", behavior: "instant" });
      return;
    }
    const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
    }
    const raf = requestAnimationFrame(() => {
      sceneHeadingRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [stageScrollKey, hasFirstActComparison]);

  useEffect(() => {
    if (!libraryOpen && !inspectorOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setLibraryOpen(false);
        setViewedPlan(null);
        setInspectorOpen(false);
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener("keydown", keydown);
      previous?.focus();
    };
  }, [libraryOpen, inspectorOpen]);

  // Explicit 4-stage statuses (never marks skipped stage as completed!)
  const flowStatuses: Record<1 | 2 | 3 | 4, FlowStepStatus> = !state
    ? { 1: "active", 2: "pending", 3: "pending", 4: "pending" }
    : isReviewPremises
      ? { 1: "done", 2: "active", 3: "pending", 4: "pending" }
      : inPlan
        ? { 1: "done", 2: "done", 3: bothRunsEnded ? "done" : "skipped", 4: "active" }
        : { 1: "done", 2: "done", 3: "active", 4: room.plan ? "done" : "pending" };

  const flowHints: Partial<Record<1 | 2 | 3 | 4, string>> = !state || isReviewPremises
    ? {}
    : inPlan && !bothRunsEnded
      ? { 3: "仅单线" }
      : state.activeRunId === "B" && !bothRunsEnded
        ? { 3: "改选中" }
        : bothRunsEnded && !inPlan
          ? { 3: "已对照" }
          : {};

  const flowClickable: Record<1 | 2 | 3 | 4, boolean> = {
    1: Boolean(state),
    2: false,
    3: Boolean(state && !isReviewPremises && inPlan),
    4: Boolean(room.plan && !inPlan),
  };

  function handleFlowNavigate(target: 1 | 2 | 3 | 4) {
    if (target === 1 && state) {
      if (isReviewPremises) {
        // Not yet in simulation; returning to edit form cleanly preserves all inputs.
        room.reset();
      } else {
        // Active session: open read-only inspector instead of silently wiping progress!
        setInspectorOpen(true);
      }
    } else if (target === 3 && inPlan) {
      setShowPlanView(false);
    } else if (target === 4 && room.plan) {
      setShowPlanView(true);
    }
  }

  function startNewSessionPreservingForm() {
    if (state) {
      setForm(state.userConstraints);
      setTimeInput(String(state.userConstraints.timeHours));
      setBudgetInput(String(state.userConstraints.budgetCny));
      setDailyInput(String(state.userConstraints.dailyHours ?? 2));
    }
    setInspectorOpen(false);
    setPendingOverwriteReload(null);
    room.reset();
  }

  // Bilateral preview, instant natural-language extraction & 14-day rehearsal window preview for Stage 1 form
  const previewOptions = extractDecisionOptions(form);
  const liveParsed = parseSpokenDecision(form.decision, today);
  const liveSufficiency = assessIntakeSufficiency(form.decision, liveParsed, manualFields);
  const previewHorizonDays = form.horizonDays ?? 30;
  const previewWindowDays = Math.min(14, previewHorizonDays);
  const previewDailyHours = form.dailyHours ?? 2;
  const previewWindowCap = Math.round(previewWindowDays * previewDailyHours * 4) / 4;
  const previewBeyondHours =
    form.timeHours > previewWindowCap
      ? Math.round((form.timeHours - previewWindowCap) * 4) / 4
      : 0;

  // Run B follow-A feasibility check (only after fork act, when Run A has that act!)
  const aRecordForCurrentAct =
    state && !isReviewPremises && state.activeRunId === "B" && frame
      ? state.runs.A.history[frame.act - 1] ?? null
      : null;
  const showFollowControl = Boolean(
    aRecordForCurrentAct &&
      state?.runs.B?.forkAct &&
      frame &&
      frame.act > state.runs.B.forkAct,
  );
  const followCheck =
    showFollowControl && state && aRecordForCurrentAct
      ? canFollowAction(state, "B", aRecordForCurrentAct)
      : null;

  // Previous act feedback (for Act 2 & Act 3)
  const prevRecord = run && run.history.length > 0 && frame ? run.history[run.history.length - 1] : null;
  const activePremise = frame?.activePremiseId
    ? state?.premises?.find((p) => p.id === frame.activePremiseId)
    : undefined;
  const realityUnknownCount = state ? derivePrerequisiteLedger(run ?? { history: [] }, state.premises).unresolvedPremiseCount : 0;

  const activeAdaptation = state && run && (frame || ending) ? presentedNarrative(state, run) : undefined;
  const timeRatio =
    state && run && state.userConstraints.timeHours > 0
      ? run.resources.timeHours / state.userConstraints.timeHours
      : 1;
  const bufferSqueezed = run?.resources.fallback === "受挤压";

  const kanshanMood: KanshanMood = room.safety
    ? "safety"
    : !state
      ? busy
        ? "loading"
        : "opening"
      : isReviewPremises
        ? "opening"
        : inPlan
          ? "plan"
          : state.activeRunId === "B"
            ? "rewind"
            : ending
              ? "ending"
              : bufferSqueezed || timeRatio <= 0.35
                ? "lowResource"
                : "runA";

  const kanshanStatus =
    activeAdaptation?.kanshanLine ||
    (kanshanMood === "safety"
      ? "先让真实的人陪在你身边。"
      : kanshanMood === "loading"
        ? "正在向知乎检索线索并整理前提…"
        : isReviewPremises
          ? "先标出哪几件事还没摸清，再一起开演。"
          : kanshanMood === "plan"
            ? "这一步验证小事收好了，决定交还给你。"
            : kanshanMood === "rewind"
              ? "同条件下换个选择，看看代价怎么变化。"
              : kanshanMood === "ending"
                ? state?.activeRunId === "B"
                  ? "改选路线放完了，可以回去补完原线对照，或直接带走小事。"
                  : "首次路线放完了，要不要选一幕改选对照？"
                : bufferSqueezed
                  ? "余量已偏紧，推进前记得留意底线。"
                  : state
                    ? "看清每一步的模拟代价与未知项。"
                    : "定好你要比较的两边，先演一遍。");

  // --- Stage 1 Form Helpers ---
  function applyAutoExtraction(nextText: string, forceResetManual = false) {
    const parsed = parseSpokenDecision(nextText, today);
    const overrides = forceResetManual ? {} : manualFields;
    const base = buildInitialForm(today);
    const nextDaily = !overrides.daily ? (parsed.dailyHours ?? base.dailyHours) : undefined;
    const nextTime = !overrides.time ? (parsed.timeHours ?? base.timeHours) : undefined;
    const nextBudget = !overrides.budget ? (parsed.budgetMentioned && parsed.budgetCny !== undefined ? parsed.budgetCny : base.budgetCny) : undefined;
    if (nextTime !== undefined) setTimeInput(String(nextTime));
    if (nextDaily !== undefined) setDailyInput(String(nextDaily));
    if (nextBudget !== undefined) setBudgetInput(String(nextBudget));
    setForm((prev) => ({
      ...prev,
      decision: nextText,
      optionA: undefined,
      optionB: undefined,
      ...(parsed.category && !overrides.category ? { category: parsed.category } : {}),
      ...(!overrides.deadline
        ? {
            horizonDays: parsed.horizonDays ?? base.horizonDays,
            deadlineDate: parsed.deadlineDate ?? base.deadlineDate,
          }
        : {}),
      ...(nextDaily !== undefined ? { dailyHours: nextDaily } : {}),
      ...(nextTime !== undefined ? { timeHours: nextTime } : {}),
      ...(nextBudget !== undefined ? { budgetCny: nextBudget } : {}),
      ...(!overrides.stopLoss
        ? {
            stopLoss: parsed.stopLoss ?? base.stopLoss,
            fallback: parsed.stopLoss ?? base.fallback,
          }
        : {}),
      ...(!overrides.tags ? { supportTags: parsed.supportTags } : {}),
      topConcern: parsed.topConcern,
    }));
  }

  function applyIntakeExtractedFields(extracted: IntakeAnalysisResult["extracted"], baseForm: UserConstraints): UserConstraints {
    const next: UserConstraints = { ...baseForm };
    if (extracted.category && !manualFields.category) next.category = extracted.category;
    if (extracted.optionA && !baseForm.optionA) next.optionA = extracted.optionA;
    if (extracted.optionB && !baseForm.optionB) next.optionB = extracted.optionB;
    if (extracted.horizonDays && !manualFields.deadline) {
      next.horizonDays = extracted.horizonDays;
      next.deadlineDate = extracted.deadlineDate ?? addDaysIso(today, extracted.horizonDays);
    }
    if (extracted.dailyHours && !manualFields.daily) {
      next.dailyHours = extracted.dailyHours;
      setDailyInput(String(extracted.dailyHours));
    }
    if (extracted.timeHours && !manualFields.time) {
      next.timeHours = clampQuarterHours(extracted.timeHours);
      setTimeInput(String(next.timeHours));
    }
    if (extracted.budgetMentioned && extracted.budgetCny !== undefined && !manualFields.budget) {
      next.budgetCny = extracted.budgetCny;
      setBudgetInput(String(extracted.budgetCny));
    }
    if (extracted.stopLoss && !manualFields.stopLoss) {
      next.stopLoss = extracted.stopLoss;
      next.fallback = extracted.stopLoss;
    }
    if (extracted.supportTags?.length && !manualFields.tags) {
      next.supportTags = [...new Set([...(next.supportTags ?? []), ...extracted.supportTags])].slice(0, 8);
    }
    if (extracted.topConcern) next.topConcern = extracted.topConcern;
    setForm(next);
    return next;
  }

  function toggleVoiceInput(target: "decision" | "reply") {
    if (listeningTarget) {
      try { speechRef.current?.stop(); } catch { /* ignore */ }
      setListeningTarget(null);
      if (listeningTarget === target) return;
    }
    const sw = window as SpeechWindow;
    const Ctor = sw.SpeechRecognition || sw.webkitSpeechRecognition;
    if (!Ctor) return;
    const rec = new Ctor();
    rec.lang = "zh-CN";
    rec.continuous = false;
    rec.interimResults = false;
    rec.onresult = (event) => {
      let transcript = "";
      for (let i = 0; i < event.results.length; i++) {
        if (event.results[i]?.isFinal) transcript += event.results[i][0]?.transcript ?? "";
      }
      const clean = transcript.trim();
      if (!clean) return;
      if (target === "decision") {
        setIntakeSession(null);
        setIntakePicks({});
        const combined = form.decision.trim() ? `${form.decision.trim()}，${clean}` : clean;
        applyAutoExtraction(combined.slice(0, 600));
      } else {
        setIntakeFreeReply((prev) => (prev.trim() ? `${prev.trim()}，${clean}` : clean).slice(0, 220));
      }
    };
    rec.onerror = () => setListeningTarget(null);
    rec.onend = () => setListeningTarget(null);
    speechRef.current = rec;
    setListeningTarget(target);
    try {
      rec.start();
    } catch {
      setListeningTarget(null);
    }
  }

  function setTimeHoursDirect(hours: number) {
    const clean = clampQuarterHours(hours);
    setManualFields((prev) => ({ ...prev, time: true }));
    setForm((prev) => ({ ...prev, timeHours: clean }));
    setTimeInput(String(clean));
  }

  function setBudgetDirect(cny: number) {
    const clean = Math.max(0, Math.min(1000000, Math.round(cny)));
    setManualFields((prev) => ({ ...prev, budget: true }));
    setForm((prev) => ({ ...prev, budgetCny: clean }));
    setBudgetInput(String(clean));
  }

  function setDailyDirect(hours: number) {
    const clean = Math.max(0.25, Math.min(16, Math.round(hours * 4) / 4));
    setManualFields((prev) => ({ ...prev, daily: true }));
    setForm((prev) => ({ ...prev, dailyHours: clean }));
    setDailyInput(String(clean));
  }

  function handleTimeInputChange(raw: string) {
    if (!/^\d*\.?\d*$/.test(raw)) return;
    setManualFields((prev) => ({ ...prev, time: true }));
    setTimeInput(raw);
    const parsed = Number(raw);
    if (raw !== "" && Number.isFinite(parsed) && parsed > 0) {
      setForm((prev) => ({ ...prev, timeHours: clampQuarterHours(parsed) }));
    }
  }

  function handleTimeInputBlur() {
    const parsed = Number(timeInput);
    const clean = timeInput.trim() !== "" && Number.isFinite(parsed) && parsed > 0
      ? clampQuarterHours(parsed)
      : clampQuarterHours(form.timeHours);
    setForm((prev) => ({ ...prev, timeHours: clean }));
    setTimeInput(String(clean));
  }

  function handleBudgetInputChange(raw: string) {
    if (!/^\d*$/.test(raw)) return;
    setManualFields((prev) => ({ ...prev, budget: true }));
    setBudgetInput(raw);
    if (raw !== "") {
      const parsed = Math.max(0, Math.min(1000000, Math.round(Number(raw))));
      setForm((prev) => ({ ...prev, budgetCny: parsed }));
    }
  }

  function handleBudgetInputBlur() {
    const parsed = budgetInput.trim() === "" ? 0 : Math.max(0, Math.min(1000000, Math.round(Number(budgetInput) || 0)));
    setForm((prev) => ({ ...prev, budgetCny: parsed }));
    setBudgetInput(String(parsed));
  }

  function handleDailyInputChange(raw: string) {
    if (!/^\d*\.?\d*$/.test(raw)) return;
    setManualFields((prev) => ({ ...prev, daily: true }));
    setDailyInput(raw);
    const parsed = Number(raw);
    if (raw !== "" && Number.isFinite(parsed) && parsed > 0) {
      setForm((prev) => ({ ...prev, dailyHours: Math.max(0.25, Math.min(16, Math.round(parsed * 4) / 4)) }));
    }
  }

  function handleDailyInputBlur() {
    const parsed = Number(dailyInput);
    const clean = dailyInput.trim() !== "" && Number.isFinite(parsed) && parsed > 0
      ? Math.max(0.25, Math.min(16, Math.round(parsed * 4) / 4))
      : form.dailyHours ?? 2;
    setForm((prev) => ({ ...prev, dailyHours: clean }));
    setDailyInput(String(clean));
  }

  function selectCategoryGuide(category: UserConstraints["category"]) {
    setManualFields((prev) => ({ ...prev, category: true }));
    setForm((prev) => ({ ...prev, category }));
  }

  function clearDecisionInput() {
    const fresh = buildInitialForm(today);
    setManualFields({});
    setIntakeSession(null);
    setIntakePicks({});
    setIntakeFreeReply("");
    setForm({ ...fresh, category: form.category });
    setTimeInput(String(fresh.timeHours));
    setBudgetInput(String(fresh.budgetCny));
    setDailyInput(String(fresh.dailyHours ?? 2));
    document.getElementById("decision")?.focus();
  }

  function fillExampleDraft(exampleText: string) {
    setManualFields({});
    setIntakeSession(null);
    setIntakePicks({});
    setIntakeFreeReply("");
    applyAutoExtraction(exampleText, true);
    document.getElementById("decision")?.focus();
  }

  function selectQuickSpan(days: number) {
    setManualFields((prev) => ({ ...prev, deadline: true }));
    setForm((prev) => ({
      ...prev,
      horizonDays: days,
      deadlineDate: addDaysIso(today, days),
      dailyHours: prev.dailyHours ?? 2,
    }));
  }

  function handleDeadlineChange(nextIso: string) {
    if (!nextIso) return;
    const days = Math.max(1, Math.min(1825, diffDaysIso(today, nextIso)));
    setManualFields((prev) => ({ ...prev, deadline: true }));
    setForm((prev) => ({
      ...prev,
      deadlineDate: nextIso,
      horizonDays: days,
      dailyHours: prev.dailyHours ?? 2,
    }));
  }

  function applyEstimatedHoursFromDate() {
    const days = form.horizonDays ?? 30;
    const daily = form.dailyHours ?? 2;
    const est = clampQuarterHours(days * daily);
    setManualFields((prev) => ({ ...prev, time: true }));
    setForm((prev) => ({
      ...prev,
      timeHours: est,
    }));
    setTimeInput(String(est));
  }

  function togglePairTag(tag: string, pair: [string, string]) {
    setManualFields((prev) => ({ ...prev, tags: true }));
    setForm((prev) => {
      const current = prev.supportTags ?? [];
      const other = pair[0] === tag ? pair[1] : pair[0];
      const next = current.includes(tag)
        ? current.filter((item) => item !== tag)
        : [...current.filter((item) => item !== other), tag];
      return { ...prev, supportTags: next };
    });
  }

  function toggleExtraTag(tag: string) {
    setManualFields((prev) => ({ ...prev, tags: true }));
    setForm((prev) => {
      const current = prev.supportTags ?? [];
      const next = current.includes(tag) ? current.filter((item) => item !== tag) : [...current, tag];
      return { ...prev, supportTags: next.slice(0, 8) };
    });
  }

  function toggleStopLossChip(phrase: string) {
    setManualFields((prev) => ({ ...prev, stopLoss: true }));
    setForm((prev) => {
      const raw = prev.stopLoss.trim();
      const parts = raw ? raw.split(/[，,；;。]+/).map((s) => s.trim()).filter(Boolean) : [];
      const exists = parts.some((p) => p === phrase || p.includes(phrase));
      const nextParts = exists
        ? parts.filter((p) => p !== phrase && !p.includes(phrase))
        : [...parts, phrase];
      const joined = nextParts.length ? `${nextParts.join("，")}。` : "";
      return { ...prev, stopLoss: joined, fallback: joined };
    });
  }

  function buildFinalPayload(source: UserConstraints = form): UserConstraints {
    const parsedTime = Number(timeInput);
    const finalHours = source === form && timeInput.trim() !== "" && Number.isFinite(parsedTime) && parsedTime > 0
      ? clampQuarterHours(parsedTime)
      : clampQuarterHours(source.timeHours);
    const finalBudget = source === form
      ? (budgetInput.trim() === "" ? 0 : Math.max(0, Math.min(1000000, Math.round(Number(budgetInput) || 0))))
      : Math.max(0, Math.min(1000000, Math.round(source.budgetCny)));
    const safeStopLoss = source.stopLoss.trim() || "保留原有退路与节奏，不通宵，不借钱。";
    return {
      decision: source.decision.trim(),
      category: source.category,
      timeHours: finalHours,
      budgetCny: finalBudget,
      fallback: safeStopLoss,
      stopLoss: safeStopLoss,
      ...(source.optionA?.trim() ? { optionA: source.optionA.trim() } : {}),
      ...(source.optionB?.trim() ? { optionB: source.optionB.trim() } : {}),
      ...(source.deadlineDate ? { deadlineDate: source.deadlineDate } : {}),
      ...(source.horizonDays ? { horizonDays: source.horizonDays } : {}),
      ...(source.dailyHours ? { dailyHours: source.dailyHours } : {}),
      ...(source.supportTags && source.supportTags.length > 0 ? { supportTags: source.supportTags } : {}),
      ...(source.topConcern ? { topConcern: source.topConcern } : {}),
    };
  }

  function launchWithPayload(payload: UserConstraints) {
    setForm(payload);
    setTimeInput(String(payload.timeHours));
    setBudgetInput(String(payload.budgetCny));
    if (payload.dailyHours) setDailyInput(String(payload.dailyHours));
    setIntakeSession(null);
    setIntakePicks({});
    setIntakeFreeReply("");
    void room.start(payload, true);
  }

  async function requestIntakeFollowUp() {
    const trimmed = form.decision.trim();
    if (!trimmed) return;
    const result = await room.analyzeIntake(trimmed, form.category, today);
    if (!result) return;
    const updatedForm = applyIntakeExtractedFields(result.extracted, form);
    if (result.questions.length > 0) {
      setIntakeSession(result);
      setIntakePicks({});
      setIntakeFreeReply("");
    } else {
      launchWithPayload(buildFinalPayload(updatedForm));
    }
  }

  function submitIntakeAndStart() {
    const merged = mergeIntakeReplyIntoConstraints(
      buildFinalPayload(form),
      Object.values(intakePicks),
      intakeFreeReply,
      today,
    );
    launchWithPayload(buildFinalPayload(merged));
  }

  async function start(event: FormEvent) {
    event.preventDefault();
    if (!form.decision.trim()) return;
    // If the user already answered the follow-up card, merge and launch immediately.
    if (intakeSession) {
      submitIntakeAndStart();
      return;
    }
    // If the user only typed a short/sparse sentence, ask 2-3 targeted background questions first so the story has real substance.
    if (!liveSufficiency.ready) {
      await requestIntakeFollowUp();
      return;
    }
    launchWithPayload(buildFinalPayload(form));
  }

  function handleConfirmPremises(declarations: PremiseDeclaration[]) {
    void room.confirm(declarations);
  }

  function requestReload(fromRun: "A" | "B", fromAct: 1 | 2) {
    // Only prompt before overwriting an existing Run B that already has recorded progress.
    if (state?.runs.B && state.runs.B.history.length > 0) {
      setPendingOverwriteReload({ fromRun, fromAct });
      return;
    }
    void room.reload(fromRun, fromAct);
  }

  function confirmOverwriteReload() {
    if (!pendingOverwriteReload) return;
    const { fromRun, fromAct } = pendingOverwriteReload;
    setPendingOverwriteReload(null);
    void room.reload(fromRun, fromAct);
  }

  async function submitChoice(choiceId: "focus" | "focus_b" | "verify" | "pause") {
    setFreeAction("");
    if (state?.activeRunId === "B" && frame?.act === 1) {
      setPendingFirstChoice(frame.choices.find(choice => choice.id === choiceId) ?? null);
    }
    const ok = await room.step({ choiceId }, kanshanReply).finally(() => setPendingFirstChoice(null));
    if (ok) {
      setKanshanReply("");
      setNoteOpen(false);
    }
  }

  async function submitFollowAction() {
    if (!followCheck?.feasible) return;
    setFreeAction("");
    const ok = await room.step(followCheck.action, kanshanReply);
    if (ok) {
      setKanshanReply("");
      setNoteOpen(false);
    }
  }

  async function executeCustomText(text: string) {
    setPendingCustomConfirm(null);
    if (await room.step({ text }, kanshanReply)) {
      setFreeAction("");
      setKanshanReply("");
      setNoteOpen(false);
    }
  }

  async function custom(event: FormEvent) {
    event.preventDefault();
    const trimmed = freeAction.trim();
    if (!trimmed) return;
    const hasExplicitDuration = /\d+(?:\.\d+)?\s*(?:小时|钟头|h|分钟|分)|[一二两三四五六七八九十半]\s*(?:个)?(?:小时|钟头|分钟)/iu.test(trimmed);
    const isPauseText = /^(?:先)?(?:暂停|停下|休息|观望|暂缓|不动)/u.test(trimmed);
    if (!hasExplicitDuration && !isPauseText) {
      const defaultHours = Math.abs(frame?.choices[0]?.resourceDelta.timeHours ?? 2);
      setPendingCustomConfirm({ text: trimmed, defaultHours });
      return;
    }
    await executeCustomText(trimmed);
  }

  const maxDate = addDaysIso(today, 1825);
  const minDate = addDaysIso(today, 1);

  return (
    <div className={`crashroom ${stage}`}>
      <a className="skip-link" href="#room-main">
        跳到主要内容
      </a>

      <div className="sr-only" aria-live="polite">
        {isReviewPremises
          ? "进入前提核对阶段"
          : frame
            ? `第 ${frame.act} 幕：${frame.title}`
            : ending
              ? `阶段后果：${ending.title}`
              : inPlan
                ? "现实验证预案已生成"
                : ""}
      </div>

      <header className="site-header">
        <div className="site-header-inner">
          <button
            className="brand"
            onClick={() => (state && !isReviewPremises ? setInspectorOpen(true) : room.reset())}
            aria-label="看山坏结局馆"
          >
            <span className="brand-icon">
              <Icon name="film" size={19} />
            </span>
            <span className="brand-text">
              <strong>看山坏结局馆</strong>
              <small>CRASHROOM</small>
            </span>
          </button>

          {!room.safety && (
            <MainFlowBar
              statuses={flowStatuses}
              stepHints={flowHints}
              clickableSteps={flowClickable}
              onNavigate={handleFlowNavigate}
            />
          )}

          <div className="header-actions">
            <button className="library-button" onClick={() => setLibraryOpen(true)}>
              <Icon name="folder" size={15} />
              <span>我的预案</span>
              <b>{room.recent.length}</b>
            </button>
          </div>
        </div>
      </header>

      <main id="room-main">
        {room.error && (
          <div className="error-message top-pinned" role="alert">
            <p>{room.error}</p>
            <button type="button" onClick={room.dismissError} aria-label="关闭提示">
              <Icon name="close" size={16} />
            </button>
          </div>
        )}
        {room.safety ? (
          <section className="safety-room">
            <div className="safety-content">
              <span className="eyebrow rewind-pill">
                <Icon name="pause" size={14} />
                放映已暂停
              </span>
              <h1>
                这一幕，
                <br />
                先停在这里。
              </h1>
              <div className="support-copy">
                {room.safety.split("\n").map((paragraph) => (
                  <p key={paragraph}>{paragraph}</p>
                ))}
              </div>
              <button className="button button-primary" onClick={room.reset}>
                返回日常决策
              </button>
            </div>
            <Kanshan mood="safety" status="先让真实的人陪在你身边。" />
          </section>
        ) : !state ? (
          /* ================= STAGE 1: 设定决定（4 项常驻 + 可展开多维补充） ================= */
          <>
            {room.storageNotice && (
              <div className="resume-banner" role="status">
                <div className="resume-copy">
                  <span className="resume-tag">提示</span>
                  <strong>{room.storageNotice}</strong>
                </div>
                <button type="button" className="text-button" onClick={room.dismissStorageNotice}>
                  知道了
                </button>
              </div>
            )}

            {room.resumable && (
              <div className="resume-banner" role="region" aria-label="继续上次预演">
                <div className="resume-copy">
                  <span className="resume-tag">上次未看完</span>
                  <strong>{room.resumable.envelope.state.userConstraints.decision}</strong>
                </div>
                <div className="resume-actions">
                  <button type="button" className="button-mini-primary" onClick={room.resumeSession}>
                    继续放映
                  </button>
                  <button type="button" className="text-button" onClick={room.dismissResume}>
                    忽略
                  </button>
                </div>
              </div>
            )}

            <section className="opening-grid">
              <div className="opening-content">
                <div className="intro">
                  <div className="mobile-kanshan">
                    <div className="mobile-kanshan-avatar">
                      <img src="/images/kanshan-official.jpg" alt="刘看山" width="44" height="44" />
                    </div>
                    <div className="mobile-kanshan-copy">
                      <strong>放映员 · 刘看山</strong>
                      <span>从知乎线索找前提，再把两种选择演一遍。</span>
                    </div>
                  </div>
                  <h1>
                    人生没有撤回键，
                    <br />
                    <em>决定可以提前彩排。</em>
                  </h1>
                  <p>按你的真实处境写下犹豫的两边，系统先去知乎找可对照经历与条件差异，再陪你演一遍不同做法的代价。</p>
                </div>
                {latestFinding && dismissedFindingId !== latestFinding.plan.id && (
                  <aside className="conversation-note" aria-label="上次的行动回访">
                    <div className="finding-top">
                      <strong>你上次记下的实际发现</strong>
                      <div className="finding-actions">
                        <button
                          type="button"
                          className="clear-link"
                          disabled={busy}
                          onClick={() => {
                            const cleanNote = latestFinding.review.note!.trim().replace(/[。！!？?；;\s]+$/u, "");
                            const prefix = `上次实测已确认：${cleanNote}。`;
                            setForm((prev) => {
                              if (prev.decision.includes(cleanNote)) return prev;
                              const rest = prev.decision.trim();
                              return {
                                ...prev,
                                decision: rest ? `${prefix}${rest}` : `${prefix}现在纠结`,
                                optionA: undefined,
                                optionB: undefined,
                              };
                            });
                            document.getElementById("decision")?.focus();
                          }}
                        >
                          带进本次决定
                        </button>
                        <button
                          type="button"
                          className="clear-link"
                          onClick={() => setDismissedFindingId(latestFinding.plan.id)}
                        >
                          先隐藏
                        </button>
                      </div>
                    </div>
                    <p>{latestFinding.review.note}</p>
                    <small>{latestFinding.plan.decision} · 本机记录</small>
                  </aside>
                )}

                {/* Directional Category Prompts (No forced preset demo!) */}
                {(() => {
                  const activeGuide = CATEGORY_GUIDES.find((g) => g.category === form.category) ?? CATEGORY_GUIDES[0];
                  return (
                    <>
                      <div className="aspect-guide-grid" role="group" aria-label="先选你的纠结属于哪一方面">
                        {CATEGORY_GUIDES.map((g) => {
                          const selected = form.category === g.category;
                          return (
                            <button
                              type="button"
                              key={g.category}
                              disabled={busy}
                              aria-pressed={selected}
                              className={`aspect-guide-btn ${selected ? "selected" : ""}`}
                              onClick={() => selectCategoryGuide(g.category)}
                            >
                              <strong>{g.label}</strong>
                              <small>{g.shortDesc}</small>
                            </button>
                          );
                        })}
                      </div>

                      <form className="decision-workbench" onSubmit={start}>
                        {/* Core 1: User's Own Decision + Lightweight Writing Angle Hints */}
                        <div className="wb-section">
                          <div className="wb-head">
                            <label htmlFor="decision">1. 直接说一句你的纠结（时间、预算、底线都会自动识别）</label>
                            <div className="wb-head-actions">
                              {speechSupported && (
                                <button
                                  type="button"
                                  className={`voice-mic-btn ${listeningTarget === "decision" ? "listening" : ""}`}
                                  disabled={busy}
                                  onClick={() => toggleVoiceInput("decision")}
                                >
                                  <Icon name="mic" size={14} />
                                  {listeningTarget === "decision" ? "正在听…点此停止" : "语音说一句"}
                                </button>
                              )}
                              {form.decision.trim() ? (
                                <button type="button" className="clear-link" disabled={busy} onClick={clearDecisionInput}>
                                  清空重写
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="clear-link"
                                  disabled={busy}
                                  onClick={() => fillExampleDraft(activeGuide.exampleText)}
                                >
                                  填入参考句
                                </button>
                              )}
                            </div>
                          </div>
                          <div className="writing-guide-strip" aria-label="可以直接一句话顺带提到">
                            <span className="wgs-label">顺口说到会自动填入：</span>
                            {activeGuide.angles.map((angle) => (
                              <span key={angle} className="guide-angle-chip">
                                {angle}
                              </span>
                            ))}
                          </div>
                          <textarea
                            id="decision"
                            className="decision-input"
                            placeholder={activeGuide.placeholder}
                            maxLength={600}
                            required
                            rows={3}
                            value={form.decision}
                            onChange={(event) => {
                              setIntakeSession(null);
                              setIntakePicks({});
                              applyAutoExtraction(event.target.value);
                            }}
                            disabled={busy}
                          />
                          {form.decision.trim().length >= 3 && liveParsed.detectedLabels.length > 0 && (
                            <div className="auto-detected-bar" aria-label="已自动识别并填入的背景信息">
                              <span className="adb-label">
                                <Icon name="sparkles" size={13} />
                                已从你这句话自动填入：
                              </span>
                              <div className="adb-pills">
                                {liveParsed.detectedLabels.map((label) => (
                                  <span key={label} className="adb-pill">{label}</span>
                                ))}
                              </div>
                            </div>
                          )}
                          {form.decision.trim().length >= 3 && !liveSufficiency.ready && !intakeSession && (
                            <div className="intake-hint-strip" role="note">
                              <strong>背景还偏少：</strong>
                              <span>{liveSufficiency.reason}</span>
                            </div>
                          )}
                          {form.decision.trim().length >= 4 && (
                            <div className="auto-sides-wrap">
                              <div className="auto-sides-preview" aria-label="识别出的两种做法">
                                <span className="asp-pill a">方案 A：{previewOptions.optionA}</span>
                                <span className="asp-vs">VS</span>
                                <span className="asp-pill b">方案 B：{previewOptions.optionB}</span>
                                <button
                                  type="button"
                                  className="clear-link asp-edit-btn"
                                  disabled={busy}
                                  onClick={() => setEditSidesOpen((prev) => !prev)}
                                >
                                  {editSidesOpen ? "收起微调" : "微调两边"}
                                </button>
                              </div>
                              {editSidesOpen && (
                                <div className="bilateral-inputs stage1-sides">
                                  <label>
                                    <em className="side-tag a">方案 A</em>
                                    <input
                                      type="text"
                                      maxLength={120}
                                      value={form.optionA ?? previewOptions.optionA}
                                      onChange={(e) => setForm({ ...form, optionA: e.target.value })}
                                      disabled={busy}
                                    />
                                  </label>
                                  <span className="bilateral-vs">VS</span>
                                  <label>
                                    <em className="side-tag b">方案 B</em>
                                    <input
                                      type="text"
                                      maxLength={120}
                                      value={form.optionB ?? previewOptions.optionB}
                                      onChange={(e) => setForm({ ...form, optionB: e.target.value })}
                                      disabled={busy}
                                    />
                                  </label>
                                </div>
                              )}
                            </div>
                          )}
                        </div>

                  {/* Lightweight 1-Line Default Conditions Bar (10-second start on mobile; 1 tap opens full customization!) */}
                  <div className={`conditions-summary-card ${conditionsOpen ? "open" : ""}`}>
                    <div className="csc-head">
                      <div className="csc-pills" aria-label="本轮默认条件摘要">
                        <span className="csc-pill">
                          {previewHorizonDays > 14 ? `先演前 ${previewWindowDays} 天` : `${previewWindowDays} 天内`}
                        </span>
                        <span className="csc-pill">投入 {form.timeHours}h（日均 {previewDailyHours}h）</span>
                        <span className="csc-pill">预算 {formatBudget(form.budgetCny)}</span>
                        <span className="csc-pill stoploss">底线：{form.stopLoss.slice(0, 22)}{form.stopLoss.length > 22 ? "…" : ""}</span>
                      </div>
                      <button
                        type="button"
                        className="csc-toggle"
                        aria-expanded={conditionsOpen}
                        disabled={busy}
                        onClick={() => setConditionsOpen((prev) => !prev)}
                      >
                        {conditionsOpen ? "收起条件 ▲" : "修改时长 / 预算 / 底线 ▾"}
                      </button>
                    </div>
                    {!conditionsOpen && previewBeyondHours > 0 && (
                      <p className="wb-window-note" role="note">
                        本轮三幕先演前 {previewWindowDays} 天（最多安排 {previewWindowCap}h）；多出的 {previewBeyondHours}h 留给更后面的日子，不会自动消耗。
                      </p>
                    )}
                  </div>

                  {conditionsOpen && (
                    <div className="conditions-drawer-body">
                  {/* Core 2 & 3: Committed Hours & Budget (Always Visible When Expanded, Crisp & Independent!) */}
                  <div className="wb-section">
                    <div className="core-two-grid">
                      <div className="wb-field">
                        <label htmlFor="total-hours">2. 本轮可投入总时长（小时，支持自由输入）</label>
                        <div className="quick-num-combo">
                          <div className="mini-num-input wide">
                            <input
                              id="total-hours"
                              type="text"
                              inputMode="decimal"
                              placeholder="如 16 或 2.5"
                              required
                              value={timeInput}
                              onChange={(e) => handleTimeInputChange(e.target.value)}
                              onBlur={handleTimeInputBlur}
                              disabled={busy}
                            />
                            <span>小时</span>
                          </div>
                          <div className="chip-group">
                            {QUICK_HOURS.map((h) => (
                              <button
                                type="button"
                                key={h}
                                disabled={busy}
                                className={`pick-chip compact ${form.timeHours === h ? "active" : ""}`}
                                onClick={() => setTimeHoursDirect(h)}
                              >
                                {h}h
                              </button>
                            ))}
                          </div>
                        </div>
                        {previewBeyondHours > 0 ? (
                          <p className="wb-window-note" role="note">
                            本轮三幕最多先演前 {previewWindowDays} 天（按日均 {previewDailyHours}h 最多安排 {previewWindowCap}h）；多出的 {previewBeyondHours}h 留给更后面的日子，留在账本里不会自动消耗（可在下方“补充条件”调整每日投入）。
                          </p>
                        ) : previewHorizonDays > 14 ? (
                          <p className="wb-window-note" role="note">
                            长期决定本轮三幕先演前 14 天，其余天数留给后续现实安排。
                          </p>
                        ) : null}
                      </div>

                      <div className="wb-field">
                        <label htmlFor="budget-cny">3. 预算上限（元，支持任意整数）</label>
                        <div className="quick-num-combo">
                          <div className="mini-num-input wide">
                            <span>¥</span>
                            <input
                              id="budget-cny"
                              type="text"
                              inputMode="numeric"
                              placeholder="如 0、199 或 3500"
                              required
                              value={budgetInput}
                              onChange={(e) => handleBudgetInputChange(e.target.value)}
                              onBlur={handleBudgetInputBlur}
                              disabled={busy}
                            />
                            <span>元</span>
                          </div>
                          <div className="chip-group">
                            {BUDGET_PRESETS.map((b) => (
                              <button
                                type="button"
                                key={b.value}
                                disabled={busy}
                                className={`pick-chip compact ${form.budgetCny === b.value ? "active emerald" : ""}`}
                                onClick={() => setBudgetDirect(b.value)}
                              >
                                {b.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Core 4: Hard Stop-Loss / Fallback */}
                  <div className="wb-section">
                    <div className="wb-head">
                      <label htmlFor="bottom-line">4. 退路与止损底线（不可突破的红线）</label>
                    </div>
                    <div className="chip-group stoploss-chips">
                      {STOPLOSS_CHIPS.map((phrase) => {
                        const active = form.stopLoss.includes(phrase);
                        return (
                          <button
                            type="button"
                            key={phrase}
                            disabled={busy}
                            aria-pressed={active}
                            className={`pick-chip compact ${active ? "active dark" : ""}`}
                            onClick={() => toggleStopLossChip(phrase)}
                          >
                            {active ? "✓ " : "+ "}
                            {phrase}
                          </button>
                        );
                      })}
                    </div>
                    <input
                      id="bottom-line"
                      className="stoploss-input"
                      type="text"
                      maxLength={300}
                      required
                      placeholder="例如：不借钱、不通宵、保留主线考试或课程"
                      value={form.stopLoss}
                      onChange={(event) => {
                        setManualFields((prev) => ({ ...prev, stopLoss: true }));
                        setForm({ ...form, fallback: event.target.value, stopLoss: event.target.value });
                      }}
                      disabled={busy}
                    />
                  </div>

                  {/* Collapsible Multi-Dimensional Panel: Date Picker, Long Horizon, Daily Pace, Reality Context & Concern */}
                  <div className="extras-accordion">
                    <button
                      type="button"
                      className="extras-toggle"
                      aria-expanded={extrasOpen}
                      onClick={() => setExtrasOpen((prev) => !prev)}
                      disabled={busy}
                    >
                      <span className="et-left">
                        <Icon name="calendar" size={15} />
                        <strong>补充条件（可选）</strong>
                        <small>
                          {form.deadlineDate ? `目标日 ${formatShortDate(form.deadlineDate)}` : "未设日期"}
                          {form.dailyHours ? ` · 日均 ${form.dailyHours}h` : ""}
                          {form.supportTags?.length ? ` · ${form.supportTags.slice(0, 2).join("/")}` : ""}
                        </small>
                      </span>
                      <span className="et-arrow">{extrasOpen ? "收起 ▲" : "展开日期 / 处境 / 顾虑 ▾"}</span>
                    </button>

                    {extrasOpen && (
                      <div className="extras-body">
                        <div className="horizon-panel">
                          <span className="wb-sublabel">目标 / 截止日期与快捷跨度（超过 14 天的长期决定，本轮三幕先演前 14 天）</span>
                          <div className="chip-group">
                            {QUICK_SPANS.map((span) => (
                              <button
                                type="button"
                                key={span.days}
                                disabled={busy}
                                className={`pick-chip compact ${form.horizonDays === span.days ? "active" : ""}`}
                                onClick={() => selectQuickSpan(span.days)}
                              >
                                {span.label}
                              </button>
                            ))}
                          </div>
                          <div className="date-pace-grid">
                            <label className="wb-field">
                              <span>目标 / 截止日期</span>
                              <div className="date-input-wrap">
                                <input
                                  type="date"
                                  aria-label="目标或截止日期"
                                  min={minDate}
                                  max={maxDate}
                                  value={form.deadlineDate ?? addDaysIso(today, 30)}
                                  onChange={(e) => handleDeadlineChange(e.target.value)}
                                  disabled={busy}
                                />
                                <em className="date-badge">
                                  距今 {formatHorizonSpan(form.horizonDays ?? 30)}
                                </em>
                              </div>
                            </label>

                            <div className="wb-field">
                              <span>每天参考投入（与总工时独立）</span>
                              <div className="pace-row">
                                {DAILY_PACES.map((p) => (
                                  <button
                                    type="button"
                                    key={p.hours}
                                    disabled={busy}
                                    className={`pick-chip compact ${form.dailyHours === p.hours ? "active" : ""}`}
                                    onClick={() => setDailyDirect(p.hours)}
                                  >
                                    {p.label}
                                  </button>
                                ))}
                                <div className="mini-num-input">
                                  <input
                                    aria-label="自定义每天投入小时数"
                                    type="text"
                                    inputMode="decimal"
                                    placeholder="如 1.5"
                                    value={dailyInput}
                                    onChange={(e) => handleDailyInputChange(e.target.value)}
                                    onBlur={handleDailyInputBlur}
                                    disabled={busy}
                                  />
                                  <span>h/天</span>
                                </div>
                                <button
                                  type="button"
                                  className="estimate-fill-btn"
                                  disabled={busy}
                                  onClick={applyEstimatedHoursFromDate}
                                  title="仅作估算参考，填入后你仍可自由修改总工时"
                                >
                                  按日均×天数填入估算（{clampQuarterHours((form.horizonDays ?? 30) * (form.dailyHours ?? 2))}h）
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>

                        <div className="multi-dim-group">
                          <span className="wb-sublabel">你的现实处境（可选，帮助限定模拟范围）</span>
                          <div className="context-tags-wrap">
                            {CONTEXT_PAIRS.map((pair) => (
                              <div key={pair[0]} className="tag-pair-seg" role="group">
                                {pair.map((tag) => {
                                  const active = form.supportTags?.includes(tag) ?? false;
                                  return (
                                    <button
                                      type="button"
                                      key={tag}
                                      disabled={busy}
                                      aria-pressed={active}
                                      className={active ? "active" : ""}
                                      onClick={() => togglePairTag(tag, pair)}
                                    >
                                      {tag}
                                    </button>
                                  );
                                })}
                              </div>
                            ))}
                            {EXTRA_CONTEXT_TAGS.map((tag) => {
                              const active = form.supportTags?.includes(tag) ?? false;
                              return (
                                <button
                                  type="button"
                                  key={tag}
                                  disabled={busy}
                                  aria-pressed={active}
                                  className={`pick-chip compact ${active ? "active" : ""}`}
                                  onClick={() => toggleExtraTag(tag)}
                                >
                                  + {tag}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="multi-dim-group">
                          <span className="wb-sublabel">最担心什么？（可选）</span>
                          <div className="chip-group">
                            {CONCERN_OPTIONS.map((c) => {
                              const active = form.topConcern === c;
                              return (
                                <button
                                  type="button"
                                  key={c}
                                  disabled={busy}
                                  aria-pressed={active}
                                  className={`pick-chip compact ${active ? "active amber" : ""}`}
                                  onClick={() => setForm({ ...form, topConcern: active ? undefined : c })}
                                >
                                  {c}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                    </div>
                  )}

                  {/* Conversational Background Clarifier (when user gave very little context) */}
                  {intakeSession && intakeSession.questions.length > 0 && (
                    <section className="intake-clarifier-card" aria-label="刘看山追问补全背景">
                      <div className="icc-head">
                        <img src="/images/kanshan-official.jpg" alt="刘看山" width="42" height="42" className="icc-avatar" />
                        <div className="icc-intro">
                          <strong>刘看山先问你 {intakeSession.questions.length} 个小问题，故事才演得实</strong>
                          <p>{intakeSession.kanshanNote}</p>
                        </div>
                      </div>

                      <div className="icc-questions">
                        {intakeSession.questions.map((q, idx) => {
                          const picked = intakePicks[q.id];
                          return (
                            <div key={q.id} className="icc-q">
                              <span className="icc-q-title">
                                <em>0{idx + 1}</em> {q.question}
                              </span>
                              <div className="icc-options" role="group" aria-label={q.question}>
                                {q.options.map((opt) => {
                                  const active = picked?.label === opt.label;
                                  return (
                                    <button
                                      key={opt.label}
                                      type="button"
                                      disabled={busy}
                                      aria-pressed={active}
                                      className={`icc-opt-btn ${active ? "active" : ""}`}
                                      onClick={() =>
                                        setIntakePicks((prev) => {
                                          const next = { ...prev };
                                          if (active) delete next[q.id];
                                          else next[q.id] = opt;
                                          return next;
                                        })
                                      }
                                    >
                                      {active ? "✓ " : ""}
                                      {opt.label}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div className="icc-reply-row">
                        <input
                          type="text"
                          className="icc-reply-input"
                          aria-label="也可以直接补充一句现状、时间或预算"
                          maxLength={220}
                          disabled={busy}
                          value={intakeFreeReply}
                          onChange={(e) => setIntakeFreeReply(e.target.value)}
                          placeholder="或直接补充一句（时间、预算、现状都能识别）…"
                        />
                        {speechSupported && (
                          <button
                            type="button"
                            className={`voice-mic-btn ${listeningTarget === "reply" ? "listening" : ""}`}
                            disabled={busy}
                            onClick={() => toggleVoiceInput("reply")}
                          >
                            <Icon name="mic" size={14} />
                            {listeningTarget === "reply" ? "停止" : "语音补充"}
                          </button>
                        )}
                      </div>

                      <div className="icc-actions">
                        <button
                          type="button"
                          className="button button-primary"
                          disabled={busy || (Object.keys(intakePicks).length === 0 && !intakeFreeReply.trim())}
                          onClick={submitIntakeAndStart}
                        >
                          <Icon name="film" size={17} />
                          {room.pending === "start" ? "正在检索知乎经历…" : "背景补实了，去找知乎经历并开演 →"}
                        </button>
                        <button
                          type="button"
                          className="text-button"
                          disabled={busy}
                          onClick={() => launchWithPayload(buildFinalPayload(form))}
                        >
                          不补了，按现有信息直接演
                        </button>
                      </div>
                    </section>
                  )}

                  {/* Launch Bar — Smart Intake vs Direct Launch + Cancel */}
                  <div className="wb-launch">
                    {!intakeSession && (
                      <div className="launch-row">
                        <button type="submit" className="button button-primary start-button" disabled={busy || !form.decision.trim()}>
                          <Icon name={liveSufficiency.ready ? "film" : "sparkles"} size={18} />
                          {room.pending === "intake"
                            ? "刘看山正在读懂你的情况…"
                            : room.pending === "start"
                              ? "正在检索知乎经历…"
                              : liveSufficiency.ready
                                ? "找知乎经历，先核 3 件事 →"
                                : "下一步：让看山帮我补实背景 →"}
                        </button>
                        {!liveSufficiency.ready && form.decision.trim().length >= 2 && !busy && (
                          <button
                            type="button"
                            className="button button-outline"
                            onClick={() => launchWithPayload(buildFinalPayload(form))}
                          >
                            直接开演
                          </button>
                        )}
                        {liveSufficiency.ready && form.decision.trim().length >= 6 && !busy && (
                          <button
                            type="button"
                            className="button button-outline"
                            onClick={() => void requestIntakeFollowUp()}
                          >
                            让看山追问补全
                          </button>
                        )}
                        {(room.pending === "start" || room.pending === "intake") && (
                          <button type="button" className="button button-outline cancel-start-btn" onClick={room.cancelPending}>
                            取消
                          </button>
                        )}
                      </div>
                    )}
                    {(room.pending === "start" || room.pending === "intake") && (
                      <PendingProgress
                        kind={room.pending === "intake" ? "intake" : "start"}
                        note="取消不会清空已填内容。"
                        inline
                        onCancel={room.cancelPending}
                      />
                    )}
                    <p className="privacy-disclosure">
                      隐私说明：提交的纠结与条件会发往知乎公开检索及第三方大模型用于本轮推演；会话与预案仅存在当前浏览器，不会上传建档。
                    </p>
                  </div>
                </form>
                    </>
                  );
                })()}
              </div>

              <aside className="opening-aside">
                <Kanshan mood={kanshanMood} status={kanshanStatus} />
              </aside>
            </section>
          </>
        ) : isReviewPremises ? (
          /* ================= STAGE 2: 核对来源前提 ================= */
          <div className="focused-stage">
            <PremiseReviewStage
              state={state}
              search={room.sourceSearch}
              busy={busy}
              headingRef={sceneHeadingRef}
              onConfirm={handleConfirmPremises}
              onBackToEdit={() => {
                setEditSidesOpen(true);
                room.reset();
              }}
              onCancel={room.cancelPending}
            />
          </div>
        ) : inDualCompare ? (
          /* ================= STAGE 3B: 同条件双轨模拟对照 ================= */
          <div className="focused-stage">
            <div className="stage-top-bar">
              <div>
                <h1 ref={sceneHeadingRef} tabIndex={-1} className="stage-decision-title">
                  {state.userConstraints.decision}
                </h1>
              </div>
              <button className="text-button" onClick={() => setInspectorOpen(true)}>
                <Icon name="sliders" size={14} />
                查看本轮条件 / 开新局
              </button>
            </div>
            {pendingOverwriteReload && (
              <div className="overwrite-confirm-banner" role="alert">
                <span>
                  从第 {pendingOverwriteReload.fromAct} 幕重新改选会替换当前的改选版（首演记录完整保留），确认继续吗？
                </span>
                <div className="ocb-actions">
                  <button type="button" className="button-mini-primary" onClick={confirmOverwriteReload}>
                    确认替换改选版
                  </button>
                  <button type="button" className="text-button" onClick={() => setPendingOverwriteReload(null)}>
                    先不改
                  </button>
                </div>
              </div>
            )}
            <DualTrackShowcase
              state={state}
              busy={busy}
              selectedPremiseId={selectedPremiseId}
              onSelectPremise={handleSelectPremise}
              onReload={requestReload}
              onMakePlan={(premId) => void room.makePlan(premId)}
              onInspectConditions={() => setInspectorOpen(true)}
            />
            {busy && (
              <PendingProgress kind={room.pending === "plan" ? "plan" : "reload"} onCancel={room.cancelPending} />
            )}
          </div>
        ) : inPlan ? (
          /* ================= STAGE 4: 带走可观察补证行动 ================= */
          <div className="focused-stage narrow">
            <div className="stage-top-bar">
              <span className="eyebrow">第 4 步 · 带走行动</span>
              <button className="text-button" onClick={() => setInspectorOpen(true)}>
                <Icon name="sliders" size={14} />
                查看本轮条件 / 开新局
              </button>
            </div>
            <PlanCard
              plan={room.plan!}
              premises={state.premises}
              busy={busy}
              headingRef={sceneHeadingRef}
              savedNotice={room.saveNotice}
              review={room.reviews[room.plan!.id]}
              onSwitchPremise={(premId) => {
                handleSelectPremise(premId);
                void room.makePlan(premId);
              }}
              onReview={(status, note) => room.setPlanReview(room.plan!.id, status, note)}
              onBackToDiff={() => setShowPlanView(false)}
            />
            {busy && (
              <PendingProgress kind="plan" onCancel={room.cancelPending} />
            )}
          </div>
        ) : (
          /* ================= STAGE 3A: 三幕试走（首次路线 A / 改选路线 B） ================= */
          <div className="screening-layout">
            <div className="screening-main">
              <div className="screening-title">
                <div>
                  <span className={`eyebrow ${state.activeRunId === "B" ? "rewind-pill" : ""}`}>
                    {state.activeRunId === "A" ? "首演" : "改选版 · 同条件对照"}
                    {!state.zhihuEvidence.length ? " · 无来源假设模拟" : ""}
                  </span>
                  <h1>{state.userConstraints.decision}</h1>
                  {state.decisionOptions && (
                    <div className="active-context-strip">
                      <span className="ctx-chip side-a">方案 A：{state.decisionOptions.optionA}</span>
                      <span className="ctx-chip side-b">方案 B：{state.decisionOptions.optionB}</span>
                      {state.userConstraints.deadlineDate && (
                        <span className="ctx-chip">目标 {formatShortDate(state.userConstraints.deadlineDate)}</span>
                      )}
                    </div>
                  )}
                </div>
                <button className="text-button back-setup-btn" onClick={() => setInspectorOpen(true)}>
                  <Icon name="sliders" size={14} />
                  本轮条件
                </button>
              </div>

              <CompactResourceBar state={state} />

              {pendingOverwriteReload && (
                <div className="overwrite-confirm-banner" role="alert">
                  <span>
                    从第 {pendingOverwriteReload.fromAct} 幕重新改选会替换当前的改选版（首演完整保留），确认继续吗？
                  </span>
                  <div className="ocb-actions">
                    <button type="button" className="button-mini-primary" onClick={confirmOverwriteReload}>
                      确认替换改选版
                    </button>
                    <button type="button" className="text-button" onClick={() => setPendingOverwriteReload(null)}>
                      先不改
                    </button>
                  </div>
                </div>
              )}

              {state.activeRunId === "A" && state.runs.A.history[0] && !state.runs.B && frame && (
                <div className="first-act-invite">
                  <strong>第一幕已选：{state.runs.A.history[0].choice.text}</strong>
                  <button type="button" className="button button-secondary" disabled={busy} onClick={() => requestReload("A", 1)}>
                    <Icon name="rewind" size={16} />
                    读档改选第一幕
                  </button>
                </div>
              )}
              <FirstActComparison
                state={state}
                sectionRef={firstCompareRef}
                pendingChoice={pendingFirstChoice}
                busy={busy}
                onResume={id => void room.resumeRun(id)}
              />
              {!hasFirstActComparison && otherRun?.current && (
                <button type="button" className="button button-secondary" disabled={busy} onClick={() => void room.resumeRun(otherRun.id)}>
                  继续{otherRun.id === "A" ? "首演" : "改选版"}第 {otherRun.current.act} 幕
                </button>
              )}
              {state.activeRunId === "B" && !hasFirstActComparison && <DualTrackMiniRail state={state} />}

              {/* Breadcrumb with early reload access on Act 1 / Act 2 */}
              {state.activeRunId === "A" && run && run.history.length > 0 && !ending && (
                <div className="run-breadcrumb" aria-label="已走过的步骤">
                  <span className="rb-label">已选步骤</span>
                  <div className="rb-items">
                    {run.history.map((rec, idx) => (
                      <span key={idx} className="rb-chip">
                        <b>第{idx + 1}幕</b> {rec.choice.text}
                        {idx < 2 && (idx !== 0 || Boolean(state.runs.B)) && (
                          <button
                            type="button"
                            className="rb-fork-btn"
                            disabled={busy}
                            onClick={() => requestReload("A", (idx + 1) as 1 | 2)}
                          >
                            从此改选
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Previous Act Feedback Strip (Act 2 & Act 3) */}
              {prevRecord && frame && (
                <div className="step-feedback-strip" aria-label="上一步反馈">
                  <span>
                    <strong>上一幕：</strong>
                    花{" "}
                    {formatCompactCost(
                      prevRecord.resourceDelta.timeHours,
                      prevRecord.resourceDelta.budgetCny,
                      state.userConstraints.dailyHours,
                    )}{" "}
                    → {prevRecord.resourceDelta.preparation}
                    {realityUnknownCount > 0 ? <> · 还剩 <b>{realityUnknownCount}</b> 件事待回现实确认</> : null}
                  </span>
                </div>
              )}

              {frame && activeAdaptation ? (
                <section
                  className={`scene-card ${state.activeRunId === "B" ? "rewind-mode" : ""}`}
                  aria-label={`第${frame.act}幕`}
                >
                  <div className="scene-topline">
                    <div className="scene-topline-left">
                      <span className={`act-badge ${state.activeRunId === "B" ? "rewind" : ""}`}>
                        {state.activeRunId === "B" ? "改选版 · " : ""}第 {frame.act} / 3 幕
                      </span>
                      <span className="milestone-chip">
                        {frame.eventTime || actCalendarMilestone(state.userConstraints, frame.act)}
                      </span>
                    </div>
                    <span className={`generation-label ${activeAdaptation.kind}`}>
                      {activeAdaptation.kind === "model" ? "AI 实时排演" : "固定剧本排演"}
                    </span>
                  </div>

                  {activeAdaptation.notice && (
                    <div className="honest-fallback-note" role="status">
                      {activeAdaptation.notice}
                    </div>
                  )}

                  {/* Run B Inline Ghost Reference & Optional Controlled "Follow Run A" Action */}
                  {aRecordForCurrentAct && (
                    <div className="ghost-track-bar" aria-label="首演同期对照">
                      <span className="ghost-tag">首演这幕选了</span>
                      <strong>{aRecordForCurrentAct.choice.text}</strong>
                      <small>
                        当时剩 {formatDuration(aRecordForCurrentAct.after.timeHours, state.userConstraints.dailyHours)}
                      </small>
                    </div>
                  )}

                  {showFollowControl && aRecordForCurrentAct && followCheck && (
                    <div className={`follow-a-box ${followCheck.feasible ? "feasible" : "blocked"}`}>
                      {followCheck.feasible ? (
                        <button
                          type="button"
                          className="follow-a-btn"
                          disabled={busy}
                          onClick={() => void submitFollowAction()}
                        >
                          <span className="fab-tag">单点对照推荐</span>
                          <strong>沿用首演这一幕做法：{aRecordForCurrentAct.choice.text}</strong>
                          <Icon name="arrow" size={16} />
                        </button>
                      ) : (
                        <div className="follow-a-blocked" role="status">
                          <strong>当前无法沿用首演原动作</strong>
                          <span>{followCheck.reason}</span>
                        </div>
                      )}
                    </div>
                  )}

                  <h2 ref={sceneHeadingRef} tabIndex={-1}>
                    {frame.title}
                  </h2>
                  {frame.act > 1 && frame.discoveredSignal && (
                    <p className="signal-inline" aria-label="本幕新变化">
                      <b>变化信号：</b>
                      {frame.discoveredSignal}
                    </p>
                  )}
                  {run && <KanshanResponse run={run} line={activeAdaptation.kanshanReplyLine} />}
                  <p className="scene-prose">{cleanStoryProse(activeAdaptation.scene)}</p>
                  <p className="scene-tension-line">{activeAdaptation.tension}</p>

                  {busy && (
                    <PendingProgress
                      kind={room.pending === "reload" ? "reload" : room.pending === "plan" ? "plan" : "step"}
                      inline
                      onCancel={room.cancelPending}
                    />
                  )}

                  {/* Bound Concrete Choices: 3 Situation-Born Actions + 1 Calm Pause Bar */}
                  <div className="scene-choices" aria-label="选择本幕行动">
                    {(() => {
                      const anyChoiceSpendsBudget = frame.choices.some((c) => c.resourceDelta.budgetCny < 0);
                      return frame.choices.filter((c) => c.id !== "pause").map((choice) => {
                        const sideTag = choice.id === "focus"
                          ? { text: "方案 A", cls: "focus" }
                          : choice.id === "focus_b"
                            ? { text: "方案 B", cls: "verify" }
                            : { text: "小步探底", cls: "check" };
                        const spendsBudget = choice.resourceDelta.budgetCny < 0;
                        return (
                          <button
                            className={`choice-button ${choice.resourceDelta.fallback === "受挤压" ? "squeeze-choice" : ""}`}
                            key={choice.id}
                            disabled={busy}
                            onClick={() => void submitChoice(choice.id)}
                          >
                            <div className="choice-main-col">
                              <div className="choice-title-row">
                                <span className={`strategy-pill ${sideTag.cls}`}>{sideTag.text}</span>
                                <strong className="choice-label-only">{choice.label}</strong>
                                {activeAdaptation.kind === "model" && !activeAdaptation.dynamicChoices?.some(item => item.id === choice.id) && <small>保底选项</small>}
                              </div>
                              <span className="choice-reason-sub">{choice.resourceDelta.reason}</span>
                              {choice.opportunityCost && (
                                <span className="choice-tradeoff-sub">代价：{choice.opportunityCost}</span>
                              )}
                            </div>
                            <span className="choice-cost-group">
                              <span className="choice-cost">
                                {formatCompactCost(
                                  choice.resourceDelta.timeHours,
                                  choice.resourceDelta.budgetCny,
                                  state.userConstraints.dailyHours,
                                )}
                              </span>
                              {anyChoiceSpendsBudget && !spendsBudget && state.userConstraints.budgetCny > 0 && (
                                <span className="zero-spend-chip">¥0 不花预算</span>
                              )}
                              {choice.resourceDelta.fallback === "受挤压" && (
                                <span className="squeeze-chip">将入警戒区</span>
                              )}
                            </span>
                          </button>
                        );
                      });
                    })()}
                    {frame.choices.filter((c) => c.id === "pause").map((choice) => (
                      <button
                        className="choice-button pause-quiet-bar"
                        key={choice.id}
                        disabled={busy}
                        onClick={() => void submitChoice("pause")}
                      >
                        <div className="choice-main-col">
                          <div className="choice-title-row">
                            <span className="strategy-pill pause">暂缓守底</span>
                            <strong className="choice-label-only">{choice.label}</strong>
                            {activeAdaptation.kind === "model" && !activeAdaptation.dynamicChoices?.some(item => item.id === "pause") && <small>保底选项</small>}
                          </div>
                          {choice.opportunityCost && (
                            <span className="choice-tradeoff-sub">代价：{choice.opportunityCost}</span>
                          )}
                        </div>
                        <span className="choice-cost-group">
                          <span className="choice-cost">0 小时 · ¥0</span>
                        </span>
                      </button>
                    ))}
                  </div>

                  {/* Subtle Compact Provenance & Premise Footer (1-click traceability without cluttering the story!) */}
                  <div className="scene-aux-stack">
                    {activePremise && (
                      <p className="premise-inline-note">
                        <span className={`afp-origin ${activePremise.origin}`}>
                          {premiseOriginLabels[activePremise.origin]}
                        </span>
                        <span>还没摸清：{activePremise.statement}</span>
                        <em>{premiseStatusLabels[activePremise.userStatus]}</em>
                      </p>
                    )}
                    <StoryGrounding state={state} />
                  </div>

                  {/* Custom Action + Optional Subtle Note Folded Below */}
                  <form className="custom-action" onSubmit={custom}>
                    <div className="custom-input-box">
                      <input
                        id="custom-action"
                        aria-label="输入自己的具体做法"
                        value={freeAction}
                        onChange={(event) => {
                          setFreeAction(event.target.value);
                          setPendingCustomConfirm(null);
                        }}
                        maxLength={600}
                        placeholder="或者自定义你的具体做法、时间与金额（如：用 3 小时和 120 元做最小验证）"
                        disabled={busy}
                      />
                      <button aria-label="提交自己的做法" type="submit" disabled={busy || !freeAction.trim()}>
                        <Icon name="arrow" size={18} />
                      </button>
                    </div>
                    {pendingCustomConfirm && (
                      <div className="custom-confirm-strip" role="status">
                        <span>
                          未写明耗时，提交后将按本幕默认节奏预留约 <b>{pendingCustomConfirm.defaultHours} 小时 · ¥0</b>（也可以直接在上面补写具体小时数）。
                        </span>
                        <div className="ccs-actions">
                          <button
                            type="button"
                            className="button-mini-primary"
                            disabled={busy}
                            onClick={() => void executeCustomText(pendingCustomConfirm.text)}
                          >
                            按约 {pendingCustomConfirm.defaultHours}h 提交
                          </button>
                          <button
                            type="button"
                            className="text-button"
                            onClick={() => {
                              setPendingCustomConfirm(null);
                              document.getElementById("custom-action")?.focus();
                            }}
                          >
                            去补写时长
                          </button>
                        </div>
                      </div>
                    )}
                    <details className="free-action-examples"><summary>需要灵感？查看自由行动示例</summary>
                    <div className="starter-chips" aria-label="快捷自定义示例">
                      {CUSTOM_ACTION_STARTERS.map((starter) => (
                        <button
                          type="button"
                          key={starter}
                          disabled={busy}
                          className="starter-chip"
                          onClick={() => setFreeAction(starter)}
                        >
                          {starter}
                        </button>
                      ))}
                    </div>
                    </details>
                    <div className="subtle-concern-fold">
                      <button
                        type="button"
                        className="kq-toggle"
                        aria-expanded={noteOpen}
                        onClick={() => setNoteOpen((prev) => !prev)}
                      >
                        {noteOpen ? "收起留言" : kanshanReply.trim() ? "已写给看山（随下一步发送）" : "回一句给看山（可选，随下一步发送）"}
                      </button>
                      {noteOpen && (
                        <input
                          type="text"
                          className="pc-note-input"
                          aria-label="补充顾虑"
                          maxLength={200}
                          value={kanshanReply}
                          onChange={(e) => setKanshanReply(e.target.value)}
                          placeholder="写下你的顾虑，看山会在下一幕回应。"
                          disabled={busy}
                        />
                      )}
                    </div>
                  </form>
                </section>
              ) : ending && activeAdaptation ? (
                /* Run A Single Ending */
                <section className="scene-card ending-card" aria-label={`路线 ${state.activeRunId} 阶段后果`}>
                  <div className="scene-topline">
                    <span className="act-badge">{state.activeRunId === "A" ? "首演" : "改选版"} · 阶段后果</span>
                    <span className={`generation-label ${activeAdaptation.kind}`}>
                      {activeAdaptation.kind === "model" ? "AI 实时排演" : "固定剧本排演"}
                    </span>
                  </div>
                  {run && <KanshanResponse run={run} line={activeAdaptation.kanshanReplyLine} />}
                  {activeAdaptation.notice && (
                    <div className="honest-fallback-note" role="status">
                      {activeAdaptation.notice}
                    </div>
                  )}
                  <h2 ref={sceneHeadingRef} tabIndex={-1}>
                    {ending.title}
                  </h2>
                  <p className="observation-clock">{ending.observationTime}</p>
                  {ending.outlook && <p className="ending-outlook">{ending.outlook}</p>}
                  {activeAdaptation.kind === "model" && (
                    <p className="scene-prose">{cleanStoryProse(activeAdaptation.scene)}</p>
                  )}
                  {ending.gainsSummary || ending.lossesSummary ? (
                    <div className="ending-gls-grid" aria-label="本路线得失与未知">
                      {ending.gainsSummary && (
                        <div className="gls-card gain">
                          <span>本路线拿到的进展</span>
                          <p>{ending.gainsSummary}</p>
                        </div>
                      )}
                      {ending.lossesSummary && (
                        <div className="gls-card loss">
                          <span>本路线付出的代价 / 失去</span>
                          <p>{ending.lossesSummary}</p>
                        </div>
                      )}
                      {ending.stillUnknowns && (
                        <div className="gls-card unknown">
                          <span>现实中仍未知</span>
                          <p>{ending.stillUnknowns}</p>
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      <p className="scene-prose">{cleanStoryProse(activeAdaptation.scene)}</p>
                      <p className="scene-tension-line">{ending.tradeoff}</p>
                    </>
                  )}

                  <SingleEndingStats state={state} run={run!} />

                  {!bothRunsEnded && (
                    <div className="ending-cta-stack">
                      {state.activeRunId === "A" && !state.runs.B ? (
                        <>
                          <button
                            className="button button-rewind-hero"
                            disabled={busy}
                            onClick={() => requestReload("A", 1)}
                          >
                            <Icon name="rewind" size={18} />
                            从第 1 幕改选另一条路，同起点对照首演与改选版 →
                          </button>
                          <div className="ending-sub-actions">
                            <button
                              type="button"
                              className="text-button rewind-link"
                              disabled={busy}
                              onClick={() => requestReload("A", 2)}
                            >
                              或从第 2 幕中途转向改选
                            </button>
                            <button
                              type="button"
                              className="text-button"
                              disabled={busy}
                              onClick={() => setShowSkipPlanPicker((prev) => !prev)}
                            >
                              {showSkipPlanPicker ? "收起单线生成" : "暂不改选，直接带走验证动作"}
                            </button>
                          </div>
                        </>
                      ) : otherRun?.current ? (
                        <>
                          <button
                            className="button button-rewind-hero"
                            disabled={busy}
                            onClick={() => void room.resumeRun(otherRun.id)}
                          >
                            <Icon name="arrow" size={18} />
                            回去走完{otherRun.id === "A" ? "首演" : "改选版"}第 {otherRun.current.act} 幕，看完整双轨对照 →
                          </button>
                          <div className="ending-sub-actions">
                            <button
                              type="button"
                              className="text-button"
                              disabled={busy}
                              onClick={() => setShowSkipPlanPicker((prev) => !prev)}
                            >
                              {showSkipPlanPicker ? "收起单线生成" : `暂不补完${otherRun.id === "A" ? "首演" : "改选版"}，直接带走验证动作`}
                            </button>
                          </div>
                        </>
                      ) : null}
                    </div>
                  )}

                  {showSkipPlanPicker && !bothRunsEnded && (
                    <div className="skip-plan-drawer">
                      <TargetPremisePicker
                        premises={state.premises ?? []}
                        selectedId={selectedPremiseId}
                        onSelect={handleSelectPremise}
                      />
                      <div className="stoploss-confirm-line">
                        <span>确认保留底线：</span>
                        <b>{state.userConstraints.stopLoss}</b>
                      </div>
                      <button
                        type="button"
                        className="button button-primary"
                        disabled={busy}
                        onClick={() => void room.makePlan(selectedPremiseId)}
                      >
                        保留这条底线，生成单线验证动作 →
                      </button>
                    </div>
                  )}
                </section>
              ) : null}

              {busy && !frame && (
                <PendingProgress
                  kind={room.pending === "reload" ? "reload" : room.pending === "plan" ? "plan" : "step"}
                  onCancel={room.cancelPending}
                />
              )}
            </div>

            <aside className="screening-sidebar">
              <div className={`quiet-kanshan mood-${kanshanMood}`}>
                <div className="quiet-kanshan-avatar">
                  <img src="/images/kanshan-official.jpg" alt="刘看山" width="56" height="56" />
                </div>
                <div className="quiet-kanshan-body">
                  <span className="quiet-kanshan-badge">
                    {state.activeRunId === "B" ? "改选版" : "放映员 · 刘看山"}
                  </span>
                  <p>{kanshanStatus}</p>
                </div>
              </div>
              <SourcePanel search={room.sourceSearch} premises={state.premises} />
            </aside>
          </div>
        )}
      </main>

      <footer className="site-footer">
        <span>看山坏结局馆 · 知乎黑客松 S3</span>
        <span>本页为决策情景彩排，仅供理清思路，不替代专业建议</span>
      </footer>

      {inspectorOpen && state && (
        <ConditionsInspectorModal
          state={state}
          onClose={() => setInspectorOpen(false)}
          onStartNewSession={startNewSessionPreservingForm}
        />
      )}

      {libraryOpen && (
        <div
          className="modal-backdrop"
          onClick={() => {
            setLibraryOpen(false);
            setViewedPlan(null);
          }}
        >
          <section
            ref={libraryDialogRef}
            tabIndex={-1}
            className="library-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="本地保存的预案"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              className="modal-close"
              aria-label="关闭本地预案"
              onClick={() => {
                setLibraryOpen(false);
                setViewedPlan(null);
              }}
            >
              <Icon name="close" size={18} />
            </button>
            {viewedPlan ? (
              <>
                <button className="text-button library-back" onClick={() => setViewedPlan(null)}>
                  ← 返回列表
                </button>
                <PlanCard
                  plan={viewedPlan}
                  review={room.reviews[viewedPlan.id]}
                  onReview={(status, note) => room.setPlanReview(viewedPlan.id, status, note)}
                />
              </>
            ) : (
              <>
                <div className="library-head-row">
                  <div>
                    <span className="eyebrow">仅存于本机浏览器</span>
                    <h2>我的行动预案</h2>
                  </div>
                  {room.recent.length > 0 && (
                    <button type="button" className="text-button rewind-link" onClick={room.clearSavedPlans}>
                      清空全部
                    </button>
                  )}
                </div>
                {room.recent.length ? (
                  <div className="saved-plans">
                    {room.recent.map((item) => {
                      const rev = room.reviews[item.id];
                      return (
                        <div key={item.id} className="saved-plan-row">
                          <button type="button" className="saved-plan-open" onClick={() => setViewedPlan(item)}>
                            <div className="saved-plan-meta">
                              <span>
                                {new Date(item.createdAt).toLocaleDateString("zh-CN")}
                                {item.archiveCode ? ` · ${item.archiveCode}` : ""}
                              </span>
                              {rev && <em className={`review-pill status-${rev.status}`}>{reviewLabels[rev.status]}</em>}
                            </div>
                            <strong>{item.decision}</strong>
                          </button>
                          <button
                            type="button"
                            className="saved-plan-del"
                            aria-label={`删除预案：${item.decision}`}
                            onClick={() => room.deleteSavedPlan(item.id)}
                          >
                            删除
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="library-empty">
                    <Icon name="folder" size={34} />
                    <p>还没有保存的预案</p>
                    <span>完成一次预演后，这里会保存你最近 3 份行动预案。</span>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
