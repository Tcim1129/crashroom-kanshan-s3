import { z } from "zod";

export const userConstraintsSchema = z.strictObject({
  decision: z.string().trim().min(1).max(600),
  category: z.enum(["学习", "求职", "竞赛", "项目选择"]),
  timeHours: z.number().positive().max(20000).multipleOf(0.25),
  budgetCny: z.number().int().nonnegative().max(1000000),
  fallback: z.string().trim().min(1).max(300),
  stopLoss: z.string().trim().min(1).max(300),
  deadlineDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  horizonDays: z.number().int().min(1).max(1825).optional(),
  dailyHours: z.number().positive().max(16).multipleOf(0.25).optional(),
  supportTags: z.array(z.string().trim().min(1).max(32)).max(8).optional(),
  topConcern: z.string().trim().min(1).max(60).optional(),
  optionA: z.string().trim().min(1).max(120).optional(),
  optionB: z.string().trim().min(1).max(120).optional(),
});
export type UserConstraints = z.infer<typeof userConstraintsSchema>;

const sourceUrl = z.url().refine((value) => {
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password &&
    ["www.zhihu.com", "zhihu.com", "zhuanlan.zhihu.com"].includes(url.hostname) &&
    /^\/(question\/\d+(\/answer\/\d+)?|answer\/\d+|p\/\d+)\/?$/.test(url.pathname);
}, "来源必须是知乎内容 HTTPS 链接");

export const sourceConditionMatchSchema = z.strictObject({
  relevanceLevel: z.enum(["high", "partial"]),
  sameConditions: z.array(z.string().min(2).max(120)).max(4),
  diffConditions: z.array(z.string().min(2).max(120)).max(4),
  missingInfo: z.array(z.string().min(2).max(120)).max(4),
  referenceQuote: z.string().min(4).max(240),
  referenceTakeaway: z.string().min(4).max(180),
  analysisKind: z.enum(["model", "rule_based"]),
  coveredSides: z.array(z.enum(["optionA", "optionB"])).max(2).optional(),
  conditionQuotes: z.array(z.string().max(200)).max(4).optional(),
});
export type SourceConditionMatch = z.infer<typeof sourceConditionMatchSchema>;

export const filteredCandidateNoteSchema = z.strictObject({
  title: z.string().max(200),
  author: z.string().max(120),
  reason: z.string().max(160),
});
export type FilteredCandidateNote = z.infer<typeof filteredCandidateNoteSchema>;

export const zhihuEvidenceSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1).max(500),
  author: z.string().min(1).max(200),
  url: sourceUrl,
  excerpt: z.string().min(1).max(600),
  excerptKind: z.literal("provider_search_excerpt"),
  selfReportCandidate: z.boolean(),
  disclaimer: z.literal("公开个人经历参考，不代表必然发生；接口摘要不等于原帖全文，自述真实性未经独立核实。"),
  matchTags: z.array(z.string().min(1).max(24)).max(3).optional(),
  conditionMatch: sourceConditionMatchSchema.optional(),
});
export type ZhihuEvidence = z.infer<typeof zhihuEvidenceSchema>;

export const searchResultSchema = z.strictObject({
  status: z.enum(["ok", "no_match", "not_configured", "timeout", "auth_error", "rate_limited", "upstream_error", "invalid_response", "safety_blocked"]),
  query: z.string(),
  queries: z.array(z.string().max(600)).max(3).optional(),
  coverage: z.object({optionA:z.boolean(),optionB:z.boolean()}).optional(),
  message: z.string(),
  attempted: z.boolean(),
  durationMs: z.number().nonnegative(),
  httpStatus: z.number().int().optional(),
  upstreamCode: z.union([z.number(), z.string()]).optional(),
  rejectedItems: z.number().int().nonnegative(),
  filteredOutNotes: z.array(filteredCandidateNoteSchema).max(10).optional(),
  queryRefinementNotice: z.string().max(300).optional(),
  zhihuEvidence: z.array(zhihuEvidenceSchema).max(4),
});
export type SearchResult = z.infer<typeof searchResultSchema>;

export const resourceStateSchema = z.strictObject({
  timeHours: z.number().nonnegative().multipleOf(0.25),
  budgetCny: z.number().int().nonnegative(),
  preparations: z.array(z.string()),
  fallback: z.enum(["保留", "受挤压"]),
  bufferLevel: z.enum(["充裕", "收紧", "警戒"]).optional(),
});
export type ResourceState = z.infer<typeof resourceStateSchema>;

export const resourceDeltaSchema = z.strictObject({
  timeHours: z.number().nonpositive().multipleOf(0.25),
  budgetCny: z.number().int().nonpositive(),
  preparation: z.string(),
  fallback: z.enum(["保留", "受挤压"]),
  reason: z.string().min(1),
});
export type ResourceDelta = z.infer<typeof resourceDeltaSchema>;

const narrative = z.string().min(8).max(360).refine((value) =>
  !/https?:\/\/|www\.|知乎答主|作者[：:]|必然成功|保证成功|治疗焦虑|暴露脱敏|心理防线|[\d０-９零一二三四五六七八九十百千万]+\s*(?:元|块|小时|天|周|月)/u.test(value),
"情节不得新增来源、数值资源、必胜或医疗表述");

export const aiAdaptationSchema = z.strictObject({
  label: z.literal("AI 模拟改编情节"),
  disclaimer: z.literal("模拟情景，非真实因果预测"),
  branches: z.array(z.strictObject({
    runId: z.enum(["A", "B"]),
    acts: z.array(z.strictObject({
      act: z.number().int().min(1).max(3),
      scene: narrative,
      tradeoff: narrative,
      evidenceIds: z.array(z.string()).max(4),
    })).length(3),
  })).length(2),
}).superRefine((value, ctx) => {
  if (value.branches.map((b) => b.runId).join() !== "A,B") {
    ctx.addIssue({ code: "custom", message: "分支须按 A、B 排列" });
  }
  value.branches.forEach((branch, i) => {
    if (branch.acts.map((act) => act.act).join() !== "1,2,3") {
      ctx.addIssue({ code: "custom", path: ["branches", i], message: "每条分支必须为三幕" });
    }
  });
});
export type AiAdaptation = z.infer<typeof aiAdaptationSchema>;

export const separatedOutputSchema = z.strictObject({
  zhihuEvidence: z.array(zhihuEvidenceSchema).max(4),
  aiAdaptation: aiAdaptationSchema,
  userConstraints: userConstraintsSchema,
  resourceDelta: z.array(z.strictObject({
    runId: z.enum(["A", "B"]),
    acts: z.array(resourceDeltaSchema).length(3),
  })).length(2),
});
