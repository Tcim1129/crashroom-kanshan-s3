import { ZodError } from "zod";
import { confirmRequestSchema, DomainError, planRequestSchema, reloadRequestSchema, startRequestSchema, stepRequestSchema } from "./contracts";
import { assessSafety } from "./safety";
import { sealSession, verifySession } from "./session";
import { confirmSimulation, makeActionPlanAsync, reloadSimulation, startSimulation, stepSimulation, type SimulationDependencies } from "./simulation";

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
function reply(data: unknown, status = 200) { return Response.json(data, { status, headers }); }

async function body(request: Request) {
  const origin = request.headers.get("origin");
  if (origin) {
    const requestUrl = new URL(request.url);
    const publicHost = request.headers.get("host") || requestUrl.host;
    const protocol = (request.headers.get("x-forwarded-proto")?.split(",")[0] || requestUrl.protocol.replace(":", "")) + ":";
    let matches = false;
    try { const value = new URL(origin); matches = value.host === publicHost && value.protocol === protocol && !value.username && !value.password; } catch { /* Invalid Origin fails closed. */ }
    if (!matches) throw new DomainError("invalid", "请求来源不匹配。", 403);
  }
  if (Number(request.headers.get("content-length")) > 65536) throw new DomainError("invalid", "这次输入过长，请缩短后重试。", 413);
  if (!request.body) throw new DomainError("invalid", "缺少输入内容。");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 65536) { await reader.cancel(); throw new DomainError("invalid", "这次输入过长，请缩短后重试。", 413); }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const text = new TextDecoder().decode(bytes);
  const safety = assessSafety(text);
  if (safety.blocked) throw new DomainError("safety", safety.message, 422);
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new DomainError("invalid", "输入格式无效，请重新提交。"); }
  const decodedSafety = assessSafety(JSON.stringify(parsed));
  if (decodedSafety.blocked) throw new DomainError("safety", decodedSafety.message, 422);
  return parsed;
}

export function createApi(dependencies: SimulationDependencies) {
  const limits = new Map<string, { count: number; until: number }>();
  const admit = (request: Request) => {
    const now = Date.now();
    for (const [key, value] of limits) if (value.until < now) limits.delete(key);
    const key = (request.headers.get("x-forwarded-for")?.split(",")[0] || "local").slice(0, 80);
    const entry = limits.get(key) || { count: 0, until: now + 10 * 60 * 1000 };
    if (entry.count >= 45 || limits.size >= 2000) throw new DomainError("limit", "刚才的预演有些密集，稍候片刻再继续。", 429);
    entry.count++; limits.set(key, entry);
  };
  const handle = (operation: (value: unknown, request: Request) => Promise<unknown>) => async (request: Request) => {
    try { const value = await body(request); return reply(await operation(value, request)); }
    catch (error) {
      if (error instanceof DomainError) return reply({ kind: error.kind, message: error.message }, error.status);
      if (error instanceof ZodError) return reply({ kind: "invalid", message: "输入或会话格式不符，请检查开场条件后重试。" }, 400);
      return reply({ kind: "unavailable", message: "这次预演暂时没有完成，已有路线仍保留。请稍后再试。" }, 503);
    }
  };
  return {
    start: handle(async (value, request) => {
      const input = startRequestSchema.parse(value); admit(request);
      const { state, sourceSearch } = await startSimulation(input.userConstraints, dependencies, { prepareOnly: input.prepareOnly });
      return {
        requestId: input.requestId,
        envelope: sealSession(state),
        sourceSearch,
        generation: state.runs.A.current?.aiAdaptation.kind ?? "rule_based",
      };
    }),
    confirm: handle(async (value, request) => {
      const input = confirmRequestSchema.parse(value);
      const state = verifySession(input.envelope); admit(request);
      const optionEdits = input.optionA || input.optionB ? { optionA: input.optionA, optionB: input.optionB } : undefined;
      const activated = await confirmSimulation(state, input.declarations, optionEdits, dependencies);
      return { requestId: input.requestId, envelope: sealSession(activated) };
    }),
    step: handle(async (value, request) => {
      const input = stepRequestSchema.parse(value);
      const state = verifySession(input.envelope); admit(request);
      const updated = await stepSimulation(state, input.runId, input.action, dependencies, input.kanshanReply);
      return { requestId: input.requestId, envelope: sealSession(updated) };
    }),
    reload: handle(async (value, request) => {
      const input = reloadRequestSchema.parse(value);
      const state = verifySession(input.envelope); admit(request);
      return { requestId: input.requestId, envelope: sealSession(reloadSimulation(state, input.fromRun, input.fromAct)) };
    }),
    plan: handle(async (value, request) => {
      const input = planRequestSchema.parse(value);
      const state = verifySession(input.envelope); admit(request);
      return { requestId: input.requestId, plan: await makeActionPlanAsync(state, input.confirmedStopLoss, dependencies, new Date(), input.targetPremiseId) };
    }),
  };
}
