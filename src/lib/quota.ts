import { z } from "zod";
import { activeZhihuCredential, zhihuCredentialIdentity } from "./zhihu-config";
import { FREE_QUOTA_FLOOR } from "./model-policy";

const quotaSchema = z.object({ Code: z.literal(0), Data: z.array(z.object({ APIID: z.string(), RemainingQuota: z.number().int().nonnegative() })) });
const quotaCache = new Map<string, { expiresAt: number; value: number }>();
const reservations = new Map<string, Promise<unknown>>();

/** Reserve before each billable attempt, including retries. Cached observations
 * are decremented locally so one snapshot cannot authorize unlimited calls. */
export async function reserveFreeQuota(apiId: "zhihu_search" | "zhida_openai", count=1, fetcher:typeof fetch=fetch, secret=activeZhihuCredential()?.secret) {
  if(!secret)return false;
  const key=`${zhihuCredentialIdentity(secret)}:${apiId}`;
  const previous=reservations.get(key)??Promise.resolve();
  const reservation=previous.catch(()=>{}).then(async()=>{
    const hit=quotaCache.get(key);
    const available=hit&&hit.expiresAt>Date.now()?hit.value:await remainingFreeQuota(apiId,fetcher,secret);
    if(available===null||available-count<FREE_QUOTA_FLOOR)return false;
    quotaCache.set(key,{value:available-count,expiresAt:hit&&hit.expiresAt>Date.now()?hit.expiresAt:Date.now()+2*60*1000});
    return true;
  });
  reservations.set(key,reservation);
  try{return await reservation;}finally{if(reservations.get(key)===reservation)reservations.delete(key);}
}

export async function remainingFreeQuota(apiId: "zhihu_search" | "zhida_openai", fetcher: typeof fetch = fetch, secret=activeZhihuCredential()?.secret) {
  if (!secret) return null;
  const key=`${zhihuCredentialIdentity(secret)}:${apiId}`;
  if (fetcher === fetch) {
    const hit = quotaCache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.value;
    if (hit) quotaCache.delete(key);
  }
  try {
    const url = new URL("https://developer.zhihu.com/api/v1/quota"); url.searchParams.set("APIIDs", apiId);
    const response = await fetcher(url, { headers: { Authorization: `Bearer ${secret}`, "X-Request-Timestamp": String(Math.floor(Date.now() / 1000)) }, signal: AbortSignal.timeout(8000), redirect: "manual" });
    if (!response.ok) return null;
    const result = quotaSchema.safeParse(await response.json());
    const remaining = result.success ? result.data.Data.find((entry) => entry.APIID === apiId)?.RemainingQuota ?? null : null;
    if (fetcher === fetch && remaining !== null) quotaCache.set(key, { expiresAt: Date.now() + 2 * 60 * 1000, value: remaining });
    return remaining;
  } catch { return null; }
}
