export const runtime = "nodejs";
export async function GET() {
  const signingConfigured = Boolean(process.env.SIM_SIGNING_SECRET && process.env.SIM_SIGNING_SECRET.length >= 32);
  return Response.json({ status: signingConfigured ? "ok" : "configuration_required", service: "crashroom", version: "0.1.0", serverTime: new Date().toISOString(),
    capabilities: { zhihuConfigured: Boolean(process.env.ZHIHU_ACCESS_SECRET), model: process.env.LLM_BASE_URL && process.env.LLM_API_KEY && process.env.LLM_MODEL ? "configured_application_api" : "zhihu_zhida", signedSessions: signingConfigured },
  }, { status: signingConfigured ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
