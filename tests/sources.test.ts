import { describe, expect, it, vi } from "vitest";
import { searchQuery, selfReportCandidate } from "../src/lib/search-query";
import { searchZhihu } from "../src/lib/zhihu";
import { cases } from "../scripts/gate0/prototype";

describe("来源为个人经历线索，不把公告当自述", () => {
  it("相关建议和活动报名不自动成为个人经历", () => {
    expect(selfReportCandidate("黑客松报名通知", "本次活动开放报名，欢迎扫码报名")).toBe(false);
    expect(selfReportCandidate("技术竞赛介绍", "你会经历设计、开发和演示")).toBe(false);
    expect(selfReportCandidate("复盘", "我参加后发现准备时间不够，我们组缩减了功能")).toBe(true);
  });
  it("三个限定主题使用不受临近活动日期误导的检索词", () => {
    expect(searchQuery(cases[0].constraints)).toContain("亲身经历");
    expect(searchQuery(cases[1].constraints)).toContain("独立开发");
    expect(searchQuery(cases[2].constraints)).toContain("二战考研");
  });

  it("来源按关键词重合度重排、同作者去重并附带匹配标签", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        Code: 0,
        Data: {
          Items: [
            { ContentID: "1", Title: "普通日常分享", AuthorName: "答主A", Url: "https://zhuanlan.zhihu.com/p/1", ContentText: "我在宿舍随便记录了一点日常。" },
            { ContentID: "2", Title: "黑客松与六级冲刺复盘", AuthorName: "答主B", Url: "https://zhuanlan.zhihu.com/p/2", ContentText: "我参加了黑客松比赛，同时准备六级考试。" },
            { ContentID: "3", Title: "黑客松第二篇复盘", AuthorName: "答主B", Url: "https://zhuanlan.zhihu.com/p/3", ContentText: "我再次参加了黑客松比赛的复盘总结。" },
          ],
        },
      }),
    );
    const res = await searchZhihu("黑客松 比赛 六级考试 亲身经历", { secret: "synthetic-test-secret", fetcher });
    expect(res.status).toBe("ok");
    expect(res.zhihuEvidence).toHaveLength(2);
    expect(res.zhihuEvidence[0].author).toBe("答主B");
    expect(res.zhihuEvidence[0].matchTags).toContain("黑客松");
  });
});
