import { z } from "zod";
import { assessSafety } from "./safety";
import { searchResultSchema, zhihuEvidenceSchema, type SearchResult } from "./schemas";
import { selfReportCandidate } from "./search-query";

const endpoint = "https://developer.zhihu.com/api/v1/content/zhihu_search";
const searchCache = new Map<string, { expiresAt: number; value: SearchResult }>();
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
  options: { secret?: string; timeoutMs?: number; fetcher?: typeof fetch } = {},
): Promise<SearchResult> {
  const start = performance.now();
  const base = { query, attempted: false, durationMs: 0, rejectedItems: 0, zhihuEvidence: [] };
  const finish = (result: Partial<SearchResult> & Pick<SearchResult, "status" | "message">) =>
    searchResultSchema.parse({ ...base, ...result, durationMs: Math.round(performance.now() - start) });
  if (assessSafety(query).blocked) return finish({ status: "safety_blocked", message: "已暂停推演，未调用知乎。" });
  if (!query.trim() || query.length > 600) return finish({ status: "invalid_response", message: "检索词长度无效。" });
  if (!options.fetcher && !options.secret) {
    const cached = searchCache.get(query.trim());
    if (cached && cached.expiresAt > Date.now()) return structuredClone(cached.value);
    if (cached) searchCache.delete(query.trim());
  }
  const secret = options.secret ?? process.env.ZHIHU_ACCESS_SECRET;
  if (!secret?.trim()) return finish({ status: "not_configured", message: "未配置知乎 Access Secret，未执行真实检索。" });
  const timeoutMs = options.timeoutMs ?? Number(process.env.ZHIHU_TIMEOUT_MS || 10000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) {
    return finish({ status: "not_configured", message: "知乎超时配置无效。" });
  }
  try {
    const url = new URL(endpoint);
    url.searchParams.set("Query", query);
    url.searchParams.set("Count", "10");
    const response = await (options.fetcher ?? fetch)(url, {
      headers: {
        Authorization: `Bearer ${secret}`,
        "X-Request-Timestamp": String(Math.floor(Date.now() / 1000)),
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "manual",
    });
    const http = { attempted: true, httpStatus: response.status };
    if (!response.ok) return finish({ ...http,
      status: [401, 403].includes(response.status) ? "auth_error" : response.status === 429 ? "rate_limited" : "upstream_error",
      message: "知乎检索失败，未获得可用匹配来源。",
    });
    const parsed = responseSchema.safeParse(await response.json());
    if (!parsed.success) return finish({ ...http, status: "invalid_response", message: "知乎响应结构不符，未获得可用匹配来源。" });
    const upstreamCode = parsed.data.Code;
    if (String(upstreamCode) !== "0") return finish({ ...http, upstreamCode,
      status: String(upstreamCode) === "20001" ? "auth_error" : String(upstreamCode) === "30001" ? "rate_limited" : "upstream_error",
      message: "知乎服务返回错误，未获得可用匹配来源。",
    });
    if (!parsed.data.Data) return finish({ ...http, upstreamCode, status: "invalid_response", message: "知乎缺少结果数据，未获得可用匹配来源。" });
    const evidence: SearchResult["zhihuEvidence"] = [];
    let rejectedItems = 0;
    for (const raw of parsed.data.Data.Items) {
      const item = itemSchema.safeParse(raw);
      if (!item.success) { rejectedItems++; continue; }
      const value = item.data;
      const excerpt = plainText(value.ContentText).slice(0, 600);
      const candidate = zhihuEvidenceSchema.safeParse({
        id: `zhihu:${value.ContentID}`, title: plainText(value.Title), author: plainText(value.AuthorName),
        url: value.Url, excerpt, excerptKind: "provider_search_excerpt",
        selfReportCandidate: selfReportCandidate(plainText(value.Title), excerpt),
        disclaimer: "公开个人经历参考，不代表必然发生；接口摘要不等于原帖全文，自述真实性未经独立核实。",
      });
      if (!candidate.success) { rejectedItems++; continue; }
      if (evidence.some((prior) => prior.id === candidate.data.id || prior.url === candidate.data.url)) continue;
      evidence.push(candidate.data);
    }
    const reports = rankAndTag(evidence.filter((item) => item.selfReportCandidate), query);
    const result = finish({ ...http, upstreamCode, rejectedItems,
      status: reports.length ? "ok" : rejectedItems && !evidence.length ? "invalid_response" : "no_match",
      message: reports.length ? "已检索到个人经历摘要线索，真实性与具体相关性仍需核对。" : evidence.length ? "未检索到匹配来源：有相关内容，但缺少可用的个人自述线索。" : "未检索到匹配来源。",
      zhihuEvidence: reports,
    });
    if (!options.fetcher && !options.secret && result.status === "ok") {
      if (searchCache.size >= 100) searchCache.delete(searchCache.keys().next().value!);
      searchCache.set(query.trim(), { expiresAt: Date.now() + 5 * 60 * 1000, value: structuredClone(result) });
    }
    return result;
  } catch (error) {
    return finish({ attempted: true,
      status: error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name) ? "timeout" : "upstream_error",
      message: "未获得匹配来源：知乎检索超时或连接失败。",
    });
  }
}
