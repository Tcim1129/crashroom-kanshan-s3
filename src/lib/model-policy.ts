export type ModelOperation = "narrative" | "query" | "action" | "plan" | "intake";
// All attempts, including a 429 or validation retry, share one deadline.
export const modelPolicy = {
  narrative: { attemptMs: 40000, totalMs: 65000, maxAttempts: 2, reservedStoryCalls: 0 },
  query: { attemptMs: 10000, totalMs: 10000, maxAttempts: 1, reservedStoryCalls: 2 },
  action: { attemptMs: 12000, totalMs: 12000, maxAttempts: 1, reservedStoryCalls: 1 },
  plan: { attemptMs: 25000, totalMs: 35000, maxAttempts: 2, reservedStoryCalls: 1 },
  intake: { attemptMs: 12000, totalMs: 12000, maxAttempts: 1, reservedStoryCalls: 1 },
} as const;
export const FREE_QUOTA_FLOOR = 1;
export function canSpendModelCall(operation: ModelOperation, remaining: number) {
  return remaining >= FREE_QUOTA_FLOOR + 1 + modelPolicy[operation].reservedStoryCalls;
}
export type ModelFailure = { code: "not_configured" | "quota" | "http" | "timeout" | "invalid_output" | "safety" | "unavailable"; notice: string };
export type ModelOutcome<T> = { ok: true; value: T } | { ok: false; failure: ModelFailure };
export function normalizeModelOutcome<T>(value: T | ModelOutcome<T> | null): ModelOutcome<T> {
  if (value && typeof value === "object" && "ok" in value) return value as ModelOutcome<T>;
  return value === null ? { ok: false, failure: { code: "unavailable", notice: "本次未取得可用 AI 输出。" } } : { ok: true, value };
}
