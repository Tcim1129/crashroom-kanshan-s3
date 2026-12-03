import { createApi } from "./api";
import { generateActionPlan, generateNarrative, parseCustomAction, refineSearchQuery } from "./model";
import { remainingFreeQuota } from "./quota";
import { searchZhihu } from "./zhihu";

export const simulationApi = createApi({
  search: async (query) => {
    if ((await remainingFreeQuota("zhihu_search") ?? 0) < 2) return { status: "rate_limited", query, attempted: false, durationMs: 0, rejectedItems: 0, zhihuEvidence: [], message: "未检索到匹配来源：未核实到足够的知乎免费余量，未发起付费搜索。" };
    return searchZhihu(query);
  },
  generate: generateNarrative,
  refineQuery: refineSearchQuery,
  parseAction: parseCustomAction,
  generatePlan: (state, targetPremiseId) => generateActionPlan(state, fetch, targetPremiseId),
});
