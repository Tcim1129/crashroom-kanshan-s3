import { afterEach, expect, it, vi } from "vitest";
import { remainingFreeQuota } from "../src/lib/quota";
import { searchZhihu } from "../src/lib/zhihu";

afterEach(() => vi.unstubAllEnvs());
it("配额查询使用 Worker 支持的 manual，拒绝跟随带凭据重定向", async () => {
  vi.stubEnv("ZHIHU_ACCESS_SECRET", "synthetic-unit-test-key");
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302, headers: { Location: "https://example.invalid/" } }));
  expect(await remainingFreeQuota("zhihu_search", fetcher)).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][1]?.redirect).toBe("manual");
});
it("知乎来源重定向诚实降级，不读取重定向目标", async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302 }));
  const result = await searchZhihu("大学生开发经历", { secret: "synthetic-test-key", fetcher });
  expect(result.zhihuEvidence).toEqual([]);
  expect(result.status).not.toBe("ok");
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][1]?.redirect).toBe("manual");
});
