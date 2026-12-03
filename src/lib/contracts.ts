import { z } from "zod";
import { resourceDeltaSchema, resourceStateSchema, searchResultSchema, userConstraintsSchema, zhihuEvidenceSchema } from "./schemas";

export const narrativeSchema = z.strictObject({
  kind: z.enum(["model", "rule_based"]),
  scene: z.string().min(8).max(600),
  tension: z.string().min(8).max(300),
  evidenceIds: z.array(z.string().max(150)).max(4),
  notice: z.string().max(300).optional(),
});
export type Narrative = z.infer<typeof narrativeSchema>;

export const choiceSchema = z.strictObject({
  id: z.enum(["focus", "verify", "pause"]),
  label: z.string().min(1).max(120),
  detail: z.string().max(200),
  resourceDelta: resourceDeltaSchema,
});
export type Choice = z.infer<typeof choiceSchema>;

export const frameSchema = z.strictObject({
  act: z.number().int().min(1).max(3),
  eventId: z.string().max(150),
  title: z.string().max(100),
  premise: z.string().max(500),
  openQuestion: z.string().max(200),
  aiAdaptation: narrativeSchema,
  choices: z.array(choiceSchema).min(2).max(3),
});
export type Frame = z.infer<typeof frameSchema>;

export const resolvedChoiceSchema = z.strictObject({
  id: z.enum(["focus", "verify", "pause", "custom"]),
  intent: z.enum(["focus", "verify", "pause"]),
  text: z.string().min(1).max(600),
  resourceDelta: resourceDeltaSchema,
});
export type ResolvedChoice = z.infer<typeof resolvedChoiceSchema>;

export const historySchema = z.strictObject({
  frame: frameSchema,
  before: resourceStateSchema,
  choice: resolvedChoiceSchema,
  resourceDelta: resourceDeltaSchema,
  after: resourceStateSchema,
});
export const endingSchema = z.strictObject({
  title: z.string().max(100), summary: z.string().max(600),
  tradeoff: z.string().min(8).max(400), aiAdaptation: narrativeSchema,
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
  version: z.literal(1), id: z.string().min(1).max(64),
  revision: z.number().int().nonnegative().max(100),
  userConstraints: userConstraintsSchema,
  zhihuEvidence: z.array(zhihuEvidenceSchema).max(4),
  activeRunId: z.enum(["A", "B"]),
  runs: z.strictObject({ A: runSchema, B: runSchema.nullable() }),
}).superRefine((state, ctx) => {
  for (const run of [state.runs.A, state.runs.B]) {
    if (!run) continue;
    let time = state.userConstraints.timeHours, budget = state.userConstraints.budgetCny;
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
  z.strictObject({ choiceId: z.enum(["focus", "verify", "pause"]) }),
  z.strictObject({ text: z.string().trim().min(1).max(600) }),
]);
export type ActionInput = z.infer<typeof actionSchema>;
export const startRequestSchema = z.strictObject({ requestId: requestIdSchema, userConstraints: userConstraintsSchema });
export const stepRequestSchema = z.strictObject({ requestId: requestIdSchema, envelope: envelopeSchema, runId: z.enum(["A", "B"]), action: actionSchema });
export const reloadRequestSchema = z.strictObject({ requestId: requestIdSchema, envelope: envelopeSchema, fromRun: z.enum(["A", "B"]), fromAct: z.union([z.literal(1), z.literal(2)]) });
export const planRequestSchema = z.strictObject({ requestId: requestIdSchema, envelope: envelopeSchema, confirmedStopLoss: z.string().trim().min(1).max(300) });

export const planSchema = z.strictObject({
  id: z.string().max(120), createdAt: z.iso.datetime(),
  decision: z.string().max(600), category: userConstraintsSchema.shape.category,
  prerequisites: z.array(z.string().max(300)).min(2).max(3),
  confirmedStopLoss: z.string().max(300),
  minimumAction: z.strictObject({ text: z.string().max(400), withinHours: z.literal(48), timeMinutes: z.number().positive().max(60), budgetCny: z.literal(0) }),
  comparison: z.array(z.strictObject({ runId: z.enum(["A", "B"]), tradeoff: z.string().max(400), resources: resourceStateSchema })).min(1).max(2),
  closing: z.string().max(300), disclaimer: z.literal("模拟情景，非真实因果预测"),
});
export type ActionPlan = z.infer<typeof planSchema>;
export const startResultSchema = z.strictObject({ requestId: requestIdSchema, envelope: envelopeSchema, sourceSearch: searchResultSchema, generation: z.enum(["model", "rule_based"]) });

export class DomainError extends Error {
  constructor(public kind: "invalid" | "constraint" | "clarification" | "safety" | "scope" | "signature" | "limit", message: string, public status = 400) { super(message); }
}
