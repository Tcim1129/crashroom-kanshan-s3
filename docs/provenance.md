# 原创与资料边界

- 2026-12-03：新建独立 Git 仓库与空白文件。旧项目仅检查目录、Git 状态与开发工具版本，没有读取旧源码、Prompt 和页面结构。随后用户授权复用先前配置，仅读取旧环境配置并迁移知乎 Access Secret 至新项目的 Git 忽略文件；密钥不记入文档、日志和源码。
- Next.js、React、Tailwind、Zod、Vitest、tsx 作为通用第三方依赖使用；业务代码与提示词在本次任务中从零编写。
- 知乎接口依据赛事官网链接的官方 Skill 0.7.5 中 `references/http-api.md` 开发，不搬运示例业务代码。文档核验日期为 2026-07-16，实时兼容性须通过实际接口验证。
- 官方 Skill 下载：https://developer-cdn.zhihu.com/zhihu-cli/releases/stable/skill/zhihu-cli-skill.zip
- 赛事官网：https://hackathon-s3.event.zhihu.com/
- Access Secret 申请：https://developer.zhihu.com/profile
- 公开接口文档：https://developer.zhihu.com/docs
- 看山工作台补贴入口：https://kstation-token.event.zhihu.com/ （工作台额度不能推断为应用 API 额度）。
- Gate 0 未使用刘看山形象；Gate 2 从赛事官网官方三视图包取得原图，见 `visual-direction.md` 与 `THIRD_PARTY_NOTICES.md`。赛事期间使用与赛后商用授权须区别，图片不适用本仓库 MIT。
- 日志只保留固定合成测试输入、脱敏服务状态、所需来源元数据及有限摘要，不写请求头、密钥或完整响应正文。
- 首轮测试曾由 Vitest 自动向上发现旧目录测试配置，该轮不作为独立性验收记录。随后添加本项目 `vitest.config.ts` 并重跑；最终测试只使用新项目的测试配置与测试文件。Next.js 的 Turbopack 根也已固定为新项目目录。
- Gate 0 后续独立核验了知乎直答与每日免费额度文档，使用同一 Access Secret 进行真实生成。前两批结构失败、一次只用于定位输出格式的诊断、契约调整后的一批成功记录均保留；诊断中的拒绝文本置于 Git 忽略的 `logs/private/`，不作为来源或成功情节。
- 直答接口：https://developer.zhihu.com/docs?key=zhida ；额度：https://developer.zhihu.com/docs?key=quota ；免费与超额计费规则：https://developer.zhihu.com/docs?key=billing_price 。额度不足或不可核实时，客户端停止，不启用其他模型付费回退。
