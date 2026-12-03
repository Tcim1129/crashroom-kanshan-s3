import { afterEach, describe, expect, it, vi } from "vitest";
import { createTimeline } from "../src/lib/timeline";
import { narrativeMatchesFacts, generateNarrative } from "../src/lib/model";
import { cases } from "../scripts/gate0/prototype";

afterEach(() => vi.unstubAllEnvs());
describe("真实模型的事实边界与稳定复用", () => {
  it("不允许叙事以牺牲已确认的休息底线解释代价", () => {
    const state = createTimeline({ ...cases[0].constraints, fallback: "保留周日休息，不借钱。", stopLoss: "保留周日休息，不借钱。" }, [], "model-rest-test");
    const value = { scene: "两条路都会挤占原本留给周日的休息。", tension: "推进和保留余量仍各有代价，结果没有保证。", evidenceIds: [] };
    expect(narrativeMatchesFacts(value, state)).toBe(false);
    expect(narrativeMatchesFacts({ ...value, scene: "不挤占周日休息，在原定窗口内比较两种行动。" }, state)).toBe(true);
  });
  it("允许复述已给的中文期限，不允许创造资源和外援", () => {
    const state = createTimeline(cases[0].constraints, [], "model-test");
    const value = { scene: "模拟中距离黑客松还有四天，六级考试还有九天，两者需要在有限窗口里取舍。", tension: "投入项目会减少复习余量，保留余量也可能错过完善项目的机会。", evidenceIds: [] };
    expect(narrativeMatchesFacts(value, state)).toBe(true);
    expect(narrativeMatchesFacts({ ...value, scene: "模拟中突然多了一万元预算，因此能完成全部任务。" }, state)).toBe(false);
    expect(narrativeMatchesFacts({ ...value, scene: "模拟中突然获得导师和团队支持，能够直接完成全部任务。" }, state)).toBe(false);
    expect(narrativeMatchesFacts({ ...value, scene: "我建议你优先选择项目，其他结果不会有问题。" }, state)).toBe(false);
  });

  it("相同冻结条件复用同一生成，不因请求或会话 ID 再次付出调用", async () => {
    vi.stubEnv("LLM_BASE_URL", "https://example.invalid/v1"); vi.stubEnv("LLM_API_KEY", "unit-test-placeholder"); vi.stubEnv("LLM_MODEL", "unit-test-placeholder");
    const scene = { scene: "你站在项目投入与复习准备的起点，两条路线都保留着不确定性。", tension: "更多推进会消耗缓冲，更多核对也可能错过项目窗口。", evidenceIds: [] };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ choices: [{ message: { content: JSON.stringify(scene) } }] }));
    const input = { ...cases[0].constraints, decision: "模型缓存测试专用：学习准备和竞赛投入怎样取舍" };
    const a = createTimeline(input, [], "model-cache-a"), b = createTimeline(input, [], "model-cache-b");
    expect(await generateNarrative(a, fetcher)).toEqual(await generateNarrative(b, fetcher));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
