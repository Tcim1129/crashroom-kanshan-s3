import { z } from "zod";
import { assessSafety } from "../../src/lib/safety";
import { type AiAdaptation } from "../../src/lib/schemas";
import { adaptationMessages, inspectAdaptation, type AdaptationInput } from "./model";

const quotaSchema = z.object({ Code: z.literal(0), Data: z.array(z.object({
  APIID: z.string(), TotalQuota: z.number().int().nonnegative(),
  TotalUsed: z.number().int().nonnegative(), RemainingQuota: z.number().int().nonnegative(),
})) });

export async function readZhihuQuota(apiId: "zhihu_search" | "zhida_openai", fetcher: typeof fetch = fetch) {
  const checkedAt = new Date().toISOString();
  if (!process.env.ZHIHU_ACCESS_SECRET?.trim()) return { status: "not_configured", checkedAt, quota: null };
  try {
    const url = new URL("https://developer.zhihu.com/api/v1/quota");
    url.searchParams.set("APIIDs", apiId);
    const response = await fetcher(url, { redirect: "error", signal: AbortSignal.timeout(10000), headers: {
      Authorization: `Bearer ${process.env.ZHIHU_ACCESS_SECRET}`,
      "X-Request-Timestamp": String(Math.floor(Date.now() / 1000)),
    } });
    if (!response.ok) return { status: "unavailable", checkedAt, quota: null };
    const parsed = quotaSchema.safeParse(await response.json());
    const quota = parsed.success ? parsed.data.Data.find((entry) => entry.APIID === apiId) : null;
    return { status: quota ? "ok" : "unavailable", checkedAt, quota: quota ?? null };
  } catch { return { status: "unavailable", checkedAt, quota: null }; }
}

// Explicit Gate 0 option, not an automatic provider or paid fallback.
export async function generateZhidaAdaptation(input: AdaptationInput, fetcher: typeof fetch = fetch) {
  const started = performance.now();
  const context = {
    provider: "zhihu_zhida", model: "zhida-fast-1p5", attempted: false,
    quotaBefore: null as Awaited<ReturnType<typeof readZhihuQuota>> | null,
    quotaAfter: null as Awaited<ReturnType<typeof readZhihuQuota>> | null,
    aiAdaptation: null as AiAdaptation | null,
    validation: null as ReturnType<typeof inspectAdaptation>["diagnostics"] | null,
  };
  const result = (status: "ok" | "not_configured" | "quota_blocked" | "safety_blocked" | "invalid_response" | "upstream_error" | "timeout", message: string) =>
    ({ ...context, status, message, durationMs: Math.round(performance.now() - started) });
  if (assessSafety(JSON.stringify(input.userConstraints)).blocked) return result("safety_blocked", "安全熔断，未查询额度或调用直答。");
  context.quotaBefore = await readZhihuQuota("zhida_openai", fetcher);
  if (context.quotaBefore.status === "not_configured") return result("not_configured", "缺少知乎 Access Secret。");
  if (!context.quotaBefore.quota || context.quotaBefore.quota.RemainingQuota < 2) {
    return result("quota_blocked", "直答免费余量不足或无法核实，未调用生成，也不切换付费服务。");
  }
  const timeoutMs = Number(process.env.LLM_TIMEOUT_MS || 25000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) return result("not_configured", "模型超时配置无效。");
  let status: "ok" | "invalid_response" | "upstream_error" | "timeout" = "invalid_response";
  let message = "直答未返回满足契约的 JSON，未保存或补造情节。";
  try {
    context.attempted = true;
    const response = await fetcher("https://developer.zhihu.com/v1/chat/completions", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(timeoutMs),
      headers: { Authorization: `Bearer ${process.env.ZHIHU_ACCESS_SECRET}`, "X-Request-Timestamp": String(Math.floor(Date.now() / 1000)), "Content-Type": "application/json" },
      // Only officially supported fields. JSON formatting is validated, never assumed.
      body: JSON.stringify({ model: context.model, messages: adaptationMessages(input), stream: false }),
    });
    if (!response.ok) { status = "upstream_error"; message = `直答 HTTP ${response.status}；未自动重试或切换服务。`; }
    else {
      const body = await response.json();
      const inspected = inspectAdaptation(body.choices?.[0]?.message?.content, input);
      context.aiAdaptation = inspected.aiAdaptation;
      context.validation = inspected.diagnostics;
      if (context.aiAdaptation) { status = "ok"; message = "真实知乎直答 JSON 通过分层、来源 ID 与安全校验，叙事合理性待人工审查。"; }
    }
  } catch (error) {
    status = error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name) ? "timeout" : "invalid_response";
    message = "直答超时、连接失败或输出非有效 JSON；可能已消耗额度，不自动重试。";
  }
  context.quotaAfter = await readZhihuQuota("zhida_openai", fetcher);
  return result(status, message);
}
