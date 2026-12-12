# PERView 开发约定

适用范围为本仓库及其子目录。中文界面只用「色廊」，包名、文件名与格式签名保留 `PERView` 大小写。尊重当前任务的明确要求，以下是未另行指定时的开发约定。

## 开工前

1. 在含 `package.json` 和 `PLAN.md` 的仓库根运行 `git status --short --branch`、`git diff --stat`。核对未跟踪文件、已暂存改动和任务涉及的已有 diff。保留用户在做的工作，别清理整个工作树或全量格式化。
2. 先看[开发手册](docs/DEVELOPMENT.md)对应任务和[架构现状](docs/ARCHITECTURE.md)的所有权表。用 `rg` 同时找调用方、写入点、读取点和已有自测。`PLAN.md` 存放需求和历史，部分描述已经过时。README 由用户维护。
3. 开始改动前，用一句话说明预期行为、这次不改什么、如何验证。一次解决一个问题。审查建议见[代码审查](docs/REVIEW.md)和[分步改造](docs/REFACTORING.md)，先看执行进度。草案接口不能当作现成 API 或顺路实施的任务。
4. 默认只用假数据、临时库、模拟外部服务。`server/server.mjs` 在导入时就会启动并可能自动迁移、联网。`--no-open` 只阻止打开窗口。浏览器测试用独立临时配置，退出时只处理测试自身启动的进程，禁止按名称批量停止浏览器或 Node。没有相应任务授权时不要启动或重启用户实例、迁移真库、清理媒体、调用外部写接口或发消息。

## 改动落点

| 要改的行为 | 首先阅读 | 必须一起核对 |
| --- | --- | --- |
| 收藏、评分、同步 | `src/bookmark-edit.mjs`、`sync.mjs`、`channels.mjs` | `live-docs.mjs`、`db.mjs`、`runSyncJob`、`absorbEditResult` |
| 查询、排序、范围 | `web/filters.js`、`server/catalog.mjs`、`src/catalog-scope.mjs`、`src/query.mjs` | `selectionOf`、`selectRecords`、`record-order.mjs`、`tag-index.mjs`、`tag-summary.mjs`、统计与批量操作 |
| 账号、作者、关注 | `src/accounts.mjs`、`artist-fetch.mjs`、`artist-schedule.mjs` | `switchAccount`、`loadFollowsIntoState`、异步返回时的账号 |
| 媒体、任务 | `server/media.mjs`、`ugoira.mjs`、`src/download.mjs`、`queue-order.mjs` | `enqueuePages`、`laneWorker`、`pushEncode`、`state.imageIndex`、守卫和停止 |
| 存储空间面板 | `server/media-scan.mjs`、`src/media-usage.mjs`、`web/media-panel.js` | `mediaStats.invalidate`、`missingPageSizes`、账号和质量档。统计不可直接作删除依据 |
| 配置、前端、启动器 | `src/config.mjs`、`server/config-editor.mjs`、`server/viewer-settings.mjs`、`web/preferences.js` | `web/app.js`、`config.example.json`、资源版本、`launcher/PERView.cs` 的 `[launch]` 握手 |

## 必须保持的边界

- **依赖方向**　`web/` 经本地 HTTP 调后端。`server/` 组装服务，`src/` 生产代码不导入 `server/`、`tools/` 或浏览器脚本。纯规则显式接收数据和上下文，不读取全局 `state`、DOM、磁盘或网络。不要把可独测算法塞进路由和事件回调。新依赖先说明标准库和已有模块为何不够。
- **身份**　作品用字符串 `pid`，账号用 `uid`，收藏顺序用 `bid`（内存 `id` 为兼容值）。禁止互换。收藏唯一键是 `(account, pid)`。账号切换、长任务、并发编辑要覆盖「请求发出后账号或记录已变」。只读预演不能修改对象。
- **持久化**　`data/PERView.db` 存业务数据。收藏改当前文档再走 `touch/remove/replace → saveDoc → applyDelta`。单条更新只点名该条，整源替换须证明数据完整、并发变更已合并。未收藏作品仅写作品层。`inTransaction` 回调保持同步。缺值保留、显式清空、远端未返回三种语义要分清。
- **一致性**　列表、页数统计和批量下载共用筛选。增删改逐项判断 `records/looseRecords/pool/byPid`、倒排、标签组、搜索串和筛选缓存是否需要更新。用全量重建和重启重读作为对照。不要靠刷新页面掩盖失配。
- **媒体**　`images/` 跨账号共享。批量删除要在执行时复核其他账号引用、活动任务和保留副本。下载按页和版本或特殊任务去重，快速提升只移动待办。AVIF 和动图主编码共用串行队列。保留用户停止、限速、守卫、失败重试和进度语义。
- **隐私**　不把 `config.json`、`.secrets/`、`data/`、`data.bak*/`、`images/`、`.cache/`、日志或真实响应放入提交、示例、测试或对话。Cookie、密钥、Token 不进浏览器持久化和日志。鉴权或抓取错误不能解释成空收藏。
- **兼容**　保持已有 API 字段、账号隔离、旧库升级、`[launch]` 协议。改存储布局或公开语义时写清兼容、迁移、失败恢复。普通源码用 LF，`.cmd` 在工作树用 GBK + CRLF。改浏览器脚本或样式同步更新 `web/index.html` 对应 `?v=`。保留 GPL 声明。

## 完成前

```powershell
node --experimental-vm-modules tools/check-boundaries.mjs
npm test
git diff --check
git diff --cached --check
git status --short
```

- `npm test` 包含 `npm run selftest` 和 `test/*.test.mjs`。代码改动补针对性回归，修缺陷先证明旧实现会失败。按[验证矩阵](docs/DEVELOPMENT.md#validation)补运行时或界面验收。涉及已知问题时对比 `node docs/review-probes.mjs` 前后结果，不能把其中的差异当成通过。
- 准备提交时另跑边界检查的 `--tracked` 模式。只核对本任务文件，避免把他人的工作一并暂存。没有提交要求时只交付工作树改动。
- 交付说明列出行为变化、触及的契约、测试结果、未验证项和剩余风险。出现测试失败时区分基线与新增问题，保留错误证据，不通过删断言、改期望或放宽检查来掩盖问题。
