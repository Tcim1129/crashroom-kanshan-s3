import { z } from "zod";

const quotaSchema = z.object({ Code: z.literal(0), Data: z.array(z.object({ APIID: z.string(), RemainingQuota: z.number().int().nonnegative() })) });
const quotaCache = new Map<string, { expiresAt: number; value: number }>();

export async function remainingFreeQuota(apiId: "zhihu_search" | "zhida_openai", fetcher: typeof fetch = fetch) {
  if (!process.env.ZHIHU_ACCESS_SECRET?.trim()) return null;
  if (fetcher === fetch) {
    const hit = quotaCache.get(apiId);
    if (hit && hit.expiresAt > Date.now()) return hit.value;
    if (hit) quotaCache.delete(apiId);
  }
  try {
    const url = new URL("https://developer.zhihu.com/api/v1/quota"); url.searchParams.set("APIIDs", apiId);
    const response = await fetcher(url, { headers: { Authorization: `Bearer ${process.env.ZHIHU_ACCESS_SECRET}`, "X-Request-Timestamp": String(Math.floor(Date.now() / 1000)) }, signal: AbortSignal.timeout(8000), redirect: "manual" });
    if (!response.ok) return null;
    const result = quotaSchema.safeParse(await response.json());
    const remaining = result.success ? result.data.Data.find((entry) => entry.APIID === apiId)?.RemainingQuota ?? null : null;
    if (fetcher === fetch && remaining !== null) quotaCache.set(apiId, { expiresAt: Date.now() + 2 * 60 * 1000, value: remaining });
    return remaining;
  } catch { return null; }
}
