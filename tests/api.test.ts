import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApi } from "../src/lib/api";
import { sealSession, verifySession } from "../src/lib/session";
import { createTimeline } from "../src/lib/timeline";
import { cases } from "../scripts/gate0/prototype";
import { safetyCorpus } from "../src/lib/safety";
import type { SearchResult } from "../src/lib/schemas";

const initial = cases[0].constraints;
const noSources: SearchResult = { status: "no_match", query: initial.decision, message: "未检索到匹配来源。", attempted: true, durationMs: 1, rejectedItems: 0, zhihuEvidence: [] };
const narrative = { kind: "rule_based" as const, scene: "合成 API 契约测试，不能当作真实模型输出。", tension: "本地构造的权衡，需要真实使用时重新判断。", evidenceIds: [] };
const request = (value: unknown) => new Request("http://localhost/api/sim/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });

beforeEach(() => vi.stubEnv("SIM_SIGNING_SECRET", "unit-test-signing-secret-with-enough-length"));
afterEach(() => vi.unstubAllEnvs());

describe("API 入口与闭环", () => {
  it.each(safetyCorpus)("每个推演 API 在访问服务前熔断：%s", async (input) => {
    const search = vi.fn().mockResolvedValue(noSources);
    const generate = vi.fn().mockResolvedValue(narrative);
    const api = createApi({ search, generate });
    for (const handler of [api.start, api.step, api.reload, api.plan]) {
      const response = await handler(request({ requestId: "safety", text: input }));
      expect(response.status).toBe(422);
      expect((await response.json()).kind).toBe("safety");
    }
    expect(search).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });

  it("无来源真实降级可继续模拟，三幕、读档、预案形成闭环", async () => {
    const search = vi.fn().mockResolvedValue(noSources);
    const generate = vi.fn().mockResolvedValue(narrative);
    const api = createApi({ search, generate });
    const started = await api.start(request({ requestId: "start", userConstraints: initial }));
    expect(started.status).toBe(200);
    const start = await started.json();
    expect(start.sourceSearch.status).toBe("no_match");
    expect(start.envelope.state.zhihuEvidence).toEqual([]);
    let envelope = start.envelope;
    for (let i = 0; i < 3; i++) {
      const response = await api.step(request({ requestId: `a-${i}`, envelope, runId: "A", action: { choiceId: "focus" } }));
      expect(response.status).toBe(200);
      envelope = (await response.json()).envelope;
    }
    const original = structuredClone(envelope.state.runs.A);
    const loaded = await api.reload(request({ requestId: "reload", envelope, fromRun: "A", fromAct: 2 }));
    expect(loaded.status).toBe(200);
    envelope = (await loaded.json()).envelope;
    expect(envelope.state.runs.A).toEqual(original);
    for (let i = 0; i < 2; i++) {
      const response = await api.step(request({ requestId: `b-${i}`, envelope, runId: "B", action: { choiceId: "verify" } }));
      expect(response.status).toBe(200);
      envelope = (await response.json()).envelope;
    }
    const planned = await api.plan(request({ requestId: "plan", envelope, confirmedStopLoss: initial.stopLoss }));
    expect(planned.status).toBe(200);
    const plan = (await planned.json()).plan;
    expect(plan.prerequisites.length).toBeGreaterThanOrEqual(2);
    expect(plan.minimumAction.withinHours).toBe(48);
    expect(plan.minimumAction.budgetCny).toBe(0);
    expect(plan.confirmedStopLoss).toBe(initial.stopLoss);
    expect(plan.comparison).toHaveLength(2);
    expect(search).toHaveBeenCalledTimes(1);
  });

  it("超时来源保留真实状态，不生成伪造知乎信息", async () => {
    const api = createApi({ search: vi.fn().mockResolvedValue({ ...noSources, status: "timeout" }), generate: vi.fn().mockResolvedValue(narrative) });
    const response = await api.start(request({ requestId: "timeout", userConstraints: initial }));
    const result = await response.json();
    expect(result.sourceSearch.status).toBe("timeout");
    expect(result.envelope.state.zhihuEvidence).toEqual([]);
  });

  it("篡改、过期和越权分支在生成前被拒绝", async () => {
    const generate = vi.fn().mockResolvedValue(narrative);
    const api = createApi({ search: vi.fn().mockResolvedValue(noSources), generate });
    const sealed = sealSession(createTimeline(initial, [], "test-session"));
    const tampered = structuredClone(sealed);
    tampered.state.userConstraints.decision = "篡改已有决定";
    expect(() => verifySession(tampered)).toThrow();
    const response = await api.step(request({ requestId: "tamper", envelope: tampered, runId: "A", action: { choiceId: "focus" } }));
    expect(response.status).toBe(401);
    expect(generate).not.toHaveBeenCalled();
    expect(() => verifySession(sealSession(createTimeline(initial, [], "expired"), Date.now() - 1000))).toThrow();
  });

  it("超资源自由行动不调用模型，未知行动明确要求澄清", async () => {
    const generate = vi.fn().mockResolvedValue(narrative);
    const api = createApi({ search: vi.fn().mockResolvedValue(noSources), generate });
    const envelope = sealSession(createTimeline(initial, [], "test-session"));
    for (const [text, expected] of [["花一万元买设备", "constraint"], ["随便搞定", "clarification"]]) {
      const response = await api.step(request({ requestId: "action", envelope, runId: "A", action: { text } }));
      expect(response.status).toBe(422);
      expect((await response.json()).kind).toBe(expected);
    }
    expect(generate).not.toHaveBeenCalled();
  });

  it("超大或无效请求不发服务调用，错误不暴露内部细节", async () => {
    const generate = vi.fn();
    const search = vi.fn();
    const api = createApi({ search, generate });
    expect((await api.start(request({ requestId: "big", text: "a".repeat(100000) }))).status).toBe(413);
    const response = await api.start(new Request("http://localhost", { method: "POST", body: "not json" }));
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).not.toContain("stack");
    expect(search).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });

  it("代理内部 URL 不同但公开 Host 同源时可调用，跨域 Origin 仍拒绝", async () => {
    const api = createApi({ search: vi.fn().mockResolvedValue(noSources), generate: vi.fn().mockResolvedValue(narrative) });
    const data = JSON.stringify({ requestId: "origin", userConstraints: initial });
    const sameOrigin = new Request("http://localhost/api/sim/start", { method: "POST", headers: { Host: "127.0.0.1:3028", Origin: "http://127.0.0.1:3028" }, body: data });
    expect((await api.start(sameOrigin)).status).toBe(200);
    const foreignOrigin = new Request("http://localhost/api/sim/start", { method: "POST", headers: { Host: "127.0.0.1:3028", Origin: "https://unrelated.example" }, body: data });
    expect((await api.start(foreignOrigin)).status).toBe(403);
  });
});
