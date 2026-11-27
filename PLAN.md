# PLAN — 待实现清单

记录于 2026-11-27；同日修订：**已完成条目已删除归档**，细节全部在 git 历史里
（关键提交：`16ef7f5` `cdd2ff2` `d6d1cb1` `0373b67` `a7bf203` `48a3d9c` `a20a4c3` `4a76c52` `47eb9f1` `3563288`）。
本文只留「还剩什么」。开工前先核对代码现状（行号会漂移，按函数名/选择器找更靠谱）。

## 已完成（索引）

- ✅ **1 / 3 / 4 / 5** 标签面板：换一批、设置折叠、隐藏流行度标签、评分数字按钮行 — `16ef7f5`
- ✅ **2** 快速通道不被限流暂停挡住 — `cdd2ff2`
- ✅ **6** 后端配置面板（主体）— `0373b67` / `a7bf203`；遗留小项见下方「待办零项」
- ✅ **7** 收藏同步搬进前端 — `0373b67` / `a7bf203`；中断语义与总账核对见 `4a76c52`
  - **已知限制（长期有效）**：收藏改可见性（私密↔公开）不改变收藏时间，增量只翻头部永远够不到；
    增量无法解决，只能靠定期全量。总账核对会在缺口大时提示。
- ✅ **9** GPL 版权声明头 — `d6d1cb1`（版权行：静瑶 (Dwscdv3)）
- ✅ **11.3** 界面设置搬到服务端 `data/viewer-settings.json` — `47eb9f1`（决定：不做 localStorage 迁移）
- ✅ **13** 失效作品自动标记 + 四档细分 + 占位元数据修正 + D1 回归修复 — `48a3d9c` / `a20a4c3`
- 🔶 **8** 全量改名：显示文案（bin 键 / 横幅 / bat 抬头 / description）已改完，**剩目录改名**（见第 8 条）
- 🔶 **11** 启动改造：11.3 已完成，**剩 11.1 / 11.2 / 11.4 / 11.5**
- 🔶 **12** 本地请求塞车：三个错位已修，剩两件（见第 12 条）
- ⏳ **10** README 重写：未做
- 🕗 **14** 从网络补全失效作品数据：远期，可能不做

---

## 8. 全量改名（剩余：目录改名）

**已改完**（历史见 git）：`package.json` 的 `bin` 键与 `name`、cli 横幅、四个 `.bat` 抬头、
`package.json` description、`index.html` 标题。

**剩余：目录改名 `pixiv-export/` → `dollery/`**

- 纯文件系统操作，不产生 commit；git 仓库跟着目录走。
- 已确认工作区没有别的东西依赖绝对路径（bat 用 `%~dp0`；`config.json` 里是相对路径）。
- `.workbuddy/memory/*.md` 里记的全是旧路径，改名后一起更新。
- Windows 上先关掉查看器和编辑器，目录被占用会改不动。

**不能改**（数据格式签名，改了等于一次数据迁移）：`store.mjs` 的 `pixiv-export/2`、
`bookmark-tags.mjs` 的 `pixiv-export/tags/1`、`guard.mjs` 的 `pixiv-export/guard/1`。
真要统一口径，做法是「读的时候新旧都认、写的时候写新值」，跑一段时间再删旧分支——
**不要在改名这一轮顺手做**，单独立项。

**不建议动**：`README.md` 里的 `pixiv-export`（用户自己维护，见第 10 条）、`data/` 内容、git 历史。

---

## 10. README 重写：免责声明 + 封号风险 + Credit

**背景**：仓库已公开（<https://github.com/Dwscdv3/Dollery>）。抓取类工具公开后可能招来站点 ToS 层面的投诉；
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

**顺带**：README 里还有 3 处 `pixiv-export`，按约定没动过，重写时一并处理。

---

## 11. 启动方式改造（剩余：11.1 / 11.2 / 11.4 / 11.5）

背景事实：`viewer.bat` 有一条硬规矩——**bat 里不能出现中文**（cmd 用系统 ANSI 代码页，UTF-8 会乱码），
中文输出一律交给 Node；全仓没有退出逻辑，关掉窗口后 node 进程还活着（孤儿问题，11.5 治它）。

### 11.1 只留一个启动器

- 目标：一个脚本同时起后端 + 前端，并改名。
- 依赖已满足：第 7 条（前端同步）已落地，`sync.bat` 可以删；`download.bat` 已被右栏「全部下载」替代；
  `status.bat` 的信息要在界面里找到对应展示（`/api/stats` 已有大部分）。
- 名字：建议 ASCII（`dollery.cmd` / `start.cmd`）。中文文件名在 NTFS 上没问题，但 `chcp 65001` 和中文路径
  混用是现成的坑，少一个变量少一次排查。
- 文件内容必须保持纯 ASCII，中文提示一律由 Node 打印。
- 若最终入口换成托盘 exe（见 11.4），用户双击的就是 `Dollery.exe`，**启动脚本可以一个都不留**；
  仓库里只保留 `build-launcher.cmd` 用来编译（那是构建入口，不是启动入口）。

### 11.2 启动方式可配置

`config.json` 增加 `launch` 段：

```json
"launch": {
  "browser": "edge-app",
  "open": true,
  "port": 7788
}
```

- `browser`：`edge-app`（现状，无地址栏，像原生程序）/ `default`（系统默认浏览器普通标签页，
  Windows 用 `start "" url`，macOS `open`，Linux `xdg-open`）/ `chrome-app` / `none`（只起服务，用户自己开）。
- `open: false` 与 `browser: none` 的区别要说清：前者是不自动打开但仍按 browser 记偏好，后者是彻底不管。
  （二选一即可，别两个都留，容易歧义。）
- `port`：现在 `BASE_PORT = 7788` 写死，占用时自动 +1，但用户无法指定。
- 这块直接并进第 6 条的配置面板，加一个下拉就够，不要另立接口。

### 11.4 托盘 GUI（Windows 优先）

**需求**：Windows 上以托盘形式常驻，点一下能「打开前端 / 查看标准输出 / 退出」。
VBS 只藏得住窗口，藏不住「日志没地方看」和「没法退出」这两个真问题；
托盘三件事一次解决，图标本身就是状态灯。

**技术选型**

| 方案 | 依赖 | 体积 | 代价 |
|---|---|---|---|
| **C# 单文件 exe**（WinForms `NotifyIcon`） | 系统自带 .NET Framework 4.x 的 `csc.exe` | ~20KB | 只能 Windows；但零安装、启动快、能直接管子进程和 stdout |
| PowerShell + WinForms | 无 | 0 | 执行策略可能拦；启动约 1 秒；图标闪；异常难查 |
| Electron / Tauri | 重 | 50–150MB | 与「不起框架、不打包」的取向直接冲突 |
| Node 原生模块（`systray` 等） | npm + node-gyp | 小 | 为个图标引入 C++ 构建链，不值 |
| 服务化（nssm / winsw） | 第三方 exe | 小 | 没有托盘，退出只能命令行 |

**倾向 C# 单文件 + `/target:winexe`**：唯一能同时做到「无控制台、托管子进程、抓 stdout、三动作齐全」
又不引入构建依赖的路子。`C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe` 每台 Windows 都有。

**launcher 与 node 的契约**（这条是关键，别让两边互相猜）

- launcher 用 `--no-open` 起 node，接管 stdout / stderr。
- node 起来后打印一行机器可读的握手：`[launch] url=http://127.0.0.1:7788`。
  **端口可能因占用自动 +1，所以 URL 必须由 node 给出**，launcher 不许自己拼。
- 抓到这行才算启动成功，然后按 `launch.browser` 决定怎么开（`default` = `Process.Start(url)`）；
  抓不到就当启动失败，图标标红 + 气泡里贴最后几行 stderr。
- 退出：往子进程 stdin 写一行 `shutdown`（见 11.5），等它自己退；30 秒不退才 `Kill` 兜底。

**三个动作**：打开前端（URL 来自握手行）；查看标准输出（环形缓冲 + `logs/viewer.log`，
弹小窗实时 tail）；退出（stdin 指令，不提供 HTTP 接口）。

**跨平台**：先只做 Windows。launcher 职责卡死在「起进程 / 读握手行 / 收输出 / 三个动作」，
接口留清楚即可；macOS（`NSStatusItem`）和 Linux（libappindicator）以后按需补。

**要接受的代价**：多一个需要维护的 C# 文件；多一步编译（仓库放 `build-launcher.cmd`）。
**分工说明**：助手环境禁止调用 `csc.exe`，所以 `.cs` 源码和编译脚本由助手写，
**编译与实机验证必须由用户执行**（双击 `build-launcher.cmd`）。

### 11.5 优雅退出（不加 HTTP 接口）

**已定**：不新增 `/api/shutdown`。收尾走 `process.on` + 标准输入通道，托盘点「退出」不许硬杀。

**三个触发源**
- `SIGINT`：控制台里 Ctrl+C。现在没有 handler，是硬杀——队列里的任务会丢，日志可能断在半截。
- **stdin 指令**：launcher 退出时写一行 `shutdown\n`；node 读 `process.stdin`，收到就走优雅退出。
  零端口、零接口、跨平台。
- **stdin EOF**：父进程被杀或崩溃，管道自动关闭，node 收到 `end` 跟着退。
  这顺带治好孤儿问题：关掉窗口后 node 还在跑、端口一直占着。

**为什么不能用「别的进程发 SIGINT」**：Windows 上 `process.kill(pid, 'SIGINT'/'SIGTERM')` 会被忽略，
实际执行的是 `TerminateProcess`。原生路子 `GenerateConsoleCtrlEvent` 要 C# 侧 P/Invoke、
独立进程组，还容易闪黑窗。**结论：SIGINT 只用于「自己在控制台按 Ctrl+C」，跨进程退出走 stdin。**

**收尾顺序**（对着现有模块来）
1. 停止领取新任务：`queue.running = false`；正在跑的迁移任务置 `stopRequested = true`。
2. **解除 pacer 的等待**：`state.pacer.skip()`，让还没发出去的请求不再干等（否则「优雅退出」可能等几十分钟）。
   只解除「等待」，**不打断已经在跑的任务**——正在压制的 `magick` 要让它写完，否则产出破图（见下）。
3. 等极短的临界区落地：`tag-groups` / 书签编辑的原子写（tmp + rename），等 Promise 兑现即可。
4. `server.close()`，让 `/api/*` 的连接自然结束。
5. 打印 `[launch] bye`，让 launcher 确知是「软退」而不是崩溃。
6. `process.exit(0)`。

**退出时队列里剩下的任务**
- 在途任务（最多 `QUEUE_CONCURRENCY` = 2 个）等它跑完，别打断——`downloadSinglePage` 用 magick 直接写目标
  `.avif`（不是 tmp + rename），途中被杀会留下**截断的坏图**。
- `pending` 里的任务直接丢弃，但要把数量打出来（`[launch] 丢弃 N 个待办`）。
- **暂不做队列持久化**：重建成本很低（再点一次「全部下载」，已下的会跳过），持久化的版本兼容不划算。
  以后批量经常几千条时，再考虑「快照式恢复」（只存 pid + mode）。
- **启动时清空 `images/.tmp/`**：单页路径下载的原图不删，可能残留（每张几百 KB 到几 MB）。

**握手而非秒表**
- node 收到退出请求立刻打印 `[launch] shutting-down`，收尾完打印 `[launch] bye`。
- launcher **等 `bye` 那一行**；兜底上限 30 秒，真到 30 秒还没 `bye` 才 `Kill`。
- **正常路径不允许出现 `Kill`**，这条要写进注释里。

---

## 12. 本地请求「塞车」（剩余两件）

**已修**（历史见 git）：`ensurePage` 改 `fetchPageNow` 走快速车道、头像 `fast` 补齐、
头像占位改 `no-store` 并异步补抓。

**待定**
- `/api/description/:pid` 未命中时同步等 pixiv（fast 车道，串行）。滚动时一屏十几张卡同时请求，
  浏览器对同 origin 只有 6 个连接，被占满后 `/api/records` 和已缓存缩略图只能排队。
  候选做法：① 未命中立即返回空 + 后台补抓 + 前端稍后重试；② 静态/图片换第二个端口，把连接池分开。
- 队列 worker 里 `task.page !== undefined` 的分支已是死代码（单页不再入队），可择机清掉。

---

## 14. 从网络补全失效作品的数据（远期，可能不做）

**想法**：作品在 pixiv 上被删后，本地剩下的只是占位元数据（`-----`）加自己打的收藏标签。
能不能从别处把标题、作者、标签、甚至图片找回来？

**能想到的线索**
- 网页存档：Wayback Machine、archive.today —— 按 `https://www.pixiv.net/artworks/<pid>` 查
- 搜索引擎：按 pid 或记忆里的旧标题搜，看有没有转载页留下标题与作者
- 以图搜图：图还在的话，反查服务（SauceNAO / ascii2d / Danbooru）有可能找到原作者与原始出处
- pixiv 自己的接口：`/ajax/illust/<pid>` 已确认返回的是占位值，没有别的内部入口可试

**为什么说「可能过于开放」**（这条比技术难，先想清楚再动手）
- 要抓的全是第三方站点，各有各的 ToS，和本项目「只碰自己账号有权访问的收藏」这条边界直接冲突。
- 图片版权仍属原作者。作品从 pixiv 撤下，很多时候正是作者不想它继续流传 ——
  自动去别处把图捞回来，在伦理上站不住，至少不该做成默认行为。
- 匹配不可靠：标题和标签能对上，图未必是同一张（改图、转载、盗投）。**错配比缺失更糟**，
  它会让本地数据从「确定的缺失」变成「可疑的完整」。

**如果真要做，只做半自动**
- 失效作品上加一个「查找」按钮 → 用 pid 拼好 Wayback / archive.today / 搜索引擎的链接，新窗口打开。
- 用户自己判断，看到可信的就手动把元数据贴回来（配一个「从剪贴板导入」省点事）。
- **不做自动抓取、不做批量回填**：一旦做成流水线，这工具就变成为第三方站点准备的一台抓取机器。

**难度估计**：元数据还有点希望（存档页里通常留得住标题和标签），图片基本没戏 ——
存档服务很少存 pixiv 原图，镜像站普遍防盗链带时效签名。所以即使做，也别承诺「能把图找回来」。

先摆着。真要做的时候重新评估一遍，尤其是伦理那条。

---

## 待办零项（复核 / 确认类）

- **配置面板 12 个标「暂未接入」的字段复核**：第 7 条已落地，凡同步会用到的都要改回 `live` 或 `restart`，
  界面文案跟着换——`pageSize.*` / `maxPagesPerRun` / `includeNovels` / `bookmarkTags.*` /
  `download.dir` / `download.keepOriginal`（`output.*` 仍只有命令行在用）。别忘了。
- **`ai.*` 5 个字段**：面板里标「功能未实现」并锁住输入框（全仓无人读取，占位）。
  `config.example.json` 里也没有 `ai` 段说明，与 `launch` 段（11.2）一起补进模板。
- **README**：由用户自己维护；第 10 条的免责/Credit 要不要写进去、什么时候写，先问。

---

## 命名（已定的记录，不是待办）

- **中文名：色廊**。取「画廊」之形，换「画」为「色」；「色」中文指颜色、日文兼「色气」，双重贴合。
- **Logo：直接用汉字「廊」**，不做图形化。
- **英文名：Dollery**。`doll`（人偶）+ `-llery`（场所后缀），读作 DAH-ler-ee。
- **冲突已知情接受**（2026-11-27 查证）：npm 包名与 GitHub 均无冲突；`dollery.com` 是美国人偶店，
  撞的是实体商号不是软件项目。真收到异议再改名，备选 `Dollerie`。
- **中英分工**：界面标题「色廊」/ 副标题 `Dollery` / 目录名与包名 `dollery`。不做音译。
- **开源范围**：已开源 —— <https://github.com/Dwscdv3/Dollery>，许可证 `GPL-3.0-or-later`。
- **注意**：`package.json` 的 `private: true` 保留，它只用来挡住误 `npm publish`，不表示「不公开」。
- **未动**：仓库目录名（见第 8 条）。

---

## 通用注意

- **配置项尽量热更新**（用户定的方向）：现在标「需重启」的（`proxy` / `intervalMs` / `userId` /
  `cookie` / `cookieFile` / `download.imageIntervalMs`）以后都要往「立即生效」上靠：
  - `intervalMs`、`imageIntervalMs` 好办 —— 给 `RateLimiter` 加 `applySettings()`，改字段即可；
  - `proxy` 次之 —— 每次请求都从 client 的 agent 上取，可以重建 agent 而不重建 client；
  - `cookie` / `userId` 要重建 client（连带限速器与 pacer 引用），改起来牵连多。
  - 实在不好热改的，**等托盘 daemon（11.4/11.5）做好后自动重启后端**，不要让用户自己去点重启。
    自动重启的前提是 11.5 的优雅退出能真的收尾干净（队列、原子写、pacer）。
- 改前端记得同步 `index.html` 里的 `app.js?v=` / `style.css?v=`。
- 改 `viewer/server.mjs` 或 `src/*` 要重启查看器。
- `config.example.json` 是给人抄的模板：`config.json` 结构有变动时要跟着更新。
