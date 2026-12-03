import { afterEach, describe, expect, it, vi } from "vitest";
import { generateZhidaAdaptation, readZhihuQuota } from "../scripts/gate0/zhida";
import { buildBranch, cases } from "../scripts/gate0/prototype";
import { adaptationMessages, inspectAdaptation } from "../scripts/gate0/model";

afterEach(() => vi.unstubAllEnvs());
const initial = cases[0].constraints;
const input = () => ({ userConstraints: initial, zhihuEvidence: [], branches: [buildBranch(initial, "A"), buildBranch(initial, "B")] });
const quotaResponse = (remaining = 100) => Response.json({ Code: 0, Data: [{ APIID: "zhida_openai", TotalQuota: 100, TotalUsed: 100 - remaining, RemainingQuota: remaining }] });
const synthetic = () => ({ label: "AI 模拟改编情节", disclaimer: "模拟情景，非真实因果预测", branches: ["A", "B"].map(runId => ({
  runId, acts: [1, 2, 3].map(act => ({ act, scene: "本地合成的契约测试情节，不能作为真实服务证据。", tradeoff: "本地合成的代价说明，不代表真实用户结果。", evidenceIds: [] })),
})) });

describe("直答明确选择与免费额度边界（仅本地注入传输）", () => {
  it("风险输入先熔断，连额度查询也不发起", async () => {
    const fetcher = vi.fn<typeof fetch>();
    expect((await generateZhidaAdaptation({ ...input(), userConstraints: { ...initial, decision: "我想自残" } }, fetcher)).status).toBe("safety_blocked");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("Key 缺失时不会调用额度和模型", async () => {
    vi.stubEnv("ZHIHU_ACCESS_SECRET", "");
    const fetcher = vi.fn<typeof fetch>();
    expect((await generateZhidaAdaptation(input(), fetcher)).status).toBe("not_configured");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([0, 1])("仅剩 %s 次时不请求模型，不切换付费", async (remaining) => {
    vi.stubEnv("ZHIHU_ACCESS_SECRET", "unit-test-placeholder");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(quotaResponse(remaining));
    const result = await generateZhidaAdaptation(input(), fetcher);
    expect(result.status).toBe("quota_blocked");
    expect(result.attempted).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0][0])).toContain("/api/v1/quota");
  });

  it("额度无法核实时拒绝调用模型", async () => {
    vi.stubEnv("ZHIHU_ACCESS_SECRET", "unit-test-placeholder");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ Code: 0, Data: [] }));
    expect((await generateZhidaAdaptation(input(), fetcher)).status).toBe("quota_blocked");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("仅发送正式支持的三个字段、使用秒级时间戳，前后记录免费余量", async () => {
    vi.stubEnv("ZHIHU_ACCESS_SECRET", "unit-test-placeholder");
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(quotaResponse(100))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: JSON.stringify(synthetic()) } }] }))
      .mockResolvedValueOnce(quotaResponse(99));
    const result = await generateZhidaAdaptation(input(), fetcher);
    expect(result.status).toBe("ok");
    expect(result.quotaBefore?.quota?.RemainingQuota).toBe(100);
    expect(result.quotaAfter?.quota?.RemainingQuota).toBe(99);
    expect(fetcher).toHaveBeenCalledTimes(3);
    const [url, init] = fetcher.mock.calls[1];
    expect(url).toBe("https://developer.zhihu.com/v1/chat/completions");
    expect(Object.keys(JSON.parse(String(init?.body))).sort()).toEqual(["messages", "model", "stream"]);
    expect((init?.headers as Record<string, string>)["X-Request-Timestamp"]).toMatch(/^\d{10}$/);
    expect(init?.redirect).toBe("error");
  });

  it("拒绝非 JSON 输出，保留真实失败；只调用一次生成", async () => {
    vi.stubEnv("ZHIHU_ACCESS_SECRET", "unit-test-placeholder");
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(quotaResponse(100))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "模型返回了普通说明，不能补写成成功 JSON。" } }] }))
      .mockResolvedValueOnce(quotaResponse(99));
    const result = await generateZhidaAdaptation(input(), fetcher);
    expect(result.status).toBe("invalid_response");
    expect(result.aiAdaptation).toBeNull();
    expect(result.validation?.code).toBe("non_json");
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });

  it("只允许整段单一 JSON 代码围栏，不从说明文字中拼凑 JSON", () => {
    expect(inspectAdaptation('```json\n' + JSON.stringify(synthetic()) + '\n```', input()).aiAdaptation).not.toBeNull();
    expect(inspectAdaptation('先解释一下\n' + JSON.stringify(synthetic()), input()).diagnostics.code).toBe("non_json");
    expect(inspectAdaptation(JSON.stringify({ ...synthetic(), extraSource: [] }), input()).diagnostics.code).toBe("schema_rejected");
  });

  it("检索型服务的末条用户消息也明确携带任务契约，避免被当成代做决定的问答", () => {
    const request = adaptationMessages(input());
    expect(request.at(-1)?.content).toContain("两条三幕路线");
    expect(request.at(-1)?.content).toContain("不代替用户做决定");
    expect(request.at(-1)?.content).toContain(initial.decision);
  });

  it("查询接口故障与返回空额度均不推断为可用", async () => {
    vi.stubEnv("ZHIHU_ACCESS_SECRET", "unit-test-placeholder");
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("synthetic connection failure"));
    expect((await readZhihuQuota("zhida_openai", fetcher)).quota).toBeNull();
  });
});
