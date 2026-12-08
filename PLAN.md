# PLAN — 待实现清单

记录于 2026-11-27。
2026-12-08：27~31 用户实测通过，正文删掉、收进索引；32（补齐作者头像）代码完成、待实测；
「所有关注用户的作品」从远期提成第 33 条（顶栏放一枚「只看关注」，作者面板那颗撤掉，
且并入「存为默认」）；新增第 34 条（「存为默认」的星号改大头针）。
2026-12-07 追加过五条：27 作者头像即时显示 / 28 未评分按 5 分档排期 /
29 切筛选后定位作者 / 30 动图与小说缩略图 / 31 简介刷新按钮与三态。
2026-12-03 清理过一遍：**已完成条目的正文全部删掉**，只在下方索引里留一行摘要 + 提交号，
细节看 git 历史。已经做完的事不必再占地方，更不该留着一套作废的路径去误导后来的人。
本文只留「还剩什么」与长期有效的约定。开工前先核对代码现状 ——
行号会漂移，按函数名 / 选择器找更靠谱。

## 已完成（索引）

- ✅ **1 / 3 / 4 / 5** 标签面板：换一批、设置折叠、隐藏流行度标签、评分数字按钮行 — `16ef7f5`
- ✅ **2** 快速通道不被限流暂停挡住 — `cdd2ff2`
- ✅ **6** 后端配置面板（主体）— `0373b67` / `a7bf203`；遗留小项见「待办零项」
- ✅ **7** 收藏同步搬进前端 — `0373b67` / `a7bf203`；中断语义与总账核对见 `4a76c52`
  - **已知限制（长期有效）**：收藏改可见性（私密↔公开）不改变收藏时间，增量只翻头部永远够不到；
    增量无法解决，只能靠定期全量。总账核对会在缺口大时提示。
- ✅ **9** GPL 版权声明头 — `d6d1cb1`（版权行：静瑶 (Dwscdv3)）
- ✅ **11** 启动改造：11.1 单一入口 / 11.2 launch 配置 / 11.3 设置搬服务端 / 11.4 托盘 / 11.5 优雅退出
  —— `ff29d76` / `47eb9f1` / `4f41157` / `57aca56`。托盘 `PERView.exe` 已实机验证
  （打开前端 / 查看输出 / 重启后端 / 退出），旧入口 `open-app.bat` + `open-app.mjs` 已删，
  `PERView.cmd` 留作无托盘时的备用入口。`build-launcher.cmd` 编译产物落在仓库根的 `PERView.exe`（已 ignore）。
- ✅ **13** 失效作品自动标记 + 四档细分 + 占位元数据修正 + D1 回归修复 — `48a3d9c` / `a20a4c3`
- ✅ **17** 右键菜单：网格封面 / 作品页大图 / 详情面板三处共用一套，复制 PID、pixiv 链接、图片（位图转 PNG
  写剪贴板）、作品信息、本地文件路径，加「在文件夹中显示」— `ab82a56`
- ✅ **无编号（11-28 ~ 11-29）** 配置项除端口外全部热更（`9b3a04f`）；队列改按页计数 + 全部下载按磁盘实况判断（`abe671e`）；
  简介转义修复（`79ef665`）；简介从 `.cache` 迁进 `data/`（`4151368`）；媒体区拆成「详情滚动区 + 媒体条」两块（`e554f08`）
- ✅ **16** 媒体双版本：原图/压缩双版本、原图优先、按需补齐、按质量重压；
  批量补齐原图（右栏，带进度与停止）与存储清理（单作品删原图/压缩/全部 + 右栏批量清原图）
  —— `86e5bd9` / `1387dae` / `b12c857` / `09e2658`
- ✅ **14** 失效作品的网络补全：改为「搜索菜单」——大图无图时给 Google / Bing / Danbooru（source: 反查）/
  E-Hentai / Wayback / archive.today，关键词 pid + 标题 + 作者；只开页面，不自作主张抓取
- ✅ **15** LLM 翻译：Google AI Studio 官方 SDK（@google/genai），默认 gemma-4-31b-it；
  手动翻单条，标题 + 简介，输入输出都是结构化 JSON（按段对齐，一次调用不额外拆分）；
  标题固定「原文 + 译文」对照，简介是原文/译文/对照三档 + 逐段穿插的卡片，另有「删除翻译」；
  译文写进 data/ 永久保留，原文改动标「原文已变」
- ✅ **无编号（11-29）** 动图 ugoira → AV1/MP4：SVT-AV1 preset 6、CRF 45 可调、保留 zip 可配置，
  详情页内嵌循环播放，右栏可批量编码
- ✅ **无编号（11-29 下午）** 编码队列上界面：右栏新增「编码队列」区块（正在压/编的是哪一页、排队数与构成、
  完成/失败、停止）；媒体维护新增「补齐压缩」（有原图没压缩的页按 `config.download.avifQuality` 逐页进编码队列）
  与「清理 zip」（只删已有视频的那些），并补了独立的「停止维护」（补齐原图在下载队列里，走新加的
  `POST /api/media/backfill/stop`）；媒体统计拆成静态图（原图 / 压缩 / 缺原图 / 缺压缩）与动图（zip / 视频）两段。
  清理原图的筛选条件复核过：`hasCompressed && hasOriginal` 同时成立才进列表
- ✅ **无编号（11-29 傍晚）** 任务进度 + 动图编排归后端：
  · `GET /api/progress`（下载按 Content-Length、压缩按 `magick -monitor` 的行数、动图按 `ffmpeg -progress`
  的 out_time_us）；详情页用更轻的 `/api/media/:pid/:page` 里的 `task` 字段，进度条有真比例时变定长
  · 右栏「编码队列」显示当前这一条的百分比（整批进度仍在「媒体维护」那行）
  · `POST /api/ugoira/prepare`：缺 zip 就下、有 zip 就排队编码、有视频直接回 ready，
  前端不再自己编排「先下再编」，只问一句然后看 `/api/ugoira/info` 的状态
  · 实测：`magick -monitor` 每行一条「600 of 1200, 50% complete」，stderr、约 1% 开销；
  项目 ffmpeg（`C:\Standalone\ffmpeg.exe` 6.0）的 `-progress pipe:1` 给 out_time_us，20 帧实测 0 → 0.99 → 1

- ✅ **22** 无筛选视图禁用「按收藏顺序排序」，回退发布日期倒序 + 记忆值恢复
- ✅ **23** 作者行三点 / 右键菜单（立即更新 / 打开主页 / 复制 UID）+ 多行 tooltip
- ✅ **25** 抓取作者作品后列表不更新：内存池每抓完一位就增量吸收
- ✅ **8** 全量改名 PERView：目录 / 包名 / 启动器 / 格式签名 / 文件名保留大小写
  — `9bab9eb` / `7e6a72e`（界面只显示「色廊」）/ `3fe644e`（.cmd 按 GBK 存）/ `1b6d177`（大小写）
- ⏳ **10** README 重写：未做
- ✅ **18** 多账号切换：`data/<uid>/` 分目录 + 账号库 + 右上角切换 + 首次启动自动迁移
- ✅ **20** 并发写把收藏 JSON 写坏 — `b339ca0`（唯一临时文件名）
  - 当轮加的全局写锁已在 `6a075e1`（内存是唯一真相）里删除：不再有「读改写」，
    锁失去意义。现在同进程内同一文件由内存层的写中标志串行，跨进程问题随命令行一起消失。
- ✅ **21** 作者浏览：收藏降级为筛选条件、作者抓取、作者评分与后台调度 — `720e0eb`
  - 「作者页」= 作者筛选（只选作者时显示该作者全部作品，含未收藏）；没有独立页面栈。
  - 数据层换 SQLite；抓取按作者原子提交；调度每 5 分钟一轮、每轮最多 3 位。
  - 剩一项：用户实机点一遍 —— 见「待办零项」。
- ✅ **12** 本地请求塞车：简介未命中改为「立刻回 `pending` + 后台补抓 + 前端重试」；
  队列里那段 `task.page` 死代码复核时已不存在（`laneWorker` 只按 `kind === 'ugoira'` 分两支）
- ✅ **无编号（12-01 晚）** 删除命令行界面，只保留查看器 API（`85fdd02`）
- ✅ **无编号（12-01 晚）** 数据改为「内存唯一真相 + 定时落盘」（`6a075e1`）
  （遗留：同步与标签同步「读在前、写在几分钟后」仍可能被盖掉 —— 见「待办零项」）
- ✅ **19** 点进作品页时，队列里本作品的页被**倒序**提到队首 — `720e0eb`
  - 改为「扫一遍待办、整批 splice 到快速车道队头」：新缺页与提升上来的老页合成一批、按页码升序；
    顺序逻辑抽到 `src/queue-order.mjs`（`insertBatch` / `spliceOut` / `mergeHeadPages`），自测 4 项覆盖
- ✅ **27** 作者头像即时显示：`/api/avatar/` 未命中先等 `ensureAvatar` 最多 2.5 秒，占位带
  `X-Avatar: pending`、命中带 `ready`；前端占有位再按 1.5 / 3 / 6 秒退避探测，就绪后换 URL 重取
  — `a5f2115` / `50679db`（12-08 实测通过）
- ✅ **28** 未评分按 5 分档排期：`effectiveScore()` 归一，惩罚 ×3.375；`ARTIST_SCHEDULE_VERSION` 3 → 4
  启动重排存量 — `a5f2115`（12-08 实测通过）
- ✅ **29** 切来源 / 类型后左栏定位到选中作者：`loadSidePanel({ locateAuthor })` 只挂 `toggleFilter`，
  静默刷新不滚 — `50679db`（12-08 实测通过）
- ✅ **30** 缩略图判据 640 → 512（640×900 的小说封面不再被跳过）；动图首帧按需抽帧、
  批量补齐把 `<pid>_ugoira` 也算一类目标 — `a5f2115`（12-08 实测通过）
- ✅ **31** 简介三态 + 刷新按钮：`illustComment || description`、失败只记 `descFailed`、
  `POST /api/description/{pid}/refresh` 非空有效才写库 — `a5f2115` / `50679db`（12-08 实测通过）
- ✅ **32** 补齐作者头像：全部作者、不带 `full=1`、查无此人记 `data/avatar-missing.json`
  — `a5f2115` / `50679db`（代码完成，**待实测**）

---

## 10. README 重写：免责声明 + 封号风险 + Credit

**背景**：仓库已公开（<https://github.com/Dwscdv3/pixiv-PERView>）。抓取类工具公开后可能招来站点 ToS 层面的投诉；
而「封号」是这个项目最真实的风险，应该在显眼处讲清楚，而不是藏在配置说明里。

**要写的内容**（草稿，措辞由用户定）
- **非官方**：与 pixiv / ピクシブ株式会社 无任何关联，未获其授权或认可。
- **自动化访问可能违反服务条款**，后果由使用者自行承担。
- **封号风险**（重点）：本项目会用自动化方式访问 pixiv。已内置的防护 —— 站内信巡检 + 「过度访问警告」检测 +
  每日下载额度、概率触发的随机长休息（pacer，默认平均每个请求多等约 5 秒）—— 只是**降低**触发概率，
  **不保证**不触发。账号风险永远是概率问题，不是「开了防护就安全」。
- **边界**：不做验证码 / 风控 / 付费内容的绕过；只处理**自己账号有权访问**的收藏；
  不要用于批量抓取他人内容或再分发作品。
- **免责**：作者与贡献者对账号受限、数据丢失、法律后果不承担责任。
  （与 `LICENSE` 里的 GPL 无担保条款一致，README 只是写人话版。）

**Credit 一节**（用户已指定内容，写 README 时带上）

```
- 静瑶 (Dwscdv3)
- DeepSeek
```

**位置**：`## 免责声明` 放在「这是什么」之后，太靠后等于没写；`## Credit` 按惯例放文末，不用抢眼。

**现状**：旧 README 已删除（`7873aad`，内容与实际不符），所以这次是从零写，没有改名残留要处理。
`LICENSE` 仍在仓库根，GPL-3.0-or-later。

---

## 待办零项（复核 / 确认类）

- **README**：由用户自己维护；第 10 条的免责 / Credit 要不要写进去、什么时候写，先问。
- **21 的实机验收**：剩下「左栏抓取进度与暂停、点开作品看队列顺序」这一遍。数据层有自测
  （`src/queue-order.mjs` 四项），手感只能靠眼睛。
- **32 的实机验收**：「补齐作者头像」只跑过代码与自测，没在真机上点过一次完整批次
  （3312 位作者、已缓存 748 位）。重启后点一下，看缺口数字会不会自己往下掉。
- **标签同步「读在前、写在几分钟后」（未立项）**：`runSyncJob` 拿开跑那一刻的
  `state.docs.recordsOf()` 当底稿，翻完几十页再整份 `replace()`；这几分钟里边看边改的标签 /
  评分 / 新收藏会被无声抹平。修法二选一：① commit 只写真正变了的 pid（`applyDelta` 已支持
  `pids`）；② 锁内重读 + 按 pid 三方合并，但要先定「本地 / 远端谁赢」。要么单开一条，要么一直放着。

---

## 命名（已定的记录，不是待办）

- **中文名：色廊**。取「画廊」之形，换「画」为「色」；「色」中文指颜色、日文兼「色气」，双重贴合。
- **Logo：直接用汉字「廊」**，不做图形化。
- **英文名：PERView（2026-12-02 最终定稿，保留大小写）**。此前用过的 `Dollery` 弃用，
  原因是要一个更好搜、也更贴合「Pixiv 本地浏览」的名字；仓库加 `pixiv-` 前缀便于搜索。
- **中英分工**：目录名 `pixiv-PERView` / 包名 `PERView` / 仓库名 `pixiv-PERView`；
  界面上**只说中文名「色廊」**。
- **中文界面只显示中文名（2026-12-02 用户要求）**：页面标题、托盘、窗口标题、消息框都不再
  写 `PERView`，英文名只作为目录 / 包名 / 仓库名存在。将来做多语言时，按语言切换名字，
  中文只给「色廊」，不做「色廊 · PERView」并排。
- **大小写**：文件名、格式签名、包名、`sessionStorage` 键一律 `PERView`（保留大小写）。
  包名用大写不符合 npm 惯例，但 `private: true` 不发布，用户 2026-12-02 明确要求统一。
- **开源范围**：已开源 —— <https://github.com/Dwscdv3/pixiv-PERView>，许可证 `GPL-3.0-or-later`。
- **注意**：`package.json` 的 `private: true` 保留，它只用来挡住误 `npm publish`，不表示「不公开」。
- **目录与签名**：目录已改为 `pixiv-PERView`，格式签名统一 `PERView/*`（见索引第 8 条）。

---

## 26. 小说阅读器：pixiv 小说记法解析与插图渲染

**背景（2026-12-06 调研）**：本地 206 篇小说正文里，24 篇带插图标记（13 篇
`[uploadedimage:]`、12 篇 `[pixivimage:]`，单篇最多 8 张 / 6 处）。现在 `openReader()`
用 `textContent` 直接显示，标记原样露在正文里，图一张都不显示。目标是把正文里的
标记渲染成插图、分页、章节目录、内外链和注音，插图尽量离线可看。

### 26.1 官方文档：有，且是完整的

pixiv 帮助中心有官方条目「小説作品の本文内に使える pixiv 小説記法の特殊タグとは？」：

- JA：<https://www.pixiv.help/hc/ja/articles/235584168>
- ZH：<https://www.pixiv.help/hc/zh-cn/articles/235584168>
- 正文可直接取：<https://www.pixiv.help/api/v2/help_center/ja/articles/235584168.json>

官方登记的全部标签（2026-12 版）：

| 语法 | 作用 | 官方说明 |
| --- | --- | --- |
| `[chapter:章节标题]` | 章节标题 | 加大加粗，阅读页左侧生成目录 |
| `[newpage]` | 分页 | 此标签之后的文字显示在下一页 |
| `[uploadedimage:上传插图ID]` | 上传插图 | 编辑器直接上传，**每篇上限 30 个** |
| `[pixivimage:作品ID]` | 引用站内作品 | **每篇上限 300 个**；他人作品需作者在「挿絵使用承認」页批准后才显示 |
| `[pixivimage:作品ID-页码]` | 引用多页作品的指定页 | 页码是**从 1 起**的页序号（本地实测吻合：`74378203` 共 2 页，`-2` 对应 `_p1`） |
| `[jump:目标页码]` | 跳转到本文指定页 | 做目录 / 游戏书用 |
| `[[jumpuri:标题 > 链接URL]]` | 超链接 | 可指向 pixiv 内外任意网址 |
| `[[rb:汉字 > 注音]]` | 注音 | 支持平假名、片假名、汉字、字母 |
| `[b:文本]` | 加粗 | 官方 2026 版新增，本地方言里暂未出现 |
| `[i:文本]` | 斜体 | 同上 |
| `[[emphasismark:文本>﹅]]` | 傍点 | `﹅` 可换成 `・`、`○` 等任意 1 个字符；简中在字下、其余横排在字上 |

**官方没有文档化的部分**：`/ajax/novel/{id}` 返回的 `images` 映射、上传插图的真实 URL
规则。这两项只能按接口实样处理（见 26.2）。

### 26.2 小说接口分析

- **端点**：`GET https://www.pixiv.net/ajax/novel/{id}?lang=zh`。需要 Cookie、Referer、
  User-Agent，返回 `{ error, message, body }`。本地走 `PixivClient.ajax()`，打开小说时用
  快速车道（`fast: true`）。
- **本地代码已用的字段**（`ensureNovel()` / `normalizeNovel()`）：`content`、`textCount`、
  `coverUrl`、`title`、`userName`、`description`、`userId`、`createDate`/`uploadDate`、
  `language`、`tags`、`xRestrict`、`aiType`。
- **第三方缓存实样**（<https://api.linpx.ink/pixiv/novel/25746285/cache>，字段可能被 linpx
  归一化）：`id`、`desc`、`tags`、`title`、`aiType`、`images`、`series`、`userId`、`content`、
  `coverUrl`、`userName`、`createDate`、`pixivLikeCount`、`pixivReadCount`、`next`、`prev`。
- **`images` 结构**（实样确认）：
  ```json
  "images": {
    "21990121": {
      "origin": "https://i.pximg.net/c/1200x1200/novel-cover-master/img/.../tei311685542711_..._master1200.jpg",
      "preview": "https://i.pximg.net/c/480x960/novel-cover-master/img/.../tei311685542711_..._master1200.jpg"
    }
  }
  ```
  key 是正文里 `[uploadedimage:21990121]` 的 ID；URL 文件名里的 `tei...` 与它**不同**，
  所以必须查表，不能从 ID 拼 URL。`origin` 实测是 1200×1200 的 master 档，预览图 480×960，
  都在 `novel-cover-master` 路径下，需要 `Referer: https://www.pixiv.net/`。
- **`pixivimage` 接口不给 URL**：只能拿 `{作品ID}` 去 `/ajax/illust/{id}/pages`，或直接用
  本地已下载的 `images/{id}_p{页码-1}.avif`。本地 15 个被引用 pid 中，1 个不在 artworks 表、
  多数页也没下载，要允许缺图占位。
- **本地现状的缺口**：`ensureNovel()` 只把 `content` 写进 `images/{pid}.txt`，`images` 映射
  直接丢掉；所以已有的 206 篇即使联网也还原不出上传插图的 URL。正文标记本身是完整的，
  不需要重下正文。
- **官方以外的兼容写法**：本地出现过 `[jump:https://...]`（把 URL 当页码用，1 处）；
  老数据里 `[[jumpuri:标题 >URL]]` 的 `>` 前不一定有空格。解析器要容错。

### 26.3 实现方案

1. **解析器（纯函数）**
   - 新增 `web/novel-markup.js`（ESM；`package.json` 已是 `type: module`，浏览器用
     `await import('./novel-markup.js')`，Node 自测直接 import）。
   - 输入正文，输出 token 数组：`text` / `image`（uploaded 或 pixiv）/ `newpage` /
     `chapter` / `jump` / `link` / `ruby` / `bold` / `italic` / `emphasis`；未知 `[...]`
     原样当文本，不吞内容。
   - 匹配顺序先图片、再分页/章节、再链接/注音、最后 b/i/em；所有 URL 参数 `trim()`。
   - 页码：裸 `[pixivimage:ID]` = 第 1 页；`-N` = 第 N 页（1 起），本地文件取 `_p{N-1}`。
   - `[jump:N]` 是页码；`[jump:URL]` 按旧写法当外链；其余当文本。

2. **数据层：把 `images` 映射留下**
   - `ensureNovel()` 拿到 `body.images` 后，只保留正文实际引用到的 ID，写侧车
     `images/{pid}.images.json`（临时文件 + rename，和现有写 txt 的原子性一致）。
   - 老小说（已有 txt、无侧车）在正文含 `[uploadedimage:` 时补抓一次详情、写侧车；
     只有 13 篇，且只在打开时触发，不做全量后台扫。
   - 不预下载图片；映射本身约 1KB/篇，磁盘可忽略。

3. **后端路由**
   - 新增 `GET /api/novel-image/{pid}/{imageId}`：
     先查 `images/novel/{pid}/{imageId}.{ext}` 本地缓存；缺失时按侧车 `origin` 下载
     （`state.imageLimiter` + `httpsGetWithRetry`，带 Referer，60s 超时），原子写盘再返回；
     侧车缺失则先补抓一次详情；失败回 404 JSON，前端显示占位。
   - `pixivimage` 复用现有 `GET /api/full/{illustPid}/{page-1}`：本地有就直出，缺页由
     `ensurePage()` 走原有下载/限速/去重链路按需补。若不想在阅读时隐式下载，可加
     `?localOnly=1` 让缺页直接 404，前端给「下载这一页」按钮（默认建议 localOnly）。
   - 上传插图的缓存目录放 `images/novel/{pid}/`；现有 `scanByPid()` 只认
     `^(\d+)_p(\d+)` / `^(\d+)\.txt`，子目录不会混进媒体统计。

4. **前端渲染**
   - `openReader()` 把 `els.rdBody.textContent = data.content` 换成 token 渲染；
     全部用 `document.createTextNode` / `createElement`，不拼 `innerHTML`。
   - 文本节点保持 `white-space: pre-wrap`（现有 `.rd-body` 已是）。图片用
     `<img loading="lazy">`；独占一行的标记渲染成块级 figure，同一行连续的多个标记
     包进 flex 行（`25746285` 末尾一行 5 张），点击开大图。
   - `[newpage]` 渲染成页分隔线 + `id="rd-page-N"` 锚点；`[jump:N]` 滚到锚点。
     MVP 不做真正的翻页器，先保留全文滚动。
   - `[chapter:]` 渲染 `<h3 id="rd-chapter-N">`，并在左侧栏生成章节目录，点击滚动。
   - `[[jumpuri:]]` 只允许 `http:`/`https:`，加 `target="_blank" rel="noopener noreferrer"`；
     其他协议按纯文本处理。
   - `[[rb:]]` → `<ruby>`/`<rt>`；`[b:]` → `<strong>`；`[i:]` → `<em>`；
     `[[emphasismark:文本>﹅]]` → `<span class="rd-em" data-mark="﹅">`，CSS 用
     `text-emphasis: filled` + `text-emphasis-position`。
   - 缺图占位：虚线框 + 「插图缺失」+ 原标记 `title`；不阻塞正文。

5. **测试（`npm run selftest`）**
   - 解析器：11 种标记逐一断言；裸 `pixivimage` 与 `-N` 的页码映射；连续多个图片；
     同行/独占一行；未知标记原样保留；`[jump:URL]` 旧写法；URL 仅放行 http/https；
     含 `<script>` 的文本只当文本。
   - 映射：只保留被引用的 `images` key；侧车读写幂等；缺侧车的判定。
   - 浏览器实测：`25746285`（8 张上传图、末尾 5 连图）、`8142868`（6 处引用）、
     `10937551`（`[newpage]`）、`16359286`（`[chapter:]`）、`62798211`（缺页占位）。
     按项目惯例用无头 Chrome/CDP 打她正在跑的实例，不重启后端。

### 26.4 待定 / 风险

- **侧车放哪**：`images/{pid}.images.json` 最省事；若以后想按账号或进 DB 再说。
  按项目约定「丢了能不能重算」——能重抓，但离线要能看，所以不能只放 `.cache/`。
- **上传图清晰度**：接口 `origin` 是 1200×1200 master，不是真正的原图；阅读够用。
  若以后要原图，需要再验证 `novel-cover-original` 路径。
- **他人作品审批**：`pixivimage` 可能被作者拒绝显示；本地有文件就显示，没有就给占位，
  不把它当错误。
- **自动下载 vs 手动**：`/api/full` 默认缺页就下，可能一次触发 6 个请求；建议阅读时
  用 `localOnly=1`，用户点占位再下载，避免打开小说就扎堆请求。
- **换行/图片分组**：`pre-wrap` 下连续图片之间的空白文本节点要清掉，否则行距会被撑开。

---

## 33. 「所有关注用户的作品」：把「只看关注」挪到顶栏，网格也认它

**背景**：作者页一次只能看一个人。用户要的是「我关注的所有人最近发了什么」。
2026-12-08 定口径：**不新开页面、也不加一组筛选**，只在顶栏单独放一枚「只看关注」开关，
点亮就只看关注作者的作品；左栏作者面板里那颗同名按钮**移除**（合成一个入口，不留两份）。

**现状**（2026-12-08 核对代码）：

- 这颗开关本身早就有了：`settings.followedOnly`（`els.followedOnly`，`web/app.js` 里跟着
  `renderFilters()` 附近的一段点击绑定）。但它**只管作者面板**：`loadSidePanel()` 拼 `&followed=1`、
  抓取范围跟着收，网格一句都不看 —— 点亮它，作品列表照旧是全部。
- 顶栏 `renderFilters()` 只画「来源」「类型」两组 + 一枚存默认的星，没有别的位置。
- 查询层已经有 `follow:` 条件（`src/query.mjs` 的 `case 'follow'`，取值 `yes` / `public` / `private`），
  关注关系由 `server/server.mjs` 的 `matchCtx.isFollowed` / `isPrivateFollow` 提供 ——
  匹配逻辑不用重写，只差把开关状态传进列表接口。
- 网格「含未收藏」的口径也是现成的：来源一个都不选 = 不筛收藏，连作品层里没收藏的都列
  （`activeSources()` 返回空）。所以「只看关注 + 来源不限」天然就是「关注作者的全部作品」。
  前提是这些作者的作品进过库 —— 没抓过的作者只有 0 件，这里**不引入自动抓取**。

**方案**：

- **顶栏给一枚独立按钮**：`renderFilters()` 末尾、星号之前，单独一枚（`.sc-btn` 样式，
  不塞进任何 `.sc-group`，靠间距和两组分开），文案「只看关注」，`aria-pressed` 跟
  `settings.followedOnly` 同步；点击沿用现有那段逻辑（翻状态 → `saveSettings()` →
  `loadSidePanel()` → `reloadAll()`）。
- **网格跟着筛**：`scopeParams()` 在 `followedOnly` 亮着时加 `follow=yes`；列表接口把它拼进
  `filterText`（拼成 `follow:yes` 交给 `compileQuery`），口径只有一处 —— 别在服务端另写一套关注判定。
- **作者面板那颗删掉**：`els.followedOnly` 的 DOM 与绑定一起移走；`loadSidePanel()` 里
  `settings.followedOnly ? '&followed=1' : ''` 不动（状态还在，只是入口换地方）。
  抓取范围、空列表提示（「没关注任何人」）继续读 `settings.followedOnly`。
- **并进「存为默认」**（2026-12-08 用户追加）：新增 `settings.filterFollowed`（布尔，与
  `filterSources` / `filterTypes` 同级），三处一起改：
  - `saveFilterDefault()` 把 `settings.followedOnly` 一并存进去，再点取消时一起清掉；
  - `filterDefaultMatches()` 加一条 `Boolean(settings.filterFollowed) === Boolean(settings.followedOnly)`，
    **「没存过」的判定也要跟着改** —— 现在只判来源 / 类型都为空就 `return false`，
    得变成「三样都空 / 关才算没存过」，否则只钉了关注开关也会永远显示未保存；
  - 启动恢复那一处（`applyDefaultFilter` 那段，链接参数优先于默认值）在 `!fromUrl` 时把
    `settings.filterFollowed` 套回 `settings.followedOnly`，再 `renderFilters()`。
  - 顺手把 `isFiltered()` 算上 `followedOnly` —— 右栏标题「当前筛选 / 全部收藏」、
    「按收藏顺序排序」的可用性都靠它。
- **不要**顺手改抓取范围的含义：开关现在收敛抓取范围的行为照旧保留，新增的只是「网格也筛」。

**验收**：

- 顶栏点亮「只看关注」→ 网格只列关注作者的作品（来源不限时含未收藏）；左栏同时只剩关注的人；
  关掉两处一起恢复原样。
- 作者面板里那颗按钮不见了，功能没丢（同一个状态、同一个入口）。
- 和作者 / 标签 / 搜索串组合不打架（撞空就照实显示 0 条）。
- 「存为默认」把开关一起记住：重开浏览器顶栏仍是亮的、网格仍是筛过的；取消默认后恢复原样。
- 重开浏览器开关状态还在（`settings` 本来就存）。

---

## 34. 「存为默认」的星号换成大头针

**背景**：2026-12-08 用户要求。星号在这套界面里容易被读成「收藏 / 评分」（卡片上就是拿星打分的），
而它的实际含义是「把当前这一组筛选钉住」—— 大头针直白得多。

**现状**（2026-12-08 核对代码）：

- `web/app.js` 的 `renderFilters()` 末尾直接拼文本：`${saved ? '★' : '☆'}`，class `sc-save`
  加 `on`，`aria-pressed` 已经是布尔值（这点不用动）。
- `web/style.css` 的 `.sc-save` 是 26×26 的透明按钮，`font-size: 13px` 只是为了放下那颗星；
  `.sc-save.on { color: #f5c542; }` 是琥珀色。
- 点击判定走 `event.target.closest('.sc-save')`，换成 SVG 之后照样命中 —— `closest()` 看元素，不看内容。

**方案**：

- 新增两个内联 SVG 常量 `ICON_PIN` / `ICON_PIN_OFF`（照 `ICON_REFRESH` 的写法，
  `stroke="currentColor"`、16×16）；已存用实心针、未存用描边针 —— **形状要能一眼分清**，别只靠颜色。
- `renderFilters()` 里把 `★` / `☆` 换成对应图标；文案留在 `title` 上
  （「把当前筛选存为默认」/「已存为默认，再点一次取消」），按钮补 `aria-label`。
- `.sc-save` 去掉 `font-size: 13px`（不再需要），`width / height: 26px` 与圆角保留；
  `.sc-save.on` 的颜色可以留琥珀，也可以换 `var(--accent)`，**看实际效果再定** ——
  别为了让针显眼，把颜色压过旁边两组按钮。
- 顶栏不能因此换行、不能挤走右侧的「共 N 项」；`app.js?v` / `style.css?v` 各升一档。

**验收**：

- 未存 = 空心针、已存 = 实心针（颜色也跟着变），hover 与现在一致；
- 点一下存、再点取消，toast 文案不变；
- 顶栏仍是一行，右侧计数没被挤。

---

## 通用注意

- **配置热更新**：除 `launch.port` 外全部即改即生效 —— `proxy` 换掉 client 的代理，
  `intervalMs` / `download.imageIntervalMs` 热改限速器，pacer / 守卫 / 同步 / 下载参数本来就在用时现读。
  端口保存后旧页面会自动轮询新端口并跳过去。
- **账号与 Cookie 不在配置面板里**：2026-11-30 起只从右上角账号菜单管，存 `.secrets/accounts.json`。
  `config.json` 里的 `cookie` / `cookieFile` / `userId` 只剩「没有账号库时的旧版兜底」，新布局下改它们没用。
- **数据与缓存的分界**：能从数据集算出来的才放 `.cache/`（现在只有 `tags-*.json` 标签列表）；
  算不出来的就是数据，进 `data/PERView.db`。简介（`description`）与译文（`title_trans` / `desc_trans` 等）
  都在 `artworks` 表里、跨账号共用；写完立刻落盘，`live-docs` 只负责写序与失败重试，不再攒批。
  以后新增字段先问一句「丢了能不能重算」；要落库就去 `src/db.mjs` 补列与映射
  （`applyDelta` 只写传进来的列，不会整行覆盖）。`src/store.mjs` 现在是老 JSON 的解析 / 差分
  与临时文件清扫，加字段不用动它。
- **下载队列的粒度是「任务」，不是作品**：`{pid, 页码}` 或 `{pid, 动图}`。
  点开一件 12 页、只下过首张的作品 = 建 11 个任务；「全部下载」也是逐页排，
  所以计数、失败、重试全部按任务走（`pendingPages` / `workers[]` / `failed` 的 key 都是 `pid#p<页码>#<版本>`）。
  别再写「作品级 done 标记」那套 —— 之前正是它把缺页盖住，导致全部下载补不上。
- **编码队列与下载队列分开**：AVIF 压缩与动图视频共用一个串行槽位（`encodeQueue`），
  下载 worker 不干 CPU 活；动图 zip 下完直接 push 进去，就是「下载后立即编码」。
- **依赖只有两个**：`@google/genai`（翻译）与 `yauzl`（解动图 zip）。`package-lock.json` 要入库，
  `node_modules/` 已 ignore。加新依赖前先问一句「标准库能不能干」。
- **AI 密钥**：配置面板留空时读环境变量 `GEMINI_API_KEY` / `GOOGLE_API_KEY`，
  面板的 API Key 一行会直接写出「当前用哪个来源、末尾四位」，避免出现「没填也能翻」的困惑
  —— 不是 Gemma 有免密钥额度，是环境变量在付账。
- **动图编码需要带 libsvtav1 的 ffmpeg 6+**：`C:\Standalone\ffmpeg.exe` 这种独立安装常见，
  而 PATH 里的可能是 ImageMagick 自带的 4.2.3（没有 SVT）。配置面板「动图 → ffmpeg 路径」可手填，
  留空会按 配置 → 环境变量 → where → 常见目录 逐个探测。
- **翻译走配置里的代理**：官方 SDK 的 `httpOptions.fetch` 换成了项目自己的 `httpsRequest`，
  否则 Node 自带 fetch 不认代理，在国内直接 fetch failed。
- 改前端记得同步 `index.html` 里的 `app.js?v=` / `style.css?v=`。
- `.cmd` 在工作区是 **GBK（936）** 编码，仓库里存 UTF-8（`.gitattributes` 的
  `working-tree-encoding=GBK`）。cmd.exe 按系统 ANSI 页解析脚本，存成 UTF-8 中文必乱码；
  改脚本时注意保存编码，别被编辑器顺手转成 UTF-8。
- 改 `server/server.mjs` 或 `src/*` 要重启查看器 —— 托盘菜单里有「重启后端」，不用重开 `PERView.exe`。
- `config.example.json` 是给人抄的模板：`config.json` 结构有变动时要跟着更新。
