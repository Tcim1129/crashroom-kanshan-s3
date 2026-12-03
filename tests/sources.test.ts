import { describe, expect, it } from "vitest";
import { searchQuery, selfReportCandidate } from "../src/lib/search-query";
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
});
