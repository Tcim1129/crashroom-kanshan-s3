import { z } from "zod";
import { resourceDeltaSchema, resourceStateSchema, searchResultSchema, userConstraintsSchema, zhihuEvidenceSchema } from "./schemas";
import { actionSpecSchema, decisionContextSchema } from "./decision-context";

export const choiceLabelsSchema = z.strictObject({
  focus: z.string().min(2).max(48).optional(),
  verify: z.string().min(2).max(48).optional(),
  pause: z.string().min(2).max(48).optional(),
});

export const sourceHighlightSchema = z.strictObject({
  id: z.string().max(150),
  takeaway: z.string().min(4).max(80),
});

export const premiseStatusSchema = z.enum(["unknown", "applies", "not_applicable"]);
export type PremiseStatus = z.infer<typeof premiseStatusSchema>;

export const premiseOriginSchema = z.enum(["zhihu_excerpt", "ai_hypothesis", "rule_baseline"]);
export type PremiseOrigin = z.infer<typeof premiseOriginSchema>;

export const riskPremiseSchema = z.strictObject({
  id: z.string().min(1).max(64),
  statement: z.string().min(4).max(200),
  origin: premiseOriginSchema,
  evidenceId: z.string().max(150).optional(),
  excerptQuote: z.string().max(260).optional(),
  relevance: z.string().min(4).max(180),
  userStatus: premiseStatusSchema,
  userNote: z.string().trim().max(160).optional(),
});
export type RiskPremise = z.infer<typeof riskPremiseSchema>;

export const premiseDeclarationSchema = z.strictObject({
  id: z.string().min(1).max(64),
  userStatus: premiseStatusSchema,
  userNote: z.string().trim().max(160).optional(),
});
export type PremiseDeclaration = z.infer<typeof premiseDeclarationSchema>;

export const decisionOptionsSchema = z.strictObject({
  optionA: z.string().trim().min(1).max(120),
  optionB: z.string().trim().min(1).max(120),
});
export type DecisionOptions = z.infer<typeof decisionOptionsSchema>;

export const targetSideSchema = z.enum(["optionA", "optionB", "hold"]);
export type TargetSide = z.infer<typeof targetSideSchema>;

export const dynamicChoiceSchema = z.strictObject({
  id: z.enum(["focus", "focus_b", "verify", "pause"]),
  targetSide: targetSideSchema,
  label: z.string().min(4).max(120),
  timeHours: z.number().nonnegative().multipleOf(0.25),
  budgetCny: z.number().int().nonnegative(),
  costReason: z.string().min(4).max(160),
  opportunityCost: z.string().min(4).max(160),
  preparation: z.string().min(4).max(120),
  actionSpec: actionSpecSchema.optional(),
});
export type DynamicChoice = z.infer<typeof dynamicChoiceSchema>;

export const narrativeSchema = z.strictObject({
  kind: z.enum(["model", "rule_based"]),
  scene: z.string().min(8).max(600),
  tension: z.string().min(8).max(300),
  evidenceIds: z.array(z.string().max(150)).max(4),
  notice: z.string().max(300).optional(),
  choiceLabels: choiceLabelsSchema.optional(),
  kanshanLine: z.string().min(4).max(90).optional(),
  kanshanReplyLine: z.string().min(12).max(48).optional(),
  sourceHighlights: z.array(sourceHighlightSchema).max(4).optional(),
  usedInfluenceIds:z.array(z.string().max(180)).max(4).optional(),
  eventTitle: z.string().min(2).max(80).optional(),
  eventTime: z.string().min(2).max(90).optional(),
  discoveredSignal: z.string().min(4).max(220).optional(),
  dynamicChoices: z.array(dynamicChoiceSchema).min(2).max(4).optional(),
});
export type Narrative = z.infer<typeof narrativeSchema>;

export const choiceSchema = z.strictObject({
  id: z.enum(["focus", "focus_b", "verify", "pause"]),
  label: z.string().min(1).max(140),
  detail: z.string().max(220),
  targetSide: targetSideSchema.optional(),
  actionSpec: actionSpecSchema.optional(),
  premiseId: z.string().max(64).optional(),
  opportunityCost: z.string().max(180).optional(),
  resourceDelta: resourceDeltaSchema,
});
export type Choice = z.infer<typeof choiceSchema>;

export const frameSchema = z.strictObject({
  act: z.number().int().min(1).max(3),
  eventId: z.string().max(150),
  title: z.string().max(100),
  eventTime: z.string().max(90).optional(),
  elapsedDays: z.number().int().nonnegative().max(1825).optional(),
  discoveredSignal: z.string().max(220).optional(),
  premise: z.string().max(600),
  openQuestion: z.string().max(200),
  activePremiseId: z.string().max(64).optional(),
  evidenceInfluenceIds:z.array(z.string().max(180)).max(4).optional(),
  sharedEventIds:z.array(z.string().max(80)).max(2).optional(),
  aiAdaptation: narrativeSchema,
  choices: z.array(choiceSchema).min(2).max(4),
});
export type Frame = z.infer<typeof frameSchema>;

export const resolvedChoiceSchema = z.strictObject({
  id: z.enum(["focus", "focus_b", "verify", "pause", "custom"]),
  intent: z.enum(["focus", "verify", "pause"]),
  text: z.string().min(1).max(600),
  targetSide: targetSideSchema.optional(),
  actionSpec: actionSpecSchema.optional(),
  premiseId: z.string().max(64).optional(),
  simPlannedCheck: z.boolean().optional(),
  resourceDelta: resourceDeltaSchema,
});
export type ResolvedChoice = z.infer<typeof resolvedChoiceSchema>;

export const historySchema = z.strictObject({
  frame: frameSchema,
  before: resourceStateSchema,
  choice: resolvedChoiceSchema,
  resourceDelta: resourceDeltaSchema,
  after: resourceStateSchema,
  kanshanReply: z.string().trim().min(1).max(200).optional(),
});
export const endingSchema = z.strictObject({
  title: z.string().max(100),
  summary: z.string().max(600),
  tradeoff: z.string().min(8).max(400),
  gainsSummary: z.string().max(300).optional(),
  lossesSummary: z.string().max(300).optional(),
  stillUnknowns: z.string().max(300).optional(),
  observationTime:z.string().max(200).optional(),
  outlook:z.string().max(400).optional(),
  aiAdaptation: narrativeSchema,
});
export const runSchema = z.strictObject({
  id: z.enum(["A", "B"]),
  forkAct: z.number().int().min(1).max(2).nullable(),
  resources: resourceStateSchema,
  history: z.array(historySchema).max(3),
  current: frameSchema.nullable(),
  ending: endingSchema.nullable(),
});
export type Run = z.infer<typeof runSchema>;

export const timelineSchema = z.strictObject({
  version: z.literal(1),
  id: z.string().min(1).max(64),
  revision: z.number().int().nonnegative().max(100),
  phase: z.enum(["review_premises", "active"]).optional(),
  sharedBaseline: z.string().max(320).optional(),
  decisionContext: decisionContextSchema.optional(),
  userConstraints: userConstraintsSchema,
  decisionOptions: decisionOptionsSchema.optional(),
  zhihuEvidence: z.array(zhihuEvidenceSchema).max(4),
  premises: z.array(riskPremiseSchema).max(4).optional(),
  activeRunId: z.enum(["A", "B"]),
  runs: z.strictObject({ A: runSchema, B: runSchema.nullable() }),
}).superRefine((state, ctx) => {
  const isReview = state.phase === "review_premises";
  const evidenceIds = new Set(state.zhihuEvidence.map((item) => item.id));
  if (state.premises) {
    const seen = new Set<string>();
    for (const p of state.premises) {
      if (seen.has(p.id)) {
        ctx.addIssue({ code: "custom", message: "风险前提 ID 不能重复" });
      }
      seen.add(p.id);
      if (p.origin === "zhihu_excerpt" && (!p.evidenceId || !evidenceIds.has(p.evidenceId))) {
        ctx.addIssue({ code: "custom", message: "来源提炼前提必须绑定到本轮真实来源 ID" });
      }
      if (p.origin !== "zhihu_excerpt" && p.evidenceId) {
        ctx.addIssue({ code: "custom", message: "非来源提炼前提不能挂载来源 ID" });
      }
    }
  }
  for (const run of [state.runs.A, state.runs.B]) {
    if (!run) continue;
    let time = state.userConstraints.timeHours;
    let budget = state.userConstraints.budgetCny;
    for (const [index, record] of run.history.entries()) {
      if (record.frame.act !== index + 1 || record.before.timeHours !== time || record.before.budgetCny !== budget ||
        JSON.stringify(record.choice.resourceDelta) !== JSON.stringify(record.resourceDelta)) {
        ctx.addIssue({ code: "custom", message: "幕次或资源事实不连续" });
      }
      time += record.resourceDelta.timeHours;
      budget += record.resourceDelta.budgetCny;
      if (time < 0 || budget < 0 || record.after.timeHours !== time || record.after.budgetCny !== budget) {
        ctx.addIssue({ code: "custom", message: "资源账本不一致或透支" });
      }
    }
    if (isReview && run.id === "A" && run.history.length === 0) {
      if (run.resources.timeHours !== time || run.resources.budgetCny !== budget || run.ending !== null) {
        ctx.addIssue({ code: "custom", message: "准备阶段状态不一致" });
      }
      continue;
    }
    if (run.resources.timeHours !== time || run.resources.budgetCny !== budget ||
      (run.history.length === 3 ? !run.ending || run.current !== null : !run.current || run.current.act !== run.history.length + 1 || run.ending !== null)) {
      ctx.addIssue({ code: "custom", message: "当前幕与历史或终局不一致" });
    }
  }
  if (state.runs.A.id !== "A" || (state.runs.B && state.runs.B.id !== "B") || (state.activeRunId === "B" && !state.runs.B)) {
    ctx.addIssue({ code: "custom", message: "分支标识不一致" });
  }
});
export type Timeline = z.infer<typeof timelineSchema>;

export const envelopeSchema = z.strictObject({
  state: timelineSchema,
  signature: z.string().regex(/^[a-f0-9]{64}$/),
  expiresAt: z.number().int().positive(),
});
export type Envelope = z.infer<typeof envelopeSchema>;
export const requestIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
export const actionSchema = z.union([
  z.strictObject({ choiceId: z.enum(["focus", "focus_b", "verify", "pause"]) }),
  z.strictObject({ text: z.string().trim().min(1).max(600) }),
  z.strictObject({ followAct: z.number().int().min(1).max(3) }),
]);
export type ActionInput = z.infer<typeof actionSchema>;
export const startRequestSchema = z.strictObject({
  requestId: requestIdSchema,
  userConstraints: userConstraintsSchema,
  prepareOnly: z.boolean().optional(),
});
export const confirmRequestSchema = z.strictObject({
  requestId: requestIdSchema,
  envelope: envelopeSchema,
  declarations: z.array(premiseDeclarationSchema).max(4),
  optionA: z.string().trim().min(1).max(120).optional(),
  optionB: z.string().trim().min(1).max(120).optional(),
});
export const stepRequestSchema = z.strictObject({
  requestId: requestIdSchema,
  envelope: envelopeSchema,
  runId: z.enum(["A", "B"]),
  action: actionSchema,
  kanshanReply: z.string().trim().max(200).optional(),
});
const checkpointRequest = z.strictObject({
  requestId: requestIdSchema,
  envelope: envelopeSchema,
  fromRun: z.enum(["A", "B"]),
  fromAct: z.union([z.literal(1), z.literal(2)]),
});
export const reloadRequestSchema = z.union([
  checkpointRequest,
  checkpointRequest.omit({ fromRun: true, fromAct: true }).extend({ resumeRun: z.enum(["A", "B"]) }),
]);
export const planRequestSchema = z.strictObject({
  requestId: requestIdSchema,
  envelope: envelopeSchema,
  confirmedStopLoss: z.string().trim().min(1).max(300),
  targetPremiseId: z.string().min(1).max(64).optional(),
});

export const planSchema = z.strictObject({
  id: z.string().max(120),
  createdAt: z.iso.datetime(),
  decision: z.string().max(600),
  category: userConstraintsSchema.shape.category,
  prerequisites: z.array(z.string().max(300)).min(1).max(3),
  confirmedStopLoss: z.string().max(300),
  minimumAction: z.strictObject({
    text: z.string().max(400),
    withinHours: z.literal(48),
    timeMinutes: z.number().positive().max(60),
    budgetCny: z.literal(0),
  }),
  targetPremiseId: z.string().max(64).optional(),
  targetPremiseText: z.string().max(220).optional(),
  targetPremiseOrigin: premiseOriginSchema.optional(),
  expectedRecord: z.string().max(240).optional(),
  fallbackPlan: z.string().max(200).optional(),
  comparison: z.array(z.strictObject({ runId: z.enum(["A", "B"]), tradeoff: z.string().max(400), resources: resourceStateSchema })).min(1).max(2),
  closing: z.string().max(300),
  disclaimer: z.literal("模拟情景，非真实因果预测"),
  generation: z.enum(["model", "rule_based"]).optional(),
  generationNotice: z.string().max(300).optional(),
  archiveCode: z.string().max(24).optional(),
  fallbackWarning: z.string().max(200).optional(),
});
export type ActionPlan = z.infer<typeof planSchema>;
export const intakeDimensionSchema = z.enum(["baseline", "timeline", "budget", "stoploss", "choices"]);

export const intakeOptionPatchSchema = z.strictObject({
  timeHours: z.number().min(0.25).max(20000).optional(),
  dailyHours: z.number().min(0.25).max(16).optional(),
  horizonDays: z.number().int().min(1).max(1825).optional(),
  budgetCny: z.number().int().min(0).max(1000000).optional(),
  stopLoss: z.string().max(160).optional(),
  supportTag: z.string().max(40).optional(),
  topConcern: z.string().max(80).optional(),
});

export const intakeQuestionSchema = z.strictObject({
  id: z.string().min(1).max(32),
  dimension: intakeDimensionSchema,
  question: z.string().min(4).max(120),
  placeholder: z.string().max(80).optional(),
  options: z.array(z.strictObject({
    label: z.string().min(1).max(48),
    factText: z.string().min(2).max(120),
    patch: intakeOptionPatchSchema.optional(),
  })).min(2).max(4),
});

export const intakeRequestSchema = z.strictObject({
  requestId: requestIdSchema,
  decision: z.string().trim().min(2).max(600),
  category: userConstraintsSchema.shape.category.optional(),
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export const intakeExtractedSchema = z.strictObject({
  category: userConstraintsSchema.shape.category.optional(),
  optionA: z.string().max(120).optional(),
  optionB: z.string().max(120).optional(),
  horizonDays: z.number().int().min(1).max(1825).optional(),
  deadlineDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dailyHours: z.number().min(0.25).max(16).optional(),
  timeHours: z.number().min(0.25).max(20000).optional(),
  budgetCny: z.number().int().min(0).max(1000000).optional(),
  budgetMentioned: z.boolean().optional(),
  stopLoss: z.string().max(300).optional(),
  supportTags: z.array(z.string().max(40)).max(8).optional(),
  topConcern: z.string().max(120).optional(),
});

export const intakeResultSchema = z.strictObject({
  requestId: requestIdSchema,
  extracted: intakeExtractedSchema,
  detectedLabels: z.array(z.string().max(60)).max(10),
  sufficiency: z.enum(["ready", "needs_context"]),
  missing: z.array(intakeDimensionSchema).max(5),
  kanshanNote: z.string().min(4).max(220),
  questions: z.array(intakeQuestionSchema).max(3),
  generation: z.enum(["model", "rule_based"]),
});

export const startResultSchema = z.strictObject({
  requestId: requestIdSchema,
  envelope: envelopeSchema,
  sourceSearch: searchResultSchema,
  generation: z.enum(["model", "rule_based"]),
});

export class DomainError extends Error {
  constructor(public kind: "invalid" | "constraint" | "clarification" | "safety" | "scope" | "signature" | "limit", message: string, public status = 400) {
    super(message);
  }
}
