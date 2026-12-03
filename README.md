# 看山坏结局馆 · CrashRoom

人生没有撤回键，但决定可以提前彩排。

知乎黑客松 S3「AI × 陪伴与交互」作品。限定大学生与年轻开发者的学习、求职、竞赛、项目选择：填写现实约束，走完三幕，读档看另一条路线的代价，再带走一条现实验证动作。

公开体验：[看山坏结局馆](https://crashroom-kanshan-s3.myworkspace-7330.chatgpt.site) · [GitHub](https://github.com/Tcim1129/crashroom-kanshan-s3)

138 项自动测试、类型检查、生产构建通过；公网五组流程已记录，包含真实模型和有标识的降级，见 [Gate 3 验收](docs/gate3-review.md)。

## 运行

需要 Node.js 22.13+（本次验证使用 25.7）与 npm。在本项目目录运行：

```powershell
npm ci
Copy-Item .env.example .env.local
# 只在 .env.local 填写服务端配置，勿提交到 Git
npm run dev
```

打开 http://localhost:3000 。生产模式：`npm run build` 后 `npm start`。

| 服务端环境变量 | 是否必需 | 作用 |
|---|---|---|
| `ZHIHU_ACCESS_SECRET` | 真实来源与默认模型必需 | 知乎开发平台 Access Secret，搜索与直答使用同一凭据 |
| `SIM_SIGNING_SECRET` | 生产必需 | 至少 32 字符的随机签名密钥；轮换会使旧会话失效 |
| `LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL` | 可选，三项同时配置 | 自备支持 Chat Completions 的应用 API；默认使用知乎 `zhida-fast-1p5` |
| `ZHIHU_TIMEOUT_MS`、`LLM_TIMEOUT_MS` | 可选 | 检索默认 10 秒；运行时叙事硬超时 25 秒 |

知乎凭据入口：[开发者个人中心](https://developer.zhihu.com/profile)。变量名由本项目定义，均不使用 `NEXT_PUBLIC_`。火山 Coding Plan 不是通用应用 API；本作品没有使用其订阅接口，也没有调用仅限看山工作台的补贴。知乎调用前核实免费余量，无法核实或余量不足时停止外部调用，诚实展示降级。服务商计数存在延迟，不能把该检查当作严格账单上限。

## 验证

```powershell
npm run typecheck
npm test
npm run build:worker
$env:CRASHROOM_TEST_URL='http://localhost:3000'
node node_modules/tsx/dist/cli.mjs scripts/gate1-live.ts
node node_modules/tsx/dist/cli.mjs scripts/gate3-e2e.ts
```

`gate1-live`、`gate3-e2e` 会调用真实配置的服务，不能在不了解额度时反复运行。五组端到端覆盖三预设与两自由输入。日志仅保存合成测试条件、来源片段与验证结果，不保存密钥或会话签名。离线 Gate 0：`npm run gate0`；其真实接口项目标记 BLOCKED，不冒充实测通过。真实 Gate 0：`npm run gate0:zhida`。

## 核心行为

- 一个 `/` 页面，无注册、数据库、ORM、语音、OCR 或多智能体辩论。
- `zhihuEvidence` 是真实接口返回的公开自述候选；`aiAdaptation` 是模拟改编；`userConstraints` 是用户填写的条件，三者独立校验。
- 知乎检索先返回最多 10 条，过滤公告和非自述候选，最多展示 4 条。无匹配/超时/额度不足均明确提示，不编造作者、标题或链接。公开个人经历参考不代表必然发生，也不构成独立事实核验。
- 模型只写叙事；代码决定三幕、资源账本和选项成本。超额、凭空增资、借钱或突破已识别底线的自由行动被拒绝，含糊行动要求在页面内改写。
- Run A 与读档前缀不可变；Run B 显示不同消耗、后续事件和机会成本，没有必胜设定。客户端 requestId 与取消机制阻止旧响应覆盖新路线。
- HMAC 签名的会话由浏览器携带，服务端核验篡改与过期；没有服务端业务档案，仅有有界计算缓存与进程内限流。
- 最终卡片列出待补前提、原有底线及未来 48 小时的一条最小动作。可导出 PNG，当前浏览器仅保存最近 3 份；清理站点数据会丢失它们。
- 高危输入在前端和 API 入口停止推演，提供专业人类支持与官方援助渠道核实指引。非医疗工具；规则筛查有局限，不能承诺识别任意表达。

## 结构与交付

`src/lib/`：安全、严格结构、知乎适配、额度、模型、不可变时间线、签名会话和 API。
`src/app/api/`：`health` 与 `sim/start`、`step`、`reload`、`plan`。
`src/components/`：放映室、资源、来源、双轨与预案。
`tests/`：行为边界与回归。
`logs/`：按 Gate 留存真实结果与失败记录。
`docs/`：各 Gate 验收、部署说明、参赛计划书、三分钟脚本与原创资料边界。

Next.js App Router + TypeScript + Tailwind + Zod + Vitest。托管 Worker 使用 Next 预渲染首页、静态资源和**同一组 App Router route 处理器**，无需复制业务实现；不支持新增 SSR 页面时自动兼容，扩展范围后需重新选择适配方案。`build:worker` 在构建期间排除本地环境文件，扫描原始资产与最终包，密钥仅在运行时注入。

独立仓库从零编写。代码 MIT；刘看山官方 IP 和知乎内容不在 MIT 授权内，见 [第三方说明](THIRD_PARTY_NOTICES.md)。[各阶段执行依据](docs/plans/2026-12-03-autonomous-delivery.md)记录了后续取消等待确认的用户授权；机器验证不等于真人验收。
