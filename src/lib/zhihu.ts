import { z } from "zod";
import { assessSafety } from "./safety";
import { searchResultSchema, zhihuEvidenceSchema, type SearchResult, type UserConstraints } from "./schemas";
import { buildSearchQueries, isPromoOrInstitutionNoise, selfReportCandidate } from "./search-query";
import { filterAndAuditEvidence } from "./evidence";
import { reserveFreeQuota } from "./quota";
import { activeZhihuCredential, zhihuCredentialIdentity } from "./zhihu-config";

const endpoint = "https://developer.zhihu.com/api/v1/content/zhihu_search";
const searchCache = new Map<string, { expiresAt: number; value: SearchResult }>();
let nextSearchSlot=0;
const stopTokens = new Set(["大学生", "亲身经历", "个人经历", "复盘", "取舍", "经历", "还是", "或者", "如何", "怎么", "是否", "应该"]);

function queryTokens(query: string) {
  return [...new Set(
    query
      .normalize("NFKC")
      .split(/[\s,，。？?、：:；;（）()]+/u)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2 && t.length <= 16 && !stopTokens.has(t)),
  )].slice(0, 8);
}

function rankAndTag(items: SearchResult["zhihuEvidence"], query: string) {
  const tokens = queryTokens(query);
  const scored = items.map((item, idx) => {
    const titleLower = item.title.toLowerCase();
    const excerptLower = item.excerpt.toLowerCase();
    const matched: string[] = [];
    let score = 0;
    for (const token of tokens) {
      const lower = token.toLowerCase();
      const inTitle = titleLower.includes(lower);
      const inExcerpt = excerptLower.includes(lower);
      if (inTitle || inExcerpt) {
        score += (inTitle ? 3 : 0) + (inExcerpt ? 1 : 0);
        if (matched.length < 3) matched.push(token);
      }
    }
    return { item: matched.length ? { ...item, matchTags: matched } : item, score, idx };
  });
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const seenAuthors = new Set<string>();
  const deduped: SearchResult["zhihuEvidence"] = [];
  for (const entry of scored) {
    const authorKey = entry.item.author.trim().toLowerCase();
    if (seenAuthors.has(authorKey)) continue;
    seenAuthors.add(authorKey);
    deduped.push(entry.item);
    if (deduped.length >= 4) break;
  }
  return deduped;
}
const itemSchema = z.object({
  Title: z.string().min(1), AuthorName: z.string().min(1),
  ContentText: z.string().min(1), Url: z.string(), ContentID: z.union([z.string(), z.number()]),
});
const responseSchema = z.object({
  Code: z.union([z.string(), z.number()]),
  Data: z.object({ Items: z.array(z.unknown()) }).nullish(),
});

function plainText(value: string) {
  return value.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").trim();
}

export async function searchZhihu(
  query: string,
  options: { secret?: string; timeoutMs?: number; fetcher?: typeof fetch; constraints?: UserConstraints } = {},
): Promise<SearchResult> {
  const start = performance.now();
  const base = { query, attempted: false, durationMs: 0, rejectedItems: 0, zhihuEvidence: [] };
  const finish = (result: Partial<SearchResult> & Pick<SearchResult, "status" | "message">) =>
    searchResultSchema.parse({ ...base, ...result, durationMs: Math.round(performance.now() - start) });
  if (assessSafety(query).blocked) return finish({ status: "safety_blocked", message: "已暂停推演，未调用知乎。" });
  if (!query.trim() || query.length > 600) return finish({ status: "invalid_response", message: "检索词长度无效。" });
  const secret = options.secret ?? activeZhihuCredential()?.secret;
  const cacheKey = `evidence-audit-v6::${secret?zhihuCredentialIdentity(secret):"none"}::` + (options.constraints
    ? `${query.trim()}::${JSON.stringify(options.constraints)}`
    : query.trim());
  if (!options.fetcher && !options.secret) {
    const cached = searchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return structuredClone(cached.value);
    if (cached) searchCache.delete(cacheKey);
  }
  if (!secret?.trim()) return finish({ status: "not_configured", message: "未配置知乎 Access Secret，未执行真实检索。" });
  const timeoutMs = options.timeoutMs ?? Number(process.env.ZHIHU_TIMEOUT_MS || 10000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) {
    return finish({ status: "not_configured", message: "知乎超时配置无效。" });
  }
  try {
    const queries=options.constraints?buildSearchQueries(options.constraints,query):[query];
    if(!options.secret&&!options.fetcher&&!await reserveFreeQuota("zhihu_search",queries.length,fetch,secret))return finish({status:"rate_limited",message:"未检索到匹配来源：免费余量不足以完成本次查询，未切换付费检索。"});
    // Each side is searched independently so a combined query cannot silently
    // erase the less popular alternative. All three requests share one deadline.
    const signal=AbortSignal.timeout(timeoutMs);
    const attempts=await Promise.allSettled(queries.map(async q=>{
      const url = new URL(endpoint);
      url.searchParams.set("Query", q);
      url.searchParams.set("Count", "10");
      if(!options.fetcher){
        const slot=Math.max(Date.now(),nextSearchSlot);nextSearchSlot=slot+500;
        const wait=Math.min(timeoutMs,Math.max(0,slot-Date.now()));
        if(wait)await new Promise(resolve=>setTimeout(resolve,wait));
      }
      return (options.fetcher ?? fetch)(url, {
      headers: {
        Authorization: `Bearer ${secret}`,
        "X-Request-Timestamp": String(Math.floor(Date.now() / 1000)),
        "Content-Type": "application/json",
      },
      signal,
      redirect: "manual",
      });
    }));
    const responses=attempts.flatMap(a=>a.status==="fulfilled"?[a.value]:[]);
    if(!responses.length) {
      const timeout=attempts.some(a=>a.status==="rejected"&&["TimeoutError","AbortError"].includes(a.reason?.name));
      return finish({queries,attempted:true,status:timeout?"timeout":"upstream_error",message:"未检索到匹配来源：本次各路查询均未取得有效响应，可稍后重新检索。"});
    }
    const response=responses.find(r=>r.ok)??responses[0];
    const http = { attempted: true, httpStatus: response.status };
    if (!response.ok) return finish({ ...http,
      status: [401, 403].includes(response.status) ? "auth_error" : response.status === 429 ? "rate_limited" : "upstream_error",
      message: "知乎检索失败，未获得可用匹配来源。",
    });
    const parsedAttempts=await Promise.allSettled(responses.filter(r=>r.ok).map(async r=>responseSchema.safeParse(await r.clone().json())));
    const payloads=parsedAttempts.flatMap(a=>a.status==="fulfilled"?[a.value]:[]);
    const parsed = payloads.find(p=>p.success&&String(p.data.Code)==="0"&&p.data.Data)??payloads[0];
    if (!parsed?.success) return finish({ ...http, queries, status: "invalid_response", message: "知乎响应不是有效的来源 JSON，本次未获得可用匹配来源。" });
    const upstreamCode = parsed.data.Code;
    if (String(upstreamCode) !== "0") return finish({ ...http, upstreamCode,
      status: String(upstreamCode) === "20001" ? "auth_error" : String(upstreamCode) === "30001" ? "rate_limited" : "upstream_error",
      message: "知乎服务返回错误，未获得可用匹配来源。",
    });
    if (!parsed.data.Data) return finish({ ...http, upstreamCode, status: "invalid_response", message: "知乎缺少结果数据，未获得可用匹配来源。" });
    const evidence: SearchResult["zhihuEvidence"] = [];
    const preFilterNotes: { title: string; author: string; reason: string }[] = [];
    let rejectedItems = 0;
    const seenCandidateIds = new Set<string>();
    const rawItems=payloads.flatMap(p=>p.success&&String(p.data.Code)==="0"&&p.data.Data?p.data.Data.Items:[]);
    for (const raw of rawItems) {
      const item = itemSchema.safeParse(raw);
      if (!item.success) { rejectedItems++; continue; }
      const value = item.data;
      if(seenCandidateIds.has(String(value.ContentID)))continue;
      seenCandidateIds.add(String(value.ContentID));
      const cleanTitle = plainText(value.Title);
      const cleanAuthor = plainText(value.AuthorName);
      const excerpt = plainText(value.ContentText).slice(0, 600);
      const promoReason = isPromoOrInstitutionNoise(cleanTitle, cleanAuthor, excerpt);
      const isSelf = selfReportCandidate(cleanTitle, excerpt, cleanAuthor);
      if (promoReason) {
        preFilterNotes.push({ title: cleanTitle.replace(/\s*-\s*知乎$/, "").slice(0, 80), author: cleanAuthor.slice(0, 40), reason: promoReason });
      } else if (!isSelf) {
        preFilterNotes.push({ title: cleanTitle.replace(/\s*-\s*知乎$/, "").slice(0, 80), author: cleanAuthor.slice(0, 40), reason: "偏向泛攻略/客观介绍，非第一人称亲身复盘" });
      }
      const candidate = zhihuEvidenceSchema.safeParse({
        id: `zhihu:${value.ContentID}`, title: cleanTitle, author: cleanAuthor,
        url: value.Url, excerpt, excerptKind: "provider_search_excerpt",
        selfReportCandidate: isSelf,
        disclaimer: "公开个人经历参考，不代表必然发生；接口摘要不等于原帖全文，自述真实性未经独立核实。",
      });
      if (!candidate.success) { rejectedItems++; continue; }
      if (evidence.some((prior) => prior.id === candidate.data.id || prior.url === candidate.data.url)) continue;
      evidence.push(candidate.data);
    }
    const selfReports = evidence.filter((item) => item.selfReportCandidate);
    let reports: SearchResult["zhihuEvidence"];
    let filteredOutNotes = preFilterNotes;
    if (options.constraints) {
      const audited = filterAndAuditEvidence(selfReports, options.constraints);
      reports = rankAndTag(audited.kept, query);
      filteredOutNotes = [...preFilterNotes, ...audited.filteredOutNotes].slice(0, 10);
    } else {
      reports = rankAndTag(selfReports, query);
    }
    const coverage={optionA:reports.some(e=>e.conditionMatch?.coveredSides?.includes("optionA")),optionB:reports.some(e=>e.conditionMatch?.coveredSides?.includes("optionB"))};
    const partial=payloads.filter(p=>p.success&&String(p.data.Code)==="0"&&p.data.Data).length<queries.length;
    const gap=(options.constraints? !coverage.optionA&&!coverage.optionB?"知乎上与这两条具体路径直接对应的公开个人复盘较少（检索正常，未强行凑数），以下仅保留相关主题参考；推演会主要基于你的条件。":!coverage.optionA?"知乎上与方案 A 直接对应的公开个人复盘较少（检索正常，未强行凑数）；推演中方案 A 将主要基于你的条件，右侧来源仅作独立参考。":!coverage.optionB?"知乎上与方案 B 直接对应的公开个人复盘较少（检索正常，未强行凑数）；推演中方案 B 将主要基于你的条件，右侧来源仅作独立参考。":"两侧均有局部主题参考，不表示原帖与你条件相同。":"")+(partial?"部分查询失败，以下仅展示已取得的来源。":"");
    const result = finish({
      ...http,
      upstreamCode,
      queries,
      ...(options.constraints?{coverage}:{}),
      rejectedItems,
      ...(filteredOutNotes.length > 0 ? { filteredOutNotes } : {}),
      status: reports.length ? "ok" : rejectedItems && !evidence.length ? "invalid_response" : "no_match",
      message: reports.length
        ? `已找到 ${reports.length} 条公开经历摘要。${gap}已过滤 ${filteredOutNotes.length} 条无关或宣传候选。`
        : evidence.length
          ? `检索到 ${evidence.length} 条候选，但均与你的具体处境不符或属于宣传内容，已诚实过滤，未强行凑数。`
          : "知乎上暂未找到与这两条具体路径直接对应的公开个人复盘（检索正常，未强行凑数）；你可以直接基于自己的条件继续推演。",
      zhihuEvidence: reports,
    });
    if (!options.fetcher && !options.secret && result.status === "ok") {
      if (searchCache.size >= 100) searchCache.delete(searchCache.keys().next().value!);
      searchCache.set(cacheKey, { expiresAt: Date.now() + 5 * 60 * 1000, value: structuredClone(result) });
    }
    return result;
  } catch (error) {
    return finish({ attempted: true,
      status: error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name) ? "timeout" : "upstream_error",
      message: "未获得匹配来源：知乎检索超时或连接失败。",
    });
  }
}
