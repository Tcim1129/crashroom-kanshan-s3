import type { UserConstraints } from "./schemas";

export function isPresetDecision(constraints: UserConstraints) {
  const text = constraints.decision;
  return (
    (/黑客松|hackathon/iu.test(text) && /六级|考试/u.test(text)) ||
    /独立开发/u.test(text) ||
    (/考研|二战/u.test(text) && /就业|求职|秋招|春招/u.test(text))
  );
}

export function searchQuery(constraints: UserConstraints) {
  const text = constraints.decision;
  if (/黑客松|hackathon/iu.test(text) && /六级|考试/u.test(text)) return "大学生 黑客松 比赛 六级考试 取舍 亲身经历";
  if (/独立开发/u.test(text)) return "大三 全职 独立开发 求职 个人经历";
  if (/考研|二战/u.test(text) && /就业|求职|秋招|春招/u.test(text)) return "跨专业 二战考研 先就业 秋招 个人经历";
  const topic = text.replace(/[0-9零一二三四五六七八九十百]+\s*(?:小时|分钟|天|周|月|元)/gu, " ").replace(/[？?，,。]/gu, " ").trim();
  return `${constraints.category} 大学生 ${topic} 亲身经历 复盘`.slice(0, 600);
}

export function selfReportCandidate(title: string, excerpt: string) {
  const text = `${title} ${excerpt}`;
  if (/报名入口|扫码报名|开放报名|报名截止|本次活动|参赛指南/u.test(text)) return false;
  return /我(?:的|在|是|曾|当|就|做|从|读|大|已|开始|选择|参加|会|没有)|我们.{0,6}(?:组|做|参加|选)|本人|亲身|那年|我的.{0,12}(?:经历|复盘)/u.test(text);
}
