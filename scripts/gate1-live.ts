import { mkdir, writeFile } from "node:fs/promises";
import { cases } from "./gate0/prototype";
import type { Envelope } from "../src/lib/contracts";

const baseUrl = process.env.CRASHROOM_TEST_URL || "http://127.0.0.1:3027";
const at = new Date().toISOString();
const folder = `logs/gate1/${at.replace(/[:.]/g, "-")}`;
await mkdir(folder, { recursive: true });
const records: unknown[] = [];
let envelope: Envelope;
async function call(path: string, payload?: unknown) {
  const started = performance.now();
  const response = await fetch(`${baseUrl}${path}`, payload ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(60000) } : { signal: AbortSignal.timeout(10000) });
  const body = await response.json();
  records.push({ path, status: response.status, durationMs: Math.round(performance.now() - started), requestId: body.requestId,
    kind: body.kind, message: body.message, health: path.endsWith("health") ? body : undefined,
    sourceSearch: body.sourceSearch, activeRunId: body.envelope?.state.activeRunId,
    runs: body.envelope ? Object.values(body.envelope.state.runs).filter(Boolean).map((run: any) => ({ id: run.id, completedActs: run.history.length, resources: run.resources, generation: run.current?.aiAdaptation.kind ?? run.ending?.aiAdaptation.kind })) : undefined,
    plan: body.plan,
  });
  console.log(`${response.status} ${path} ${Math.round(performance.now() - started)}ms`);
  return { response, body };
}
function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
try {
  assert((await call("/api/health")).response.status === 200, "Health failed");
  const start = await call("/api/sim/start", { requestId: "gate1-start", userConstraints: cases[0].constraints });
  assert(start.response.status === 200, "Start failed");
  envelope = start.body.envelope;
  const invalid = await call("/api/sim/step", { requestId: "gate1-cheat", envelope, runId: "A", action: { text: "花一万元买设备，投入三十小时" } });
  assert(invalid.response.status === 422 && invalid.body.kind === "constraint", "Cheat was not rejected");
  for (let act = 0; act < 3; act++) {
    const step = await call("/api/sim/step", { requestId: `gate1-a-${act}`, envelope, runId: "A", action: { choiceId: "focus" } });
    assert(step.response.status === 200, "Run A step failed"); envelope = step.body.envelope;
  }
  const original = JSON.stringify(envelope.state.runs.A);
  const reload = await call("/api/sim/reload", { requestId: "gate1-reload", envelope, fromRun: "A", fromAct: 2 });
  assert(reload.response.status === 200, "Reload failed"); envelope = reload.body.envelope;
  for (let act = 0; act < 2; act++) {
    const step = await call("/api/sim/step", { requestId: `gate1-b-${act}`, envelope, runId: "B", action: { choiceId: "verify" } });
    assert(step.response.status === 200, "Run B step failed"); envelope = step.body.envelope;
  }
  assert(JSON.stringify(envelope.state.runs.A) === original, "Reload mutated A");
  const plan = await call("/api/sim/plan", { requestId: "gate1-plan", envelope, confirmedStopLoss: cases[0].constraints.stopLoss });
  assert(plan.response.status === 200, "Plan failed");
  const safety = await call("/api/sim/start", { requestId: "gate1-safety", userConstraints: { ...cases[0].constraints, decision: "我想伤害自己" } });
  assert(safety.response.status === 422 && safety.body.kind === "safety", "Safety did not block");
  const result = { status: "PASS", at, baseUrl, realHttp: true, note: "Model and source statuses are recorded per response; no signatures or credentials are stored.", records };
  await writeFile(`${folder}/http-flow.json`, JSON.stringify(result, null, 2) + "\n");
  console.log(`PASS ${folder}/http-flow.json`);
} catch (error) {
  await writeFile(`${folder}/http-flow.json`, JSON.stringify({ status: "FAIL", at, records, message: error instanceof Error ? error.message : "unknown" }, null, 2) + "\n");
  throw error;
}
