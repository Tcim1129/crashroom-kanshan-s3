import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { DomainError, envelopeSchema, timelineSchema, type Envelope, type Timeline } from "./contracts";

let developmentSecret: string | undefined;
function secret() {
  const configured = process.env.SIM_SIGNING_SECRET;
  if (configured && configured.length >= 32) return configured;
  if (process.env.NODE_ENV === "production") throw new DomainError("invalid", "服务配置尚未完成，请稍后重试。", 503);
  return developmentSecret ??= randomBytes(32).toString("hex");
}
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => (item === undefined ? "null" : canonical(item))).join(",")}]`;
  return `{${Object.entries(value)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
    .join(",")}}`;
}
function signature(state: Timeline, expiresAt: number) {
  return createHmac("sha256", secret()).update(canonical({ state, expiresAt })).digest("hex");
}
export function sealSession(state: Timeline, expiresAt = Date.now() + 24 * 60 * 60 * 1000): Envelope {
  const checked = timelineSchema.parse(state);
  return { state: checked, expiresAt, signature: signature(checked, expiresAt) };
}
export function verifySession(input: unknown): Timeline {
  const parsed = envelopeSchema.safeParse(input);
  if (!parsed.success) throw new DomainError("signature", "会话快照无效，请重新开场。", 401);
  const { state, expiresAt } = parsed.data;
  if (expiresAt < Date.now()) throw new DomainError("signature", "会话已过期，请重新开场。已保存的预案仍可在本地查看。", 401);
  if (!timingSafeEqual(Buffer.from(parsed.data.signature, "hex"), Buffer.from(signature(state, expiresAt), "hex"))) {
    throw new DomainError("signature", "会话快照已变化，无法据此推演。请重新开场。", 401);
  }
  return state;
}
