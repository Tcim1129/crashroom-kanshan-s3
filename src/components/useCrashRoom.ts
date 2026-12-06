"use client";

import { useEffect, useRef, useState } from "react";
import {
  envelopeSchema,
  intakeResultSchema,
  planSchema,
  type ActionInput,
  type ActionPlan,
  type Envelope,
  type PremiseDeclaration,
} from "@/lib/contracts";
import type { IntakeAnalysisResult } from "@/lib/intake";
import { searchResultSchema, type SearchResult, type UserConstraints } from "@/lib/schemas";
import { acceptResponse, beginRequest } from "@/lib/timeline";
import { assessSafety } from "@/lib/safety";

export type FollowUpStatus = "done" | "adjusted" | "deferred";
export type PlanReview = { status: FollowUpStatus; note?: string; updatedAt: string };
export type SavedSession = { envelope: Envelope; sourceSearch: SearchResult | null };

const storageKey = "crashroom-plans-v1";
const reviewStorageKey = "crashroom-reviews-v1";
const sessionStorageKey = "crashroom-session-v1";

function makeRequestId(): string {
  if (typeof crypto !== "undefined") {
    if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
    if (typeof crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
  }
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

function readReviews(): Record<string, PlanReview> {
  try {
    const raw = JSON.parse(localStorage.getItem(reviewStorageKey) || "{}");
    if (!raw || typeof raw !== "object") return {};
    const clean: Record<string, PlanReview> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (v && typeof v === "object" && ["done", "adjusted", "deferred"].includes((v as PlanReview).status) && typeof (v as PlanReview).updatedAt === "string") {
        clean[k] = {
          status: (v as PlanReview).status,
          ...(typeof (v as PlanReview).note === "string" ? { note: (v as PlanReview).note } : {}),
          updatedAt: (v as PlanReview).updatedAt,
        };
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function useCrashRoom() {
  const client = useRef<{ envelope: Envelope | null; pendingRequestId: string | null }>({ envelope: null, pendingRequestId: null });
  const abort = useRef<AbortController | null>(null);
  const [envelope, setEnvelope] = useState<Envelope | null>(null);
  const [sourceSearch, setSourceSearch] = useState<SearchResult | null>(null);
  const [resumable, setResumable] = useState<SavedSession | null>(null);
  const [storageNotice, setStorageNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [safety, setSafety] = useState<string | null>(null);
  const [plan, setPlan] = useState<ActionPlan | null>(null);
  const [recent, setRecent] = useState<ActionPlan[]>([]);
  const [reviews, setReviews] = useState<Record<string, PlanReview>>({});
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  useEffect(() => {
    try {
      const rawPlans = localStorage.getItem(storageKey);
      if (rawPlans) {
        const parsed = planSchema.array().max(3).safeParse(JSON.parse(rawPlans));
        if (parsed.success) setRecent(parsed.data);
      }
    } catch { /* Storage may be disabled. */ }
    setReviews(readReviews());
    try {
      const raw = sessionStorage.getItem(sessionStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        const env = envelopeSchema.safeParse(parsed?.envelope);
        if (env.success && env.data.expiresAt > Date.now()) {
          const src = parsed?.sourceSearch ? searchResultSchema.safeParse(parsed.sourceSearch) : null;
          setResumable({ envelope: env.data, sourceSearch: src?.success ? src.data : null });
        } else {
          sessionStorage.removeItem(sessionStorageKey);
          setStorageNotice("检测到旧版或已过期的本地草稿，已自动清理；请重新开始本轮预演。");
        }
      }
    } catch {
      try { sessionStorage.removeItem(sessionStorageKey); } catch { /* ignore */ }
    }
    return () => abort.current?.abort();
  }, []);

  function persistSession(nextEnv: Envelope | null, nextSrc: SearchResult | null) {
    try {
      if (!nextEnv) sessionStorage.removeItem(sessionStorageKey);
      else sessionStorage.setItem(sessionStorageKey, JSON.stringify({ envelope: nextEnv, sourceSearch: nextSrc }));
    } catch { /* Ignore storage quota errors */ }
  }

  function cancelPending() {
    abort.current?.abort();
    client.current = { ...client.current, pendingRequestId: null };
    setPending(null);
  }

  async function send(operation: "start" | "confirm" | "step" | "reload" | "plan", payload: Record<string, unknown>) {
    abort.current?.abort();
    const controller = new AbortController(); abort.current = controller;
    const requestId = makeRequestId();
    client.current = beginRequest(client.current, requestId);
    setPending(operation); setError(null); setSafety(null);
    try {
      const response = await fetch(`/api/sim/${operation}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, requestId }),
        signal: controller.signal,
      });
      const body = await response.json();
      if (client.current.pendingRequestId !== requestId) return;
      if (!response.ok) {
        if (body.kind === "safety") setSafety(body.message);
        else setError(typeof body.message === "string" ? body.message : "这一步暂时没完成，当前路线仍然保留。请稍后重试。");
        return;
      }
      if (body.requestId !== requestId) throw new Error("stale response");
      if (operation === "plan") {
        const value = planSchema.parse(body.plan);
        setPlan(value);
        try {
          const existing = planSchema.array().max(3).safeParse(JSON.parse(localStorage.getItem(storageKey) || "[]"));
          const saved = [value, ...(existing.success ? existing.data : []).filter((item) => item.id !== value.id)].slice(0, 3);
          localStorage.setItem(storageKey, JSON.stringify(saved));
          setRecent(saved);
          setSaveNotice("已保存在当前浏览器（最多保留最近 3 份），可在“我的预案”里记录实际发现。");
        } catch {
          setSaveNotice("本地保存暂不可用，你仍可导出 PNG 或复制文字。");
        }
      } else {
        const value = envelopeSchema.parse(body.envelope);
        client.current = acceptResponse(client.current, { requestId, envelope: value });
        const nextSrc = operation === "start" ? searchResultSchema.parse(body.sourceSearch) : sourceSearch;
        setEnvelope(client.current.envelope);
        setPlan(null);
        setResumable(null);
        setStorageNotice(null);
        if (operation === "start") setSourceSearch(nextSrc);
        persistSession(client.current.envelope, nextSrc);
      }
      return true;
    } catch (cause) {
      if (client.current.pendingRequestId === requestId && !(cause instanceof Error && cause.name === "AbortError")) {
        setError("连接暂时中断，已有路线与输入仍然保留。请稍后重试。");
      }
    } finally {
      if (client.current.pendingRequestId === requestId || (client.current.pendingRequestId === null && abort.current === controller)) {
        client.current = { ...client.current, pendingRequestId: null };
        setPending(null);
      }
    }
  }

  async function analyzeIntake(
    decision: string,
    category?: UserConstraints["category"],
    today?: string,
  ): Promise<IntakeAnalysisResult | null> {
    const assessed = assessSafety(decision);
    if (assessed.blocked) {
      abort.current?.abort();
      client.current = { ...client.current, pendingRequestId: null };
      setPending(null);
      setSafety(assessed.message);
      setError(null);
      return null;
    }
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    const requestId = makeRequestId();
    client.current = beginRequest(client.current, requestId);
    setPending("intake");
    setError(null);
    setSafety(null);
    try {
      const response = await fetch("/api/sim/intake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId, decision, ...(category ? { category } : {}), ...(today ? { today } : {}) }),
        signal: controller.signal,
      });
      const body = await response.json();
      if (client.current.pendingRequestId !== requestId) return null;
      if (!response.ok) {
        if (body.kind === "safety") setSafety(body.message);
        else setError(typeof body.message === "string" ? body.message : "这一步暂时没完成，请稍后重试。");
        return null;
      }
      const parsed = intakeResultSchema.parse(body);
      if (parsed.requestId !== requestId) throw new Error("stale response");
      client.current = { ...client.current, pendingRequestId: null };
      return parsed;
    } catch (cause) {
      if (client.current.pendingRequestId === requestId && !(cause instanceof Error && cause.name === "AbortError")) {
        setError("连接暂时中断，你刚才输入的内容仍保留，请稍后重试。");
      }
      return null;
    } finally {
      if (client.current.pendingRequestId === requestId || (client.current.pendingRequestId === null && abort.current === controller)) {
        client.current = { ...client.current, pendingRequestId: null };
        setPending(null);
      }
    }
  }

  function start(constraints: UserConstraints, prepareOnly = true) {
    const assessed = assessSafety(JSON.stringify(constraints));
    if (assessed.blocked) {
      abort.current?.abort();
      client.current = { ...client.current, pendingRequestId: null };
      setPending(null);
      setSafety(assessed.message);
      setError(null);
      return Promise.resolve();
    }
    return send("start", { userConstraints: constraints, ...(prepareOnly ? { prepareOnly: true } : {}) });
  }

  function confirm(declarations: PremiseDeclaration[], optionEdits?: { optionA?: string; optionB?: string }) {
    const value = client.current.envelope;
    if (!value) return Promise.resolve();
    const checkText = [
      ...declarations.map((d) => d.userNote ?? ""),
      optionEdits?.optionA ?? "",
      optionEdits?.optionB ?? "",
    ].join("\n");
    if (checkText.trim()) {
      const assessed = assessSafety(checkText);
      if (assessed.blocked) {
        setSafety(assessed.message);
        return Promise.resolve();
      }
    }
    return send("confirm", {
      envelope: value,
      declarations,
      ...(optionEdits?.optionA?.trim() ? { optionA: optionEdits.optionA.trim() } : {}),
      ...(optionEdits?.optionB?.trim() ? { optionB: optionEdits.optionB.trim() } : {}),
    });
  }

  function resumeSession() {
    if (!resumable) return;
    client.current = { envelope: resumable.envelope, pendingRequestId: null };
    setEnvelope(resumable.envelope);
    setSourceSearch(resumable.sourceSearch);
    setResumable(null);
    setStorageNotice(null);
    setPlan(null);
    setError(null);
  }

  function dismissResume() {
    setResumable(null);
    persistSession(null, null);
  }

  function setPlanReview(planId: string, status: FollowUpStatus, note?: string) {
    const prev = reviews[planId];
    const cleanNote = note !== undefined ? note : prev?.note;
    const next = {
      ...reviews,
      [planId]: { status, ...(cleanNote ? { note: cleanNote } : {}), updatedAt: new Date().toISOString() },
    };
    setReviews(next);
    try { localStorage.setItem(reviewStorageKey, JSON.stringify(next)); } catch { /* ignore */ }
  }

  function deleteSavedPlan(planId: string) {
    const next = recent.filter((item) => item.id !== planId);
    setRecent(next);
    const nextReviews = { ...reviews };
    delete nextReviews[planId];
    setReviews(nextReviews);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      localStorage.setItem(reviewStorageKey, JSON.stringify(nextReviews));
    } catch { /* ignore */ }
  }

  function clearSavedPlans() {
    setRecent([]);
    setReviews({});
    try {
      localStorage.removeItem(storageKey);
      localStorage.removeItem(reviewStorageKey);
    } catch { /* ignore */ }
  }

  function reset() {
    abort.current?.abort();
    client.current = { envelope: null, pendingRequestId: null };
    setEnvelope(null);
    setSourceSearch(null);
    setPending(null);
    setError(null);
    setSafety(null);
    setPlan(null);
    setSaveNotice(null);
    persistSession(null, null);
  }

  return {
    envelope, sourceSearch, resumable, storageNotice, pending, error, safety, plan, recent, reviews, saveNotice,
    analyzeIntake, start, confirm, cancelPending, reset, resumeSession, dismissResume, setPlanReview, deleteSavedPlan, clearSavedPlans,
    dismissStorageNotice: () => setStorageNotice(null),
    step: (action: ActionInput, kanshanReply?: string) => {
      const value = client.current.envelope;
      const trimmedReply = kanshanReply?.trim();
      return value
        ? send("step", {
            envelope: value,
            runId: value.state.activeRunId,
            action,
            ...(trimmedReply ? { kanshanReply: trimmedReply } : {}),
          })
        : Promise.resolve();
    },
    reload: (fromRun: "A" | "B", fromAct: 1 | 2) => {
      const value = client.current.envelope;
      return value ? send("reload", { envelope: value, fromRun, fromAct }) : Promise.resolve();
    },
    resumeRun: (resumeRun: "A" | "B") => {
      const value = client.current.envelope;
      return value ? send("reload", { envelope: value, resumeRun }) : Promise.resolve();
    },
    makePlan: (targetPremiseId?: string) => {
      const value = client.current.envelope;
      return value
        ? send("plan", {
            envelope: value,
            confirmedStopLoss: value.state.userConstraints.stopLoss,
            ...(targetPremiseId ? { targetPremiseId } : {}),
          })
        : Promise.resolve();
    },
    dismissError: () => setError(null),
  };
}
