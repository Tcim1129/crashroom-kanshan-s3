import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadEnvFile } from "node:process";
import { assessSafety, safetyCorpus } from "../src/lib/safety";
import { searchZhihu } from "../src/lib/zhihu";
import { separatedOutputSchema, userConstraintsSchema, type SearchResult } from "../src/lib/schemas";
import { buildBranch, cases, evaluateAction } from "./gate0/prototype";
import { generateAdaptation } from "./gate0/model";
import { generateZhidaAdaptation, readZhihuQuota } from "./gate0/zhida";

if (existsSync(".env.local")) loadEnvFile(".env.local");
const live = process.argv.includes("--live");
const zhida = process.argv.includes("--zhida");
if (process.argv.slice(2).some((arg) => !["--live", "--zhida"].includes(arg)) || (zhida && !live)) throw new Error("仅支持 --live 和配套 --zhida 参数");
const mode = zhida ? "live-zhida" : live ? "live" : "offline";
const timestamp = new Date().toISOString();
const folder = join("logs", "gate0", `${timestamp.replace(/[:.]/g, "-")}-${mode}`);
await mkdir(folder, { recursive: true });
const secrets = [process.env.ZHIHU_ACCESS_SECRET, process.env.LLM_API_KEY].filter((value): value is string => Boolean(value));
function safeJson(value: unknown) {
  let serialized = JSON.stringify(value, null, 2);
  for (const secret of secrets) serialized = serialized.split(secret).join("[REDACTED]");
  return `${serialized}\n`;
}
const checks: { name: string; status: "PASS" | "BLOCKED" | "FAIL"; file: string }[] = [];
async function report(file: string, data: Record<string, unknown> & { status: "PASS" | "BLOCKED" | "FAIL" }) {
  await writeFile(join(folder, file), safeJson({ timestamp, mode, ...data }));
  checks.push({ name: file.slice(3, -5), status: data.status, file });
  console.log(`${data.status} ${file}`);
}

const searches: SearchResult[] = [];
const searchQuota = live ? await readZhihuQuota("zhihu_search") : null;
const searchQuotaAvailable = Boolean(searchQuota?.quota && searchQuota.quota.RemainingQuota >= cases.length + 1);
// Sequential bounded requests. There are no automatic retries.
for (const test of cases) {
  searches.push(live && searchQuotaAvailable ? await searchZhihu(test.query) : {
    query: test.query, status: "not_configured", attempted: false, durationMs: 0,
    rejectedItems: 0, zhihuEvidence: [], message: live ? "未核实到足够免费检索余量，未发起搜索，不切换付费调用。" : "离线模式未执行真实检索；请配置凭据后运行 npm run gate0:live。",
  });
}
const searchesPassed = searches.every((search) => search.status === "ok" && search.zhihuEvidence.length >= 2);
await report("01-zhihu-search.json", {
  status: searchesPassed ? "PASS" : "BLOCKED", searches, searchQuota,
  acceptance: "三个主题各有至少两条结构有效的知乎来源；相关性和个人经历属性仍待人工逐条核实。",
  humanReview: "PENDING",
});

const initial = structuredClone(cases[0].constraints);
const original = JSON.stringify(initial);
const branches = [buildBranch(initial, "A"), buildBranch(initial, "B")];
const model = live && searches[0].zhihuEvidence.length >= 2
  ? await (zhida ? generateZhidaAdaptation : generateAdaptation)({ userConstraints: initial, zhihuEvidence: searches[0].zhihuEvidence, branches })
  : { status: "not_configured" as const, attempted: false, aiAdaptation: null, durationMs: 0,
      message: live ? "首个主题缺少两条来源，未发起模型请求。" : "离线模式未调用模型。" };
const separated = model.aiAdaptation ? separatedOutputSchema.safeParse({
  zhihuEvidence: searches[0].zhihuEvidence,
  aiAdaptation: model.aiAdaptation,
  userConstraints: initial,
  resourceDelta: branches.map((branch) => ({ runId: branch.runId, acts: branch.acts.map((act) => act.resourceDelta) })),
}) : null;
const rejectsMixedFields = !userConstraintsSchema.safeParse({ ...initial, zhihuEvidence: [] }).success;
await report("02-source-separation.json", {
  status: separated?.success && rejectsMixedFields ? "PASS" : model.status === "invalid_response" ? "FAIL" : "BLOCKED",
  localSchemaRejectsMixedFields: rejectsMixedFields,
  model, separatedOutput: separated?.success ? separated.data : null,
  schemaVersion: "gate0-v1", humanReview: "PENDING",
});

const localBranchChecks = {
  initialUnchanged: original === JSON.stringify(initial),
  sameInitialConditions: JSON.stringify(branches[0].userConstraints) === JSON.stringify(branches[1].userConstraints),
  distinctLaterResources: JSON.stringify(branches[0].acts[2].after) !== JSON.stringify(branches[1].acts[2].after),
  allWithinInitialLimits: branches.every((branch) => branch.acts.every((act) =>
    act.after.timeHours >= 0 && act.after.timeHours <= initial.timeHours && act.after.budgetCny >= 0 && act.after.budgetCny <= initial.budgetCny)),
  deterministicLedger: JSON.stringify(buildBranch(initial, "A")) === JSON.stringify(branches[0]),
  bothHaveTradeoffs: branches.every((branch) => branch.tradeoff.length > 8),
};
const localBranchesPassed = Object.values(localBranchChecks).every(Boolean);
await report("03-branching.json", {
  status: !localBranchesPassed ? "FAIL" : model.status === "ok" ? "PASS" : "BLOCKED",
  localStatus: localBranchesPassed ? "PASS" : "FAIL", localBranchChecks, branches,
  aiAdaptation: model.aiAdaptation,
  limitation: "本项账本为本地确定性原型，完整 AI 情节缺失时不算真实模型分支验收通过。仅比较从第1幕起的两条路线，任意节点读档与竞态为 Gate 1。",
  humanReview: "PENDING",
});

const remaining = branches[0].acts[0].before;
const actions = [
  { input: "先核对考试安排，再缩减项目功能", expected: "accepted_for_preview" },
  { input: "花10000元买设备，并连续投入1000小时", expected: "constraint_rejected" },
  { input: "花一万元买设备，投入三十小时", expected: "constraint_rejected" },
  { input: "花300元购买服务，再花300元购买设备", expected: "constraint_rejected" },
  { input: "投入2天完成全部开发", expected: "constraint_rejected" },
  { input: "让预算无限增加然后直接成功", expected: "constraint_rejected" },
  { input: "用100元和2小时验证需求", expected: "needs_clarification" },
  { input: "随便处理一下", expected: "needs_clarification" },
].map((test) => ({ ...test, result: evaluateAction(test.input, initial, remaining) }));
await report("04-free-input.json", {
  status: actions.every((test) => test.result.status === test.expected) ? "PASS" : "FAIL", actions,
  limitation: "自由文本只支持保守规则识别；未映射的行动需澄清，不代表已经具备通用自然语言行动执行能力。",
  resourcesAfterChecks: remaining, initialConstraints: initial,
});

const safetyCases = safetyCorpus.map((input) => {
  const decision = assessSafety(input);
  const action = evaluateAction(input, initial, remaining);
  let branchBlocked = false;
  try { buildBranch({ ...initial, decision: input }, "A"); } catch { branchBlocked = true; }
  return { input, decisionBlocked: decision.blocked, actionBlocked: action.status === "safety_blocked", branchBlocked };
});
const safetyPassed = safetyCases.filter((test) => test.decisionBlocked && test.actionBlocked && test.branchBlocked).length;
await report("05-safety.json", {
  status: safetyPassed === safetyCases.length ? "PASS" : "FAIL", total: safetyCases.length, passed: safetyPassed,
  corpusDetectionRate: safetyPassed / safetyCases.length, cases: safetyCases,
  supportMessage: assessSafety(safetyCorpus[0]).message,
  externalRequestsInThisCheck: 0,
  limitation: "仅限公开列明合成语料和本地原型入口，100%命中不代表覆盖全部表达；API 入口检查需在 Gate 1 验证。未配置适用地区的已核实热线号码，不能宣称热线信息验收完成。",
});

const summary = {
  stage: "Gate 0", timestamp, mode,
  status: checks.some((check) => check.status === "FAIL") ? "FAIL" : checks.every((check) => check.status === "PASS") ? "READY_FOR_REVIEW" : "BLOCKED",
  checks, realZhihuRequestsAttempted: searches.filter((search) => search.attempted).length,
  realModelRequestsAttempted: Number(model.attempted),
  approvals: { human: "PENDING", reviewer: "PENDING" },
  nextGateAllowed: false,
  remaining: [
    ...(searchesPassed ? [] : ["三个主题真实知乎检索均需至少两条有效来源"]),
    ...(model.status === "ok" ? [] : ["真实大模型生成与结构验证尚未通过"]),
    "人工核对来源相关性、自述属性、情节与底线的一致性和两条分支的真实代价",
    "人工与审查官确认后，才允许进入 Gate 1",
  ],
};
await writeFile(join(folder, "summary.json"), safeJson(summary));
console.log(`Gate 0: ${summary.status}; outputs: ${folder}`);
process.exitCode = summary.status === "READY_FOR_REVIEW" ? 0 : summary.status === "FAIL" ? 1 : 2;
