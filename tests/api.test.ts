import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApi } from "../src/lib/api";
import { sealSession, verifySession } from "../src/lib/session";
import { createTimeline } from "../src/lib/timeline";
import { cases } from "../scripts/gate0/prototype";
import { safetyCorpus } from "../src/lib/safety";
import type { SearchResult } from "../src/lib/schemas";
import type { Narrative } from "../src/lib/contracts";

const initial = cases[0].constraints;
const noSources: SearchResult = { status: "no_match", query: initial.decision, message: "未检索到匹配来源。", attempted: true, durationMs: 1, rejectedItems: 0, zhihuEvidence: [] };
const narrative = { kind: "rule_based" as const, scene: "合成 API 契约测试，不能当作真实模型输出。", tension: "本地构造的权衡，需要真实使用时重新判断。", evidenceIds: [] };
const request = (value: unknown) => new Request("http://localhost/api/sim/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });

beforeEach(() => vi.stubEnv("SIM_SIGNING_SECRET", "unit-test-signing-secret-with-enough-length"));
afterEach(() => vi.unstubAllEnvs());

describe("API 入口与闭环", () => {
  it("首幕改选后可切回 A 线，继续两线各自的存档并完成结局", async () => {
    const generate = vi.fn().mockResolvedValue(narrative);
    const api = createApi({ search: vi.fn().mockResolvedValue(noSources), generate });
    let envelope = sealSession(createTimeline(initial, [], "early-compare"));
    async function move(operation: "step" | "reload", input: object) {
      const result = await api[operation](request({ requestId: "early-compare", envelope, ...input }));
      expect(result.status).toBe(200);
      envelope = (await result.json()).envelope;
      return verifySession(envelope);
    }
    await move("step", { runId: "A", action: { choiceId: "focus" } });
    await move("reload", { fromRun: "A", fromAct: 1 });
    const compared = await move("step", { runId: "B", action: { choiceId: "focus_b" } });
    expect(compared.runs.B?.history[0].before).toEqual(compared.runs.A.history[0].before);
    expect(compared.runs.A.history[0].frame).toEqual(compared.runs.B?.history[0].frame);
    const count = generate.mock.calls.length;
    const resumed = await move("reload", { resumeRun: "A" });
    expect(resumed.activeRunId).toBe("A");
    expect(resumed.runs).toEqual(compared.runs);
    expect(generate).toHaveBeenCalledTimes(count);
    for (const runId of ["A", "B"] as const) {
      if (runId === "B") await move("reload", { resumeRun: "B" });
      await move("step", { runId, action: { choiceId: "pause" } });
      await move("step", { runId, action: { choiceId: "pause" } });
    }
    const final = verifySession(envelope);
    expect(final.runs.A.ending).not.toBeNull();
    expect(final.runs.B?.ending).not.toBeNull();
    expect(final.runs.A.history[0]).toEqual(compared.runs.A.history[0]);
    expect(final.runs.B?.history[0]).toEqual(compared.runs.B?.history[0]);
  });

  it("完整双轨长叙事超过64KB时，仍可完成最后一步与行动卡", async () => {
    const rich: Narrative = {
      kind: "model",
      scene: "合成传输边界测试，不是真实模型结果。".padEnd(600, "景"),
      tension: "合成权衡，仅用于覆盖正常长度上限。".padEnd(300, "项"),
      evidenceIds: [],
      dynamicChoices: (["focus", "focus_b", "verify", "pause"] as const).map((id) => ({
        id,
        targetSide: id === "focus" ? "optionA" : id === "focus_b" ? "optionB" : "hold",
        label: (id === "pause" ? "暂停新增投入" : id === "verify" ? "核对当前材料" : "推进当前目标").padEnd(100, "项"),
        timeHours: id === "pause" ? 0 : id === "verify" ? 1 : 4,
        budgetCny: 0,
        costReason: "预留本步时间，无新增支出。".padEnd(160, "项"),
        opportunityCost: "另一目标本步没有新增投入。".padEnd(160, "项"),
        preparation: "本步模拟记录，现实仍需确认。".padEnd(120, "项"),
        actionSpec: { operation: id === "pause" ? "pause" : id === "verify" ? "verify" : "work", scope: "stage" },
      })),
    };
    const api = createApi({ search: vi.fn().mockResolvedValue(noSources), generate: vi.fn().mockResolvedValue(rich) });
    let envelope = (await (await api.start(request({ requestId: "large-start", userConstraints: initial }))).json()).envelope;
    for (let i = 0; i < 3; i++) {
      const response = await api.step(request({ requestId: `large-a-${i}`, envelope, runId: "A", action: { choiceId: "focus" } }));
      expect(response.status).toBe(200);
      envelope = (await response.json()).envelope;
    }
    const original = structuredClone(envelope.state.runs.A);
    const loaded = await api.reload(request({ requestId: "large-reload", envelope, fromRun: "A", fromAct: 1 }));
    expect(loaded.status).toBe(200);
    envelope = (await loaded.json()).envelope;
    let largestRequest = 0;
    for (let i = 0; i < 3; i++) {
      const payload = { requestId: `large-b-${i}`, envelope, runId: "B", action: { choiceId: "focus_b" } };
      largestRequest = Math.max(largestRequest, Buffer.byteLength(JSON.stringify(payload)));
      const response = await api.step(request(payload));
      expect(response.status).toBe(200);
      envelope = (await response.json()).envelope;
    }
    expect(largestRequest).toBeGreaterThan(65536);
    expect(envelope.state.runs.A).toEqual(original);
    expect(envelope.state.runs.B.ending).not.toBeNull();
    expect((await api.plan(request({ requestId: "large-plan", envelope, confirmedStopLoss: initial.stopLoss }))).status).toBe(200);
  });

  it.each([false, true])("存档请求仍有流式与声明长度上限（Content-Length=%s）", async (declared) => {
    const generate = vi.fn();
    const api = createApi({ search: vi.fn(), generate });
    const payload = JSON.stringify({ text: "a".repeat(300000) });
    const response = await api.step(new Request("http://localhost/api/sim/step", {
      method: "POST", body: payload,
      headers: declared ? { "Content-Length": String(Buffer.byteLength(payload)) } : {},
    }));
    expect(response.status).toBe(413);
    expect(generate).not.toHaveBeenCalled();
  });

  it.each(safetyCorpus)("每个推演 API 在访问服务前熔断：%s", async (input) => {
    const search = vi.fn().mockResolvedValue(noSources);
    const generate = vi.fn().mockResolvedValue(narrative);
    const api = createApi({ search, generate });
    for (const handler of [api.start, api.confirm, api.step, api.reload, api.plan]) {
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

  it("支持可选 AI 语义解析自由行动与 AI 定制终局预案，同时保持安全与预算硬底线", async () => {
    const parseAction = vi.fn().mockResolvedValue({ intent: "verify" as const });
    const generatePlan = vi.fn().mockResolvedValue({
      prerequisites: ["确认核心接口在公网环境可用", "明确六级每天最低复习时段"],
      minimumActionText: "今晚先用 20 分钟跑通一次最小接口冒烟，再决定是否追加投入。",
      closing: "A 与 B 两条路线的取舍已经清楚，下一步由你决定。",
    });
    const api = createApi({ search: vi.fn().mockResolvedValue(noSources), generate: vi.fn().mockResolvedValue(narrative), parseAction, generatePlan });
    const started = await (await api.start(request({ requestId: "ai-start", userConstraints: initial }))).json();
    let envelope = started.envelope;

    // Natural phrasing not in narrow regex triggers parseAction and succeeds
    const customStep = await api.step(request({ requestId: "ai-step-1", envelope, runId: "A", action: { text: "先约往届参赛学长吃顿饭摸清评审重点" } }));
    expect(customStep.status).toBe(200);
    expect(parseAction).toHaveBeenCalledTimes(1);
    envelope = (await customStep.json()).envelope;

    // Budget breach still blocked BEFORE parseAction
    const cheatStep = await api.step(request({ requestId: "ai-cheat", envelope, runId: "A", action: { text: "花一万元请外包约人做完" } }));
    expect(cheatStep.status).toBe(422);
    expect(parseAction).toHaveBeenCalledTimes(1);

    // Finish Run A and verify AI-customized action plan
    envelope = (await (await api.step(request({ requestId: "ai-step-2", envelope, runId: "A", action: { choiceId: "focus" } }))).json()).envelope;
    envelope = (await (await api.step(request({ requestId: "ai-step-3", envelope, runId: "A", action: { choiceId: "pause" } }))).json()).envelope;
    const planRes = await api.plan(request({ requestId: "ai-plan", envelope, confirmedStopLoss: initial.stopLoss }));
    expect(planRes.status).toBe(200);
    const planBody = await planRes.json();
    expect(generatePlan).toHaveBeenCalledTimes(1);
    expect(planBody.plan.generation).toBe("model");
    expect(planBody.plan.minimumAction.text).toContain("最小接口冒烟");
  });

  it("支持两阶段 prepareOnly -> /api/sim/confirm 签名冻结前提，再进入三幕与可追溯预案", async () => {
    const search = vi.fn().mockResolvedValue(noSources);
    const generate = vi.fn().mockResolvedValue(narrative);
    const api = createApi({ search, generate });

    // Step 1: set concrete options at start (Stage 1) so premises match them cleanly
    const prepRes = await api.start(request({
      requestId: "prep-1",
      userConstraints: { ...initial, optionA: "冲刺黑客松最小核心", optionB: "保住六级每天复习时段" },
      prepareOnly: true,
    }));
    expect(prepRes.status).toBe(200);
    const prep = await prepRes.json();
    expect(prep.envelope.state.phase).toBe("review_premises");
    expect(prep.envelope.state.runs.A.current).toBeNull();
    expect(generate).not.toHaveBeenCalled();

    // Stepping before confirm is rejected cleanly
    const earlyStep = await api.step(request({ requestId: "early", envelope: prep.envelope, runId: "A", action: { choiceId: "focus" } }));
    expect(earlyStep.status).toBe(400);

    // F3: Changing option wording/priority at Stage 2 confirm is rejected so stale premises are never mixed with new options!
    const rewriteRes = await api.confirm(request({
      requestId: "conf-rewrite",
      envelope: prep.envelope,
      declarations: [],
      optionA: "保住六级每天复习时段",
    }));
    expect(rewriteRes.status).toBe(422);

    // Confirm with user declaration & pure punctuation polish passes cleanly
    const targetId = prep.envelope.state.premises[1].id;
    const confirmRes = await api.confirm(request({
      requestId: "conf-1",
      envelope: prep.envelope,
      declarations: [{ id: prep.envelope.state.premises[0].id, userStatus: "applies", userNote: "规则已看" }],
      optionA: "冲刺黑客松最小核心。",
    }));
    expect(confirmRes.status).toBe(200);
    let envelope = (await confirmRes.json()).envelope;
    expect(envelope.state.phase).toBe("active");
    expect(envelope.state.decisionOptions.optionA).toContain("冲刺黑客松最小核心");
    expect(search).toHaveBeenCalledTimes(1);
    expect(generate).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 3; i++) {
      const stepRes = await api.step(request({ requestId: `s-${i}`, envelope, runId: "A", action: { choiceId: "verify" } }));
      expect(stepRes.status).toBe(200);
      envelope = (await stepRes.json()).envelope;
    }
    const planRes = await api.plan(request({ requestId: "p-1", envelope, confirmedStopLoss: initial.stopLoss, targetPremiseId: targetId }));
    expect(planRes.status).toBe(200);
    const plan = (await planRes.json()).plan;
    expect(plan.targetPremiseId).toBe(targetId);
    expect(plan.expectedRecord).toBeTruthy();
  });

  it("R1 回归：不填任何可选依据，真实 JSON 往返 start -> confirm -> step -> reload -> plan 全程验签通过且仍防篡改", async () => {
    const search = vi.fn().mockResolvedValue(noSources);
    const generate = vi.fn().mockResolvedValue(narrative);
    const api = createApi({ search, generate });

    const prepText = await (await api.start(request({ requestId: "r1-prep", userConstraints: initial, prepareOnly: true }))).text();
    const prep = JSON.parse(prepText);
    // Simulate exact UI payload: ALL premises declared "unknown" with NO optional userNote!
    const allEmptyDecls = prep.envelope.state.premises.map((p: { id: string }) => ({ id: p.id, userStatus: "unknown" }));
    const confRes = await api.confirm(request({ requestId: "r1-conf", envelope: prep.envelope, declarations: allEmptyDecls }));
    expect(confRes.status).toBe(200);
    const conf = JSON.parse(await confRes.text());

    // Step 1 immediately after JSON round-trip must return 200 (NOT 401!)
    const step1Res = await api.step(request({ requestId: "r1-s1", envelope: conf.envelope, runId: "A", action: { choiceId: "focus" } }));
    expect(step1Res.status).toBe(200);
    let env = JSON.parse(await step1Res.text()).envelope;

    // Tampered envelope after JSON round-trip is STILL rejected with 401
    const tampered = structuredClone(env);
    tampered.state.premises[0].userStatus = "applies";
    expect((await api.step(request({ requestId: "r1-tamper", envelope: tampered, runId: "A", action: { choiceId: "focus" } }))).status).toBe(401);

    // Continue through Act 2/3, reload B, and generate plan
    env = JSON.parse(await (await api.step(request({ requestId: "r1-s2", envelope: env, runId: "A", action: { choiceId: "focus_b" } }))).text()).envelope;
    env = JSON.parse(await (await api.step(request({ requestId: "r1-s3", envelope: env, runId: "A", action: { choiceId: "verify" } }))).text()).envelope;
    const relRes = await api.reload(request({ requestId: "r1-rel", envelope: env, fromRun: "A", fromAct: 1 }));
    expect(relRes.status).toBe(200);
    env = JSON.parse(await relRes.text()).envelope;
    env = JSON.parse(await (await api.step(request({ requestId: "r1-b1", envelope: env, runId: "B", action: { choiceId: "verify" } }))).text()).envelope;
    env = JSON.parse(await (await api.step(request({ requestId: "r1-b2", envelope: env, runId: "B", action: { choiceId: "focus_b" } }))).text()).envelope;
    env = JSON.parse(await (await api.step(request({ requestId: "r1-b3", envelope: env, runId: "B", action: { choiceId: "verify" } }))).text()).envelope;
    const planRes = await api.plan(request({ requestId: "r1-plan", envelope: env, confirmedStopLoss: initial.stopLoss }));
    expect(planRes.status).toBe(200);
  });
});

describe("入口限流", () => {
  const forwarded = (value: unknown, ip: string) =>
    new Request("http://localhost/api/sim/start", { method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip }, body: JSON.stringify(value) });
  const prepare = (api: ReturnType<typeof createApi>, ip: string, id: string) =>
    api.start(forwarded({ requestId: id, userConstraints: initial, prepareOnly: true }, ip));

  it("同一来源十分钟内超过 120 次才限流", async () => {
    const api = createApi({ search: vi.fn().mockResolvedValue(noSources), generate: vi.fn() });
    for (let i = 0; i < 120; i++) expect((await prepare(api, "10.0.0.1", `same-${i}`)).status).toBe(200);
    expect((await prepare(api, "10.0.0.1", "same-over")).status).toBe(429);
    expect((await prepare(api, "10.0.0.2", "other-0")).status).toBe(200);
  });

  it("伪造来源写满限流表后，其他来源仍可继续预演", { timeout: 60_000 }, async () => {
    const api = createApi({ search: vi.fn().mockResolvedValue(noSources), generate: vi.fn() });
    for (let i = 0; i < 2100; i++) {
      const response = await prepare(api, `10.${Math.floor(i / 250)}.${i % 250}.1`, `fill-${i}`);
      expect(response.status).toBe(200);
    }
  });
});
