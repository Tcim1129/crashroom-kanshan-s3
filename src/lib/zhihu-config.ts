import { createHash } from "node:crypto";

export function zhihuCredentialIdentity(secret: string) {
  return createHash("sha256").update(secret).digest("hex");
}

/** Server-only selection. A missing secondary never silently uses the primary. */
export function activeZhihuCredential() {
  const profile = process.env.ZHIHU_API_PROFILE?.trim() || "primary";
  if (profile !== "primary" && profile !== "secondary") return null;
  const secret = (profile === "secondary" ? process.env.ZHIHU_ACCESS_SECRET_SECONDARY : process.env.ZHIHU_ACCESS_SECRET)?.trim();
  return secret ? { profile, secret, identity: zhihuCredentialIdentity(secret) } : null;
}
