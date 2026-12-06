import { describe, expect, it, vi, afterEach } from "vitest";
import {
  assessIntakeSufficiency,
  buildLocalIntakeAnalysis,
  mergeIntakeReplyIntoConstraints,
  parseSpokenDecision,
} from "../src/lib/intake";
import { createApi } from "../src/lib/api";
import { intakeResultSchema } from "../src/lib/contracts";
import { analyzeIntakeResult } from "../src/lib/model";
import type { UserConstraints } from "../src/lib/schemas";

afterEach(() => vi.unstubAllEnvs());

const TODAY = "2026-12-07";

describe("一句话口语背景自动识别与信息不足追问", () => {
  it("从一句完整口语中自动识别类别、截止、日均与总工时、预算、底线、处境与顾虑", () => {
    const text = "我大三，下周五交黑客松，下个月考六级，每晚最多抽3小时，手头最多花500块，最怕通宵影响期末挂科";
    const parsed = parseSpokenDecision(text, TODAY);

    expect(parsed.category).toBe("竞赛");
    expect(parsed.optionA).toContain("黑客松");
    expect(parsed.optionB).toContain("六级");
    expect(parsed.horizonDays).toBe(30);
    expect(parsed.dailyHours).toBe(3);
    expect(parsed.timeHours).toBe(42);
    expect(parsed.budgetMentioned).toBe(true);
    expect(parsed.budgetCny).toBe(500);
    expect(parsed.stopLoss).toContain("不通宵熬夜");
    expect(parsed.stopLoss).toContain("不挂科");
    expect(parsed.supportTags).toContain("课余抽空");
    expect(parsed.topConcern).toContain("通宵影响期末挂科");
    expect(parsed.hasCurrentBaseline).toBe(true);
    expect(parsed.detectedLabels.length).toBeGreaterThanOrEqual(4);

    const suf = assessIntakeSufficiency(text, parsed);
    expect(suf.ready).toBe(true);
  });

  it("不把在职年限、月薪或违约金误认成截止日期或可花预算", () => {
    const text = "我在职3年，月薪2万，违约金5000，在纠结跳槽还是留原岗，不想花钱零预算试水，底线是绝不裸辞";
    const parsed = parseSpokenDecision(text, TODAY);

    expect(parsed.category).toBe("求职");
    expect(parsed.horizonDays).toBeUndefined();
    expect(parsed.budgetMentioned).toBe(true);
    expect(parsed.budgetCny).toBe(0);
    expect(parsed.stopLoss).toContain("不裸辞");
    expect(parsed.supportTags).toContain("下班后推进");
  });

  it("支持中文数字、半小时、万/k 预算与每周时长表达", () => {
    const text1 = "手里准备了1.5w预算，半年后考研究生，每天下班抽两个半小时，绝不裸辞不借钱";
    const p1 = parseSpokenDecision(text1, TODAY);
    expect(p1.budgetCny).toBe(15000);
    expect(p1.horizonDays).toBe(180);
    expect(p1.dailyHours).toBe(2.5);
    expect(p1.timeHours).toBe(35);
    expect(p1.stopLoss).toContain("不借钱负债");
    expect(p1.stopLoss).toContain("不裸辞");

    const text2 = "每周能挤出10小时，两周内决定做不做副业，预算两千块";
    const p2 = parseSpokenDecision(text2, TODAY);
    expect(p2.category).toBe("项目选择");
    expect(p2.horizonDays).toBe(14);
    expect(p2.timeHours).toBe(20);
    expect(p2.budgetCny).toBe(2000);
  });

  it("用户输入太少时判定 needs_context 并生成 2-3 个贴合方向的快捷追问", () => {
    const thin1 = buildLocalIntakeAnalysis("考研还是工作", TODAY);
    expect(thin1.sufficiency).toBe("needs_context");
    expect(thin1.questions.length).toBeGreaterThanOrEqual(2);
    expect(thin1.questions.length).toBeLessThanOrEqual(3);
    expect(thin1.questions.every((q) => q.options.length >= 2)).toBe(true);

    const thin2 = buildLocalIntakeAnalysis("要不要辞职做副业", TODAY);
    expect(thin2.sufficiency).toBe("needs_context");
    expect(thin2.questions.some((q) => q.dimension === "budget" || q.dimension === "stoploss")).toBe(true);
  });

  it("合并追问点选与自由口语补充后，准确更新决策文本与结构化时长/预算/底线", () => {
    const base: UserConstraints = {
      decision: "要不要辞职做副业",
      category: "项目选择",
      timeHours: 16,
      budgetCny: 0,
      dailyHours: 2,
      horizonDays: 30,
      deadlineDate: "2027-01-06",
      fallback: "不通宵熬夜，不借钱负债。",
      stopLoss: "不通宵熬夜，不借钱负债。",
      supportTags: [],
    };
    const local = buildLocalIntakeAnalysis(base.decision, TODAY);
    const picked = local.questions.slice(0, 2).map((q) => q.options[0]);
    const merged = mergeIntakeReplyIntoConstraints(
      base,
      picked,
      "我目前有全职工作，最多拿3000块试水，底线是绝不裸辞",
      TODAY,
    );

    expect(merged.decision).toContain("要不要辞职做副业");
    expect(merged.decision).toContain("最多拿3000块试水");
    expect(merged.budgetCny).toBe(3000);
    expect(merged.stopLoss).toContain("不裸辞");
    expect(merged.supportTags).toContain("下班后推进");
  });

  it("/api/sim/intake 接口返回合法结构，并拦截高危与超范围请求", async () => {
    const api = createApi({
      search: vi.fn(),
      generate: vi.fn(),
    });
    const post = (payload: unknown) =>
      api.intake(
        new Request("http://localhost:3000/api/sim/intake", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
      );

    const okRes = await post({ requestId: "req-intake-1", decision: "考研还是找工作", today: TODAY });
    expect(okRes.status).toBe(200);
    const okBody = intakeResultSchema.parse(await okRes.json());
    expect(okBody.sufficiency).toBe("needs_context");
    expect(okBody.questions.length).toBeGreaterThanOrEqual(2);

    const scopeRes = await post({ requestId: "req-intake-2", decision: "要不要加杠杆炒股买比特币", today: TODAY });
    expect(scopeRes.status).toBe(422);

    const safetyRes = await post({ requestId: "req-intake-3", decision: "不想活了想自杀怎么办", today: TODAY });
    expect(safetyRes.status).toBe(422);
    expect((await safetyRes.json()).kind).toBe("safety");
  });

  it("analyzeIntakeResult 容忍模型输出 null 与非标准标签，返回定制 AI 追问", async () => {
    vi.stubEnv("LLM_BASE_URL", "https://ark.cn-beijing.volces.com/api/v3");
    vi.stubEnv("LLM_API_KEY", "unit-test-placeholder");
    vi.stubEnv("LLM_MODEL", "doubao-seed-2-1-turbo-260628");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        choices: [{
          message: {
            content: JSON.stringify({
              category: "项目选择",
              optionA: "辞职去学咖啡开店",
              optionB: "留在原岗先兼职学咖啡",
              budgetCny: null,
              horizonDays: null,
              supportTags: ["下班后推进", "非法标签应被忽略"],
              sufficiency: "needs_context",
              kanshanNote: "开咖啡店真金白银投入大，先告诉我启动资金和你的咖啡基础，我们再演。",
              questions: [
                {
                  dimension: "budget",
                  question: "手里能拿来学艺和开店的启动资金大概有多少？",
                  options: [
                    { label: "5万以内小摊试水", factText: "手里最多拿出5万元尝试小规模试水。", patch: { budgetCny: 50000, stopLoss: "不借钱负债，5万封顶。" } },
                    { label: "几乎没存款，先兼职学", factText: "手头预算很少，先花2000元下班体验。", patch: { budgetCny: 2000, supportTag: "下班后推进" } },
                  ],
                },
              ],
            }),
          },
        }],
      }),
    );

    const res = await analyzeIntakeResult({ decision: "要不要辞职去学咖啡开店", today: TODAY }, fetcher);
    expect(res.generation).toBe("model");
    expect(res.sufficiency).toBe("needs_context");
    expect(res.questions[0].question).toContain("启动资金");
    expect(res.extracted.supportTags).toEqual(["下班后推进"]);
  });
});
