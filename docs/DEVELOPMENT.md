# PERView 开发手册

[仓库约定](../AGENTS.md) · [运行架构与数据契约](ARCHITECTURE.md) · [已知问题](REVIEW.md) · [改造计划](REFACTORING.md)

在 `pixiv-PERView` 仓库根执行命令，示例按 PowerShell 编写。先找到与需求对应的一条路径，确认数据归属和验收用例，再修改最少的模块。没有必要按顺序阅读整份历史计划。

## 1. 先建立可重复的基线

```powershell
git rev-parse --show-toplevel
git status --short --branch
git diff --stat
git diff --cached --stat
node --version
npm --version
npm ls --depth=0
node --experimental-vm-modules tools/check-boundaries.mjs
npm test
```

- [package.json](../package.json) 要求 Node ≥ 22.13，使用 ESM、内置 `node:sqlite` 和原生浏览器脚本。评审环境是 Node 26.12.1、npm 11.7.0。没有 `npm start`、前端构建或通用 lint 脚本。离线测试不要求 Pixiv Cookie、AI 密钥、Telegram、ImageMagick 或 ffmpeg。
- 新检出且依赖缺失时用 `npm ci` 按锁文件安装。它会替换已有 `node_modules`，不要把它当作每次开发的第一步。直接依赖是 `@google/genai`、`yauzl`。改依赖时检查 `package.json` 和锁文件的实际变化。自测会加载这些包，即使不测试翻译或视频也需要安装。
- [边界检查](../tools/check-boundaries.mjs) 通过 Node 的 VM 模块解析器读取 `src/`、`server/`、`web/`、`tools/`、`test/` 五个目录下的 JS 和 MJS，不启动应用。它检查本地静态导入与重导出、大小写、循环、生产模块反向依赖、规则模块依赖和入口误用。Node 可能打印实验功能提示。规则集在 `rules`，新增无 I/O 规则模块时同步登记。不要把数据库或网络适配器加入规则集来消除错误。
- 检查不执行代码，不追踪动态导入，不验证依赖包的导出、运行时全局变量或 HTML 资源，不证明业务正确，也不能验证依赖包已安装。`node --experimental-vm-modules tools/check-boundaries.mjs --tracked` 还会检查上述五个目录里所有 JS 源文件是否进入 Git 索引。开发中未暂存的新文件会报告，交付文档时另看 `git status --short --untracked-files=all`。此检查不代替审阅暂存区内容。
- `npm test` 先执行 `npm run selftest` 的[顺序自测](../src/selftest.mjs)，再运行 `node --test "test/*.test.mjs"`。使用临时目录、假服务和独立实例锁名。以退出码和失败名称为准，不把历史用例数量设为阈值。

| 单独运行 | 适用改动 | 至少保留的反例 |
| --- | --- | --- |
| `node --test test/catalog.test.mjs` | 筛选、作者和标签聚合、页数、SQLite 投影 | 旧参数切换公开和私密、账号切换、半下载作品、未收藏作品有其他账号的收藏 |
| `node --test test/audit.test.mjs` | [审计修复](AUDIT-FIXES.md)、切号、导入 | 写入失败、共享文件复核、末来源损坏、临时编号重读、升级中断 |
| `node --test test/performance.test.mjs` | 大列表、标签统计、索引构建、目录复用 | 失效作品恢复、随机种子、查询中途切号、两批文件不同 |
| `node --test test/list-media.test.mjs` | 头像后台任务、列表媒体加载与连接占用 | 上游不返回、任务去重、满载、凭据换代、虚拟行回滚、同一头像多处显示、迟到结果 |
| `node --test test/settings.test.mjs` | 配置字段、文件写入、调度暂停 | 未知字段、非法补丁、超限后补写、两个标签页和调度器同时写 |
| `node --test test/novel-reader.test.mjs` | 小说解析、定位、书签、续读、插图 | 跨账号与并发编辑、旧库升级、老正文缺图、同图去重、拒绝未引用地址、漏项与失败重试 |
| `node --test test/series.test.mjs` | 漫画与小说系列 | 列表和详情字段、分页、同号隔离、刷新失败、库内回退、切换账号和更换作品后的迟到响应 |
| `node --test test/media-usage.test.mjs` | 文件测量、压缩率、质量升级、缓存 | 同页多质量、多代缩略图、不可读文件、换号与在途缓存失效 |
| `node --test test/web.test.mjs` | 浏览器偏好、设置并发、筛选与后端匹配、存储面板 | 请求未返回时同键改回、另一个键改变、重试、查询参数和服务端筛选组合 |

浏览器单测用 VM、模拟定时器和假 API。交互验收还需在隔离副本中检查静态资源、页面启动与真实 DOM 事件。

阅读器验收用包含长段、连续空页、注音、章节、同行多图和跨页跳转的合成正文。切换三种阅读模式，验证逐屏前后翻页、宽屏双页与窄屏单页、关闭动画、缩放后定位。选中文字添加两枚书签并编辑、删除，关闭后立即重开核对进度和卡片百分比。延迟 A 的成功及失败，在 B 打开后再返回，检查书名、正文及进度没有串书。

整屏模式测量包含页边距的单张纸，核对高宽比为 √2。拖动四个页角观察文字朝向，保持横向位置并上下移动，确认折痕跟随、卷边文字逐渐压窄且没有镜像。回弹、失焦或仅沿页边上下拖动后，页码与进度应保持原值。核对选区工具条与右侧书签栏、左侧目录的独立收放。用同系列的两本小说和一部漫画测试切换目录、系列、跳转和刷新。确认打开作品时没有预取系列，库外作品仅在点击时打开站点。

### 离线重现已知问题

```powershell
node docs/review-probes.mjs
```

[历史探针](review-probes.mjs)只创建自己的临时目录。`node docs/review-probes.mjs --strict` 在任一差异时返回 1，已由 `npm test` 调用。当前 13 项均应通过。主动清空译文与普通同步缺少译文字段是两个不同操作，两条断言都要保留。新增修复时同时补正式测试，历史现象见[原审查](REVIEW.md)。

### 需要 SQLite 时

以下命令可从仓库根直接运行，数据库建在随机临时目录。它演示一件共享作品、两份账号视图和一次关闭重读。没有服务进程、真实数据或网络依赖。

```powershell
@'
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWriter, inTransaction, loadRecords, loadLooseArtworks, openDb } from './src/db.mjs';

const dir = await mkdtemp(path.join(os.tmpdir(), 'PERView-dev-'));
const file = path.join(dir, 'fixture.db');
let db;
try {
  db = openDb(file, { create: true });
  const writer = createWriter(db);
  inTransaction(db, () => {
    writer.record({ pid: '42', type: 'illust', bid: 900, title: 'fixture', bookmark_tags: ['8/10'] },
      { account: '100', source: 'illustPublic' });
  });
  db.close();
  db = undefined;
  db = openDb(file);
  assert.equal(loadRecords(db, '100').get('illustPublic')[0].id, 900);
  assert.equal(loadLooseArtworks(db, '100').length, 0);
  const other = loadLooseArtworks(db, '200')[0];
  assert.equal(other.pid, '42');
  assert.equal(other.bookmark_tags, undefined);
  console.log('fixture ok');
} finally {
  db?.close();
  await rm(dir, { recursive: true, force: true });
}
'@ | node --input-type=module
```

### 只有需要运行界面时才启动服务

- 应用从 `server/server.mjs` 所在位置计算根目录，切换终端当前目录无法隔离数据。入口导入即执行 `main`，会检查实例锁、打开并升级库、读取账号、写缓存、可能发请求和启动后台调度。浏览界面也可能触发自动下载。不要在单元测试里 import 入口。
- 新检出没有 `data/PERView.db`。建空库用显式的 `--init`。若要做空库界面冒烟，先准备**独立、无个人数据的项目副本**，只带代码和依赖，不复制 `config.json`、`.secrets`、数据、媒体、缓存或日志。使用无外网的测试环境，确认现有单实例未占用。专门的演示库可按下例建在该副本。若已有同名库或辅助文件，命令会停止。不要在日用副本执行。
- 浏览器验收使用单独的临时用户数据目录，不复用日常 Chrome 配置。只向本次启动的服务发退出指令，禁止按进程名关闭 Chrome 或 Node。
- 在独立副本中，先执行以下建库步骤，检查成功后再单独启动。

```powershell
node tools/migrate-sqlite.mjs --init
```

```powershell
node server/server.mjs --no-open
```

- 使用日志 `[launch] url=` 给出的实际地址。验证 `GET /api/state` 有 `pool` 和 `save`，`GET /api/records?offset=0&limit=1` 空库返回空数组，控制台没有未处理错误。观察 `pool.loading` 结束，再用 Ctrl+C 正常退出。启动失败先看原始异常，勿直接按外层提示重建库。
- Windows 日常启动入口是 `PERView.exe`，备用为 `.\PERView.cmd`。变更 Node 代码需重启相应测试后端。前端文件由服务器直出，静态资源版本更新后刷新页面。实际工作环境是否重启由本次授权范围决定。

## 2. 给一次改动划清范围

短任务也应能填出下面五行。内容可以放在开发说明或评审描述里，无需为每次小改动另建文件。

```text
用户可观察的变化与反例
不应改变的旧行为、接口或数据
入口 → 用例 → 数据归属 → 缓存或界面
失败、取消、重复执行、切号后的结果
复现命令、通过证据、未验证项目和恢复方法
```

用 `rg -n '函数名|路由名|字段名' src server web tools launcher` 核对调用链。对危险操作额外找读者、所有写者及后台触发点。新接口先写一组成功和失败样例。不要从同名控件推断存储口径。

### A. 新增持久化字段

1. 先定所有者。共享元数据进 `artworks`。本人收藏属性进 `bookmarks`。未收藏也有的账号级事实参照 `artwork_views` 单独建模。只在界面需要、能稳定推导的值优先在 `decorate` 中计算。
2. 在 `src/db.mjs` 同时维护新建 `SCHEMA`、`SCHEMA_VERSION`、逐版 `MIGRATIONS`。旧表已存在时 `CREATE TABLE IF NOT EXISTS` 不会补列。依赖新增列的索引要在列已存在后创建。不要编辑已发布迁移来假定老库会重跑它。
3. 逐一核对 `ARTWORK_FIELDS/BOOKMARK_FIELDS`、`toCell/fromCell`、`toArtworkRow/toBookmarkRow/toRecord`、`createWriter`。收藏映射有显式字段，登记字段名并不会自动写入所有路径。明确空字符串、空数组、0、NULL、缺字段和删除意图。
4. 读路径搜索 `loadRecords`、`loadLooseArtworks`、`loadLooseArtworksBatched`、`loadLooseByArtist`、`artistWorks` 的 SELECT，按适用路径补齐。追踪 `normalizeIllust/normalizeNovel`、作者详情、`keepPreviousMeta`、`saveArtworkFields`、`decorate`。需要参与差分或历史导入校验时才改 `store.mjs` 和迁移工具。
5. 测新库、上一版升级、重复打开、非法输入回滚、较新版拒绝。完整写入、稀疏写入、显式清空后分别关库重读。换账号看共享和私有字段。若在引入新版 schema 后需要退回程序版本，先验证旧版兼容性或恢复升级前一致快照。禁止手改 `user_version` 伪装降级。

### B. 修改收藏、评分、同步或标签

- **单条编辑**　从 `/api/bookmark` 三条路径找到 `withBookmarkLock`。在锁覆盖范围内重新确认账号、来源和当前记录，捕获编辑前标签。远端确认后再改本地。校验 `normalizeTags` 的 10 枚限制。评分满额用已有 409 选择流程，不能默认删用户标签。
- **集合变化**　新收藏要离开 `looseRecords`，手动取消归还作品并剥离用户字段，公开性搬移更新两个来源。清查 `absorbEditResult/dropLoose/restoreLoose/rebuildRecordIndex` 及[失效矩阵](ARCHITECTURE.md)。完整记录替换会使旧对象引用失效。
- **列表同步**　用假的 `fetchBookmarkPage` 覆盖四种来源、重收、可见性变化、异步编辑、缺页和中止。验证 `maxBid` 只在可靠追平后推进。分别测全量在页数上限前结束、刚好到达末页和中途截断。预演用 `structuredClone` 留前镜像，不能只复制数组。
- **标签处理**　`syncTagsForChannel` 增量按新增作品补抓，全量按标签反推。部分响应不能解释成空集。比对 `tag:`、普通搜索、组合查询和现有评分。批量转换复用 `planTagConversion`，保持预览范围与实际执行一致，停止后只保留已完成记录。

### C. 修改搜索条件、列表范围或排序

1. 先判定需求影响成员资格、顺序、展示还是三者组合。纯查询词在 `src/query.mjs` 的识别、编译与匹配处实现。有账号、媒体或标签上下文时通过 `matchCtx` 注入。缺值、大小写、引号、否定和 AND/OR 优先级都要测。
2. [前端筛选](../web/filters.js)按 `scopeParams → filterParams → listParams` 构造参数。`web/app.js` 中的 `buildQuery` 只追加分页。`sources` 传四源键，顶栏用公开和私密分组。`follow=yes` 用于网格，`followed=1` 仍用于作者聚合及抓取范围。`loadState` 的页面 URL 和后端 API 参数不是完全相同的协议。
3. 后端范围规则在 `src/catalog-scope.mjs` 的 `scopeOf/inScope/poolFor`。筛选入口在 `server/catalog.mjs`，新条件先接入 `selectionOf`，再核对 `selectRecords/selectParamsKey`。所有影响成员资格的输入都要入缓存键或明确不缓存。筛选条件各自编译再 AND，禁止拼接原始搜索串。再看 `/api/pagescope`、`/api/enqueue-all`、简介预览与来源单行按钮。
4. 排序改 `orderRecords` 并核对 `effectiveSort/syncSortUI`。随机顺序固定种子，跨页稳定。`recent` 会排除未查看项。排序不要就地修改共享查询数组。
5. 验收两次相邻查询只改一个维度，先热缓存再交换顺序。比较 `records.total` 与 `pagescope.works`。下载候选只允许因已完成、失效等明确资格规则减少。左栏有独立聚合口径，按需求验证联动。

### D. 修改下载、编码、媒体维护

- 修改存储统计先查 `server/media-scan.mjs → src/media-usage.mjs → web/media-panel.js`。文件大小和版本选择分开测。总字节数只含当前占用，已清理量、冗余量和未收藏子集不得重复相加。修改后用模拟文件系统检查扫描次数、丢文件、缓存失效和切号。
- 确定键、页码基准、目标版本和完成判据。先查 `state.media.resolve`、`pageHas`、`findPageTask`、`pageQueuedForEncode`。批量排队、点开详情、直接取大图、重试要覆盖相同任务。仅移动待办，活动项不能再次启动。单个作品缺第 2 页时不能以“已有首张”视为完成。
- 网络用现有客户端、请求限速与守卫。下载成功与编码成功分别记账，失败释放任务和等待者。子进程错误、超时、取消、临时文件和部分产物应有明确去向。主编码复用 `pushEncode/waitEncode`，缩略图核对短边、质量档和跳过缓存。
- 对批量删除先做无副作用预览，用临时目录造文件。测试用户确认后状态变化、另一个账号仍引用、唯一可用副本、排队中、文件锁定、目录不可读。只对成功操作修改索引与统计。绝不以真实 `images/` 做清理测试。
- 真实静态压缩需要 `magick`，动图需要项目可探测且支持 `libsvtav1` 的 ffmpeg。`magick -version`、`ffmpeg -hide_banner -encoders | Select-String libsvtav1` 只检查 PATH 中程序，还要核对 `video.ffmpegPath`。用自制小图和短帧序列测可解码性与帧时长。仅通过 `normalizeDelays` 自测不表示实际转码成功。

### E. 账号、作者与外部副作用

- 账号由右上角入口维护。`src/accounts.mjs` 的 `userPaths/applyUserDataDir` 仍服务于旧路径和按账号的缓存。不能恢复每个来源日常写 JSON 的做法。新异步任务写清发起 UID、切号时阻塞或取消策略，以及旧结果如何丢弃或记到原账号。
- 作者抓取用 `resolveMode → fetchArtistWorks`。首次需要完整获取，增量跳过已知 PID。以作者为事务单位，`artworksOnly` 及其排期、`last_sync` 保持一致。作品计数和池更新后再发布完成状态。`nextCheckSchedule` 支持注入 `now/random`。排期修改要说明是否需要提升 `ARTIST_SCHEDULE_VERSION` 重排存量。
- 警告、日额度、长暂停和用户停止是四种状态。`fast` 只用于交互操作。新请求标明在哪个入口判断准入、谁记账、遇到中止异常如何结束循环。不要在失败分支自动解除限制。
- AI 的提示词、分段和解析在 `src/ai.mjs`，原文指纹与保存路径在服务端。Telegram 的目标、选页和文案在 `src/telegram.mjs`。只用假传输测试。明确区分发送失败、发送成功但本地记账失败、结果未知三类情况，结果不明时不能自动重发。

### F. 路由、偏好与界面

- 列表连接回归用临时服务和模拟客户端。用 `http.Agent({keepAlive:true,maxSockets:6})` 同时排入 12 个未命中头像，再取队列、列表、已缓存头像、HEAD 和本地缩略图。保持头像上游未完成，其他请求必须能返回。再放行上游，确认头像由 pending 转为 ready，断网或失败没有无限重试。旧版每组头像最多等待 2.5 秒的做法已废弃。

- 入口先对照 `http.createServer` 与 `handleApi`。新路由限定方法、精确路径、参数范围和最大请求量。保留旧调用方依赖的字段及状态码。长任务返回启动状态，提供进度、停止和失败后重试路径。资源 GET 可能触发下载，离线验收须控制请求。
- 后端参数要一起检查 `DEFAULT_CONFIG/withDefaults`、`config.example.json`、`server/config-editor.mjs` 的 `CONFIG_FIELDS/coerceConfigValue/planConfigPatch`、保存及热更新、真实消费位置。当前表中只有 `launch.port` 标记为需要重启。模板里的 `download.dir` 不会改变服务端根目录常量。隐藏敏感值时同时改读取、保存应答和前端差分，留空保留与明确清空要可区分。
- UI 偏好核对 `web/preferences.js` 的 `DEFAULT_SETTINGS → pickKnown/upgradeSettings → saveSettings/changedPatch → flushSettings`。加载和重置时保持 `settings` 引用不变。服务端偏好写入统一走 `server/viewer-settings.mjs` 中同一个实例，勿自行读改写。新增「存为默认」维度还要改 `filterDefaultMatches/saveFilterDefault/loadState`。只改临时状态时不应覆盖已固定的默认值。
- 网格只画可见区域。异步结果检查代次、当前 PID 和页码，关闭弹层时取消定时器和过期更新。远端标题、正文、标签和错误优先用 `textContent`。HTML 模板中转义文本和属性，链接限制协议。交互补键盘、焦点恢复和 `aria-pressed/aria-label`。
- 修改 `preferences.js`、`filters.js`、`media-panel.js`、`app.js`、`style.css`、`edge-scroll.js` 后在 `web/index.html` 分别递增所改文件 `?v=`。新文件保持 `serveStatic` 允许的顶层文件名与正确 MIME。前端目前用普通 script 标签，不能直接把模块语法写进去而不改加载方式。

### G. 启动器和 Windows 文件

- `build-launcher.cmd` 用 .NET Framework 4.x 的 `csc.exe`，会覆盖仓库根 `PERView.exe` 并暂停。只做编译验证时可使用下方临时输出。图标 `brand/icon.ico` 被忽略，新检出可能没有。`python brand/make-logo.py --png` 会重写品牌资源，依赖脚本中的字体、Edge 路径、fontTools、pathops 和 Pillow。只在需要时于独立副本生成。
- 修改 `launcher/PERView.cs` 时同时搜索服务端的 `[launch]` 行，测试端口占用、手动打开、最大化、重启和退出。`.cmd` 工作树是 GBK/CRLF，仓库内 UTF-8，详见 [.gitattributes](../.gitattributes)。不要让编辑器把脚本整文件转码。

```powershell
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$out = Join-Path ([IO.Path]::GetTempPath()) ("PERView-" + [guid]::NewGuid() + ".exe")
& $csc /nologo /target:winexe /optimize+ "/out:$out" /win32icon:brand\icon.ico /reference:System.Windows.Forms.dll /reference:System.Drawing.dll launcher\PERView.cs
if ($LASTEXITCODE -ne 0) { throw '编译失败' }
Remove-Item -LiteralPath $out
```

<a id="validation"></a>
## 3. 验证矩阵

每次选择与改动相关的行，至少覆盖正常行为和一个能发现错误实现的反例。未执行的验证要写明原因。

| 变化面 | 自动化最小样例 | 追加验收 |
| --- | --- | --- |
| 数据或迁移 | 两账号同作品、缺值与清空、旧版升级两次、错误回滚 | 关库重读，行数、标识、样本字段、`PRAGMA integrity_check` 均符合预期 |
| 收藏或标签 | 已移除、已失效、同名标签、10 枚上限、取消再加、并发打分 | 假远端失败不改本地。成功后池、查询、重启结果一致 |
| 同步或调度 | 两页以上、水位、超限空页、延迟返回后切号、固定时钟与随机源 | 预演深比较无修改，停止后无误删或虚假完成 |
| 查询或 UI | 四源、无来源、标签组、日期边界、recent、同种子翻页 | 热冷缓存、先后切换、右栏统计、列表和实际目标一致 |
| 队列或媒体 | 3 页只存第 2 页、原图单版、两质量档、在途提速、0 字节文件 | 清理复查、进度、失败重试、无多余临时文件、最终可读 |
| 界面异步 | 人为延迟 A，先返回 B，A 成功和异常各一次 | 无旧响应覆盖、无重复轮询，关闭后焦点与滚动恢复 |
| 配置或外部功能 | 残缺配置、未知键、并发补丁、合成秘密标记、外部超时 | 保留未改字段，无敏感回显或重复外发，重启后行为一致 |
| 启停 | 临时编译、实例锁冲突、进程握手、延迟写入 | 启动地址正确，退出不再接任务，报告残留和超时 |

### 数据操作和恢复

`npm run migrate:sqlite` 是**旧收藏 JSON 导入**，`npm run migrate:tag-groups` 是旧标签组导入。`npm run verify:sqlite` 只把仍存在的旧来源与数据库逐项比对，可能打印个人字段，零样本也可能成功。它们都不属于日常代码自测。`tools/refill-bid.mjs`、`backfill-page-sizes.mjs`、`_probe-remove.mjs`、`probe-profile-limit.mjs` 分别可能触及数据库、磁盘或真实账号请求。运行前先读入口和参数，不能把名字里的 probe 或 dry-run 当作隔离保证。

涉及真实升级或恢复的任务，先确认授权、目标目录、无活动写者和可验证的备份。使用 SQLite 一致性备份，或正常停机后保留整套数据库文件及仍存在的 WAL 等配套文件。按任务另保配置、账号资料和不可重建媒体，备份不进 Git。先在副本验证可打开、账号分布、关键字段与媒体可读性。失败时保留现场，停写后用已验证的整套快照恢复到独立目录，验证通过再切换。不要混用不同时点的库与日志，不用历史收藏 JSON 覆盖当前库。

## 4. 交付

```powershell
node --experimental-vm-modules tools/check-boundaries.mjs
npm test
git diff --check
git diff --cached --check
git status --short --untracked-files=all
```

逐个查看本任务改变的文件，尤其是未跟踪的新模块。新增文件不会自动出现在 `git diff`。向用户说明复现条件、实现位置、失败处理和回归证据。任何只能在真实账号、浏览器或特定设备上确认的行为，未经验证就保留为待验收。
