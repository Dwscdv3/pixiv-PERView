# 色廊的运行架构和数据契约

[Agent 入口](../AGENTS.md) · [开发与验证](DEVELOPMENT.md) · [审查证据](REVIEW.md) · [拟议改造](REFACTORING.md)

本文描述 2026-12-12 的工作树。表中的「约束」是维护时应守住的语义，当前风险和回归入口见[审计修复](AUDIT-FIXES.md)。代码位置用符号名检索。服务端未特别标注的函数均在 [server/server.mjs](../server/server.mjs)，浏览器端在 [web/app.js](../web/app.js)。

## 1. 进程和依赖

```mermaid
flowchart LR
    Tray["Windows 托盘 PERView.exe"] -->|"子进程与标准流"| S["Node 单实例服务"]
    Cmd["PERView.cmd"] --> S
    W["浏览器 web/"] <-->|"127.0.0.1 HTTP"| S
    S --> Catalog["catalog.mjs 筛选与聚合"]
    Catalog --> Rules["范围、查询、排序与统计规则"]
    S --> Jobs["同步、调度、任务排序"]
    S --> Docs["live-docs 收藏内存文档"]
    Docs -->|"saveDoc 回调"| DB["db.mjs / SQLite"]
    S --> DB
    S --> M["media.mjs 媒体索引"]
    M --> DB
    M --> Files["images / 缩略图"]
    S --> Workers["下载、压缩、动图"]
    Workers --> Files
    Workers --> Enc["ImageMagick / ffmpeg"]
    S --> Api["PixivClient / AI / Telegram"]
    Api --> Net["http.mjs"]
```

没有前端打包器、ORM 或独立任务服务。单个 Node 进程同时处理本地 HTTP、调度、内存索引、同步 SQLite 调用和子进程管理。单线程只能保证同一同步调用栈内没有其他 JS 回调插入。每个 `await`、回调和定时器都是状态可能变化的位置。进程锁不能替代账号切换协调或事务。

| 职责 | 当前实现 | 扩展边界 |
| --- | --- | --- |
| 启停、集成、接口 | `server/server.mjs`、`server/instance-lock.mjs`、`launcher/PERView.cs` | 保持入口薄，新增可测逻辑显式接收依赖。不要让其他生产模块导入启动脚本 |
| 作品列表和侧栏 | `server/catalog.mjs`、`src/catalog-scope.mjs`、`src/tag-summary.mjs` | 入口提供当前视图和装饰函数。成员资格和页数由同一套规则判定，作者和标签另有独立聚合范围 |
| 后端配置与偏好 | `src/config.mjs`、`server/config-editor.mjs`、`server/viewer-settings.mjs` | 面板字段校验、主配置写盘、偏好串行合并各有独立入口。运行时应用和外部服务仍由入口协调 |
| 纯规则和索引 | `src/query.mjs`、`tag-index.mjs`、`rating.mjs`、`tag-convert.mjs`、`record-order.mjs`、`queue-order.mjs`、`artist-schedule.mjs` | 输入对象、上下文和时钟，输出结果或维护实例自己的索引。规则层不认识 HTTP、SQLite、页面和全局服务 |
| 归一化 | `pixiv.mjs`、`time.mjs`、`html-text.mjs`、`placeholder.mjs`、`intern.mjs` | 第三方字段在入口归一。字符串池只优化内存，业务判断按值比较 |
| 用例 | `sync.mjs`、`channels.mjs`、`bookmark-tags.mjs`、`bookmark-edit.mjs`、`artist-fetch.mjs` | 接收客户端、记录和回调。合并策略、进度和取消可注入假实现 |
| 落盘 | `db.mjs`、`live-docs.mjs`、`accounts.mjs`、`tag-groups.mjs`、`server/media.mjs` | 区分按账号、跨账号和文件。`store.mjs` 仍参与旧 JSON、差分和文件工具，日常收藏写入走 SQLite |
| 传输与外部服务 | `http.mjs`、`pixiv.mjs`、`guard.mjs`、`pacer.mjs`、`ai.mjs`、`telegram.mjs` | 复用代理、限速、鉴权及有效的停止路径。外部写操作单独处理部分成功，避免无条件重试 |
| 媒体 | `download.mjs`、`magick.mjs`、`server/media.mjs`、`server/ugoira.mjs` 和服务端队列 | 文件、索引、任务状态分别维护。图像进度解析与执行子进程分开 |
| 浏览器 | `web/index.html`、`preferences.js`、`filters.js`、`media-panel.js`、`app.js`、`style.css`、`edge-scroll.js` | 原生 DOM、稀疏分页和虚拟网格。UI 传意图，后端决定全集与任务状态 |

### 启动、换号与退出

1. `main` 先取单实例锁，失败退出码 3。创建媒体目录后 `openDb(dbPath(ROOT), { create: false })` 打开现有库并按版本升级。`createMediaStore().load()` 读媒体表，空表可能导入并删除旧 `images/media.json`。
2. `loadConfig → withDefaults`，建立共享 pacer、接口和图片两个 limiter、客户端与守卫。`initAccounts` 选择账号并处理旧布局。`applyUserDataDir` 改运行时路径。无可识别账号时 `loadBookmarkRecords` 还可能用库内账号兜底，不能据此推断远端凭据有效。
3. `createLiveDocs` 注册四源，先加载收藏、作者、关注和头像缺失记录。`refreshIndex → scanImages` 仍会扫描磁盘。媒体表加载与页面完成度扫描是两条路径。
4. 启动关注调度、监听回环地址。端口从配置值起尝试，默认 7788。托盘认标准输出 `[launch] url=` 实际地址、`browser=`、`maximize=` 和 `opening=app`。`--no-open` 只关闭 Node 自动开窗。
5. `startPoolLoad → buildPool` 每批加载未收藏作品时构造独立的标签索引，合并最新编辑后一次发布。只预热收藏的搜索串。`/api/state` 的 `pool` 和列表的 `poolLoading` 表达部分就绪。前端 `watchPoolLoad` 完成后重拉。自动作者扫描在池加载成功后开启。
6. [会话入口](../server/session.mjs)在请求第一次等待前互斥切号和凭据变更。`accountSwitchBlocked` 检查后台任务。`switchAccount` 先排空文档与作品重试，再切换凭据和路径。新账号载入成功后写账号库，失败时尝试恢复旧账号。
   页面首次从 `/api/state` 取得账号后，用 `X-PERView-Account` 声明请求所属账号（无账号用 `-`）。会话入口在执行普通 API 前核对当前 UID。不同则返回 HTTP 409 和 `code: "ACCOUNT_CHANGED"`，要求旧页面重新加载，禁止重放写入。大图和头像标签改用 `uid` 查询参数（无账号留空），避免借新账号自动下载或补抓作者资料。重试头像时仅替换 `r`，保留页面账号。旧客户端省略账号时维持原行为。该约定只防止旧标签页误操作，不提供鉴权。缩略图和本地视频仍是共享媒体。
7. 托盘向 stdin 写 `shutdown`。`gracefulShutdown` 停止接单、解除等待、限时等待任务，并分别排空文档、作品和守卫写入。失败输出错误、退出码为 1，成功才打印 `[launch] bye`。托盘有 30 秒兜底，强制退出仍可能丢失尚未写入的改动。

## 2. 数据归属

| 实体 | 标识和持久化 | 修改时要保留的事实 |
| --- | --- | --- |
| 作品 | `artworks(pid)` 跨账号 | 标题、简介、译文与指纹、作者、类型、时间、作品标签、封面地址、失效状态。作者抓取和取消收藏均不得凭空改其他账号收藏 |
| 收藏 | `bookmarks(account,pid)` | `source` 是属性。`bid`、`bookmark_tags`、`private_bookmark`、`removed` 在此层。一个账号同一作品至多一条 |
| 同步进度 | `source_meta(account,source)` | `max_bid` 对应内存 `maxBid`，按账号和来源独立推进。`source_total` 为远端报告数量 |
| 浏览与分享 | `artwork_views(account,pid)`、`share_log` | 前者最后查看时间，后者追加分享事件，可有多条。浏览不产生收藏，分享目标和成功页数按发送时记录 |
| 小说阅读 | `novel_progress(account,pid)`、`novel_marks(account,pid,position)`、`novel_images(pid,image_id)` | 进度和书签属于本地账号，插图地址和媒体跨账号共享。只读小说不会创建收藏 |
| 漫画与小说系列 | `series_works(kind,pid)`、`series_pages(account,kind,series_id,page)` | 作品层保存系列编号、标题和序号。可见目录按账号、类型和页码隔离，库内状态每次读取时重新判断 |
| 作者 | `artists(artist_id)` 跨账号 | 资料、`last_sync`、`next_check_at` 共享。`artist_ratings(account,artist_id)` 独立，调度读跨账号最高分 |
| 关注和标签组 | `follows(account,artist_id)`、`tag_groups(account,group_id,tag)` | 私密关注是关系属性。`meta` 的 `follows:<uid>` 记录刷新时间。标签组替换按账号事务执行 |
| 媒体 | `media_files(key)`、`media_versions(key,quality)`、`page_sizes(pid,page)` | 共享。媒体表记原图、版本和视频参数。`page_sizes` 保存历史原始大小，原件清理后还用于统计，动图包页号 `-1` |
| 账号与守卫 | `.secrets/accounts.json`、`.secrets/guard-state.json` | Cookie 跟账号，额度账本跨账号。换 Cookie 用 `setCredentials` 使会话缓存失效 |
| 参数与偏好 | `config.json`、`.secrets/telegram.json`、`data/viewer-settings.json` | 后端参数、分享配置、全局界面偏好分开。AI 配置可从环境取密钥。`localStorage` 只作偏好兜底 |
| 文件和缓存 | `images/`、`images/orig/`、`.cache/thumbs/`、`.cache/<uid>/`、`data/avatar-missing.json` | 正文、原图和编码文件可以是唯一副本。标签映射、缩略图可重新生成。头像缺失名单是后续调度依据 |

**标识与单位**

- `pid` 为作品号字符串，`uid` 为账号 ID 字符串，`author_id` 为作者号字符串。`author_id = '0'` 是失效占位。倒排内部有意用数字 PID，传入 `Set.has` 前统一类型。作品类型为 `illust / manga / ugoira / novel`，收藏通道只有 `illustPublic / illustPrivate / novelPublic / novelPrivate`。
- 目前库、`byPid` 和媒体命名都假定 `pid` 可独立标识作品。不能仅在一处换成 `type + pid`。需要改变身份模型时，先审计冲突，再统一迁移所有外键语义、索引、文件名、API 和缓存。
- `id` 是兼容的收藏顺序键，重读时由 `bid` 派生。本地新收藏可能暂用目标来源最大值加一。临时顺序以 `meta` 的 `pending-bid:账号:作品` 标识，值要与本条 `bid` 一致。首次远端确认清标记，跨来源搬移保留真实编号。`removed === 'yes'` 是同步发现收藏已移除，`status === 'unavailable'` 是作品失效，互不等价。手动取消成功则直接移除收藏行。
- `published` 内存和库内用 UTC 毫秒。`publishedMsOf` 接收数字或 ISO，`publishedIsoOf` 对外给固定 `+09:00`，`date:` 以日本日界解析。`last_viewed` 来自 `artwork_views.viewed_at`，同为毫秒。作者调度时间保存为 ISO 字符串。作品 URL 由 `workUrlOf` 补出，小说 `cover_url` 是独立字段。
- 静态页码从 0 起。UI 页码与 Telegram `pages` 从 1 起，转换只做一次。`n/10` 作品评分占用收藏标签名额，作者评分单独落表。两处 0 分都表示清除。

## 3. 写入及派生状态

### 收藏编辑与同步

```text
编辑   → withBookmarkLock → editBookmark / setBookmarkRating / removeBookmark
       → 远端成功 → writeLocalBookmark 或摘除记录 → touch / remove
同步   → buildChannels → syncKind → commit → reconcileSource → docs.replace → rebuildRecordIndex
       → syncTagsForChannel → 按作品补抓或逐标签反推 → touch
落盘   → live-docs 每来源一条 Promise 链 → saveDoc → applyDelta → inTransaction
未收藏 → saveArtworkFields → createArtworkRetry → writer.artwork
作者   → fetchArtistWorks → writer.artworksOnly + updateArtist → absorbLooseForArtist
```

- 文档数组是运行中可编辑的收藏。`state.records` 和文档共享记录引用。`replace` 后应重新查找对象。`touch(key,{record})` 定位一条，`touch(key)` 和 `replace` 请求整源写入。`remove` 要配合从数组摘除。`persist.account/source` 决定落库归属。
- `pids === null` 会在事务中删除该账号该来源的收藏并重写。指定 `pids` 仍会映射作品和收藏整行。作品 UPSERT 对多数空值用 `COALESCE` 保旧，`status` 直接覆盖。收藏缺字段可写 NULL。明确删除值应设计专门写操作。`applyDelta` 不是任意列补丁接口。
- `inTransaction` 用 `BEGIN IMMEDIATE`，回调内禁用异步等待。先收集和校验外部数据，再进同步事务。数据库回滚不会撤销已发生的网络请求、文件变更或内存赋值。`touch` 失败会保留脏标记并返回 `false`，`flushAll` 返回成功次数。确认持久化需另查脏状态和在途写入。
- 增量按来源水位回落，缺水位时用连续已知页和覆盖率。全量才有资格推断缺失。远端改公开性可能保持原 `bid`，增量存在盲区。全量分页结束、停止、超限、异常空页要区分。详见 [R04](REVIEW.md#r04) 至 [R06](REVIEW.md#r06)。

### 读模型与失效矩阵

`state.records` 汇总收藏，`state.looseRecords` 是当前账号未收藏作品，`pool` 为两者拼接，`byPid` 为单值索引。来源留空使用全部作品，选择任一来源则只取收藏。`rebuildRecordIndex` 只更新来源、类型计数、列表和 PID 映射，其他缓存需要调用方处理。

| 变化 | 需要维护 | 验证方法 |
| --- | --- | --- |
| 新收藏、取消、跨来源、同步替换 | 文档成员、未收藏池、`pool/byPid`、统计、标签索引、筛选缓存 | 每个 PID 至多出现一次，`byPid.get(pid)` 与列表对象相同。新旧账号重读对照 |
| 作品标签或收藏标签 | `tagIndex.update/rebuild`、组并集、`invalidateHaystack`、`invalidateSelectCache` | 作品标签与收藏标签并集去重，同名大小写变化也比较增量和重建结果 |
| 标题、作者名 | 普通搜索串、筛选结果、对应行 | 同对象改字段后旧词不再命中，新词可命中 |
| 标签组、关注、浏览 | `clearGroups`、`follows/privateFollows`、`last_viewed` 各按需更新，重算筛选 | `tag:`、`follow:`、`sort=recent` 对比数据重载 |
| 媒体增删、失效变化 | `media`、`imageIndex`、缩略图、统计缓存、媒体相关筛选 | 核对 `resolve`、`pageStats`、页数统计、详情、重新启动后是否一致 |
| 换号 | 文档、池、关注、组、账号级任务及其回调、筛选和界面缓存 | 用相同查询、相同组 ID、不同关注关系做 A→B→A，延迟旧请求至 B 就绪之后 |

[服务端查询](../server/catalog.mjs)按 UID 和 `selectionOf` 的解析结果缓存一个筛选集合、一个排序和一份统计。`source` 只在 `sources` 为空时生效。排序中只有 `recent` 改变成员资格，随机种子参与排序键。`missing=1` 和依赖媒体的失效查询跳过缓存，例外是开启媒体变更跟踪后独立的 `-is:lost` 条件。修改记录、关注或标签组要调用 `invalidateSelectCache`，媒体写入后用 `mediaChanged(pid)`，浏览后用 `selector.viewed()`。

`selectRecords` 组合 `q/f/follow/r/special` 各自编译的 AST，维度间 AND。`tag` 参数精确筛收藏标签，`tag:词` 走作品和收藏标签的子串召回，普通词在收藏上走 `haystackOf`，散作逐字段比较，大范围检索还复用标签倒排。分页及统计可以在长查询中途让出执行权，写操作同步选取候选。`sort=recent` 还改变成员资格。列表再经 `orderRecords → slice → decorate`。`/api/pagescope` 和 `/api/enqueue-all` 复用筛选，下载另排除已取消、失效、已完成等不可执行项。左栏聚合有自己的范围，不能强行等同于搜索结果。

[范围与页数](../src/catalog-scope.mjs)中的 `countSelection` 面向当前筛选，`countSources` 一次遍历全部收藏，按四个来源输出。两者共用 `countWork`。已取消优先于失效，均按作品记且不计页数。小说正文和动图各计一页，静态多页最多按总页数计。`firstMissing` 与批量补首张共用 `missingFirst`，静态图查第 0 页，动图查可用副本，小说查封面。统计排除已移除和失效作品。

`db.mjs` 由 `ARTWORK_FIELDS` 生成读取列，收藏、作者页和未收藏作品都经 `toRecord`。批量、同步、单作者读取未收藏作品共用 `LOOSE_SELECT` 和 `LOOSE_ORDER`。不要合并作者页与未收藏页的排序，前者还要返回当前账号的收藏信息。变更字段时要对照 [跨账号读取测试](../test/catalog.test.mjs)。

## 4. 媒体和后台任务

| 种类 | 下载键 | 本地表示 |
| --- | --- | --- |
| 静态页 | `pid#p页码#auto/orig/avif`，末段为三者之一 | `orig/<pid>_p<n>.<ext>`、`<pid>_p<n>_q<质量>.avif`，兼容无质量后缀版本 |
| 动图 | `pid#u` | `<pid>_ugoira.zip`、帧元数据、`<pid>_ugoira.mp4` 和首帧缓存 |
| 小说正文 | `pid#novel` | `<pid>.txt`，缺封面仍能阅读 |
| 小说封面 | `pid#cover` | `<pid>_cover` 独立的原图、压缩和缩略图 |

- `queue.queued` 覆盖排队加活动任务。`pending/pendingFast` 按车道排队，`actives` 按任务键保存执行项。`spliceOut → mergeHeadPages → insertBatch` 保证提升顺序。`auto` 与显式版本有重叠，检查等价任务及已交编码的页。`queue.failed` 按任务记录，UI 可按作品汇总。
- `laneWorker` 负责下载分派。`pushEncode → pumpEncodeQueue` 串行处理主编码，`waitEncode` 等结果。缩略图有独立并发限制。`mediaJob` 是批量维护的进度和停止入口，`verifyState` 管完整性校验。停止待办、正在运行、编码中、失败、已完成的语义需分别验证。
- **列表不能等待头像上游**。[头像后台任务](../server/avatar-requests.mjs)按作者 UID 去重，最多 2 个活动、32 个等待，独立于本地缩略图转换。`GET /api/avatar/:uid` 命中即发图，未命中立即给不可缓存的 SVG 占位。保留 `X-Avatar: ready/pending`。`HEAD` 只查状态，既不读文件正文也不启动下载。pending 时 `X-Avatar-Job` 的 busy 表示已排队或运行中，deferred 表示满载，idle 允许重新 GET，missing 终止探测。切号和更换当前账号凭据时调用 `requestAvatar.reset()`，旧代次不能写回迟到的作者资料。
- [列表媒体调度](../web/list-media.js)串行探测头像，共用同一地址的结果。详情、账号按钮、菜单和侧栏都需要自动换图。网格缩略图、封面、动图海报合计最多 4 个在途，限制在赋值 `img.src` 之前。虚拟行临时离屏可重新挂载，彻底回收和重画才取消旧请求。不要把等待网络放回 `withThumbSlot`。
- API 和图片请求分用 `RateLimiter`。`fast` 走独立链，`bypassPacer` 仅跳过一次长暂停。共享 `RequestPacer` 管节奏，`createGuard` 管警告、日额度和巡检。交互优先级不改变账号、额度或禁令。守卫的启动、入队、开始执行和完成记账不能互相替代。
- `state.media.resolve` 按版本和磁盘可用性选文件，`state.imageIndex` 用于快速判断页面完成度，`mediaStats.read(uid)` 另有缓存。三者一致是目标。原图仅有一份时禁止把“已有索引行”直接当作“已有可用替代文件”。

### 存储空间统计

1. `GET /api/media/stats` 经 [扫描器](../server/media-scan.mjs)的 `createMediaStatsCache` 按当前 UID 复用一次并发扫描。只保留最近一份，成功后缓存 30 秒。原有的下载、压缩、清理和配置更新点通过 `mediaStats.invalidate()` 丢弃缓存。旧请求可继续返回给原调用者，不能回填新缓存。
2. `scanMediaFiles` 分别列举主图、原图、缩略图目录。仅对识别出的媒体文件取大小，每个目录每批最多 64 个。缩略图的实际占用包含旧文件与动图海报，质量升级另按 `parseThumbName` 排名。头像只看文件名。缺目录、部分文件不可读时统计可能偏小。
3. [计算规则](../src/media-usage.mjs)的 `mediaUsage` 只读扫描结果和入口提供的尺寸、账号收藏及配置。主图计入所有版本的磁盘大小，压缩率只取最高档与已登记的原始大小。动图缺登记时可用磁盘 zip 取样。`missingPageSizes` 同时服务于面板计数和补录任务，只有任务需要构造并排序明细。
4. [面板](../web/media-panel.js)根据统计生成行。未收藏清理排除任一账号仍有收藏记录或标为失效的作品。执行携带 `preview`，由[清理模块](../server/cleanup.mjs)校验账号、时效和预览文件，在删除前重查引用、活动任务及文件身份。

<a id="novel-reader"></a>
### 小说阅读器

- `GET /api/novel/{pid}?reader=1` 返回 `pid, content, cover, reading`，读取本地正文不等封面。无此参数的旧调用仍会尝试补封面。阅读器可带 `uid` 核对发起账号。去除下载器的四行抬头、统一 LF 后，按正文 UTF-16 偏移保存位置。手工修改正文可能导致原位置偏移。
- `POST /api/novel-reading/{pid}` 接收 `uid, position, op`。进度用 `progress` 和整数 `percent`，书签用 `mark` 和至多 240 个字符的 `note`，删除用 `delete`。编辑和删除带原 `updated`，账号或版本冲突返回 409。列表的小说行带 `readingPercent`。排版保存在全局界面偏好 `reader`。
- [解析](../web/novel-markup.js)保留作者分页和原文坐标。[阅读器](../web/novel-reader.js)可连续滚动、按作者分页或整屏翻页。整屏模式由[浏览器多栏布局](../web/novel-pages.js)分行，作者分页强制另起一栏。目录和书签显示当前排版的页码，正文内的页码链接始终指向作者页。
- 上传插图 `GET /api/novel-image/{pid}/{id}` 只读 `images/novel-{pid}-{id}.img`。点击补取才对同一路径带 `uid` 发 POST。老正文缺映射时，只补详情里与本地正文对应的可信图址，保留原文。文件单独计入小说占用，不进入批量清理。引用作品先取 `/api/full/{pid}/{page}?localOnly=1`，点击后才尝试原有下载路径，未入库、已失效或无法下载的作品可能只显示占位。
- 选中文字后悬浮工具条提供书签和复制。书签可传不含末端的 `end`，和起点一样按规范化正文的 UTF-16 偏移计。右栏可以单独收起。整屏模式每张纸按 1∶√2 缩放。
- [翻页](../web/novel-curl.js)用抓取高度和横纵位移确定折痕，把两面靠近折痕的内容沿圆弧分段投影。单页纸背透出淡墨，双页纸背显示相邻页。动画只临时复制可见片段，翻完或取消后移除。拖动预览期间不提交新进度，单纯上下拖动不会翻页。
- 小说阅读器和漫画大图共用[系列目录](../web/series.js)。[系列归属](../src/series.mjs)随列表和详情补充，缺字段时保留已知值。切到系列时请求 `GET /api/series/{pid}?uid=…&p=1`。[服务](../server/series.mjs)优先读当前账号缓存，归属未知时按需补详情。小说一次读取标题，漫画按站点页码读取。刷新传 `refresh=1`，有效新目录与旧分页失效在同一事务提交。失败时提示来源，回退到该账号的缓存或库内已知条目。
- `GET /api/series-work/{pid}?uid=…` 只返回当前库中已有的记录，打开后沿用对应查看器的下载逻辑。库外条目可跳转 Pixiv，浏览目录不会新增作品或收藏。
- v18 在原升级事务内创建三张阅读表。v19 新增两张系列表，并为旧书签添加可空的 `end_position`，无需扫描旧正文。备份时保留一致的 SQLite 快照和 `images/` 下的正文及插图。升级失败由事务回滚。早期版本拒绝打开新版库，如需退回，请恢复升级前的备份，不要手改版本号。

## 5. 浏览器契约

`init → loadSettings → applySettings → loadState` 后，再加载账号、标签用量和缩略图版本，启动网格、侧栏和轮询。服务端设置优先，读取失败可用本机副本。[偏好脚本](../web/preferences.js)保持 `settings` 引用稳定，加载和重置时原地更新。[筛选脚本](../web/filters.js)和页面事件因此能读到同一组现值。保存只发变化键，成功后只把请求体里的字段合入 `settingsSaved`。保存期间发生的新修改仍须补发。

[偏好存储](../server/viewer-settings.mjs)由服务入口按文件创建一次。界面 `patch` 和调度器 `savePaused` 共用 `queueSettingsWrite`，在队列内重读、浅合并、写临时文件再替换。配置面板另走 `/api/config`。[配置编辑](../server/config-editor.mjs)的 `planConfigPatch` 在副本上校验，生成主配置、变更字段和节奏、守卫、分享补丁。路由写盘后叠默认值、重设账号路径并热应用。主配置与分享设置仍分开落盘，不能假定两个文件有共同事务。

| 入口 | 主要契约 | 消费者 |
| --- | --- | --- |
| `GET /api/state` | `sources/types/artists/records/pool/account/save`，部分载入时数量会变 | `loadState`、`watchPoolLoad` |
| `GET /api/records` | `sources/source/types/q/f/follow/r/special/tag/author_id/removed/missing/sort/seed/offset/limit`，返回 `items/total/offset/limit` 及池进度 | `loadGridPage`，默认 120 条，后端上限 500 |
| `GET /api/pagescope` | `works/dead/firstMissing/pages.{total,done,missing}`，使用相同列表参数 | `refreshScopeStats` |
| `GET /api/queue`、`/api/stats`、`/api/progress` | 快照、慢统计和任务进度，长任务由轮询收尾 | `fastPoll`、`pollQueue`、进度组件 |
| `POST /api/bookmark`、`POST /api/bookmark/remove`、`POST /api/bookmark/rating` | 传 PID、来源和编辑意图。评分标签满时 409 交用户选择 | 收藏编辑器、快速评分、卡片更新 |
| `POST /api/sync/start`、`/api/sync/stop` | 范围与 `full/dryRun`，启动应答和最终结果分开 | `renderSync` 读 `/api/stats` 的 `sync` 字段 |
| `POST /api/telegram/share` | 成功才记账。409 `SHARED_BEFORE` 需要用户决定是否重发 | 分享面板。测试不得向真实频道发送 |

`loadPage(true)` 递增 `gridLoadSeq` 并清稀疏页缓存。侧栏和统计各有序号。详情、阅读器、翻译等迟到响应也应检查当前对象和打开代次。`reloadAll` 当前只调用 `loadPage(true)`，侧栏需要显式刷新。

侧栏只对请求路径和参数都相同的已加载列表做静默刷新。切来源、切面板或加载失败后，延时搜索不能把旧行画回来。标签列表和未评分等计数取自同一个响应。操作菜单按作者、标签或组的稳定标识绑定，执行前复查行、列表版本和数据快照。二级菜单只在进入时构造。批量迁移另核对来源及成员，防止旧估算套用到新选择。

作者评分按作者 ID 排队，记录最近确认值。作者列表查询等待在途改分结束，读取期间又发生改分时丢弃中间快照并重读。保存结束只重画仍持有同一个作者对象的当前列表。不能只比较列表请求序号，同范围静默刷新失败时，旧行仍需撤销未保存的分值。滚动或按评分重排后，离开视口但仍在预渲染区的行必须让出键盘焦点。
