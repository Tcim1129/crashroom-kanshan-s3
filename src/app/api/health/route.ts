import { activeZhihuCredential } from "../../../lib/zhihu-config";
import { getBuildInfo } from "../../../lib/build-info";
export const runtime = "nodejs";
export async function GET() {
  const build=getBuildInfo();
  const signingConfigured = Boolean(process.env.SIM_SIGNING_SECRET && process.env.SIM_SIGNING_SECRET.length >= 32);
  return Response.json({ status: signingConfigured ? "ok" : "configuration_required", service: "crashroom", version: build.version, build, serverTime: new Date().toISOString(),
    capabilities: { zhihuConfigured: Boolean(activeZhihuCredential()), zhihuProfile: activeZhihuCredential()?.profile ?? "not_configured", model: process.env.LLM_BASE_URL && process.env.LLM_API_KEY && process.env.LLM_MODEL ? "configured_application_api" : "zhihu_zhida", signedSessions: signingConfigured },
  }, { status: signingConfigured ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
