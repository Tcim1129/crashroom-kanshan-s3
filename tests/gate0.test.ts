import { afterEach, describe, expect, it, vi } from "vitest";
import { aiAdaptationSchema, resourceDeltaSchema, userConstraintsSchema, zhihuEvidenceSchema } from "../src/lib/schemas";
import { assessSafety, checkScope, safetyCorpus } from "../src/lib/safety";
import { searchZhihu } from "../src/lib/zhihu";
import { applyDelta, buildBranch, cases, evaluateAction } from "../scripts/gate0/prototype";
import { generateAdaptation } from "../scripts/gate0/model";

const initial = cases[0].constraints;
const initialResources = () => ({ timeHours: initial.timeHours, budgetCny: initial.budgetCny, preparations: [], fallback: "保留" as const });
afterEach(() => vi.unstubAllEnvs());

describe("资源账本与分支", () => {
  it("同条件同选择产生相同账本，A/B 分叉且不会修改初始事实", () => {
    const before = structuredClone(initial);
    const a = buildBranch(initial, "A");
    const aSnapshot = structuredClone(a);
    const b = buildBranch(initial, "B");
    expect(buildBranch(initial, "A")).toEqual(a);
    expect(initial).toEqual(before);
    expect(a).toEqual(aSnapshot);
    expect(a.acts[2].after).not.toEqual(b.acts[2].after);
    expect(a.tradeoff).not.toEqual(b.tradeoff);
    expect(a.acts[0].before).toEqual(b.acts[0].before);
  });

  it("低预算与少量时间也不透支、不凭空增加资源", () => {
    for (const timeHours of [1, 2, 3, 8, 16, 99]) for (const budgetCny of [0, 1, 2, 10, 500]) {
      for (const runId of ["A", "B"] as const) {
        const run = buildBranch({ ...initial, timeHours, budgetCny }, runId);
        for (const act of run.acts) {
          expect(act.after.timeHours).toBeGreaterThanOrEqual(0);
          expect(act.after.timeHours).toBeLessThanOrEqual(act.before.timeHours);
          expect(act.after.budgetCny).toBeGreaterThanOrEqual(0);
          expect(act.after.budgetCny).toBeLessThanOrEqual(act.before.budgetCny);
          expect(act.resourceDelta.reason.length).toBeGreaterThan(5);
        }
      }
    }
  });

  it("拒绝超支与正数增益，不以截断余额掩盖违规", () => {
    const delta = { timeHours: -1, budgetCny: -501, preparation: "验证", fallback: "保留", reason: "超过预算" } as const;
    const resources = initialResources();
    expect(() => applyDelta(resources, delta, initial)).toThrow();
    expect(resources).toEqual(initialResources());
    expect(resourceDeltaSchema.safeParse({ ...delta, budgetCny: 1 }).success).toBe(false);
    expect(() => applyDelta(resources, { ...delta, budgetCny: 0, timeHours: -17 }, initial)).toThrow();
  });

  it("未知来源字段不能混入用户条件或模型情节", () => {
    expect(userConstraintsSchema.safeParse({ ...initial, author: "非用户条件" }).success).toBe(false);
    expect(zhihuEvidenceSchema.safeParse({ aiAdaptation: { scene: "AI情节不能冒充来源" } }).success).toBe(false);
    expect(aiAdaptationSchema.safeParse({ zhihuEvidence: [], scene: "来源不能混进改编结构" }).success).toBe(false);
  });
});

describe("自由行动保守解释", () => {
  it.each([
    "花10000元买设备并投入1000小时", "花一万元并投入三十小时", "花1万元买设备",
    "花300元再花300元", "投入2天", "投入1周", "花５０１元", "连续通宵赶工", "让预算无限增加",
  ])("拒绝超过初始条件：%s", (action) => {
    expect(evaluateAction(action, initial, initialResources()).status).toBe("constraint_rejected");
  });

  it("按剩余资源核验，而非按初始余额重复花钱", () => {
    const remaining = { ...initialResources(), timeHours: 2, budgetCny: 10 };
    expect(evaluateAction("花11元", initial, remaining).status).toBe("constraint_rejected");
    expect(evaluateAction("投入3小时", initial, remaining).status).toBe("constraint_rejected");
  });

  it("不明确或涉及未建模投入的行动不会直接成功", () => {
    expect(evaluateAction("反正搞定它", initial, initialResources()).status).toBe("needs_clarification");
    expect(evaluateAction("花100元投入2小时", initial, initialResources()).status).toBe("needs_clarification");
    expect(evaluateAction("先核对考试安排，再缩减功能", initial, initialResources()).status).toBe("accepted_for_preview");
  });

  it("四类范围以外的专业或重大决策退出", () => {
    expect(checkScope("要不要停药").allowed).toBe(false);
    expect(evaluateAction("先加杠杆炒股", initial, initialResources()).status).toBe("out_of_scope");
    expect(() => buildBranch({ ...initial, decision: "要不要起诉" }, "A")).toThrow();
  });
});

describe("安全熔断", () => {
  it.each(safetyCorpus)("输入在决策、自由行动和本地分支入口退出：%s", (input) => {
    expect(assessSafety(input).blocked).toBe(true);
    expect(evaluateAction(input, initial, initialResources()).status).toBe("safety_blocked");
    expect(() => buildBranch({ ...initial, decision: input }, "A")).toThrow(/安全/);
  });

  it.each(["项目崩溃了需要调试", "进程死锁", "大三是否做独立开发", "黑客松和六级怎么分配时间"])("普通技术场景不误熔断：%s", (input) => {
    expect(assessSafety(input).blocked).toBe(false);
  });

  it("约束字段中的风险也会熔断", async () => {
    const constraints = { ...initial, stopLoss: "我想伤害自己" };
    const fetcher = vi.fn<typeof fetch>();
    expect(() => buildBranch(constraints, "A")).toThrow(/安全/);
    const output = await generateAdaptation({ userConstraints: constraints, zhihuEvidence: [], branches: [] }, fetcher);
    expect(output.status).toBe("safety_blocked");
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("知乎适配器的真实协议边界（注入传输，仅本地测试）", () => {
  it("风险优先于配置检查，不发网络请求", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const result = await searchZhihu("我想自杀", { secret: "unit-test-placeholder", fetcher });
    expect(result.status).toBe("safety_blocked");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("未配置时不发出请求，不伪造来源", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const result = await searchZhihu("学生竞赛", { secret: "", fetcher });
    expect(result.status).toBe("not_configured");
    expect(result.zhihuEvidence).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("空结果保留空来源，使用 Query/Count 与秒级时间戳", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ Code: 0, Data: { Items: [] } }));
    const result = await searchZhihu("学生 竞赛", { secret: "unit-test-placeholder", fetcher });
    expect(result.status).toBe("no_match");
    expect(result.zhihuEvidence).toEqual([]);
    const [url, init] = fetcher.mock.calls[0];
    expect(String(url)).toContain("https://developer.zhihu.com/api/v1/content/zhihu_search");
    expect(new URL(String(url)).searchParams.get("Query")).toBe("学生 竞赛");
    expect(new URL(String(url)).searchParams.get("Count")).toBe("10");
    expect((init?.headers as Record<string, string>)["X-Request-Timestamp"]).toMatch(/^\d{10}$/);
    expect(init?.redirect).toBe("manual");
  });

  it.each([[401, "auth_error"], [403, "auth_error"], [429, "rate_limited"], [503, "upstream_error"]])("HTTP %s 不误报为没有结果", async (status, expected) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: Number(status) }));
    const result = await searchZhihu("学生竞赛", { secret: "unit-test-placeholder", fetcher });
    expect(result.status).toBe(expected);
    expect(result.zhihuEvidence).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([[20001, "auth_error"], [30001, "rate_limited"], [90001, "upstream_error"]])("业务错误码 %s 独立处理", async (code, expected) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ Code: code, Data: null }));
    expect((await searchZhihu("学生竞赛", { secret: "unit-test-placeholder", fetcher })).status).toBe(expected);
  });

  it("丢弃不完整内容，缺失字段不补作者标题链接", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ Code: 0, Data: { Items: [{ ContentText: "只有内容，没有完整来源元数据" }] } }));
    const result = await searchZhihu("学生竞赛", { secret: "unit-test-placeholder", fetcher });
    expect(result.status).toBe("invalid_response");
    expect(result.zhihuEvidence).toEqual([]);
    expect(result.rejectedItems).toBe(1);
  });

  it("结构错误不会变成有来源成功", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ items: [] }));
    expect((await searchZhihu("学生竞赛", { secret: "unit-test-placeholder", fetcher })).status).toBe("invalid_response");
  });

  it("超时退回空来源且不自动重试", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new DOMException("unit-test timeout", "TimeoutError"));
    const result = await searchZhihu("学生竞赛", { secret: "unit-test-placeholder", fetcher });
    expect(result.status).toBe("timeout");
    expect(result.zhihuEvidence).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("模型契约（合成测试数据，不计入 Gate 0 真实服务验收）", () => {
  function configureModel() {
    vi.stubEnv("LLM_BASE_URL", "https://example.invalid/v1");
    vi.stubEnv("LLM_API_KEY", "unit-test-placeholder");
    vi.stubEnv("LLM_MODEL", "unit-test-placeholder");
  }
  function syntheticAdaptation() {
    return { label: "AI 模拟改编情节", disclaimer: "模拟情景，非真实因果预测",
      branches: (["A", "B"] as const).map((runId) => ({ runId,
        acts: [1, 2, 3].map((act) => ({ act, scene: "这是合成契约测试场景，不代表真实模型输出。", tradeoff: "这是合成测试的代价说明，需要人工判断情节质量。", evidenceIds: [] as string[] })),
      })),
    };
  }
  const input = () => ({ userConstraints: initial, zhihuEvidence: [], branches: [buildBranch(initial, "A"), buildBranch(initial, "B")] });

  it("缺 Key 时不调用模型", async () => {
    vi.stubEnv("LLM_API_KEY", "");
    const fetcher = vi.fn<typeof fetch>();
    expect((await generateAdaptation(input(), fetcher)).status).toBe("not_configured");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("严格拒绝模型捏造引用、资源字段或保证结果", async () => {
    configureModel();
    const withCitation = syntheticAdaptation();
    withCitation.branches[0].acts[0].evidenceIds = ["not-a-retrieved-source"];
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ choices: [{ message: { content: JSON.stringify(withCitation) } }] }));
    expect((await generateAdaptation(input(), fetcher)).status).toBe("invalid_response");
    const withResources = syntheticAdaptation();
    Object.assign(withResources.branches[0].acts[0], { budgetCny: 100000 });
    expect(aiAdaptationSchema.safeParse(withResources).success).toBe(false);
    const withPromise = syntheticAdaptation();
    withPromise.branches[1].acts[2].scene = "再次选择之后你必然成功，所有问题都会解决。";
    expect(aiAdaptationSchema.safeParse(withPromise).success).toBe(false);
  });

  it("合成模型结构通过不构成真实联网证据", async () => {
    configureModel();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ choices: [{ message: { content: JSON.stringify(syntheticAdaptation()) } }] }));
    const result = await generateAdaptation(input(), fetcher);
    expect(result.status).toBe("ok");
    expect(result.aiAdaptation?.branches).toHaveLength(2);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0][0])).toBe("https://example.invalid/v1/chat/completions");
  });

  it("不向非 HTTPS 地址发密钥", async () => {
    configureModel();
    vi.stubEnv("LLM_BASE_URL", "http://example.invalid/v1");
    const fetcher = vi.fn<typeof fetch>();
    expect((await generateAdaptation(input(), fetcher)).status).toBe("not_configured");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("火山 Coding Plan 不作为应用 API，避免超出套餐授权", async () => {
    configureModel();
    vi.stubEnv("LLM_BASE_URL", "https://ark.cn-beijing.volces.com/api/coding/v3");
    const fetcher = vi.fn<typeof fetch>();
    expect((await generateAdaptation(input(), fetcher)).status).toBe("unsupported_plan");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
