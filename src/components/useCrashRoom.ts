"use client";

import { useEffect, useRef, useState } from "react";
import { envelopeSchema, planSchema, type ActionInput, type ActionPlan, type Envelope } from "@/lib/contracts";
import { searchResultSchema, type SearchResult, type UserConstraints } from "@/lib/schemas";
import { acceptResponse, beginRequest } from "@/lib/timeline";
import { assessSafety } from "@/lib/safety";

const storageKey = "crashroom-plans-v1";
export function useCrashRoom() {
  const client = useRef<{ envelope: Envelope | null; pendingRequestId: string | null }>({ envelope: null, pendingRequestId: null });
  const abort = useRef<AbortController | null>(null);
  const [envelope, setEnvelope] = useState<Envelope | null>(null);
  const [sourceSearch, setSourceSearch] = useState<SearchResult | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [safety, setSafety] = useState<string | null>(null);
  const [plan, setPlan] = useState<ActionPlan | null>(null);
  const [recent, setRecent] = useState<ActionPlan[]>([]);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  useEffect(() => {
    try {
      const parsed = planSchema.array().max(3).safeParse(JSON.parse(localStorage.getItem(storageKey) || "[]"));
      if (parsed.success) setRecent(parsed.data);
    } catch { /* Storage may be disabled. The current simulation stays in memory. */ }
    return () => abort.current?.abort();
  }, []);

  async function send(operation: "start" | "step" | "reload" | "plan", payload: Record<string, unknown>) {
    abort.current?.abort();
    const controller = new AbortController(); abort.current = controller;
    const requestId = crypto.randomUUID();
    client.current = beginRequest(client.current, requestId);
    setPending(operation); setError(null); setSafety(null);
    try {
      const response = await fetch(`/api/sim/${operation}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, requestId }), signal: controller.signal });
      const body = await response.json();
      if (client.current.pendingRequestId !== requestId) return;
      if (!response.ok) {
        if (body.kind === "safety") setSafety(body.message);
        else setError(typeof body.message === "string" ? body.message : "这一步暂时没完成，当前路线仍然保留。请稍后重试。");
        return;
      }
      if (body.requestId !== requestId) throw new Error("stale response");
      if (operation === "plan") {
        const value = planSchema.parse(body.plan); setPlan(value);
        try {
          const existing = planSchema.array().max(3).safeParse(JSON.parse(localStorage.getItem(storageKey) || "[]"));
          const saved = [value, ...(existing.success ? existing.data : []).filter((item) => item.id !== value.id)].slice(0, 3);
          localStorage.setItem(storageKey, JSON.stringify(saved)); setRecent(saved);
          setSaveNotice("已保存在此浏览器，最多保留最近 3 份。");
        } catch { setSaveNotice("本地保存暂不可用，你仍可导出这份预案。"); }
      } else {
        const value = envelopeSchema.parse(body.envelope);
        client.current = acceptResponse(client.current, { requestId, envelope: value });
        setEnvelope(client.current.envelope); setPlan(null);
        if (operation === "start") setSourceSearch(searchResultSchema.parse(body.sourceSearch));
      }
      return true;
    } catch (cause) {
      if (client.current.pendingRequestId === requestId && !(cause instanceof Error && cause.name === "AbortError")) setError("连接暂时中断，已有路线仍然保留。请稍后重试。");
    } finally {
      if (client.current.pendingRequestId === requestId || client.current.pendingRequestId === null && abort.current === controller) {
        client.current = { ...client.current, pendingRequestId: null }; setPending(null);
      }
    }
  }

  function start(constraints: UserConstraints) {
    const assessed = assessSafety(JSON.stringify(constraints));
    if (assessed.blocked) { abort.current?.abort(); client.current = { ...client.current, pendingRequestId: null }; setPending(null); setSafety(assessed.message); setError(null); return Promise.resolve(); }
    return send("start", { userConstraints: constraints });
  }
  function reset() {
    abort.current?.abort(); client.current = { envelope: null, pendingRequestId: null };
    setEnvelope(null); setSourceSearch(null); setPending(null); setError(null); setSafety(null); setPlan(null); setSaveNotice(null);
  }
  return {
    envelope, sourceSearch, pending, error, safety, plan, recent, saveNotice, start, reset,
    step: (action: ActionInput) => { const value = client.current.envelope; return value ? send("step", { envelope: value, runId: value.state.activeRunId, action }) : Promise.resolve(); },
    reload: (fromRun: "A" | "B", fromAct: 1 | 2) => { const value = client.current.envelope; return value ? send("reload", { envelope: value, fromRun, fromAct }) : Promise.resolve(); },
    makePlan: () => { const value = client.current.envelope; return value ? send("plan", { envelope: value, confirmedStopLoss: value.state.userConstraints.stopLoss }) : Promise.resolve(); },
    dismissError: () => setError(null),
  };
}
