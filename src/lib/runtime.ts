import { createApi } from "./api";
import { analyzeIntakeResult, generateActionPlanResult, generateNarrative, parseCustomActionResult, refineSearchQueryResult } from "./model";
import { searchZhihu } from "./zhihu";

export const simulationApi = createApi({
  // searchZhihu performs the credential-scoped atomic quota reservation.
  search: (query, constraints) => searchZhihu(query, { constraints }),
  generate: generateNarrative,
  refineQuery: refineSearchQueryResult,
  parseAction: parseCustomActionResult,
  generatePlan: (state, targetPremiseId) => generateActionPlanResult(state, fetch, targetPremiseId),
  analyzeIntake: analyzeIntakeResult,
});
