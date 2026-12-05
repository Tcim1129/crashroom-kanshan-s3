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

  it("人物条件检索不串台：在职周末低预算独立开发绝不变大三全职，且过滤软广跑题并输出四维对照", async () => {
    const inserviceConstraints = {
      decision: "在职、周末、低预算做独立开发，还是先在原岗位深耕拿晋升？",
      category: "项目选择" as const,
      optionA: "用周末和低预算上线独立开发最小产品",
      optionB: "先在原岗位深耕核心项目拿晋升",
      horizonDays: 30,
      timeHours: 30,
      budgetCny: 300,
      fallback: "不辞职，不借钱，不通宵",
      stopLoss: "不辞职，不借钱，预算不超过300元，不通宵",
    };

    const q = searchQuery(inserviceConstraints);
    expect(q).toContain("在职");
    expect(q).toContain("周末");
    expect(q).toContain("低成本");
    expect(q).toContain("独立开发");
    expect(q).not.toContain("大三");
    expect(q).not.toContain("全职");

    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        Code: 0,
        Data: {
          Items: [
            {
              ContentID: "good1",
              Title: "程序员下班以后做什么副业合适? - 知乎",
              AuthorName: "BulkPictools",
              Url: "https://www.zhihu.com/question/459134357/answer/1",
              ContentText: "我今年1月1号开始做独立开发，到现在8个月。在职状态，利用下班、周末、通勤时间。目前有一个工具站开通了广告，日均UV 4000+，AdSense收入270美金。",
            },
            {
              ContentID: "promo1",
              Title: "一个程序员,除了上班,还能做哪些副业? - 知乎",
              AuthorName: "阿喵喵",
              Url: "https://www.zhihu.com/question/414687034/answer/2",
              ContentText: "分享个我真实的副业经历。每天午休用手机回几单，小钱不断，有本科学历可以注册个 Xpert 试试。",
            },
            {
              ContentID: "offtopic1",
              Title: "零基础上班族靠AI接PPT单,副业首月入账7000 - 知乎",
              AuthorName: "飞龙",
              Url: "https://zhuanlan.zhihu.com/p/3",
              ContentText: "我平时干的是信用卡催收工作，业余靠AI接PPT单赚钱。",
            },
            {
              ContentID: "offtopic2",
              Title: "千万别裸辞全职换赛道创业 - 知乎",
              AuthorName: "创业者老王",
              Url: "https://zhuanlan.zhihu.com/p/4",
              ContentText: "我接触到青少年视力矫正相关项目，果断辞职创业。",
            },
          ],
        },
      }),
    );

    const res = await searchZhihu(q, { secret: "synthetic-test-secret", fetcher, constraints: inserviceConstraints });
    expect(res.status).toBe("ok");
    expect(res.zhihuEvidence).toHaveLength(1);
    expect(res.zhihuEvidence[0].author).toBe("BulkPictools");
    expect(res.filteredOutNotes?.length).toBe(3);
    // Regression (2026-12-05): missing-side coverage must candidly explain scarcity rather than sounding like search broke.
    expect(res.message).toContain("公开个人复盘较少");
    expect(res.message).toContain("检索正常");

    const cm = res.zhihuEvidence[0].conditionMatch!;
    expect(cm.sameConditions.some((s) => s.includes("在职"))).toBe(true);
    expect(cm.sameConditions.some((s) => s.includes("周末"))).toBe(true);
    expect([...cm.diffConditions,...cm.missingInfo].join()).toMatch(/数月|8个月|八个月/);
    expect(cm.missingInfo.length).toBeGreaterThan(0);
    expect(cm.referenceQuote.length).toBeGreaterThan(10);

    // Regression: student decision with legacy combined supportTag "在读/在职抽空" MUST NOT be misclassified as "在职"!
    const studentQuery = searchQuery({
      decision: "大三课业重，暑假是跟导师做科研冲击保研夏令营，还是刷题投互联网后端实习？",
      category: "学习",
      timeHours: 60,
      budgetCny: 0,
      fallback: "不花钱，不通宵",
      stopLoss: "不花钱，不通宵",
      supportTags: ["独自推进", "在读/在职抽空", "有前辈/导师可问"],
    });
    expect(studentQuery).toContain("大学生");
    expect(studentQuery).not.toContain("在职");
    expect(studentQuery).not.toContain("低成本");
  });
});
