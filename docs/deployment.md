# 部署、版本核对与回滚

## 当前 Node 部署与历史 Worker 方案

本地与普通 Node 托管使用 Next.js 独立服务：`npm ci` → `npm run build` → `npm start`。PORT 可通过环境变量或 `--port` 指定；生产环境必须配置签名密钥。启动脚本将本地 `.env.local` 读入进程，不复制到公开资产。

公网入口为 `http://8.134.197.180/`，由 Nginx 反代及 systemd `crashroom-s3.service` 承载。2026-12-05 首次上线带构建身份的 Node 版本，两次匿名健康请求返回相同的生产构建标识。核验当前版本时，以公网响应的完整提交号和源码指纹为准。

Sites Worker 为历史兼容方案；`logs/gate3/deployment.json` 的平台 ID 仅证明那次 Sites 发布。`wrangler.sites.jsonc` 的 crashroom-sites-check 是本地检查名。`.openai/hosting.json` 保留历史项目关联；被忽略的 `.open-next/` 是旧产物，不参与当前 Node 构建。原 Worker 复用 Next 首页、静态资源和同一组 API 处理器；本轮不将它当作正式发布目标。

## 可核对的构建身份

`npm ci` → `npm run typecheck` → `npm test` → `npm run build` → `npm start`。build.mjs 每次只生成一份 `.crashroom/build-info.json`，Next 各构建进程共享同一时间与身份；仅把公开元数据嵌入产物。请使用 npm run build，而非绕过入口直接 next build。健康接口返回 build.commit、dirty、sourceSha256、buildId、builtAt、mode。builtAt 不随请求刷新，serverTime 单独表示请求时间；开发或 unknown 身份不能当生产发布证明。

sourceSha256 覆盖 src、public、scripts、tests、依赖锁与列明配置，包括未跟踪源文件；不含密钥、文档、日志与生成目录。脏快照必须保留 dirty=true，不能仅凭 HEAD 声称干净提交。源码包的 release-source.json 保存基准提交与指纹；无 Git 时仅在源码指纹仍一致的情况下继承身份。

## 密钥与构建

服务端设置 ZHIHU_ACCESS_SECRET 与至少 32 字符的 SIM_SIGNING_SECRET。第二账号为 ZHIHU_ACCESS_SECRET_SECONDARY，通过 ZHIHU_API_PROFILE 选择。应用模型需要同时设置 LLM_BASE_URL、LLM_API_KEY、LLM_MODEL。2026-12-05 公网发布使用火山 Plan，健康接口标记为 `configured_application_api`。实际生成情况由每幕、结局与预案的生成标记分别记录。

模型预算见 src/lib/model-policy.ts：叙事单次 40 秒、共用 65 秒请求预算；预案单次 25 秒、共用 35 秒。最多两次，检索、自由行动解析及额度预检另有预算。LLM_TIMEOUT_MS 不被读取。代理响应超时需覆盖入口的组合预算，例如 120 秒；Node 限制监听回环地址。XFF 信任链保持既有边界。

构建脚本把当前目录的标准 dotenv 文件暂时改为忽略的备份名，子进程不继承已知密钥，并在 finally 恢复。若进程被强制中止，先恢复 `.env*.build-secret-backup`，再重建。包装器在恢复后扫描原始静态文件和最终 Worker，匹配任何已配置密钥即失败；不会打印密钥。不要提交 `.env*`、`dist/`、`.next/`、私人诊断或平台凭据。

历史发布排查中发现 OpenNext 的 dotenv 与动态 manifest 兼容问题；当前已移除依赖，旧产物不参与发布。历史 Worker 使用同处理器路由，外部 fetch 不跟随带凭据重定向。当前正式候选按 Node standalone 构建与验证。

## 验证与回滚

先运行 typecheck、Vitest、Node 构建及密钥扫描，再用本地生产服务检查首页、图片、健康和流程。源码 ZIP 与证据 ZIP 分开准备；后者包含真实模型耗时/token、失败记录、截图及测试日志。发布记录关联源快照、指纹、构建与实际服务；运行时秘密不放在归档。

上线后从未登录客户端请求 `/api/health`，运行五组端到端，检查桌面、390px 手机、PNG、来源降级与熔断。来源降级截图如果使用故障注入，应明确标注，不算真实上游超时。

在新目录构建候选，保留旧目录与受限环境配置。切换服务目录并重启后，匿名健康的 sourceSha256/buildId 必须与候选一致，再做实际流程复测；失败时切回旧目录并重启。无数据库迁移，签名密钥不变时会话仍按 24 小时有效期核验；轮换后需重新开场，本地预案仍保留。

## 运行界限

限流、缓存与额度预留是单进程/隔离实例的保护，不是跨实例硬账单上限。当前 Map 满表会全局拒绝、XFF 信任链和无重放保护风险仍保留，本轮按范围未改造。小样本延迟和本地通过不构成并发容量保证。

没有集中收集现实输入或分析埋点；现实条件会随请求发给选用的知乎/模型服务，以完成检索与模拟。来源内容和 IP 依照各自许可，不随本仓库 MIT 重新授权。
