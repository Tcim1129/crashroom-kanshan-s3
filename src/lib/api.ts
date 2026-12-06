import { ZodError } from "zod";
import { confirmRequestSchema, DomainError, intakeRequestSchema, planRequestSchema, reloadRequestSchema, startRequestSchema, stepRequestSchema } from "./contracts";
import { assessSafety, checkScope } from "./safety";
import { buildLocalIntakeAnalysis } from "./intake";
import { todayIso } from "./horizon";
import { sealSession, verifySession } from "./session";
import { resumeTimelineRun } from "./timeline";
import { confirmSimulation, makeActionPlanAsync, reloadSimulation, startSimulation, stepSimulation, type SimulationDependencies } from "./simulation";

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
function reply(data: unknown, status = 200) { return Response.json(data, { status, headers }); }
const INITIAL_REQUEST_BYTES = 64 * 1024;
// Signed A/B snapshots include six rich frames, sources and both endings.
// Keep a bounded transport allowance separate from the initial user input.
const SESSION_REQUEST_BYTES = 256 * 1024;

async function body(request: Request, maxBytes: number) {
  const origin = request.headers.get("origin");
  if (origin) {
    const requestUrl = new URL(request.url);
    const publicHost = request.headers.get("host") || requestUrl.host;
    const protocol = (request.headers.get("x-forwarded-proto")?.split(",")[0] || requestUrl.protocol.replace(":", "")) + ":";
    let matches = false;
    try { const value = new URL(origin); matches = value.host === publicHost && value.protocol === protocol && !value.username && !value.password; } catch { /* Invalid Origin fails closed. */ }
    if (!matches) throw new DomainError("invalid", "请求来源不匹配。", 403);
  }
  const tooLarge = () => new DomainError("invalid", maxBytes === INITIAL_REQUEST_BYTES ? "这次输入过长，请缩短后重试。" : "本轮存档体积超出可处理范围，已有路线仍保留。请重新开一轮预演。", 413);
  if (Number(request.headers.get("content-length")) > maxBytes) throw tooLarge();
  if (!request.body) throw new DomainError("invalid", "缺少输入内容。");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maxBytes) { await reader.cancel(); throw tooLarge(); }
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
    let entry = limits.get(key);
    if (!entry) {
      // A full table must not reject everyone: spoofed keys would otherwise lock out real visitors.
      if (limits.size >= 2000) {
        let oldestKey: string | undefined;
        let oldestUntil = Infinity;
        for (const [candidate, value] of limits) if (value.until < oldestUntil) { oldestUntil = value.until; oldestKey = candidate; }
        if (oldestKey !== undefined) limits.delete(oldestKey);
      }
      entry = { count: 0, until: now + 10 * 60 * 1000 };
    }
    if (entry.count >= 120) throw new DomainError("limit", "刚才的预演有些密集，稍候片刻再继续。", 429);
    entry.count++; limits.set(key, entry);
  };
  const handle = (operation: (value: unknown, request: Request) => Promise<unknown>, maxBytes = INITIAL_REQUEST_BYTES) => async (request: Request) => {
    try { const value = await body(request, maxBytes); return reply(await operation(value, request)); }
    catch (error) {
      if (error instanceof DomainError) return reply({ kind: error.kind, message: error.message }, error.status);
      if (error instanceof ZodError) return reply({ kind: "invalid", message: "输入或会话格式不符，请检查开场条件后重试。" }, 400);
      return reply({ kind: "unavailable", message: "这次预演暂时没有完成，已有路线仍保留。请稍后再试。" }, 503);
    }
  };
  return {
    intake: handle(async (value, request) => {
      const input = intakeRequestSchema.parse(value); admit(request);
      if (!checkScope(input.decision).allowed) {
        throw new DomainError("scope", "这次只预演学习、求职、竞赛和项目选择。", 422);
      }
      const today = input.today ?? todayIso();
      const result = dependencies.analyzeIntake
        ? await dependencies.analyzeIntake({ decision: input.decision, category: input.category, today })
        : buildLocalIntakeAnalysis(input.decision, today, input.category);
      return { requestId: input.requestId, ...result };
    }),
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
    }, SESSION_REQUEST_BYTES),
    step: handle(async (value, request) => {
      const input = stepRequestSchema.parse(value);
      const state = verifySession(input.envelope); admit(request);
      const updated = await stepSimulation(state, input.runId, input.action, dependencies, input.kanshanReply);
      return { requestId: input.requestId, envelope: sealSession(updated) };
    }, SESSION_REQUEST_BYTES),
    reload: handle(async (value, request) => {
      const input = reloadRequestSchema.parse(value);
      const state = verifySession(input.envelope); admit(request);
      const updated = "resumeRun" in input
        ? resumeTimelineRun(state, input.resumeRun)
        : reloadSimulation(state, input.fromRun, input.fromAct);
      return { requestId: input.requestId, envelope: sealSession(updated) };
    }, SESSION_REQUEST_BYTES),
    plan: handle(async (value, request) => {
      const input = planRequestSchema.parse(value);
      const state = verifySession(input.envelope); admit(request);
      return { requestId: input.requestId, plan: await makeActionPlanAsync(state, input.confirmedStopLoss, dependencies, new Date(), input.targetPremiseId) };
    }, SESSION_REQUEST_BYTES),
  };
}
