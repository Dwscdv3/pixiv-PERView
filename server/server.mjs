/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * 收藏查看器的本地服务。
 *
 * 设计取向：不做框架、不打包二进制，就是「Node 起一个只监听 127.0.0.1 的 HTTP 服务 +
 * 用 Edge 的 --app 模式开一个无地址栏窗口」。这样新增体积为 0，且 AVIF 由 Chromium
 * 原生解码 —— 换成 Rust/GDI+ 方案反而要自己集成 libavif。
 *
 * 三个关键决定：
 *   1. 记录全部预加载进内存（约 1.5 万条 / 十几 MB），换掉每次请求读盘的延迟。
 *   2. 缩略图由 ImageMagick 转成短边 512 的 AVIF(q40) 并落盘缓存。全尺寸图解码太重，
 *      网格里直接铺大图会让滚动掉帧，这一步是必做的而不是优化。
 *   3. 只服务 web 目录下的白名单静态文件，且路径经过校验 —— 本地服务也不能留穿越漏洞。
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

import { sweepTempFiles } from '../src/store.mjs';
import { createLiveDocs } from '../src/live-docs.mjs';
import {
  loadTelegramSettings,
  parseChannel,
  saveTelegramSettings,
  probeTelegram,
  shareRecord as shareToTelegram,
} from '../src/telegram.mjs';
import {
  accountsInDb,
  applyDelta,
  createWriter,
  dbPath,
  artistWorkCount,
  artistWorks,
  bookmarkedPids,
  ensureArtist,
  loadArtists,
  loadPageOrigSize,
  loadPageOrigSizes,
  loadRatings,
  loadRecords as loadRecordsFromDb,
  recordPageOrigSize,
  recordView,
  UGOIRA_ORIG_PAGE,
  inTransaction,
  loadFollows,
  lastShare,
  logShare,
  loadLooseArtworksBatched,
  countLooseArtworks,
  loadLooseByArtist,
  loadPrivateFollows,
  bestArtistRating,
  publishedTimesOfArtist,
  pidsOfArtist,
  readMetaValue,
  replaceFollows,
  updateArtist,
  writeMetaValue,
  workUrlOf,
  loadSourceMeta,
  estimateVacuumSize,
  openDb,
} from '../src/db.mjs';
import { downloadRecords, downloadSinglePage, detectGone, WorkUnavailableError } from '../src/download.mjs';
import { PixivClient, normalizeIllust, normalizeNovel, novelCoverUrl } from '../src/pixiv.mjs';
import {
  BOOKMARK_TAG_LIMIT,
  BookmarkTagsFullError,
  editBookmark,
  normalizeTags,
  readEditorState,
  removeBookmark,
  setBookmarkRating,
  sourceKeyOf,
} from '../src/bookmark-edit.mjs';
import { RateLimiter, httpsGetWithRetry, httpsRequest } from '../src/http.mjs';
import { lastMagickProgress, stripMagickMonitor } from '../src/magick.mjs';
import { compileQuery, matches as matchQuery, haystackOf, invalidateHaystack } from '../src/query.mjs';
import { createTagIndex } from '../src/tag-index.mjs';
import { insertBatch, mergeHeadPages, spliceOut } from '../src/queue-order.mjs';
import { parseRatingTag } from '../src/rating.mjs';
import { createTagGroupStore } from '../src/tag-groups.mjs';
import { planTagConversion } from '../src/tag-convert.mjs';
import { createGuard, DEFAULT_GUARD } from '../src/guard.mjs';
import { acquireInstanceLock, formatBusyMessage } from './instance-lock.mjs';
import { RequestPacer, DEFAULT_PACER } from '../src/pacer.mjs';
import { withDefaults } from '../src/config.mjs';
import { buildChannels, syncTagsForChannel } from '../src/channels.mjs';
import { dueArtists, nextCheckSchedule } from '../src/artist-schedule.mjs';
import { fetchArtistWorks, resolveMode, shouldSkipArtist } from '../src/artist-fetch.mjs';
import { syncKind } from '../src/sync.mjs';
import { publishedIsoOf } from '../src/time.mjs';
import { hasUsableMeta } from '../src/placeholder.mjs';
import { createMediaStore, ORIG_EXTENSIONS, LEGACY_QUALITY } from './media.mjs';
import { encodeUgoira, resolveFfmpeg } from './ugoira.mjs';
import { translateWithGoogle, AiError } from '../src/ai.mjs';
import { htmlToText } from '../src/html-text.mjs';
import { orderRecords } from '../src/record-order.mjs';
import {
  applyUserDataDir,
  ensureUserDirs,
  migrateLegacyData,
  normalizeCookieText,
  readAccounts,
  userPaths,
  writeAccounts,
} from '../src/accounts.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const IMAGES_DIR = path.join(ROOT, 'images');
// 队列连续下载时复用同一个临时目录，由服务端负责生命周期
const TMP_DIR = path.join(IMAGES_DIR, '.tmp');
const ORIG_DIR = path.join(IMAGES_DIR, 'orig');
const THUMB_DIR = path.join(ROOT, '.cache', 'thumbs');
const WEB_DIR = path.join(ROOT, 'web');
const CONFIG_PATH = path.join(ROOT, 'config.json');

const BASE_PORT = 7788;

// 单实例锁的句柄。listen() 成功后把端口写回去，后来的进程才知道谁占着哪个端口。
let instanceLock = null;

/**
 * 判定「文件是否为可用图片」的快速门槛。
 *
 * 实测很反直觉：一张 64×64 的纯色 AVIF 只有 300 字节。收藏里存在像素画、纯色图这类
 * 极小作品，阈值一旦设成几百字节就会把它们误判成损坏、反复重下。
 * 所以这里压到 64 字节，只拦「0 字节」和「写了一半就断」这种明显情况；
 * 真正的判定交给 magick identify 完整解码（见 /api/verify）。
 */
const MIN_VALID_BYTES = 64;

const SOURCES = [
  { key: 'illustPublic', file: 'bookmarks-illust.json', label: '插画·公开', kind: 'illust' },
  { key: 'illustPrivate', file: 'bookmarks-illust-private.json', label: '插画·私密', kind: 'illust' },
  { key: 'novelPublic', file: 'bookmarks-novel.json', label: '小说·公开', kind: 'novel' },
  { key: 'novelPrivate', file: 'bookmarks-novel-private.json', label: '小说·私密', kind: 'novel' },
];

/** 作品类型全集。类型全选和不选一样是「不限」（每条记录都有类型，isFiltered 也这么算）。 */
const TYPE_KINDS = ['illust', 'manga', 'ugoira', 'novel'];

// ---- 状态 ----

const state = {
  // 当前账号：'' 表示还没识别出来
  uid: '',
  dataDir: path.join(ROOT, 'data'),
  accounts: { format: '', current: '', accounts: [], legacyMigrated: false },
  records: [], // 收藏记录，带 source 标记（与 docs 里的对象是同一批，不拷贝）
  // 作品层里有、这个账号没收藏的那些。来源筛选一个都不选时它们也算在「全部作品」里，
  // 只读：不进 docs（进来就会被当成收藏写出去），收藏之后从这份列表里搬走。
  looseRecords: [],
  docs: null, // 内存副本，落盘由它安排，见 src/live-docs.mjs
  db: null, // data/PERView.db，见 src/db.mjs
  dbWriter: null, // 预编译好的写入语句
  byPid: new Map(), // pid -> 记录，入队和队列快照里高频查
  bySource: new Map(), // sourceKey -> 记录数
  byType: new Map(), // type -> 记录数（illust / manga / ugoira / novel）
  follows: new Map(), // 当前账号关注的作者 uid -> true
  privateFollows: new Set(), // 其中「悄悄关注」的那部分（用户数据，不是作者元数据）
  followsSyncedAt: '', // 关注列表最后同步时间（ISO），调度与界面都看它
  artists: new Map(), // 作者 uid -> { artist_id, name, avatar, cursor, last_sync, next_check_at }（last_sync 兼作「抓过没有」）
  artistWorks: new Map(), // 作者 uid -> 库里已知作品数（含没收藏的）
  imageIndex: new Map(), // `${pid}` -> { pages: Set<number>, ugoira: bool }
  thumbJobs: new Map(), // 缩略图生成去重
  coverThumbJobs: new Map(), // 小说封面缩略图生成去重
  coverJobs: new Map(), // 小说封面下载去重（pid -> Promise）
  coverPending: new Set(), // 封面已下、正等编码队列压 AVIF 的 pid
  client: null,
  imageLimiter: null,
  config: null,
  guard: null, // 防封号守卫，见 src/guard.mjs
  pacer: null, // 请求节奏（随机长休息），见 src/pacer.mjs
  tagGroups: null, // 标签组，见 src/tag-groups.mjs
  // 标签倒排（tag: 语法用），见 src/tag-index.mjs。启动时按整个查询池建一次，
  // 之后跟着增删 / 改收藏标签 / 同步做增量
  tagIndex: createTagIndex(),
  media: null, // 原图 / 压缩版的索引，见 server/media.mjs
  convert: null, // 正在跑的「组内标签批量转换」任务
  // 全部作品池的后台载入进度。窗口先开、池子后灌，界面靠它显示「正在载入 N / M」。
  // loading 为 false 且 error 为空 = 池子已经完整；records 也只在那之后才含未收藏作品。
  poolLoad: { loading: false, loaded: 0, total: 0, error: '', ms: 0 },
  // 本次运行里新标成失效的 pid：前端靠它把卡片就地改成「已失效」，不用整页重载
  unavailable: new Set(),
};

/**
 * 下载队列。
 *
 * 队列里放的是「下载任务」，粒度是**一页**，不是一件作品：
 *   · 页面任务 { key: "pid#p2#avif", kind:'page', pid, page, version }
 *     version：'auto' 按配置决定存原图还是压缩版；'orig' / 'avif' 明确要哪一版
 *   · 动图任务 { key: "pid#u", kind:'ugoira', pid } —— 只负责把 zip 下下来
 *
 * 这样「点开一件 12 页、只下了首张的作品」就变成 11 个任务，
 * 进度、失败、去重全部按任务算 —— 不再有「作品级 done 标记把缺页盖住」这种坑。
 *
 * 串行是必须的：下载本身已经带着 2 秒接口限速和 1 秒图片限速，
 * 并发只会让两边互相抢配额。`queued` 同时覆盖「排队中」和「正在下载」。
 */
const queue = {
  // 两条车道各一条待办：限速器本身是串行的，两个 worker 抢同一个 queue 只会互相等，
  // 所以拆开 —— 普通车道跑批量，快速车道只跑用户当场点的（走快速请求链，不排长休息）
  pending: [], // 普通车道，按「作品页数少 → 多」排序
  pendingFast: [], // 快速车道（用户点开作品、补原图那些）
  lanes: { normal: { running: false }, fast: { running: false } },
  queued: new Map(), // key -> 任务（排队 + 进行中）
  actives: new Map(), // key -> 任务
  failed: new Map(), // key -> 错误信息
  running: false, // 任意一条车道在跑（界面 / 停止逻辑看这个）
  processed: 0, // 已完成任务数
  pagesDone: 0, // 本次运行实际落盘的页数
  pageCount: new Map(), // pid -> 总页数，用于让短作品先下
  pageJobs: new Map(), // "pid#page#version" -> Promise，按需取页的并发合并
  // 批量补原图的进度账（只统计 version='orig' 的任务）
  origTotal: 0,
  origDone: 0,
  origFailed: 0,
  origBytes: 0,
  origStartedAt: 0,
  origLastError: '',
  // 最近完成过任务的作品：前端据此把卡片从「下载中」翻成「已下载」
  recentDone: [],
  // 最近落盘的「页」：前端据此把页条 / 卡片上的缺口补上（recentDone 只有 pid，不够用）
  donePages: [],
  // 最近补齐封面 / 正文的小说：封面和正文分开报，卡片各自翻对应的状态
  coverDone: [],
  novelDone: [],
  // 刚跑完、正在「淡出」的那一行：slot -> { ...任务摘要, endedAt, gapMs }
  // 任务之间要等限速，这段时间界面把上一行慢慢淡掉，等下一行真的开始再撤掉
  ghosts: new Map(),
};

/**
 * 编码队列：AVIF 压缩与动图视频**共用一个槽位**，串行跑。
 *
 * 两者都是 magick / ffmpeg 的 CPU 活，同时跑只会互相拖慢；
 * 放在一个队列里还顺带解决了「下载完的动图要立刻开编」——
 * 下完的 zip 直接 push 进来排队，不用另开一套调度。
 */
const encodeQueue = []; // { kind:'avif'|'avif-src'|'ugoira', pid, page?, quality?, crf?, waiters[] }
const encodeJob = {
  running: false,
  stopRequested: false,
  current: null, // { kind, pid, page? }
  total: 0, // 本批共多少个（含自动排进来的）
  done: 0,
  failed: 0,
  startedAt: 0,
  lastError: '',
  // 最近完成的任务（前端拿它热刷新卡片封面，不整页重载）；封顶 40 条
  recent: [],
};

/** 媒体维护任务（批量补原图 / 补压缩 / 清理原图 / 清 zip），共用一个槽位。 */
const mediaJob = {
  kind: '',
  running: false,
  stopRequested: false,
  total: 0,
  done: 0,
  failed: 0,
  bytes: 0,
  current: null,
  // 当前这一条自己的进度（补原图是字节，其余是条目数，见 progressSnapshot）
  phase: '',
  received: 0,
  totalBytes: 0,
  startedAt: 0,
  lastError: '',
};

async function loadConfig() {
  try {
    // 必须叠默认值：config.json 里没写的段以前就是 undefined，
    // bookmarkTags 因此静默失效过 —— 文件里没这一段，开关永远关着，还看不到报错。
    return withDefaults(JSON.parse(await fsp.readFile(CONFIG_PATH, 'utf8')));
  } catch {
    return withDefaults({});
  }
}

/* ── 后端配置：字段表 / 校验 / 原子写 ────────────────────────
 * 面板由这张表驱动，前端不硬编码表单 —— 以后接 AI 翻译，只需要往表里加几行。
 *
 * effect 决定改完怎么生效：
 *   live    立即生效（pacer 参数、AVIF 质量这类运行时现读的）
 *   restart 需要重启查看器（限速间隔、代理都已烘进 client / limiter）
 */
const CONFIG_FIELDS = [
  // 启动
  { path: 'launch.browser', group: '启动', label: '打开方式', type: 'select', options: ['edge-app', 'default', 'chrome-app', 'none'], effect: 'live', def: 'edge-app', help: 'edge-app / chrome-app：无地址栏的应用窗口；default：系统默认浏览器；none：只起服务不打开。保存后托盘的「打开前端」也会立刻改用新模式' },
  { path: 'launch.maximized', group: '启动', label: '应用窗口最大化', type: 'bool', effect: 'live', def: true, help: '只对 edge-app / chrome-app 生效：窗口开出来后由启动器用 Win32 把它最大化（Chromium 的 --start-maximized 对应用窗口无效，实测忽略）。只在启动和点「打开前端」时动一次，你自己已经把窗口缩小的话不会被强行放大；直接跑 PERView.cmd 不经启动器时不生效' },
  { path: 'launch.port', group: '启动', label: '端口（被占用时自动 +1）', type: 'int', min: 1024, max: 65535, effect: 'restart', def: 7788, help: '唯一需要重启的项；重启后旧页面会自动尝试跳到新端口' },

  // 常规
  { path: 'proxy', group: '常规', label: '代理', type: 'url', effect: 'live', def: 'http://127.0.0.1:7897', help: '所有出站请求都走它；写错不如留空' },
  { path: 'intervalMs', group: '常规', label: '接口请求间隔（毫秒）', type: 'int', min: 0, max: 600000, step: 100, effect: 'live', def: 2000, help: '安全范围：Powerful Pixiv Downloader 默认 1600ms，仍有用户触发 429；本项目默认 2000ms，低于 1000ms 风险明显上升，0 = 完全不限速（不建议）' },
  // 账号与 Cookie 不在这里配：统一走右上角账号菜单（每个账号单独一份 cookie）

  // 同步
  { path: 'pageSize.illust', group: '同步', label: '每页条数·插画', type: 'int', min: 1, max: 500, effect: 'live', def: 100 },
  { path: 'pageSize.novel', group: '同步', label: '每页条数·小说', type: 'int', min: 1, max: 500, effect: 'live', def: 100 },
  { path: 'maxPagesPerRun', group: '同步', label: '每次最多翻几页（0 = 不限）', type: 'int', min: 0, max: 100000, effect: 'live', def: 0 },

  // 下载
  { path: 'download.avifQuality', group: '下载', label: 'AVIF 质量', type: 'int', min: 1, max: 100, effect: 'live', def: 50 },
  { path: 'download.thumbQuality', group: '下载', label: '缩略图质量', type: 'int', min: 1, max: 100, effect: 'live', def: 50, help: '缩略图是短边 512 的 AVIF；改质量后旧缩略图自动失效，浏览时或点「补齐缩略图」重建' },
  { path: 'download.imageIntervalMs', group: '下载', label: '图片请求间隔（毫秒）', type: 'int', min: 0, max: 600000, step: 100, effect: 'live', def: 1000, help: '参考：PPD 默认 150ms + 1 秒随机，Fanbox 版为每文件 1 秒；本项目 1000ms 已偏保守，低于 200ms 风险明显上升' },
  { path: 'download.keepOriginal', group: '下载', label: '保留原图', type: 'bool', effect: 'live', def: false, help: '开启后新下载只存原图、不压 AVIF，显示时优先原图；已有压缩版的作品可在详情面板按需补原图' },

  // 节奏
  { path: 'pacer.enabled', group: '节奏', label: '启用随机长休息', type: 'bool', effect: 'live', def: true },
  { path: 'pacer.pauseChance', group: '节奏', label: '每个请求触发休息的概率', type: 'float', min: 0, max: 1, step: 0.005, effect: 'live', def: 0.01 },
  { path: 'pacer.perRequestMs', group: '节奏', label: '每个请求换多少毫秒休息', type: 'int', min: 0, max: 3600000, step: 500, effect: 'live', def: 5000 },
  { path: 'pacer.decayMs', group: '节奏', label: '连续请求数回落间隔（毫秒）', type: 'int', min: 1000, max: 3600000, step: 1000, effect: 'live', def: 5000 },
  { path: 'pacer.minPauseMs', group: '节奏', label: '最短休息（毫秒）', type: 'int', min: 1000, max: 3600000, step: 1000, effect: 'live', def: 60000 },
  { path: 'pacer.maxPauseMs', group: '节奏', label: '最长休息（毫秒）', type: 'int', min: 1000, max: 86400000, step: 60000, effect: 'live', def: 5400000 },
  { path: 'pacer.shape', group: '节奏', label: 'Gamma 形状参数', type: 'int', min: 1, max: 8, effect: 'live', def: 2, help: '1 = 指数分布，越大越集中在期望值附近' },

  // 守卫
  { path: 'guard.enabled', group: '守卫', label: '启用防封号守卫', type: 'bool', effect: 'live', def: true },
  { path: 'guard.checkEveryFiles', group: '守卫', label: '每下载多少个文件巡检一次', type: 'int', min: 1, max: 100000, effect: 'live', def: 100 },
  { path: 'guard.checkEveryRequests', group: '守卫', label: '每多少个请求巡检一次', type: 'int', min: 1, max: 100000, effect: 'live', def: 300 },
  { path: 'guard.minCheckIntervalMs', group: '守卫', label: '两次巡检最小间隔（毫秒）', type: 'int', min: 1000, max: 86400000, step: 1000, effect: 'live', def: 200000 },
  { path: 'guard.dailyFileLimit', group: '守卫', label: '每日文件上限（0 = 不限）', type: 'int', min: 0, max: 1000000, effect: 'live', def: 2000 },
  { path: 'guard.dailyByteLimit', group: '守卫', label: '每日字节上限（0 = 不限）', type: 'int', min: 0, max: 1e12, step: 1048576, effect: 'live', def: 0 },

  // 标签
  { path: 'bookmarkTags.enabled', group: '标签', label: '同步时抓收藏标签', type: 'bool', effect: 'live', def: true, help: '几乎应该一直开着：关掉后新同步进来的作品就没有收藏标签' },

  // 动图（ugoira → AV1/MP4）
  { path: 'video.ffmpegPath', group: '动图', label: 'ffmpeg 路径', type: 'string', effect: 'live', help: '留空自动探测；必须带 libsvtav1（ffmpeg 6+ 的 full build）。PATH 里那个可能是 ImageMagick 自带的 4.2.3，没有 SVT。填绝对路径，如 C:\\Standalone\\ffmpeg.exe' },
  { path: 'video.crf', group: '动图', label: '编码质量 CRF（越高越小）', type: 'int', min: 0, max: 63, effect: 'live', def: 45, help: '0–63，默认 45。动图帧间冗余大，45 通常还看不出差别；调到 50+ 会明显省空间' },
  { path: 'video.preset', group: '动图', label: 'SVT-AV1 预设（0 最慢最好）', type: 'int', min: 0, max: 13, effect: 'live', def: 6, help: '默认 6；数字越大越快、同 CRF 下体积略大' },
  { path: 'video.keepZip', group: '动图', label: '编码后保留原 zip', type: 'bool', effect: 'live', def: true, help: '关掉后编码完成即删 zip，能省不少空间；但换 CRF 重编就得重新下载' },

  // AI（第 15 条翻译；目前只接 Google AI Studio 官方 SDK）
  { path: 'ai.provider', group: 'AI', label: '服务商', type: 'select', options: ['google'], effect: 'live', def: 'google', help: '目前只支持 Google AI Studio（Gemini API）' },
  { path: 'ai.baseUrl', group: 'AI', label: '接口地址', type: 'url', effect: 'live', help: '留空用官方地址 https://generativelanguage.googleapis.com；只在用中转时填' },
  { path: 'ai.apiKey', group: 'AI', label: 'API Key', type: 'text', effect: 'live', help: 'Google AI Studio → Get API Key。留空时读环境变量 GEMINI_API_KEY / GOOGLE_API_KEY' },
  { path: 'ai.model', group: 'AI', label: '模型名称', type: 'string', effect: 'live', def: 'gemma-4-31b-it', help: '默认 gemma-4-31b-it（Gemma 4 31B 指令版）；也可填 gemini-2.5-flash 等' },
  { path: 'ai.targetLang', group: 'AI', label: '翻译目标语言', type: 'string', effect: 'live', def: '简体中文' },

  // 分享：走 Telegram Bot API 的发送接口（不轮询，见 src/telegram.mjs 开头）
  // Token 单独存在 .secrets/telegram.json，这里只是借配置面板当输入框
  { path: 'telegram.enabled', group: '分享', label: '启用分享到 Telegram', type: 'bool', effect: 'live', def: false, help: '开启后作品右键菜单和详情页会出现「分享到 Telegram」' },
  { path: 'telegram.token', group: '分享', label: 'Bot Token', type: 'string', effect: 'live', help: '找 @BotFather 发的那个（形如 123456789:ABC…）。只写进 .secrets/telegram.json，不进 config.json，也不进仓库' },
  { path: 'telegram.channel', group: '分享', label: '频道', type: 'string', effect: 'live', help: '三种写法都行：@公开频道名、-1001234567890、https://t.me/c/1234567890/17。Bot 必须是频道管理员且有「发布消息」权限' },
];

/**
 * 给面板的字段表：把「密钥从哪来」塞进输入框的 placeholder。
 *
 * 服务端允许留空、退回读 GEMINI_API_KEY / GOOGLE_API_KEY，
 * 但这份信息放在说明文字里太长，写在框里一眼就能看到，也不会挤占两行。
 */
function configFieldsForClient() {
  const envName = process.env.GEMINI_API_KEY ? 'GEMINI_API_KEY' : process.env.GOOGLE_API_KEY ? 'GOOGLE_API_KEY' : '';
  const envKey = envName ? process.env[envName] : '';
  return CONFIG_FIELDS.map((field) => {
    if (field.path !== 'ai.apiKey') return field;
    // 这句描述的是「留空会发生什么」，与当前是否已填无关：
    // 填了密钥也可能是临时借用，随时清空就回到环境变量
    const placeholder = envKey
      ? `留空则用环境变量 ${envName}（…${String(envKey).slice(-4)}）`
      : '还没有可用密钥，留空会翻译失败';
    return { ...field, placeholder };
  });
}

function configGet(obj, dotted) {
  return dotted.split('.').reduce((acc, key) => (acc && typeof acc === 'object' ? acc[key] : undefined), obj);
}

function configSet(obj, dotted, value) {
  const keys = dotted.split('.');
  let cursor = obj;
  for (const key of keys.slice(0, -1)) {
    if (!cursor[key] || typeof cursor[key] !== 'object') cursor[key] = {};
    cursor = cursor[key];
  }
  cursor[keys[keys.length - 1]] = value;
}

/** 按字段表把面板传来的值收敛成合法类型；不合法就抛，由路由回 400。 */
function coerceConfigValue(field, raw) {
  const fail = (why) => {
    throw new Error(`${field.label}：${why}`);
  };

  switch (field.type) {
    case 'bool':
      return Boolean(raw);

    case 'int':
    case 'float': {
      const value = Number(raw);
      if (!Number.isFinite(value)) fail('必须是数字');
      if (field.type === 'int' && !Number.isInteger(value)) fail('必须是整数');
      if (field.min !== undefined && value < field.min) fail(`不能小于 ${field.min}`);
      if (field.max !== undefined && value > field.max) fail(`不能大于 ${field.max}`);
      return value;
    }

    case 'select': {
      const value = String(raw ?? '');
      if (!field.options.includes(value)) fail(`只能是 ${field.options.join(' / ')}`);
      return value;
    }

    case 'path': {
      const value = String(raw ?? '').trim();
      if (value.includes('..')) fail('不能用 .. 跳出项目目录');
      if (path.isAbsolute(value)) fail('请写项目内的相对路径');
      return value;
    }

    case 'url': {
      const value = String(raw ?? '').trim();
      if (!value) return '';
      try {
        const parsed = new URL(value);
        if (!/^https?:$/.test(parsed.protocol)) fail('只支持 http / https');
      } catch {
        fail('不是合法的地址');
      }
      return value;
    }

    default:
      return String(raw ?? '');
  }
}

/**
 * 序列化：顶层每个键之间留一个空行。
 *
 * 纯粹为了可读 —— config.json 是给人改的，原文件就是按「认证 / 同步 / 下载 / 节奏」
 * 分段空开的。JSON.stringify 会把所有空行吃掉，面板保存一次就变回一大坨。
 */
function serializeConfig(config) {
  const keys = Object.keys(config);
  const body = keys
    .map((key) => {
      const value = JSON.stringify(config[key], null, 2).replace(/\n/g, '\n  ');
      return `  ${JSON.stringify(key)}: ${value}`;
    })
    .join(',\n\n');
  return `{\n${body}\n}\n`;
}

/** 原子写：先写 .tmp 再 rename，别让半截 JSON 落在盘上。 */
async function writeConfigFile(config) {
  const tmp = `${CONFIG_PATH}.tmp`;
  await fsp.writeFile(tmp, serializeConfig(config), 'utf8');
  await fsp.rename(tmp, CONFIG_PATH);
}

/* ── 界面设置：跨浏览器 ────────────────────────────────────
 * 和 config.json 分开放，两者的分界不能混：
 *   config.json        后端行为（代理、cookie、节奏、守卫）—— 敏感、跟机器走
 *   viewer-settings.json 纯界面偏好（排序、列数、折叠状态）—— 换浏览器该跟着走
 *
 * 后端不解释键名。设置项随前端演进，在后端维护一份白名单只会两边打架，
 * 所以这里只保证三件事：是个普通对象、挡住原型污染、别写太大。
 */
const SETTINGS_PATH = path.join(ROOT, 'data', 'viewer-settings.json');
const SETTINGS_MAX_BYTES = 64 * 1024;
const SETTINGS_BANNED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

let settingsCache = { mtimeMs: -1, size: -1, data: {} };

/** 读设置文件。文件不存在时 exists: false —— 前端据此决定要不要把 localStorage 里的旧值推上来。 */
async function readViewerSettings() {
  let text;
  try {
    const stat = await fsp.stat(SETTINGS_PATH);
    if (stat.mtimeMs === settingsCache.mtimeMs && stat.size === settingsCache.size) {
      return { exists: true, data: settingsCache.data };
    }
    text = await fsp.readFile(SETTINGS_PATH, 'utf8');
    const parsed = JSON.parse(text);
    // 显式逐键复制：直接 { ...parsed } 遇到 __proto__ 会走 setter，等于给自己开个口子
    const data = {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [key, value] of Object.entries(parsed)) {
        if (SETTINGS_BANNED_KEYS.has(key)) continue;
        data[key] = value;
      }
    }
    settingsCache = { mtimeMs: stat.mtimeMs, size: stat.size, data };
    return { exists: true, data };
  } catch (err) {
    if (err.code === 'ENOENT') return { exists: false, data: {} };
    throw err;
  }
}

async function writeViewerSettings(data) {
  await fsp.mkdir(path.dirname(SETTINGS_PATH), { recursive: true });
  const tmp = `${SETTINGS_PATH}.tmp`;
  await fsp.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await fsp.rename(tmp, SETTINGS_PATH);
  // mtime 置 -1：下次读时重新 stat，别让缓存和磁盘错开一档
  settingsCache = { mtimeMs: -1, size: -1, data };
}

/** 写串行化：两个标签页同时保存时，串行的读-改-写才不会互相盖掉。 */
let settingsWriteChain = Promise.resolve();

function queueSettingsWrite(fn) {
  const run = settingsWriteChain.then(fn, fn);
  settingsWriteChain = run.then(
    () => {},
    () => {},
  );
  return run;
}

/** 下划线开头的是文件自身的元数据，不下发给前端（现在没有这类键，留着当约定）。 */
function publicSettings(data) {
  const out = {};
  for (const [key, value] of Object.entries(data ?? {})) {
    if (key.startsWith('_')) continue;
    out[key] = value;
  }
  return out;
}

/** 文件存在且不算明显损坏。只做大小判断，不碰内容（内容校验见 verify 流程）。 */
async function isFileUsable(filePath) {
  try {
    const stat = await fsp.stat(filePath);
    return stat.isFile() && stat.size >= MIN_VALID_BYTES;
  } catch {
    return false;
  }
}

/** 分批并发 stat，避免 1.5 万个文件同时打开句柄。 */
async function statMany(dir, names, batchSize = 200) {
  const results = [];
  for (let i = 0; i < names.length; i += batchSize) {
    const slice = names.slice(i, i + batchSize);
    const stats = await Promise.all(
      slice.map(async (name) => {
        try {
          const stat = await fsp.stat(path.join(dir, name));
          return { name, size: stat.size };
        } catch {
          return { name, size: 0 };
        }
      }),
    );
    results.push(...stats);
  }
  return results;
}

/** 扫描 images/ 目录，建立 pid -> 已下载文件 的索引。明显损坏的文件当未下载处理。 */
async function scanImages() {
  const index = new Map();
  let names = [];
  try {
    names = await fsp.readdir(IMAGES_DIR);
  } catch {
    return index;
  }

  const stats = await statMany(IMAGES_DIR, names);

  for (const { name, size } of stats) {
    if (size < MIN_VALID_BYTES) continue; // 0 字节或截断，视为没下载

    const pageMatch = name.match(/^(\d+)_p(\d+)(?:_q\d+)?\.avif$/);
    if (pageMatch) {
      const pid = pageMatch[1];
      const page = Number(pageMatch[2]);
      if (!index.has(pid)) index.set(pid, { pages: new Set(), ugoira: false });
      index.get(pid).pages.add(page);
      continue;
    }
    const ugoiraMatch = name.match(/^(\d+)_ugoira\.zip$/);
    if (ugoiraMatch) {
      const pid = ugoiraMatch[1];
      if (!index.has(pid)) index.set(pid, { pages: new Set(), ugoira: false });
      index.get(pid).ugoira = true;
      continue;
    }
    // 编码过的动图视频：有视频就算「有图可看」，即使 zip 已被清理
    const ugoiraVideoMatch = name.match(/^(\d+)_ugoira\.mp4$/);
    if (ugoiraVideoMatch) {
      const pid = ugoiraVideoMatch[1];
      if (!index.has(pid)) index.set(pid, { pages: new Set(), ugoira: true });
      index.get(pid).ugoira = true;
      index.get(pid).video = true;
      continue;
    }
    const novelMatch = name.match(/^(\d+)\.txt$/);
    if (novelMatch) {
      const pid = novelMatch[1];
      if (!index.has(pid)) index.set(pid, { pages: new Set(), ugoira: false });
      index.get(pid).novel = true;
    }
  }

  // 只有原图、还没压过的页也算「已下载」，否则界面会一直当成没图反复排队
  let origNames = [];
  try {
    origNames = await fsp.readdir(ORIG_DIR);
  } catch {
    origNames = [];
  }
  for (const name of origNames) {
    const match = name.match(/^(\d+)_p(\d+)\.([a-z0-9]+)$/i);
    if (!match) continue;
    const pid = match[1];
    const page = Number(match[2]);
    if (!index.has(pid)) index.set(pid, { pages: new Set(), ugoira: false });
    index.get(pid).pages.add(page);
  }

  return index;
}

/**
 * 从内存文档重建查询索引。
 *
 * 只有「增删记录」之后才需要调它 —— 改字段不用：`state.records` 里放的就是
 * 文档里那批对象，改哪个字段两边都看得见。这正是内存模型的全部意义。
 */
function rebuildRecordIndex() {
  const all = [];
  const counts = new Map();

  for (const doc of state.docs.entries()) {
    counts.set(doc.key, doc.records.length);
    // source 是内存专用字段，来源筛选（inScope）和统计都靠它。它只在「从库里读进来」时
    // 被显式写过一次；同步新抓回来的记录没有这个字段（normalize 只认作品层字段），
    // 不在这里补的话，它们就会从按来源筛选里整批消失 —— 只在不限视图和搜索结果里看得见，
    // 条数也比库里少。文档的 key 就是唯一真相，按它对齐一次。
    for (const record of doc.records) {
      if (record.source !== doc.key) record.source = doc.key;
    }
    all.push(...doc.records);
  }

  const typeCounts = new Map();
  for (const record of all) {
    const type = String(record.type ?? '');
    if (type) typeCounts.set(type, (typeCounts.get(type) ?? 0) + 1);
  }

  state.records = all;
  state.bySource = counts;
  state.byType = typeCounts;
  // 查询池 = 收藏 + 未收藏。来源筛选一个都不选时网格要连没收藏的一起列出来，
  // 每次请求都 concat 一遍（1.5 万条引用）不值当，索引重建时算一次。
  state.pool = all.concat(state.looseRecords ?? []);
  state.byPid = new Map(state.pool.map((record) => [String(record.pid), record]));
}

/**
 * 这次筛选该扫哪一份。
 *
 * 来源一个都不选 = 「不限」= 连作品层里没收藏的那些一起；选了来源就是「只看收藏」，
 * 那种场合未收藏的作品没有来源可言，本来也落不进任何一档。
 */
function poolFor(scope) {
  return scope.sources.length > 0 ? state.records : (state.pool ?? state.records);
}

/**
 * 从库里把当前账号的四个来源读进内存，交给文档层保管。
 *
 * 这里**不拷贝记录**：`state.records` 和 `docs` 里的是同一批对象。
 * 以前每条都 `{ ...record }` 复制一份，于是内存里有两份值 —— 改了一份，
 * 另一份还是旧的。那才是「保存了却看不到」和「写回把别人的改动盖掉」的根源。
 *
 * 每条记录上挂的 `source` 是内存专用的，库里对应 bookmarks.source 这一列。
 */
async function loadBookmarkRecords() {
  const account = state.uid;
  if (!account) {
    // 没有账号就不知道该读谁的数据。库里明明有数据的话按记录数最多的账号兜底，
    // 免得 cookie 出问题时界面一片空白。
    const fallback = accountsInDb(state.db)[0];
    if (fallback) {
      console.warn(`  账号未识别，先读 uid ${fallback} 的数据`);
      state.uid = fallback;
    }
  }

  const bySource = loadRecordsFromDb(state.db, state.uid, SOURCES.map((source) => source.key));
  const meta = loadSourceMeta(state.db, state.uid);

  // 池子这一份先清空：切账号时上一位的未收藏作品不能留在里面，
  // 否则 rebuildRecordIndex 会把两个账号的作品混在一起。
  state.looseRecords = [];

  for (const source of SOURCES) {
    const records = bySource.get(source.key) ?? [];
    for (const record of records) record.source = source.key;
    state.docs.register(source.key, {
      records,
      meta: meta.get(source.key) ?? {},
      persist: { account: state.uid, source: source.key },
    });
  }

  // 此刻 pool 只有收藏。倒排和搜索串也按这一份先建 —— 界面立刻能用上
  // （搜索自己的收藏、按标签筛），全部作品池载入完会整份重建一次。
  rebuildRecordIndex();
  state.tagIndex.rebuild(state.pool ?? state.records);
  for (const record of state.pool ?? state.records) haystackOf(record);
}

/**
 * 把「全部作品池」灌进内存并重建索引。
 *
 * 用分批迭代而不是 `.all()`：60 万行一次性读会占住事件循环十几秒，窗口虽然开了，
 * 但所有请求都卡着不响应。详见 src/db.mjs 的 loadLooseArtworksBatched。
 */
async function buildPool() {
  const loose = await loadLooseArtworksBatched(state.db, state.uid, {
    batchSize: 2000,
    onProgress: (n) => {
      state.poolLoad.loaded = n;
    },
  });

  // 载入这十几秒里用户可能又收藏了几件：SQL 快照是在收藏之前取的，
  // 它们会同时出现在 records（新收藏）和 loose（旧快照）里 ——
  // 直接 concat 就是这个 pid 两条，一条带 source 一条不带，界面上重复出现。
  // 以 records 为准，从 loose 里剔掉。
  const owned = new Set(state.records.map((record) => String(record.pid)));
  if (owned.size > 0) {
    let dropped = 0;
    for (let i = loose.length - 1; i >= 0; i -= 1) {
      if (owned.has(String(loose[i].pid))) {
        loose.splice(i, 1);
        dropped += 1;
      }
    }
    if (dropped > 0) {
      console.log(`  [池] 载入期间新增收藏 ${dropped} 件，已从池里剔除`);
    }
  }

  state.looseRecords = loose;
  rebuildRecordIndex();
  // 池子变了，任何在载入期间算过、被缓存下来的筛选结果都不能再用 ——
  // 否则会出现「池子明明载完了，网格还是只有收藏」这种看起来像数据丢了的情况。
  invalidateSelectCache();
  // 池子整份换了，倒排只能重建（增量对不上）
  state.tagIndex.rebuild(state.pool);
  // 预热搜索串。六十万条一次性跑要一秒多，同样分批让出 ——
  // 池子刚载完界面正在重拉，这时候卡住比慢慢来更难受。
  let warmed = 0;
  for (const record of state.pool) {
    haystackOf(record);
    warmed += 1;
    if (warmed % 5000 === 0) await new Promise((resolve) => setImmediate(resolve));
  }
  return loose;
}

/** 正在跑（或跑过）的池子载入任务。切账号时置空，让下一次重新来。 */
let poolLoadTask = null;

/**
 * 启动时用：**不 await**，窗口先开，池子在后台灌。
 *
 * 返回的 Promise 在载入完成后 resolve。调用方可以 `await` 等它就绪
 * （自动抓取调度器必须等，见 main）。
 */
function startPoolLoad() {
  if (poolLoadTask) return poolLoadTask;

  const startedAt = Date.now();
  state.poolLoad = {
    loading: true,
    loaded: 0,
    total: countLooseArtworks(state.db, state.uid),
    error: '',
    ms: 0,
  };
  console.log(
    `  全部作品池：后台载入中（约 ${state.poolLoad.total.toLocaleString()} 条，界面可先使用）`,
  );

  poolLoadTask = buildPool()
    .then((loose) => {
      state.poolLoad.loading = false;
      state.poolLoad.loaded = loose.length;
      state.poolLoad.total = loose.length;
      state.poolLoad.ms = Date.now() - startedAt;
      console.log(
        `  全部作品池：${loose.length.toLocaleString()} 条，用时 ${(state.poolLoad.ms / 1000).toFixed(1)}s`,
      );
      return loose;
    })
    .catch((err) => {
      state.poolLoad.loading = false;
      state.poolLoad.error = err.message;
      console.error(`  [池] 载入失败：${err.message}`);
      return [];
    });

  return poolLoadTask;
}

/**
 * 完整加载（启动之外的另一条路：切换账号）。
 *
 * 切账号时用户已经盯着界面了，这里可以老实等完 —— 但还是要走分批，
 * 否则这十几秒里界面会完全僵住，连「切换中」的转圈都动不了。
 */
async function loadRecords() {
  await loadBookmarkRecords();
  poolLoadTask = null;
  await startPoolLoad();
}

/** 收藏成功：把它从「未收藏」那份里摘掉（它已经进了某个来源的数组）。 */
function dropLoose(pid) {
  const key = String(pid);
  const index = state.looseRecords.findIndex((record) => String(record.pid) === key);
  if (index < 0) return false;
  state.looseRecords.splice(index, 1);
  rebuildRecordIndex();
  return true;
}

/**
 * 把刚抓完的这位作者的新作品灌进内存查询池。
 *
 * 抓作者对作品层是 INSERT，不会触发任何文档 touch，所以 state.looseRecords 这份
 * 启动时读一次的快照一直不知道有新作品 —— 表现就是「不重启后端看不到」。
 * 这里按作者重读库里未收藏的作品，只补进 pool 里还没有的 pid，再重建索引。
 * 形状直接走 loadLooseByArtist（和 loadLooseArtworks 同一套 SELECT），不手搓对象。
 * 返回本次新进池的件数，供进度快照给前端判断要不要提示刷新。
 */
function absorbLooseForArtist(artistId) {
  const rows = loadLooseByArtist(state.db, state.uid, artistId);
  const have = new Set((state.pool ?? state.records).map((record) => String(record.pid)));
  let added = 0;
  for (const row of rows) {
    const key = String(row.pid);
    if (have.has(key)) continue;
    (state.looseRecords ??= []).unshift(row);
    state.tagIndex.add(row);
    have.add(key);
    added += 1;
  }
  if (added > 0) {
    rebuildRecordIndex();
    invalidateSelectCache();
  }
  return added;
}

/** 取消收藏：记录回到「未收藏」那份里，用户层字段一并清掉（库里的行已经删了）。 */
function restoreLoose(record) {
  // 收藏标签要跟着摘掉：倒排里还留着的话，搜那个标签仍会命中它。
  // 作品标签不受影响，留在索引里即可。
  state.tagIndex.update(record.pid, record.bookmark_tags ?? [], []);
  invalidateHaystack(record);
  invalidateSelectCache();

  const copy = { ...record };
  delete copy.source;
  delete copy.id;
  delete copy.bookmark_tags;
  delete copy.private_bookmark;
  delete copy.removed;
  state.looseRecords.unshift(copy);
  rebuildRecordIndex();
  return copy;
}

/**
 * 落盘：把内存快照写进库。
 *
 * `pids` 为 null 表示整份重写（同步合并、标签同步这种「说不清改了哪几条」的场合），
 * 否则只写这几条 —— 点一次评分就是一条 `UPDATE`，微秒级，这是换数据库最直接的收益。
 *
 * 具体怎么写见 src/db.mjs 的 applyDelta（事务在里面）。
 */
/**
 * 改**作品层**字段（简介、译文、失效标记）。
 *
 * 有收藏的走文档层：一次 touch 把作品行和收藏行都写对。
 * 没收藏的那些（作品层里有、bookmarks 里没有）没有来源可 touch，
 * 直接写 artworks 这一行 —— 不然简介 / 失效标记改完只在内存里活到重启。
 */
function saveArtworkFields(record) {
  if (record.source) return state.docs.touch(record.source, { record });
  try {
    inTransaction(state.db, () => state.dbWriter.artwork(record));
    return Promise.resolve(true);
  } catch (err) {
    console.warn(`[作品层] 写 ${record.pid} 失败：${err.message}`);
    return Promise.resolve(false);
  }
}

function saveDoc(key, { records, pids, deleted, meta, persist }) {
  const account = persist?.account ?? state.uid;
  const source = persist?.source ?? key;
  applyDelta(state.db, { account, source, records, pids, deleted, meta, writer: state.dbWriter });
}

/**
 * 把作者索引和「每个作者库里有几件作品」读进内存。
 *
 * 收藏列表是按收藏铺开的，作者页要的是「这个人有多少作品」—— 包括没收藏的那些，
 * 所以这个数只能从作品层数（crawled 之后会大于收藏数）。
 */
async function loadArtistsIntoState() {
  state.artists = new Map();
  for (const row of loadArtists(state.db)) {
    state.artists.set(String(row.artist_id), {
      artist_id: String(row.artist_id),
      name: row.name ?? '',
      avatar: row.avatar ?? '',
      cursor: row.cursor ?? '',
      last_sync: row.last_sync ?? '',
      next_check_at: row.next_check_at ?? '',
      bio: row.bio ?? '',
      webpage: row.webpage ?? '',
      twitter: row.twitter ?? '',
      instagram: row.instagram ?? '',
      pawoo: row.pawoo ?? '',
      profile_at: row.profile_at ?? '',
    });
  }

  state.artistWorks = new Map();
  const rows = state.db
    .prepare('SELECT author_id, COUNT(*) AS c FROM artworks WHERE author_id IS NOT NULL GROUP BY author_id')
    .all();
  for (const row of rows) state.artistWorks.set(String(row.author_id), row.c);
  console.log(`  作者索引：${state.artists.size} 位`);
  rescheduleArtistsOnce();
}

/**
 * 调度规则换过两次：
 *   · 2026-12-04：从按评分分档改成按作品更新节奏 + 低分惩罚；
 *   · 2026-12-07：未评分按 5 分档算（原先按「不罚」），存量排期要跟着 ×3.375。
 *
 * 存量的 `next_check_at` 是旧规则算的，不重算的话最久要等三个月才轮到它们。
 * 用 meta 记住版本，只在第一次启动新版本时重写一遍；之后排期照常跟着抓取走。
 * 没抓过的作者不动 —— 他们本来就没有自动排期。
 *
 * 2026-12-09 改了「逾期怎么排」（改成从现在起重排一个完整周期），这里**故意不升版本**：
 * 存量里那些落在过去的时间本来就是「该查了」，让调度器按每轮 3 位自然抓一遍即可，
 * 抓完就按新口径重排。升版本反而会一次性把它们全推到下一个周期、白等一个间隔。
 */
const ARTIST_SCHEDULE_META = 'artist_schedule_version';
const ARTIST_SCHEDULE_VERSION = '4';

function rescheduleArtistsOnce() {
  if (readMetaValue(state.db, ARTIST_SCHEDULE_META) === ARTIST_SCHEDULE_VERSION) return;
  let changed = 0;
  try {
    inTransaction(state.db, () => {
      for (const artist of state.artists.values()) {
        if (!artist.last_sync) continue;
        const next = scheduleNextCheck(artist.artist_id).next;
        updateArtist(state.db, artist.artist_id, { next_check_at: next });
        artist.next_check_at = next;
        changed += 1;
      }
      writeMetaValue(state.db, ARTIST_SCHEDULE_META, ARTIST_SCHEDULE_VERSION);
    });
  } catch (err) {
    console.warn(`  [作者排期] 重算失败，沿用旧排期：${err.message}`);
    return;
  }
  if (changed > 0) console.log(`  作者排期：${changed} 位按作品更新节奏重算`);
}

/* ── 关注列表 ──────────────────────────────────────────────
 * 「我关注了谁」是账号维度的事实，和收藏一样每天会变，所以单独存一张表。
 * 抓它有两个用处：左栏「只看关注」筛选，以及将来按关注自动调度抓取。
 *
 * 更新策略：启动 45 秒后检查一次，之后每小时检查一次；距上次超过 24 小时才真的去拉。
 * 有同步 / 作者抓取在跑时让路 —— 这两件事都在压 pixiv，别叠加。
 */
const FOLLOWS_REFRESH_MS = 24 * 3600 * 1000;
/**
 * 关注列表的更新状态。
 *
 * 公开、悄悄两个列表各自要翻十几页（每页 100、页间 2 秒 + 抖动），整轮一两分钟，
 * 所以给左栏那颗 ↻ 配进度：phase/fetched/listTotal/page 实时更新，界面按 50% / 50%
 * 两段拼总体进度。停止只中止拉取，**不写半份列表** —— 服务端说了算的重整批。
 */
const followsJob = {
  running: false,
  stopRequested: false,
  phase: '', // public | private | write
  fetched: 0, // 当前列表已拿到的位数
  listTotal: 0, // 当前列表的总位数（第一页回来后才知道）
  publicTotal: 0,
  privateTotal: 0,
  page: 0,
  pages: 0,
  total: 0, // 合并后的关注总数（写库后才填）
  publicCount: 0,
  privateCount: 0,
  added: 0,
  removed: 0,
  startedAt: 0,
  finishedAt: 0,
  stopped: false,
  error: '',
};

function followsJobSnapshot() {
  return { ...followsJob };
}

function followsMetaKey() {
  return `follows:${state.uid}`;
}

async function loadFollowsIntoState() {
  state.follows = new Map();
  state.privateFollows = new Set();
  state.followsSyncedAt = '';
  if (!state.uid) return;
  for (const id of loadFollows(state.db, state.uid)) state.follows.set(id, true);
  // 「悄悄关注」是关注关系的一个属性（账号 × 作者），不属于作者本身 ——
  // 同一个作者，A 账号公开关注、B 账号悄悄关注，两者互不影响。
  for (const id of loadPrivateFollows(state.db, state.uid)) state.privateFollows.add(id);
  state.followsSyncedAt = readMetaValue(state.db, followsMetaKey());
}

/**
 * 从 pixiv 拉一份完整的关注列表，整份替换。
 *
 * 关注是「服务端说了算」的：取关的人必须从本地消失，否则「只看关注」会一直把
 * 早就取关的人算进来。新关注的人顺便补进作者索引 —— 否则他们连一行都没有。
 */
async function syncFollowingList({ log = () => {} } = {}) {
  if (followsJob.running) return null;
  if (!state.uid) throw new Error('还没有识别出当前账号');

  const stopError = () => {
    const err = new Error('已停止');
    err.name = 'FollowsStopped';
    return err;
  };

  Object.assign(followsJob, {
    running: true,
    stopRequested: false,
    phase: 'public',
    fetched: 0,
    listTotal: 0,
    publicTotal: 0,
    privateTotal: 0,
    page: 0,
    pages: 0,
    total: 0,
    publicCount: 0,
    privateCount: 0,
    added: 0,
    removed: 0,
    startedAt: Date.now(),
    finishedAt: 0,
    stopped: false,
    error: '',
  });

  try {
    // 公开关注与私密关注是**两个独立列表**，各自翻到底再合并（见 fetchFollowingPage 的注释）。
    // 逐页翻、页间由 limiter 控制节奏（默认 2 秒 + 抖动），不并发、不抢跑。
    const collect = async (rest) => {
      const out = [];
      let total = 0;
      let offset = 0;
      followsJob.phase = rest === 'hide' ? 'private' : 'public';
      followsJob.fetched = 0;
      followsJob.listTotal = 0;
      followsJob.page = 0;
      followsJob.pages = 0;
      for (;;) {
        if (followsJob.stopRequested) throw stopError();
        const page = await state.client.fetchFollowingPage(offset, { limit: 100, rest });
        total = Math.max(total, page.total);
        followsJob.listTotal = total;
        followsJob.pages = Math.max(1, Math.ceil(total / 100));
        if (rest === 'hide') followsJob.privateTotal = total;
        else followsJob.publicTotal = total;
        for (const user of page.users) {
          const id = String(user.userId ?? '');
          // 关注列表只带 userComment（简介），网页 / Twitter 等联系方式没有 ——
          // 简介这一项就顺手拿下来，省得批量补资料时再为它请求一次。
          if (id) {
            out.push({
              id,
              name: String(user.userName ?? ''),
              bio: String(user.userComment ?? ''),
              restricted: rest === 'hide',
            });
          }
        }
        offset += page.users.length;
        followsJob.fetched = out.length;
        followsJob.page = Math.ceil(offset / 100);
        await state.guard.bump({ requests: 1 });
        if (page.users.length === 0 || offset >= total) break;
      }
      return out;
    };

    const publicList = await collect('show');
    const privateList = await collect('hide');
    if (followsJob.stopRequested) throw stopError();

    // 同一个人两边都出现时以私密那条为准（信息更具体）
    const merged = new Map();
    for (const item of publicList) merged.set(item.id, item);
    for (const item of privateList) merged.set(item.id, item);

    const before = new Set(state.follows.keys());
    const added = [...merged.keys()].filter((id) => !before.has(id)).length;
    const removed = [...before].filter((id) => !merged.has(id)).length;

    followsJob.phase = 'write';
    const at = new Date().toISOString();
    inTransaction(state.db, () => {
      replaceFollows(state.db, state.uid, [...merged.values()]);
      for (const item of merged.values()) {
        ensureArtist(state.db, item.id, item.name || null);
        if (item.bio) updateArtist(state.db, item.id, { bio: item.bio });
      }
      writeMetaValue(state.db, followsMetaKey(), at);
    });

    state.follows = new Map([...merged.keys()].map((id) => [id, true]));
    state.privateFollows = new Set(privateList.map((item) => item.id));
    state.followsSyncedAt = at;
    // 关注关系变了：带 follow: 条件的筛选结果、作者面板都要重算
    invalidateSelectCache();
    await loadArtistsIntoState();

    followsJob.total = merged.size;
    followsJob.publicCount = publicList.length;
    followsJob.privateCount = privateList.length;
    followsJob.added = added;
    followsJob.removed = removed;

    const split = `公开 ${publicList.length} / 私密 ${privateList.length}`;
    log(`关注 ${merged.size} 位（${split}，新增 ${added}、取关 ${removed}）`);
    return {
      total: merged.size,
      publicCount: publicList.length,
      privateCount: privateList.length,
      added,
      removed,
      at,
    };
  } catch (err) {
    if (err?.name === 'FollowsStopped') {
      followsJob.stopped = true;
      log('已停止，本地关注列表没有改动');
      return { stopped: true };
    }
    followsJob.error = err.message;
    throw err;
  } finally {
    followsJob.running = false;
    followsJob.finishedAt = Date.now();
  }
}

/** 定时刷新：只在「闲下来」且「确实过期」时真去拉。 */
function startFollowsScheduler() {
  const check = async () => {
    if (!state.uid || !state.client) return;
    if (syncJob.running || artistJob.running || followsJob.running) return;

    const last = Date.parse(state.followsSyncedAt);
    if (Number.isFinite(last) && Date.now() - last < FOLLOWS_REFRESH_MS) return;

    try {
      await state.guard.assertAllowed();
      await syncFollowingList({ log: (text) => console.log(`  [关注] ${text}`) });
    } catch (err) {
      console.warn(`  [关注] 更新失败：${err.message}`);
    }
  };

  // 启动后先让别的事忙完（读库、扫图），再安静地补一次
  const first = setTimeout(() => void check(), 45_000);
  const hourly = setInterval(() => void check(), 3600_000);
  first.unref?.();
  hourly.unref?.();
}

async function refreshIndex() {
  state.imageIndex = await scanImages();
}

/**
 * 把磁盘上还留着的原图尺寸灌进库。
 *
 * 两个来源：媒体索引里记着的 origBytes（老版本就有），以及动图 zip 的实际大小。
 * 值只在「库里没有这一行」时写入 —— 已经有记录的不覆盖：原图删掉之后磁盘上就量不到了，
 * 这时候再回填也只会是空，不如让库里那份听着。
 * 幂等，每次启动跑一遍都没关系。
 */
function backfillPageOrigSizes() {
  if (!state.db || !state.media) return;
  const known = loadPageOrigSizes(state.db);
  const rows = state.media.list().filter((entry) => Number(entry.origBytes) > 0);
  try {
    inTransaction(state.db, () => {
      for (const entry of rows) {
        const match = String(entry.key).match(/^(\d+)_p(\d+)$/);
        if (!match) continue;
        if (known.has(`${match[1]}_p${Number(match[2])}`)) continue;
        recordPageOrigSize(state.db, match[1], Number(match[2]), entry.origBytes);
      }

      // 动图 zip：库里没有的，按磁盘上的实际大小补一行
      for (const [pid, entry] of state.imageIndex) {
        if (!entry.ugoira) continue;
        if (known.has(`${pid}_ugoira`)) continue;
        try {
          const size = fs.statSync(ugoiraZipPath(pid)).size;
          if (size > 0) recordPageOrigSize(state.db, pid, UGOIRA_ORIG_PAGE, size);
        } catch {
          /* 没有 zip 就算了：可能已经是「已清理原图」的那一批，尺寸靠补录接口补 */
        }
      }
    });
  } catch (err) {
    console.warn(`  [数据库] 原图尺寸回填失败：${err.message}`);
  }
}

/** 按 pid 找内存记录。给了 source 就按来源精确定位 —— 同一个 pid 两边都可能有。 */
function findRecord(pid, source) {
  const key = String(pid);
  const pool = state.pool ?? state.records;

  if (source) {
    const exact = pool.find((r) => String(r.pid) === key && r.source === source);
    if (exact) return exact;
  }

  return (
    pool.find((r) => String(r.pid) === key && r.removed !== 'yes' && r.status !== 'unavailable') ??
    pool.find((r) => String(r.pid) === key) ??
    null
  );
}

/**
 * 收藏编辑的串行闸门。
 *
 * 「读线上编辑页 → 算新标签 → 写 pixiv」不是原子操作：两个请求并发跑时，
 * 后写的那个会拿它读到的旧标签覆盖前一个刚写上去的。本地文件已经没有这个问题了
 * （内存里只有一份），但 pixiv 那边有，所以两边都还得一个一个来。
 * 代价是编辑时要排队，可以接受。
 */
let bookmarkEditTail = Promise.resolve();

function withBookmarkLock(task) {
  const run = bookmarkEditTail.then(task, task);
  bookmarkEditTail = run.then(
    () => {},
    () => {},
  );
  return run;
}

function kindOf(record) {
  return record.type === 'novel' ? 'novel' : 'illust';
}

/**
 * 把写入结果吸收进内存索引，取代原来那条记录。
 * 返回合并后的新对象（界面直接用，不必重新拉列表）。
 */
/**
 * 编辑写入成功之后的收尾。
 *
 * 记录对象本来就是内存里那一条（writeLocalBookmark 直接改的它），不用再拷贝回来。
 * 只有公开↔私密这种跨文件搬移会让数组本身发生变化 —— 那时旧对象已经被摘掉，
 * 查询索引得重建，否则 state.records 里还指着一条哪儿都不在的记录。
 */
function absorbEditResult(record, result, oldBookmarkTags = null) {
  const target = result.record;

  // 收藏标签可能变了：haystack 缓存作废；倒排按新旧差集更新。
  // 两个对象都失效 —— 跨来源搬移时 target 是新对象，旧对象的缓存也没用了。
  invalidateHaystack(record);
  if (target && target !== record) invalidateHaystack(target);
  invalidateSelectCache();

  if (oldBookmarkTags) {
    state.tagIndex?.update(
      target?.pid ?? record.pid,
      oldBookmarkTags,
      target?.bookmark_tags ?? record.bookmark_tags ?? [],
    );
  }

  if (target !== record) rebuildRecordIndex();
  return target;
}

/* ── 组内标签批量转换 ────────────────────────────────────────
 * 把「同组其它成员标签」统一换成一个目标标签。
 *
 * 几条硬约束：
 *   · 只在当前来源里找作品，只动 bookmark_tags，不碰公开/私密；
 *   · 一条条写，走普通限速通道（fast:false），200 且 error:false 才算成功；
 *   · 每条都过 withBookmarkLock，和手动编辑不会互相覆盖本地文件；
 *   · 连续 3 条都是鉴权 / 限流类错误就停手，免得空转几百次。
 */

const CONVERT_MAX_STREAK = 3;

function convertSnapshot() {
  const job = state.convert;
  if (!job) return null;
  return {
    id: job.id,
    running: job.running,
    source: job.source,
    target: job.target,
    groupId: job.groupId,
    total: job.total,
    done: job.done,
    ok: job.ok,
    failedCount: job.failed.length,
    failed: job.failed.slice(-8),
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    aborted: job.aborted,
    stopRequested: job.stopRequested,
  };
}

function startConversion({ source, target, group, items }) {
  const job = {
    id: `c${Date.now().toString(36)}`,
    running: true,
    source,
    target,
    groupId: group.id,
    total: items.length,
    done: 0,
    ok: 0,
    failed: [],
    startedAt: Date.now(),
    finishedAt: null,
    aborted: '',
    stopRequested: false,
  };
  state.convert = job;

  (async () => {
    let streak = 0;

    for (const item of items) {
      if (job.stopRequested) {
        job.aborted = 'stopped';
        break;
      }

      const record = findRecord(item.pid, source);
      if (!record) {
        job.failed.push({ pid: item.pid, error: '本地记录已不存在' });
        job.done += 1;
        continue;
      }

      try {
        // 旧标签要在写之前取：writeLocalBookmark 会就地改 record.bookmark_tags
        const oldBookmarkTags = [...(record.bookmark_tags ?? [])];
        const result = await withBookmarkLock(() =>
          editBookmark({
            client: state.client,
            docs: state.docs,
            kind: item.kind,
            pid: item.pid,
            tags: item.after,
            isPrivate: item.isPrivate,
            source,
            fast: false,
          }),
        );
        absorbEditResult(record, result, oldBookmarkTags);
        job.ok += 1;
        streak = 0;
      } catch (err) {
        job.failed.push({ pid: item.pid, error: err?.message ?? String(err) });
        streak += 1;

        const fatal =
          err?.status === 401 ||
          err?.status === 403 ||
          err?.status === 429 ||
          /登录|cookie|token|未授权|禁止访问/i.test(String(err?.message ?? ''));

        if (streak >= CONVERT_MAX_STREAK && fatal) {
          job.aborted = 'auth';
          break;
        }
      }

      job.done += 1;
    }

    job.running = false;
    job.finishedAt = Date.now();
    console.log(
      `  [转换] 结束：成功 ${job.ok} / 共 ${job.total}，失败 ${job.failed.length}` +
        `${job.aborted ? `（${job.aborted}）` : ''}`,
    );
  })().catch((err) => {
    job.running = false;
    job.finishedAt = Date.now();
    job.aborted = 'error';
    job.failed.push({ pid: '', error: err?.message ?? String(err) });
    console.error('  [转换] 任务异常结束:', err);
  });
}

/**
 * 用系统默认浏览器打开一个链接。
 *
 * 为什么要绕到后端：查看器是用 Edge 的 `--app` 模式跑的，页面里 `window.open`
 * 只会在 Edge 里再开一个无地址栏窗口，而不是用户真正想要的那个浏览器。
 *
 * Windows 走 `rundll32 url.dll,FileProtocolHandler`：它不经过 cmd 解析，
 * URL 里的 `&`、`|` 这些不会被当成命令分隔符（`cmd /c start` 就有这个坑）。
 * 调用方必须先把 URL 限定在 pixiv 域内 —— 这个函数本身不做校验。
 */
function openInDefaultBrowser(target) {
  const options = { detached: true, stdio: 'ignore', windowsHide: true };

  let child;
  if (process.platform === 'win32') {
    child = spawn('rundll32', ['url.dll,FileProtocolHandler', target], options);
  } else if (process.platform === 'darwin') {
    child = spawn('open', [target], options);
  } else {
    child = spawn('xdg-open', [target], options);
  }

  // 系统里没有对应命令时只记一笔，别把服务弄崩
  child.on('error', (err) => {
    process.stderr.write(`打开浏览器失败: ${err.message}\n`);
  });
  child.unref();
}

/** 只允许打开 pixiv 自己的页面，避免这个接口被当成万能命令执行器。 */
function isPixivUrl(raw) {
  try {
    const target = new URL(String(raw));
    return target.protocol === 'https:' && ['www.pixiv.net', 'pixiv.net'].includes(target.hostname);
  } catch {
    return false;
  }
}

/**
 * 允许从界面上用系统浏览器打开的第三方站点。
 *
 * 白名单而不是「任意 http」：这个接口等于「让本地进程替网页启动任意 URL」，
 * 放开就等于把协议处理器的解析面全暴露出去。列表只放失效作品搜索会用到的几家。
 */
const EXTERNAL_OPEN_HOSTS = new Set([
  'www.google.com',
  'google.com',
  'www.bing.com',
  'bing.com',
  'danbooru.donmai.us',
  'e-hentai.org',
  'web.archive.org',
  'archive.ph',
  'archive.today',
  'saucenao.com',
  'www.saucenao.com',
  'ascii2d.net',
]);

function isAllowedExternalUrl(raw) {
  try {
    const target = new URL(String(raw));
    return target.protocol === 'https:' && EXTERNAL_OPEN_HOSTS.has(target.hostname);
  } catch {
    return false;
  }
}

/** 把刚下载的文件登记进索引，避免每下完一个就重扫整个 images 目录。 */
function indexDownloadedFiles(files) {
  for (const file of files) {
    const name = path.basename(file);

    const pageMatch = name.match(/^(\d+)_p(\d+)(?:_q\d+)?\.avif$/);
    if (pageMatch) {
      const pid = pageMatch[1];
      const entry = state.imageIndex.get(pid) ?? { pages: new Set(), ugoira: false };
      entry.pages.add(Number(pageMatch[2]));
      state.imageIndex.set(pid, entry);
      continue;
    }

    const ugoiraMatch = name.match(/^(\d+)_ugoira\.zip$/);
    if (ugoiraMatch) {
      const pid = ugoiraMatch[1];
      const entry = state.imageIndex.get(pid) ?? { pages: new Set(), ugoira: false };
      entry.ugoira = true;
      state.imageIndex.set(pid, entry);
      continue;
    }

    const novelMatch = name.match(/^(\d+)\.txt$/);
    if (novelMatch) {
      const pid = novelMatch[1];
      const entry = state.imageIndex.get(pid) ?? { pages: new Set(), ugoira: false };
      entry.novel = true;
      state.imageIndex.set(pid, entry);
    }
  }
}

/**
 * 确保某一页在本地存在，没有就现下。
 *
 * 供大图翻页用：默认只下首张，翻到第 N 页时才走这里取那一页。
 * 和作品下载是同一条队列 —— 单页任务插到队首，所以不会被几千个批量任务堵住。
 */
async function ensurePage(pid, page, version = 'avif') {
  const resolved = state.media?.resolve(pid, page);
  if (version === 'orig' && resolved?.origPath) return resolved.origPath;
  if (version !== 'orig' && resolved?.avifPath) return resolved.avifPath;

  const key = String(pid);
  const record = state.records.find((r) => String(r.pid) === key);
  if (!record) return null;
  if (record.status === 'unavailable') return null;
  if (record.type === 'novel' || record.type === 'ugoira') return null;

  return fetchPageNow(key, page, version);
}

/**
 * 立刻取用户正在看的那一页。
 *
 * 和以前不一样：现在它自己也走队列，但排的是**快速车道，而且插到队头**。
 * 以前是绕过队列直接跑，结果有两个毛病：右栏看不见这一页，而且同一页
 * 如果批量队列里也排着，会真下两遍。
 *
 * 三种情况都收敛成「一页只留一条任务」：
 *   · 已经在普通车道排着 —— 整条搬到快速车道队头
 *   · 已经在快速车道排着 —— 提到队头
 *   · 压根没有 —— 新建一条插到快速车道队头
 * 这条任务只负责**把图下下来**，压完与否跟它无关；这边的调用方按文件等（waitPageFile）。
 */
async function fetchPageNow(pid, page, version = 'avif') {
  const jobKey = `${pid}#${page}#${version}`;
  const existing = queue.pageJobs.get(jobKey);
  if (existing) return existing;

  const job = (async () => {
    const key = String(pid);
    const taskKey = pageTaskKey(key, page, version);

    // 先把「这一页已经有任务了」查清楚：直接 pushTask 只会按精确 key 去重，
    // 而 auto / avif 其实是同一页，两条都排上就会真下两遍
    let target = findPageTask(key, page, version);

    // 图已经下完、只是还在编码队列里等着压：这一页不缺「下载」，再排一条只会重下一遍。
    // 顺手把它的编码任务提到前面 —— 用户正盯着这一页。
    if (!target && pageQueuedForEncode(key, page, version)) {
      promoteEncodeTask(key, page);
      return await waitPageFile(key, page, version, null);
    }

    if (target) {
      // 已经在排队：搬到快速车道队头；正在跑的搬不动，等着就行
      promoteTask(target, { head: true });
    } else {
      const created = {
        key: taskKey,
        kind: 'page',
        pid: key,
        page: Number(page),
        version,
        totalPages: Number(state.byPid.get(key)?.pages) || 1,
      };
      if (pushTask(created, { priority: true, head: true })) {
        target = created;
        kickLane('fast');
      } else {
        // 刚好被别人抢先排上了（滚动、另一个接口）：等那一条，不再另排
        target = queue.queued.get(taskKey) ?? findPageTask(key, page, version);
      }
    }

    if (!target) return null;
    // 这条是「用户当场要的」：补齐原图那份进度账不算它（见 runPageTask）
    target.onDemand = true;

    // 正在跑、刚排上，都走同一条路：等**文件**出现。
    // 下载任务把源文件交给编码队列就结束了，文件是编码任务产出的，
    // 所以不能再盯「那条任务还在不在」—— 那会在压缩中途就误判成失败。
    return await waitPageFile(key, page, version, target.key);
  })()
    .catch(async (err) => {
      // 守卫拦截意味着整条队列都该停，不能只当这一页失败
      if (err?.name === 'GuardTripped' || err?.name === 'DailyLimitReached') {
        stopQueueByGuard(err);
        throw err;
      }

      // 缺页也可能是「作品已经没了」——确认一次，是就标失效，免得反复点
      if (!err?.unavailable) {
        const record = state.records.find((item) => String(item.pid) === String(pid));
        if (record && (await detectGone(state.client, record))) {
          await markRecordUnavailable(record);
        }
      }
      throw err;
    })
    .finally(() => queue.pageJobs.delete(jobKey));

  queue.pageJobs.set(jobKey, job);
  return job;
}

/**
 * 找出「这一页」已经排着的下载任务。
 *
 * version='avif' 也认 version='auto' 的那一条（auto 就是「按配置存哪版」，
 * 拿到的可能是压缩版，对它来说这一页已经在办了），不然同一页会下两遍。
 */
function findPageTask(pid, page, version) {
  const keys = [pageTaskKey(pid, page, version)];
  if (version === 'avif') keys.push(pageTaskKey(pid, page, 'auto'));
  for (const key of keys) {
    const task = queue.queued.get(key);
    if (task) return task;
  }
  return null;
}

/** 这一页此刻在本地能拿到的文件（按版本挑），没有就 null。 */
function pageFileOf(pid, page, version) {
  const resolved = state.media?.resolve(pid, page);
  if (!resolved) return null;
  if (version === 'orig') return resolved.origPath ?? null;
  return resolved.avifPath ?? resolved.origPath ?? null;
}

/**
 * 等这一页的文件出现。
 *
 * 下载任务和编码任务是两件事：任务交完源文件就走，文件要等编码队列压完才有。
 * 所以判据只有两条 —— 文件在了就成了；下载任务和编码任务都不在了还没有文件，就是失败。
 * 这里只在请求的异步上下文里等，不占数据结构的任何槽位，也不挡 worker。
 */
async function waitPageFile(pid, page, version, taskKey) {
  const deadline = Date.now() + 120000;

  for (;;) {
    const file = pageFileOf(pid, page, version);
    if (file) return file;

    const busy = queue.queued.has(taskKey) || pageQueuedForEncode(pid, page, version);
    if (!busy) return null; // 都不在了还没文件：失败原因在 queue.failed 里
    if (Date.now() > deadline) return null;

    await sleep(120);
  }
}

/** 这一页是不是正等着（或正在）编码 —— 原图不经过编码，直接不用看。 */
function pageQueuedForEncode(pid, page, version) {
  if (version === 'orig') return false;

  const same = (task) =>
    (task.kind === 'avif' || task.kind === 'avif-src') &&
    String(task.pid) === String(pid) &&
    Number(task.page) === Number(page);

  return Boolean(encodeJob.current && same(encodeJob.current)) || encodeQueue.some(same);
}

/**
 * 把这一页的编码任务提到编码队列前面。
 *
 * 用户点开的作品得尽快能看，不能排在几百页批量压缩后面。
 * 正在压的那一条抢不动（动它只会留下半截文件），排队中的才搬。
 */
function promoteEncodeTask(pid, page) {
  const same = (task) =>
    (task.kind === 'avif' || task.kind === 'avif-src') &&
    String(task.pid) === String(pid) &&
    Number(task.page) === Number(page);

  if (encodeJob.current && same(encodeJob.current)) return;
  const task = encodeQueue.find(same);
  if (!task || task.lane === 'fast') return;

  task.lane = 'fast';
  encodeQueue.splice(encodeQueue.indexOf(task), 1);
  const at = encodeQueue.findIndex((item) => item.lane !== 'fast');
  if (at < 0) encodeQueue.push(task);
  else encodeQueue.splice(at, 0, task);
}

/**
 * 真正下载一页：图落到临时文件，然后把源文件交给编码队列，**立刻返回**。
 *
 * fast=true 是「用户正盯着这一页」（大图翻页、单作品补图），不排队、不等随机休息；
 * 队列里的普通任务传 fast=false，老老实实按 pacer 的节奏走。
 *
 * 这里不等编码，也不等缩略图 —— 编码是串行 CPU 活，等它等于把整条下载队列也串起来。
 * 索引、缩略图、临时原图、额度全由编码任务收尾（finishPageEncode）。
 * 要文件的调用方（大图现取）自己按文件等，见 waitPageFile。
 */
async function downloadPageNow(pid, page, { fast = true, totalPages = 1, onBytes = null } = {}) {
  const quality = state.config?.download?.avifQuality ?? 50;

  await downloadSinglePage(state.client, {
    pid,
    page,
    outDir: IMAGES_DIR,
    tmpDir: TMP_DIR,
    imageLimiter: state.imageLimiter,
    proxy: state.config?.proxy,
    quality,
    bypassPacer: fast,
    fast,
    onBytes,
    // 源文件交给编码任务，临时原图也归它清（见 finishPageEncode）
    keepOriginal: true,
    // 压缩统一走编码队列；快速车道的页插到队首，用户点开的作品得尽快能看
    compress: ({ srcFile, target, width, height }) =>
      deferPageEncode({ pid, page, srcFile, target, quality, totalPages, version: 'avif', width, height, priority: fast }),
  });

  // 这一页此刻还不算「已下载」：收尾全在编码任务那边
  return { filePath: '', bytes: 0, deferred: true };
}

/**
 * 把一页的编码任务塞进编码队列，不等它跑完。
 *
 * 下载 worker 交完源文件就走人 —— 编码串行且吃 CPU，等它等于把下载也串起来。
 * 收尾（索引、缩略图、临时原图、额度）全在 finishPageEncode 里做，
 * 失败则把错误记回下载队列那一行的 key，卡片上能看到哪一页没成。
 */
function deferPageEncode({ pid, page, srcFile, target, quality, totalPages, version, width = 0, height = 0, priority = false }) {
  const task = pushEncode({ kind: 'avif-src', pid, page, srcFile, target, quality, width, height }, { priority });

  // 同一页已经有别的活排在编码队列里（比如大图那边也在压）：这一份源文件是多余的
  if (task.srcFile !== srcFile) {
    void fsp.rm(srcFile, { force: true }).catch(() => {});
    return task;
  }

  task.onDone = () => finishPageEncode({ pid, page, srcFile, target, quality, totalPages });
  task.onFail = (err) => {
    // magick 中途退出会留下半张 .avif：删掉，免得下次启动扫盘把它当成「已压缩」
    void fsp.rm(target, { force: true }).catch(() => {});
    void fsp.rm(srcFile, { force: true }).catch(() => {});
    queue.failed.set(pageTaskKey(pid, page, version), err.message);
  };
  // 被「停止编码」丢下的：源文件清掉，但不算失败 —— 这一页只是没下成
  task.onDrop = () => void fsp.rm(srcFile, { force: true }).catch(() => {});
  return task;
}

/**
 * 编码完成后替下载任务收尾：把这一页正式记进索引、清掉临时原图、记额度。
 *
 * 顺序有讲究：先落索引，卡片才会在下一轮轮询里翻成「已下载」；
 * 额度放在最后，万一被守卫拦住（每日上限）也不会让这一页白压。
 */
async function finishPageEncode({ pid, page, srcFile, target, quality, totalPages }) {
  const key = String(pid);

  /* 默认路径就是「下原图 → 压成 AVIF → 删掉临时原图」：源文件马上就要被删，
   * 它的大小只能在这之前量。这一行就是压缩率的分母，量不到就没有样本。 */
  let srcBytes = 0;
  if (srcFile) {
    try {
      srcBytes = (await fsp.stat(srcFile)).size;
    } catch {
      /* 已经被清掉（onFail / onDrop）就当没量到 */
    }
  }
  recordPageOrigSize(state.db, pid, page, srcBytes);

  // 成品已经落盘，临时原图没用了（压缩失败时由 onFail 清）
  if (srcFile) {
    try {
      await fsp.rm(srcFile, { force: true });
    } catch {
      /* 留给下次清理 */
    }
  }

  const entry = state.imageIndex.get(key) ?? { pages: new Set(), ugoira: false };
  entry.pages.add(Number(page));
  state.imageIndex.set(key, entry);

  let bytes = 0;
  try {
    bytes = (await fsp.stat(target)).size;
  } catch {
    /* 读不到大小就只记文件数 */
  }

  state.media?.setCompressed(pid, page, { quality, bytes, file: path.basename(target) });
  mediaStatsCache.at = 0;

  notePageProgress(pid, page, totalPages ?? 1);
  noteTouched(pid);
  if (Number(page) === 0) void ensureDescription(key).catch(() => {});

  try {
    await bumpQuota({ bytes });
  } catch (err) {
    // 每日额度到头：整条队列都得停，不能只在后台悄悄失败
    if (err?.name === 'GuardTripped' || err?.name === 'DailyLimitReached') stopQueueByGuard(err);
  }
}

const ORIG_CONTENT_TYPES = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
};

function contentTypeOfPath(filePath) {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  return ORIG_CONTENT_TYPES[ext] ?? CONTENT_TYPES[ext] ?? 'application/octet-stream';
}

function extensionOfUrl(url) {
  try {
    const ext = path.extname(new URL(url).pathname).slice(1).toLowerCase();
    return ORIG_CONTENT_TYPES[ext] ? ext : 'jpg';
  } catch {
    return 'jpg';
  }
}

/**
 * 下载一页原图到 images/orig/。
 *
 * 原图扩展名以 pixiv 给的 URL 为准（jpg / png / gif 都可能），不统一转格式，
 * 也不覆盖压缩版 —— 两版各存各的，界面上再决定给哪一版。
 * fast=true 给「用户正盯着这一页」的补图用：不排后台队列、不等随机休息。
 */
async function downloadOriginalNow(pid, page, { fast = false, onBytes = null } = {}) {
  const pages = await state.client.ajax(
    `/ajax/illust/${pid}/pages`,
    { lang: 'zh' },
    { bypassPacer: fast, fast },
  );
  if (!Array.isArray(pages) || !pages[page]) throw new Error(`第 ${Number(page) + 1} 页不存在`);

  const url = pages[page].urls?.original;
  if (!url) throw new Error(`第 ${Number(page) + 1} 页没有原图地址`);

  const res = await state.imageLimiter.run(
    () =>
      httpsGetWithRetry(
        url,
        {
          proxy: state.config?.proxy,
          binary: true,
          timeoutMs: 180000,
          headers: {
            Referer: 'https://www.pixiv.net/',
            'User-Agent': state.client.userAgent,
            Accept: 'image/*,*/*',
          },
          onBytes: onBytes
            ? (received, total) =>
                onBytes({ pid: String(pid), page: Number(page), phase: 'download', received, total })
            : null,
        },
        { retries: 0 },
      ),
    { bypassPacer: fast, fast },
  );
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);

  const ext = extensionOfUrl(url);
  await fsp.mkdir(ORIG_DIR, { recursive: true });
  const filePath = path.join(ORIG_DIR, `${pid}_p${page}.${ext}`);
  await fsp.writeFile(filePath, res.buffer);

  state.media?.setOriginal(pid, page, { ext, bytes: res.buffer.length });
  // 原图尺寸进库：以后就算把这批原图清掉，压缩率还有分母可算
  recordPageOrigSize(state.db, pid, page, res.buffer.length);
  mediaStatsCache.at = 0; // 下载管理里的统计要跟着变

  const key = String(pid);
  const entry = state.imageIndex.get(key) ?? { pages: new Set(), ugoira: false };
  entry.pages.add(page);
  state.imageIndex.set(key, entry);

  thumbSkip.delete(`${key}#p${page}`);
  void generateThumb(key, page, {
    sourcePath: filePath,
    width: pages[page].width,
    height: pages[page].height,
  });
  return { filePath, bytes: res.buffer.length, ext };
}

/**
 * 用原图压一份 AVIF。压缩是派生动作，没有原图就不做（不能拿压缩版再压压缩版）。
 * 写完后删掉旧缩略图，否则界面上还是旧画质的缓存。
 */
async function compressPage(pid, page, quality, onProgress = null) {
  const resolved = state.media.resolve(pid, page);
  if (!resolved.hasOriginal) throw new Error('这一页没有原图，无法压缩');

  const target = path.join(IMAGES_DIR, `${pid}_p${page}_q${quality}.avif`);

  // 当前质量档的缩略图先清掉，压完用新的 AVIF 重建；更低档留给存储面板统一清理
  await fsp.rm(thumbPath(pid, page), { force: true }).catch(() => {});
  thumbSkip.delete(`${pid}#p${page}`);

  const weight = encodeWeights(true);
  // -monitor 让 magick 把「写到第几行 / 共几行」打到 stderr，进度条靠它
  await runProcess('magick', [resolved.origPath, '-monitor', '-quality', String(quality), target], {
    onStderr: (text) => {
      const progress = lastMagickProgress(text);
      if (progress) onProgress?.(progress.ratio * weight.main);
    },
  });
  onProgress?.(weight.main);

  const stat = await fsp.stat(target).catch(() => null);
  state.media.setCompressed(pid, page, { quality, bytes: stat?.size ?? 0, file: path.basename(target) });
  mediaStatsCache.at = 0; // 统计缓存作废，右栏下次轮询就能看到新数字

  // 缩略图也是这一条任务的活：以前它跑在任务之外，进度条先在压制结束时
  // 冲到 100%，任务却还要再磨一会儿，看着像卡住。现在压完只是走完大头。
  let ratio = weight.main;
  try {
    // 源用当前最高质量的 AVIF（这次可能是升级，也可能只是手动重压了更低一档）
    await ensureThumb(pid, page);
  } catch {
    /* 缩略图失败不该把整页判失败 */
  }
  ratio += weight.thumb;
  onProgress?.(ratio);
  onProgress?.(1);

  return target;
}

/**
 * 压「下载任务刚落盘的临时原图」：源文件由调用方给定，压完落在 target。
 *
 * 批量下载的每一页都借这条路进编码队列 —— 以前是 worker 里直接跑 magick，
 * 编码队列面板纹丝不动，没人知道压缩在发生。索引与缩略图的更新仍由
 * downloadPageNow 在压缩完成后照旧做，这里只管把文件压出来。
 */
async function compressSrcToAvif(task, onProgress = null) {
  const { pid, page, srcFile, target, quality, width, height } = task;

  // 已知短边不比目标大（≤512）就不排缩略图的时间，进度直接算给主编码
  const hasThumb = !(
    Number(width) > 0 &&
    Number(height) > 0 &&
    Math.min(Number(width), Number(height)) <= THUMB_SHORT_SIDE
  );
  const weight = encodeWeights(hasThumb);
  thumbSkip.delete(`${pid}#p${page}`);

  await runProcess('magick', [srcFile, '-monitor', '-quality', String(quality), target], {
    onStderr: (text) => {
      const progress = lastMagickProgress(text);
      if (progress) onProgress?.(progress.ratio * weight.main);
    },
  });
  onProgress?.(weight.main);

  let ratio = weight.main;
  if (weight.thumb > 0) {
    try {
      // 正常下载用刚落盘的原图压，比拿 q50 的 AVIF 再压少一层损失
      await ensureThumb(pid, page, { sourcePath: srcFile, width, height });
    } catch {
      /* 缩略图失败不连累成品 */
    }
    ratio += weight.thumb;
    onProgress?.(ratio);
  }
  onProgress?.(1);
}

/* ── 小说封面：下载 / 压缩 / 收尾 ────────────────────────
 * 和普通图片同一条管道：图片限速 → 临时文件 → 编码队列压 AVIF（或保留原图）
 * → 媒体索引 + 每日额度。只在小说第一次拿到封面时走一遍。
 */

/** 正文落盘（带上开头那几行 # 抬头），返回写入的字节数。 */
async function writeNovelText(pid, body) {
  const key = String(pid);
  const content = body?.content ?? '';
  const wordCount = body?.textCount || content.replace(/\s/g, '').length;
  const header = [
    `# ${body?.title ?? ''}`,
    `# 作者: ${body?.userName ?? ''}`,
    `# 作品: https://www.pixiv.net/novel/show.php?id=${key}`,
    `# 字数: ${wordCount}`,
    '',
  ].join('\n');

  const text = `${header}${content}\n`;
  await fsp.writeFile(path.join(IMAGES_DIR, `${key}.txt`), text, 'utf8');

  const entry = state.imageIndex.get(key) ?? { pages: new Set(), ugoira: false };
  entry.novel = true;
  state.imageIndex.set(key, entry);
  pushRecent(queue.novelDone, key);
  return Buffer.byteLength(text);
}

/** 这个封面的编码任务是不是还排在编码队列里 / 正在压。 */
function coverQueuedForEncode(pid) {
  const key = String(pid);
  const same = (task) => task.kind === 'cover-avif' && String(task.pid) === key;
  return Boolean((encodeJob.current && same(encodeJob.current)) || encodeQueue.some(same));
}

/** 等本地出现封面文件（压缩版要等编码队列压完）。 */
async function waitCoverFile(pid, timeoutMs = 30000) {
  const key = String(pid);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (hasLocalCover(key)) return true;
    const busy = state.coverPending.has(key) || state.coverJobs.has(key) || coverQueuedForEncode(key);
    if (!busy) return false;
    if (Date.now() > deadline) return false;
    await sleep(120);
  }
}

/** 编码完成后的收尾：记索引、清临时原图、补记字节额度。 */
async function finishCoverEncode({ pid, srcFile, target, quality }) {
  const key = String(pid);
  if (srcFile) {
    try {
      await fsp.rm(srcFile, { force: true });
    } catch {
      /* 留给下次清理 */
    }
  }

  let bytes = 0;
  try {
    bytes = (await fsp.stat(target)).size;
  } catch {
    /* 读不到大小就只记文件数 */
  }

  state.media?.setCompressed(key, 'cover', { quality, bytes, file: path.basename(target) });
  state.coverPending.delete(key);
  mediaStatsCache.at = 0;
  pushRecent(queue.coverDone, key);

  try {
    await bumpQuota({ bytes });
  } catch (err) {
    if (err?.name === 'GuardTripped' || err?.name === 'DailyLimitReached') stopQueueByGuard(err);
  }
  return { bytes };
}

/** 编码队列里的封面任务：临时原图 → AVIF，顺手从原图生成封面缩略图。 */
async function compressCoverSrc(task, onProgress = null) {
  const { pid, srcFile, target, quality } = task;
  await runProcess('magick', [srcFile, '-monitor', '-quality', String(quality), target], {
    onStderr: (text) => {
      const progress = lastMagickProgress(text);
      if (progress) onProgress?.(progress.ratio);
    },
  });
  coverThumbSkip.delete(String(pid));
  try {
    await ensureCoverThumb(pid, { sourcePath: srcFile });
  } catch {
    /* 封面缩略图失败不连累封面本身 */
  }
  onProgress?.(1);
}

/** 用原图把封面重新压到指定质量；批量升级用。 */
async function compressCoverFromOriginal(pid, quality) {
  const key = String(pid);
  const resolved = resolveCover(key);
  if (!resolved?.hasOriginal) throw new Error('封面没有原图，无法升级');
  const target = path.join(IMAGES_DIR, `${key}_cover_q${quality}.avif`);
  await runProcess('magick', [resolved.origPath, '-quality', String(quality), target]);
  const stat = await fsp.stat(target).catch(() => null);
  state.media.setCompressed(key, 'cover', { quality, bytes: stat?.size ?? 0, file: path.basename(target) });
  mediaStatsCache.at = 0;
  coverThumbSkip.delete(key);
  // 封面主图升级后，当前缩略图可能还是旧图压的：删掉重建，源用最高质量封面
  await fsp.rm(coverThumbPath(key), { force: true }).catch(() => {});
  await generateCoverThumb(key).catch(() => {});
  return { bytes: stat?.size ?? 0 };
}

/**
 * 下载一本小说的封面（master 档）。
 *
 * 只负责把文件落盘 / 排进编码队列，不等压缩完成；要文件的一方用 waitCoverFile。
 * 同一本小说同时只会有一路在下载（state.coverJobs）或等编码（state.coverPending）。
 */
async function ensureCoverDownload(pid, { fast = false, record = null, coverUrl = '', onBytes = null } = {}) {
  const key = String(pid);
  if (hasLocalCover(key)) return { skipped: true };
  if (state.coverPending.has(key)) return { pending: true };
  if (state.coverJobs.has(key)) return state.coverJobs.get(key);

  const job = (async () => {
    const rec = record ?? state.byPid.get(key) ?? null;
    if (!rec) throw new Error('记录不存在');

    let url = novelCoverUrl(coverUrl || rec.cover_url || '');
    if (!url) {
      const body = await state.client.ajax(`/ajax/novel/${key}`, { lang: 'zh' }, { fast, bypassPacer: fast });
      await bumpQuota({ requests: 1 });
      url = novelCoverUrl(body?.coverUrl ?? '');
      if (url) {
        rec.cover_url = url;
        await saveArtworkFields(rec);
      }
    }
    if (!url) throw new Error('没有封面地址');

    const ext = extensionOfUrl(url);
    const tempFile = path.join(TMP_DIR, `${key}_cover_${Date.now()}.${ext}`);
    await fsp.mkdir(TMP_DIR, { recursive: true });

    const res = await state.imageLimiter.run(
      () =>
        httpsGetWithRetry(url, {
          proxy: state.config?.proxy,
          binary: true,
          timeoutMs: 120000,
          headers: {
            Referer: 'https://www.pixiv.net/',
            'User-Agent': state.client.userAgent || 'Mozilla/5.0',
            Accept: 'image/*,*/*',
          },
          onBytes: (received, total) => onBytes?.({ pid: key, phase: 'download', received, total }),
        }),
      { bypassPacer: fast, fast },
    );
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    await fsp.writeFile(tempFile, res.buffer);
    await bumpQuota({ files: 1, bytes: res.buffer.length });

    if (state.config?.download?.keepOriginal) {
      await fsp.mkdir(ORIG_DIR, { recursive: true });
      const target = path.join(ORIG_DIR, `${key}_cover.${ext}`);
      await fsp.rename(tempFile, target);
      state.media.setOriginal(key, 'cover', { ext, bytes: res.buffer.length });
      mediaStatsCache.at = 0;
      pushRecent(queue.coverDone, key);
      coverThumbSkip.delete(key);
      void generateCoverThumb(key, { sourcePath: target });
      return { bytes: res.buffer.length };
    }

    const quality = Math.min(100, Math.max(1, Number(state.config?.download?.avifQuality) || 50));
    const target = path.join(IMAGES_DIR, `${key}_cover_q${quality}.avif`);
    state.coverPending.add(key);
    const task = pushEncode(
      { kind: 'cover-avif', pid: key, srcFile: tempFile, target, quality },
      { priority: fast },
    );
    if (task.srcFile !== tempFile) {
      // 同一封面已经有一条在排队：这份源文件多余
      state.coverPending.delete(key);
      void fsp.rm(tempFile, { force: true }).catch(() => {});
      return { pending: true };
    }
    task.onDone = () => finishCoverEncode({ pid: key, srcFile: tempFile, target, quality });
    task.onFail = (err) => {
      state.coverPending.delete(key);
      void fsp.rm(target, { force: true }).catch(() => {});
      void fsp.rm(tempFile, { force: true }).catch(() => {});
      queue.failed.set(`${key}#cover`, err.message);
    };
    task.onDrop = () => {
      state.coverPending.delete(key);
      void fsp.rm(tempFile, { force: true }).catch(() => {});
    };
    return { deferred: true };
  })().finally(() => state.coverJobs.delete(key));

  state.coverJobs.set(key, job);
  return job;
}

/* ── 动图：zip → AV1/MP4 ─────────────────────────────────
 * 编码很吃 CPU，全局只允许一个任务在跑；批量时串行，中途可以停。
 */

const UGOIRA_POSTER_PREFIX = 'ugoira-';

function ugoiraZipPath(pid) {
  return path.join(IMAGES_DIR, `${pid}_ugoira.zip`);
}
function ugoiraMetaPath(pid) {
  return path.join(IMAGES_DIR, `${pid}_ugoira.json`);
}
function ugoiraVideoPath(pid) {
  return path.join(IMAGES_DIR, `${pid}_ugoira.mp4`);
}
function ugoiraPosterPath(pid) {
  return path.join(THUMB_DIR, `${UGOIRA_POSTER_PREFIX}${pid}.jpg`);
}

/** 读本地保存的 ugoira_meta；没有就向 pixiv 要一次并落盘。 */
async function ensureUgoiraMeta(pid) {
  try {
    return JSON.parse(await fsp.readFile(ugoiraMetaPath(pid), 'utf8'));
  } catch {
    /* 没存过 */
  }

  if (!state.client) return { frames: [] };
  try {
    const meta = await state.client.ajax(`/ajax/illust/${pid}/ugoira_meta`, { lang: 'zh' });
    if (Array.isArray(meta?.frames) && meta.frames.length > 0) {
      await fsp.writeFile(
        ugoiraMetaPath(pid),
        `${JSON.stringify({ frames: meta.frames, mime_type: meta.mime_type ?? '', fetchedAt: Date.now() }, null, 2)}\n`,
        'utf8',
      );
    }
    return meta ?? { frames: [] };
  } catch (err) {
    // 作品失效后接口不再返回 meta，此时只能按 100ms 兜底编码
    console.warn(`拿不到 ${pid} 的动图元数据：${err.message}`);
    return { frames: [] };
  }
}

/** 与编码无关的展示信息：有没有 zip、有没有视频、索引里记的质量与体积。 */
function ugoiraInfo(pid) {
  const key = String(pid);
  const media = state.media.resolveUgoira(key);
  const zipPath = ugoiraZipPath(key);
  const hasZip = fs.existsSync(zipPath);
  let zipBytes = null;
  if (hasZip) {
    try {
      zipBytes = fs.statSync(zipPath).size;
    } catch {
      /* 刚被删 */
    }
  }
  return {
    hasZip,
    zipBytes,
    // zip 清掉后磁盘上就量不到了，媒体信息还得报大小：用下载时记进库的那份
    recordedZipBytes: loadPageOrigSize(state.db, key, UGOIRA_ORIG_PAGE),
    hasVideo: media.hasVideo,
    videoBytes: media.bytes,
    crf: media.crf,
    frames: media.frames,
    durationMs: media.durationMs,
    width: media.width,
    height: media.height,
    encodedAt: media.encodedAt,
    hasPoster: fs.existsSync(ugoiraPosterPath(key)),
    // 在编码队列里（排队或正在编）：前端据此决定是等一会儿还是提示「待编码」
    encoding: encodeQueued(key),
    // 正在编的就是它时，顺手把百分比带上，前端那个等待面板不用再问一遍
    encodingProgress:
      encodeJob.current?.kind === 'ugoira' && String(encodeJob.current.pid) === key
        ? Math.max(0, Math.min(1, Number(encodeJob.current.progress) || 0))
        : null,
  };
}

/**
 * 编一个动图：zip 解帧 → SVT-AV1 → MP4 + 首帧海报，结果写进媒体索引。
 * 质量与预设来自配置（video.crf / video.preset），调用方可以临时覆盖 CRF。
 */
async function encodeOneUgoira(pid, crfOverride, onProgress = null) {
  const key = String(pid);
  const zipPath = ugoiraZipPath(key);
  if (!fs.existsSync(zipPath)) throw new Error('这个动图还没有 zip，先下载');

  const video = state.config?.video ?? {};
  const { path: ffmpegPath } = await resolveFfmpeg(video.ffmpegPath ?? '');
  const crf = Math.min(63, Math.max(0, Number(crfOverride ?? video.crf ?? 45)));
  const preset = Math.min(13, Math.max(0, Number(video.preset ?? 6)));

  const meta = await ensureUgoiraMeta(key);
  const out = await encodeUgoira({
    pid: key,
    zipPath,
    meta,
    videoPath: ugoiraVideoPath(key),
    posterPath: ugoiraPosterPath(key),
    tmpRoot: TMP_DIR,
    ffmpegPath,
    crf,
    preset,
    onProgress,
  });

  const record = state.byPid.get(key);
  state.media.setUgoira(key, {
    crf,
    bytes: out.bytes,
    frames: out.frames,
    durationMs: out.durationMs,
    width: Number(record?.width) || null,
    height: Number(record?.height) || null,
  });

  const entry = state.imageIndex.get(key) ?? { pages: new Set(), ugoira: true };
  entry.ugoira = true;
  entry.video = true;
  state.imageIndex.set(key, entry);

  // 关掉「保留 zip」时编完就删：视频已经能看，留着只是多占一份空间
  if (video.keepZip === false) {
    await fsp.rm(zipPath, { force: true }).catch(() => {});
  }

  return {
    ok: true,
    ...ugoiraInfo(key),
    delaysReliable: out.delaysReliable,
  };
}

/* ── 编码队列：AVIF 压缩与动图视频共用一个槽位 ──────────────
 * 两者都是 CPU 活，串行反而更稳；动图下载完直接 push 进来，就是「立即开始编码」。
 */

function encodeSnapshot() {
  const current = encodeJob.current;
  return {
    running: encodeJob.running,
    kind: current?.kind ?? '',
    current: current
      ? current.kind === 'ugoira'
        ? String(current.pid)
        : current.kind === 'cover-avif'
          ? `${current.pid} 封面`
          : `${current.pid} 第 ${current.page + 1} 页`
      : null,
    currentPid: current ? String(current.pid) : null,
    // 这一条是不是用户当场点的（重压一页 / 当场编码）：前端排最前并染色
    currentFast: current?.lane === 'fast',
    // 排在后面的任务逐个列出，前端照下载队列的样子一行一个
    queuedList: encodeQueue.slice(0, 24).map((task) => ({
      pid: String(task.pid),
      kind: task.kind,
      page: task.page ?? null,
      // 下载任务借道编码队列的那些不算用户点的：它们本来就在下载队列里有自己的一行
      fast: task.lane === 'fast',
    })),
    queued: encodeQueue.length,
    total: encodeJob.total,
    done: encodeJob.done,
    failed: encodeJob.failed,
    // 当前这一条的进度（0~1）；刚排上还没开始时有可能是 0
    progress: current ? Math.max(0, Math.min(1, Number(current.progress) || 0)) : null,
    // 最近完成的任务：前端据此热刷新对应卡片的封面（动图海报 / 重压后的缩略图）
    doneList: [...encodeJob.recent],
    lastError: encodeJob.lastError,
  };
}

/** 这个作品的动图是否已经在编码队列里（排队或正在编）。 */
function encodeQueued(pid) {
  const key = String(pid);
  if (encodeJob.current?.kind === 'ugoira' && String(encodeJob.current.pid) === key) return true;
  return encodeQueue.some((task) => task.kind === 'ugoira' && String(task.pid) === key);
}

/**
 * 把一个编码任务排进共用队列。
 *
 * priority=true 给用户当场点的（重压一页、单条编码）：插到队首。
 * 同一目标已在队列里时直接复用，不会重复编。
 */
function pushEncode(task, { priority = false } = {}) {
  const same = (item) =>
    item.kind === task.kind &&
    String(item.pid) === String(task.pid) &&
    (item.page ?? null) === (task.page ?? null);

  // 正在编的那一条也算数：同一页再排一条只会白跑一遍 magick
  if (encodeJob.current && same(encodeJob.current)) return encodeJob.current;

  const existing = encodeQueue.find(same);
  if (existing) {
    if (priority) {
      existing.lane = 'fast';
      encodeQueue.splice(encodeQueue.indexOf(existing), 1);
      const at = encodeQueue.findIndex((item) => item.lane !== 'fast');
      if (at < 0) encodeQueue.push(existing);
      else encodeQueue.splice(at, 0, existing);
    }
    return existing;
  }

  const queued = { ...task, pid: String(task.pid), lane: priority ? 'fast' : 'normal', waiters: [] };
  if (priority) {
    // 和下载队列同一个约定：快速任务待在队首，彼此之间保持先来先跑
    const at = encodeQueue.findIndex((item) => item.lane !== 'fast');
    if (at < 0) encodeQueue.push(queued);
    else encodeQueue.splice(at, 0, queued);
  } else {
    encodeQueue.push(queued);
  }

  encodeJob.total += 1;
  void pumpEncodeQueue();
  return queued;
}

/** 单线程消费编码队列；停下来的任务要把等待者放掉，否则接口一直挂着。 */
async function pumpEncodeQueue() {
  if (encodeJob.running) return;
  encodeJob.running = true;
  encodeJob.stopRequested = false;
  encodeJob.startedAt = Date.now();

  try {
    while (encodeQueue.length > 0 && !encodeJob.stopRequested) {
      const task = encodeQueue.shift();
      encodeJob.current = task;
      task.progress = 0;

      // 进度写回任务对象：单个编码的百分比就从这儿读，不用另建一张表
      const onProgress = (ratio) => {
        task.progress = Math.max(task.progress ?? 0, Math.min(1, Number(ratio) || 0));
      };

      try {
        if (task.kind === 'avif') await compressPage(task.pid, task.page, task.quality, onProgress);
        else if (task.kind === 'avif-src') await compressSrcToAvif(task, onProgress);
        else if (task.kind === 'cover-avif') await compressCoverSrc(task, onProgress);
        else await encodeOneUgoira(task.pid, task.crf, onProgress);

        task.progress = 1;
        encodeJob.done += 1;
        encodeJob.recent.push({ pid: String(task.pid), kind: task.kind });
        if (encodeJob.recent.length > 40) encodeJob.recent.splice(0, encodeJob.recent.length - 40);
        // 下载队列借道进来的任务：压完再替它把索引 / 额度这些收尾，await 着做完再拿下一个
        if (task.onDone) await task.onDone();
        for (const waiter of task.waiters) waiter.resolve?.();
      } catch (err) {
        encodeJob.failed += 1;
        encodeJob.lastError = `${
          task.kind === 'ugoira'
            ? task.pid
            : task.kind === 'cover-avif'
              ? `${task.pid} 封面`
              : `${task.pid} 第 ${task.page + 1} 页`
        }：${err.message}`;
        console.warn(`编码失败：${encodeJob.lastError}`);
        task.onFail?.(err);
        for (const waiter of task.waiters) waiter.reject?.(err);
      }
    }

    if (encodeJob.stopRequested) {
      for (const task of encodeQueue.splice(0)) {
        encodeJob.total -= 1;
        task.onDrop?.();
        for (const waiter of task.waiters) waiter.reject?.(new Error('编码已停止'));
      }
    }
  } finally {
    encodeJob.running = false;
    encodeJob.current = null;
  }
}

/** 等一个编码任务跑完（手动触发的接口用）。 */
function waitEncode(task) {
  return new Promise((resolve, reject) => {
    task.waiters.push({ resolve, reject });
    void pumpEncodeQueue();
  });
}

/**
 * 动图的账：按磁盘上的实际文件算，不按收藏层。
 *
 * 以前只数 `state.records`（当前账号的四个收藏来源），于是「抓作者抓回来、还没收藏」的
 * 动图全落在外面 —— 存储空间那栏数的是文件，两边能差出几件来。
 * `entry.ugoira` 为真但 `video` 为假，就是「有 zip、还没编」。
 */
function ugoiraSnapshot() {
  let total = 0;
  let encoded = 0;
  let pending = 0;
  for (const entry of state.imageIndex.values()) {
    if (!entry.ugoira) continue;
    total += 1;
    if (entry.video) encoded += 1;
    else pending += 1;
  }
  return { total, encoded, pending, job: encodeSnapshot() };
}

/**
 * 把所有「有 zip、没视频」的动图排进编码队列。
 *
 * 目标同样来自磁盘索引，不查收藏 —— 抓回来没收藏的那些、以及记录已经不在但文件还留着的，
 * 只要 zip 在就一起编。编码只读 zip 与帧时长 sidecar，不需要作品记录。
 */
function startUgoiraBatch(crf) {
  const targets = [];
  for (const [pid, entry] of state.imageIndex) {
    if (entry.ugoira && !entry.video) targets.push(pid);
  }
  targets.sort((a, b) => Number(a) - Number(b));

  // 手动「全部编码」算新的一批：计数归零，队列里已有自动任务继续排着
  encodeJob.done = 0;
  encodeJob.failed = 0;
  encodeJob.lastError = '';
  encodeJob.total = encodeQueue.length;

  for (const pid of targets) {
    if (encodeQueued(pid)) continue;
    pushEncode({ kind: 'ugoira', pid, crf: crf ?? state.config?.video?.crf ?? 45 });
  }

  return ugoiraSnapshot();
}

/* ── 媒体维护任务：批量补原图 / 批量清理原图 ────────────────
 * 两个任务同一时间只跑一个，共用一份进度；都按 pacer / guard 的节奏走。
 */

function mediaJobSnapshot() {
  return { ...mediaJob };
}

/**
 * 批量补原图现在走下载队列，这里把队列里的原图任务折算成和原来一样的进度对象，
 * 右栏那块进度条不用改。
 */
function backfillSnapshot() {
  const active = [...queue.actives.values()].filter((task) => task.version === 'orig');
  const pending = [...queue.pending, ...queue.pendingFast].filter((task) => task.version === 'orig').length;
  return {
    kind: 'backfill',
    running: queue.origTotal > queue.origDone + queue.origFailed,
    total: queue.origTotal,
    done: queue.origDone,
    failed: queue.origFailed,
    bytes: queue.origBytes,
    current: active[0] ? `${active[0].pid} 第 ${active[0].page + 1} 页` : pending > 0 ? `排队 ${pending} 页` : null,
    startedAt: queue.origStartedAt,
    lastError: queue.origLastError,
  };
}

/** 右栏只显示一个「媒体维护」区块：正在跑的优先，否则显示最近开始的那个。 */
function pickMaintJob() {  const cleanup = mediaJobSnapshot();
  const backfill = backfillSnapshot();
  if (cleanup.running) return cleanup;
  if (backfill.running) return backfill;
  if ((backfill.startedAt || 0) >= (cleanup.startedAt || 0) && backfill.total > 0) return backfill;
  return cleanup;
}

function startMediaJob(kind, preset = null) {
  if (mediaJob.running) throw new Error('已经有一个媒体任务在跑');
  // 补齐压缩本身就是往编码队列里塞任务，不能因为它自己把队列判成「占用」
  if (kind !== 'compress' && encodeJob.running) {
    throw new Error('编码队列正在跑（AVIF 压缩 / 动图编码），等它结束再试');
  }
  Object.assign(mediaJob, {
    kind,
    running: true,
    stopRequested: false,
    total: 0,
    done: 0,
    failed: 0,
    bytes: 0,
    current: null,
    phase: '',
    received: 0,
    totalBytes: 0,
    startedAt: Date.now(),
    lastError: '',
  });
  // 新的一批压缩也算新的一批编码任务：队列空闲时把计数归零，
  // 否则「完成 154」会混进上一批动图的数字里
  if (kind === 'compress' && !encodeJob.running) {
    encodeJob.done = 0;
    encodeJob.failed = 0;
    encodeJob.lastError = '';
    encodeJob.total = encodeQueue.length;
  }
  void runMediaJob(kind, preset);
  return mediaJobSnapshot();
}

async function removeFile(filePath) {
  if (!filePath) return 0;
  const stat = await fsp.stat(filePath).catch(() => null);
  if (!stat) return 0;
  await fsp.rm(filePath, { force: true }).catch(() => {});
  return stat.size;
}

function mediaEntriesOf(kind) {
  const targetQuality = Math.min(100, Math.max(1, Number(state.config?.download?.avifQuality) || 50));
  const out = [];
  for (const entry of state.media.list()) {
    const pageMatch = entry.key.match(/^(\d+)_p(\d+)$/);
    if (pageMatch) {
      const pid = pageMatch[1];
      const page = Number(pageMatch[2]);
      const resolved = state.media.resolve(pid, page);
      if (kind === 'backfill' && resolved.hasCompressed && !resolved.hasOriginal) {
        out.push({ pid, page });
      }
      // 有原图、但最高压缩档还低于目标：批量升级到目标质量
      if (kind === 'compress' && resolved.hasOriginal && !(resolved.avifQuality >= targetQuality)) {
        out.push({ pid, page });
      }
      // 清理原图只删「已经有压缩版」的页：删完还能看，不会把作品删成缺页
      if (kind === 'cleanup' && resolved.hasCompressed && resolved.hasOriginal) {
        out.push({ pid, page, origPath: resolved.origPath });
      }
      continue;
    }

    if (kind === 'compress') {
      const coverMatch = entry.key.match(/^(\d+)_cover$/);
      if (!coverMatch) continue;
      const pid = coverMatch[1];
      const resolved = state.media.resolve(pid, 'cover');
      if (resolved?.hasOriginal && !(resolved.avifQuality >= targetQuality)) out.push({ pid, cover: true });
    }
  }
  return out;
}

/**
 * 「补齐缩略图」的目标：现有缩略图质量低于目标、或根本没有缩略图的插画页、小说封面与动图封面。
 *
 * 不在这里 identify：短边不比目标大（≤512）的页 / 封面会在生成时跳过并记入 skip，
 * 下一次点按钮就不再列出来。更低质量的旧档留给存储面板统一清理。
 */
async function thumbEntries() {
  const target = thumbQuality();

  const out = [];
  for (const entry of state.media.list()) {
    const pageMatch = entry.key.match(/^(\d+)_p(\d+)$/);
    if (pageMatch) {
      const pid = pageMatch[1];
      const page = Number(pageMatch[2]);
      if (thumbSkip.has(`${pid}#p${page}`)) continue;
      // 用 bestThumb 而不是索引里的档位：文件被手动 purge 后索引会过期
      const best = await bestThumb(`${pid}_p${page}`);
      if (best && best.quality >= target) continue;
      const resolved = state.media.resolve(pid, page);
      if (!resolved.hasCompressed && !resolved.hasOriginal) continue;
      out.push({ pid, page });
      continue;
    }

    const coverMatch = entry.key.match(/^(\d+)_cover$/);
    if (coverMatch) {
      const pid = coverMatch[1];
      if (coverThumbSkip.has(pid)) continue;
      const best = await bestThumb(`${pid}_cover`);
      if (best && best.quality >= target) continue;
      if (!hasLocalCover(pid)) continue;
      out.push({ pid, cover: true });
      continue;
    }

    // 动图首帧封面：视频在、海报不在就算缺一张。短的视频（单帧）也照样抽，
    // 不设「太小跳过」那套 —— 首帧是卡片唯一的预览，没有替代品。
    const ugoiraMatch = entry.key.match(/^(\d+)_ugoira$/);
    if (ugoiraMatch) {
      const pid = ugoiraMatch[1];
      if (!fs.existsSync(ugoiraVideoPath(pid))) continue;
      if (fs.existsSync(ugoiraPosterPath(pid))) continue;
      out.push({ pid, ugoira: true });
    }
  }
  return out;
}

/**
 * 「补录原图尺寸」的目标：磁盘上还留着压缩版、但库里没有原始尺寸的页。
 *
 * 就是「下过原图、压完又清掉」的那批 —— 当初删得干净，比例也就没了分母。
 * 查一遍不用下载：问 pixiv 要 Content-Length 就够。每量到一页立刻写库，
 * 所以这个任务随时停、随时再点都能接着往下走，不用另存断点。
 */
function missingOrigSizeEntries() {
  if (!state.db) return [];
  const known = loadPageOrigSizes(state.db);
  const out = [];
  for (const [pid, entry] of state.imageIndex) {
    if (entry.novel) continue;
    for (const page of entry.pages) {
      if (known.has(`${pid}_p${page}`)) continue;
      out.push({ pid: String(pid), page: Number(page) });
    }
  }
  // 稳定一点：一个作品几页挨着做，ajax 那份列表还能共用（见 runMediaJob 里的 urlCache）
  out.sort((a, b) => (a.pid === b.pid ? a.page - b.page : a.pid < b.pid ? -1 : 1));
  return out;
}

/**
 * 问一次「这张原图多大」，不下载正文。
 *
 * 先 HEAD；有的 CDN 对 HEAD 不给 Content-Length，就退化成只取第 0 个字节的 Range 请求，
 * 从 `Content-Range: bytes 0-0/<总长>` 里读总数。两条都走图片限速闸门。
 */
async function probeOriginalSize(url) {
  const headers = {
    Referer: 'https://www.pixiv.net/',
    'User-Agent': state.client.userAgent,
    Accept: 'image/*,*/*',
  };
  const base = { binary: true, proxy: state.config?.proxy, timeoutMs: 30000, headers };

  const res = await state.imageLimiter.run(() => httpsRequest(url, { ...base, method: 'HEAD' }));
  if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
  const size = Number(res.headers?.['content-length']) || 0;
  if (size > 0) return size;

  const ranged = await state.imageLimiter.run(() =>
    httpsRequest(url, { ...base, headers: { ...headers, Range: 'bytes=0-0' } }),
  );
  if (ranged.status >= 400) throw new Error(`HTTP ${ranged.status}`);
  const total = String(ranged.headers?.['content-range'] ?? '').split('/')[1];
  return Number(total) || 0;
}

/**
 * 补一页的原始尺寸：先要这个作品的页列表（一个作品只要一次），再探那一页的大小。
 * 拿不到就抛错，让上层的批量任务记成失败，不影响其余页。
 */
async function backfillOneOrigSize(target, urlCache) {
  const pid = String(target.pid);
  let urls = urlCache.get(pid);
  if (!urls) {
    const pages = await state.client.ajax(`/ajax/illust/${pid}/pages`, { lang: 'zh' }, {});
    urls = Array.isArray(pages) ? pages.map((item) => item?.urls?.original ?? null) : [];
    urlCache.set(pid, urls);
  }

  const url = urls[Number(target.page)];
  if (!url) throw new Error(`第 ${Number(target.page) + 1} 页没有原图地址`);
  const size = await probeOriginalSize(url);
  if (!size) throw new Error('拿不到原图大小');
  recordPageOrigSize(state.db, pid, target.page, size);
  return size;
}

/**
 * 「清理未收藏作品」的目标：磁盘上有东西、当前账号却没收藏的作品。
 *
 * 按作品整个删（原图 / 压缩版 / 缩略图 / 动图包与视频 / 小说文本），粒度到作品而不是页 ——
 * 这些作品已经不打算留了，留半页没有意义。
 *
 * 正在下载或编码的作品跳过：那批文件正被别的流程读写，删了进去只会两头难看；
 * 这一轮不删，下次点还有。
 */
function unbookmarkedWorkEntries() {
  if (!state.uid || !state.db) return [];

  const bookmarked = bookmarkedPids(state.db, state.uid);
  const busy = new Set();
  for (const task of queue.actives.values()) busy.add(String(task.pid));
  if (encodeJob.current?.pid !== undefined) busy.add(String(encodeJob.current.pid));

  const out = [];
  const seen = new Set();
  for (const [pid, entry] of state.imageIndex) {
    if (bookmarked.has(String(pid)) || busy.has(String(pid))) continue;
    if (entry.pages.size === 0 && !entry.ugoira && !entry.video && !entry.novel) continue;
    seen.add(String(pid));
    out.push({ pid: String(pid) });
  }

  // 只有封面、没有正文的小说不进 imageIndex，单独从媒体索引补一遍
  for (const item of state.media?.list() ?? []) {
    const match = item.key.match(/^(\d+)_cover$/);
    if (!match) continue;
    const pid = match[1];
    if (seen.has(pid) || bookmarked.has(pid) || busy.has(pid)) continue;
    if (!hasLocalCover(pid)) continue;
    seen.add(pid);
    out.push({ pid });
  }
  return out;
}

/**
 * 「清理动图 zip」的目标：已经有视频的 zip。
 *
 * 只清编好的那些 —— 视频还在，作品照样能看；没编码的 zip 是唯一的源，删了就再也编不出来。
 */
async function ugoiraZipEntries() {
  const out = [];
  let names = [];
  try {
    names = await fsp.readdir(IMAGES_DIR);
  } catch {
    return out;
  }
  for (const name of names) {
    const match = name.match(/^(\d+)_ugoira\.zip$/);
    if (!match) continue;
    const pid = match[1];
    if (!fs.existsSync(ugoiraVideoPath(pid))) continue;
    out.push({ pid });
  }
  return out;
}

/**
 * 这一页正在排队做点什么（详情页的进度条用）。
 *
 * 补原图走下载队列、补压缩走编码队列，两条队列的「排队位置」都得能报出来，
 * 前端不用去猜「点了没反应」到底是卡了还是在排队。
 */
function pageTaskState(pid, page) {
  const key = pageTaskKey(pid, page, 'orig');
  const task = queue.queued.get(key);
  const downloadActive = queue.actives.has(key);
  const downloadAhead = task
    ? Math.max(0, lanePending(task.lane === 'fast' ? 'fast' : 'normal').findIndex((item) => item.key === key))
    : 0;
  const live = downloadActive ? queue.actives.get(key) : null;

  const matches = (item) =>
    (item.kind === 'avif' || item.kind === 'avif-src') &&
    String(item.pid) === String(pid) &&
    Number(item.page) === Number(page);
  const encodeActive = Boolean(encodeJob.current && matches(encodeJob.current));
  const encodeIndex = encodeQueue.findIndex(matches);

  return {
    download: task
      ? {
          active: downloadActive,
          ahead: downloadAhead,
          phase: live?.phase ?? null,
          received: Number.isFinite(live?.received) ? live.received : null,
          totalBytes: live?.total || null,
          ratio: Number.isFinite(live?.ratio) ? live.ratio : null,
        }
      : null,
    encode: encodeActive
      ? { active: true, ahead: 0, ratio: Number(encodeJob.current?.progress) || 0 }
      : encodeIndex >= 0
        ? { active: false, ahead: encodeIndex, ratio: null }
        : null,
  };
}

async function runCoverMaintenance() {
  /* 第一段：核对缺封面文件的小说的封面地址。
   * 只问真正需要补的作者 —— 已经有本地封面的作品不必再去核一遍地址。 */
  const byAuthor = new Map();
  for (const record of state.byPid.values()) {
    if (record.type !== 'novel') continue;
    if (record.status === 'unavailable') continue;
    if (hasLocalCover(record.pid)) continue;
    const authorId = String(record.author_id ?? '');
    if (!authorId || authorId === '0') continue;
    if (!byAuthor.has(authorId)) byAuthor.set(authorId, []);
    byAuthor.get(authorId).push(String(record.pid));
  }

  const authors = [...byAuthor.entries()];
  mediaJob.phase = 'check';
  mediaJob.total = authors.length;
  mediaJob.done = 0;
  mediaJob.failed = 0;
  mediaJob.bytes = 0;

  const BATCH = 100;
  for (const [authorId, pids] of authors) {
    if (mediaJob.stopRequested) break;
    mediaJob.current = `核对封面地址 ${authorId}`;
    try {
      for (let start = 0; start < pids.length; start += BATCH) {
        if (mediaJob.stopRequested) break;
        const slice = pids.slice(start, start + BATCH);
        const works = await state.client.fetchUserWorkDetails(authorId, 'novel', slice);
        await bumpQuota({ requests: 1 });

        for (const raw of works) {
          const record = state.byPid.get(String(raw.id ?? ''));
          if (!record || record.type !== 'novel') continue;
          const url = novelCoverUrl(raw.url ?? '');
          if (!url || url === record.cover_url) continue;
          record.cover_url = url;
          await saveArtworkFields(record);
        }
      }
      mediaJob.done += 1;
    } catch (err) {
      mediaJob.failed += 1;
      mediaJob.lastError = `核对 ${authorId}：${err.message}`;
      if (err?.name === 'GuardTripped' || err?.name === 'DailyLimitReached') {
        mediaJob.stopRequested = true;
      }
    }
  }

  /* 第二段：按当前下载选项补文件。keepOriginal 开 = 要原图，关 = 要 AVIF。 */
  if (mediaJob.stopRequested) {
    mediaJob.current = null;
    mediaJob.running = false;
    return;
  }
  const missing = [];
  for (const record of state.byPid.values()) {
    if (record.type !== 'novel') continue;
    if (record.status === 'unavailable') continue;
    if (hasLocalCover(record.pid)) continue;
    if (!novelCoverUrl(record.cover_url ?? '')) continue;
    missing.push(record);
  }

  mediaJob.phase = 'download';
  mediaJob.total = missing.length;
  mediaJob.done = 0;
  mediaJob.failed = 0;

  for (const record of missing) {
    if (mediaJob.stopRequested) break;
    const pid = String(record.pid);
    mediaJob.current = `${pid} 封面`;
    mediaJob.received = 0;
    mediaJob.totalBytes = 0;
    try {
      await ensureCoverDownload(pid, {
        fast: false,
        record,
        onBytes: (info) => {
          mediaJob.received = info.received;
          mediaJob.totalBytes = info.total || 0;
        },
      });
      await waitCoverFile(pid, 120000);
      if (!hasLocalCover(pid) && !state.coverPending.has(pid) && !coverQueuedForEncode(pid)) {
        throw new Error('封面没有落盘');
      }
      const resolved = resolveCover(pid);
      const file = resolved?.avifPath ?? resolved?.origPath;
      if (file) {
        const stat = await fsp.stat(file).catch(() => null);
        mediaJob.bytes += stat?.size ?? 0;
      }
      mediaJob.done += 1;
    } catch (err) {
      mediaJob.failed += 1;
      mediaJob.lastError = `${pid}：${err.message}`;
      if (err?.name === 'GuardTripped' || err?.name === 'DailyLimitReached') {
        mediaJob.stopRequested = true;
        break;
      }
    }
  }

  mediaStatsCache.at = 0;
  mediaJob.current = null;
  mediaJob.running = false;
}

/**
 * 批量生成缩略图：插画页与小说封面都算。
 *
 * 两个 worker 对着 withThumbSlot 的两个槽位跑；源走「最高质量压缩版、否则原图」，
 * 短边 ≤640 的 ensureThumb 会直接跳过（返回 null），也算这一条处理完。
 * 只补/升级到目标质量；更低质量的旧档留给存储面板的「清理低质量版本」。
 */
async function runThumbMaintenance(targets) {
  mediaJob.total = targets.length;
  let next = 0;
  const nameOf = (target) =>
    target.cover ? `${target.pid} 封面`
      : target.ugoira ? `${target.pid} 动图封面`
        : `${target.pid} 第 ${target.page + 1} 页`;

  const worker = async () => {
    for (;;) {
      if (mediaJob.stopRequested) return;
      const index = next;
      next += 1;
      if (index >= targets.length) return;
      const target = targets[index];
      mediaJob.current = nameOf(target);
      mediaJob.phase = 'thumb';
      try {
        const got = target.cover
          ? await ensureCoverThumb(target.pid)
          : target.ugoira
            ? await ensureUgoiraPoster(target.pid)
            : await ensureThumb(target.pid, target.page);
        if (got) {
          const stat = await fsp.stat(got).catch(() => null);
          mediaJob.bytes += stat?.size ?? 0;
        }
        mediaJob.done += 1;
      } catch (err) {
        mediaJob.failed += 1;
        mediaJob.lastError = `${nameOf(target)}：${err.message}`;
      }
    }
  };

  await Promise.all([worker(), worker()]);
}

/**
 * 批量补作者头像：一位作者两次请求（/ajax/user 拿地址 + 下那张小图），
 * 都走普通车道，不并发。抓不到的分两种处理 ——
 *   · 查无此人（404 / 明确说不存在）：记进失败清单，以后不再问；
 *   · 网络、限速、偶发错误：只算这条失败，下次点还会试，别把临时故障当成永久事实。
 */
async function runAvatarMaintenance(ids) {
  mediaJob.total = ids.length;
  mediaJob.phase = 'avatar';

  for (const id of ids) {
    if (mediaJob.stopRequested) break;
    const name = state.artists.get(String(id))?.name;
    mediaJob.current = name ? `${name}（${id}）` : `#${id}`;
    try {
      const got = await fetchAvatarFile(id, { fast: false });
      if (!got) {
        // 接口给了、但没有头像地址：这个人真没头像，记下来别再来问
        markAvatarMissing(id, '没有头像地址');
        mediaJob.failed += 1;
      } else {
        const stat = await fsp.stat(got).catch(() => null);
        mediaJob.bytes += stat?.size ?? 0;
        mediaJob.done += 1;
      }
    } catch (err) {
      mediaJob.failed += 1;
      mediaJob.lastError = `${id}：${err.message}`;
      if (err?.name === 'GuardTripped' || err?.name === 'DailyLimitReached') {
        mediaJob.stopRequested = true;
        break;
      }
      if (isGoneUser(err)) markAvatarMissing(id, err.message);
    }
    // 一位作者一次接口请求，和「抓取作者信息」同一套记账口径；那张小图本身不计
    await bumpQuota({ requests: 1 });
  }
}

/**
 * 清理低质量版本：每个页面/封面只保留最高质量的主图和缩略图，删掉其余。
 * 不会删唯一一份；更低档只有在存在更高档时才会进清理列表。
 */
async function runLowQualityCleanup() {
  const mainTargets = [];
  for (const entry of state.media.list()) {
    let pid = '';
    let page = null;
    const pageMatch = entry.key.match(/^(\d+)_p(\d+)$/);
    if (pageMatch) {
      pid = pageMatch[1];
      page = Number(pageMatch[2]);
    } else {
      const coverMatch = entry.key.match(/^(\d+)_cover$/);
      if (!coverMatch) continue;
      pid = coverMatch[1];
      page = 'cover';
    }
    const resolved = state.media.resolve(pid, page);
    if (resolved.avifVersions.length > 1) {
      mainTargets.push({ pid, page, drop: resolved.avifVersions.slice(1) });
    }
  }

  const index = await getThumbIndex();
  const thumbTargets = [];
  for (const [key, byRank] of index) {
    const sorted = [...byRank.values()].sort((a, b) => b.rank - a.rank);
    const keep = sorted.find((item) => fs.existsSync(path.join(THUMB_DIR, item.file)));
    if (!keep) continue;
    const drop = sorted.filter(
      (item) => item !== keep && fs.existsSync(path.join(THUMB_DIR, item.file)),
    );
    if (drop.length > 0) thumbTargets.push({ key, drop });
  }

  mediaJob.total = mainTargets.length + thumbTargets.length;
  mediaJob.phase = 'cleanup';

  for (const target of mainTargets) {
    if (mediaJob.stopRequested) break;
    mediaJob.current = target.page === 'cover' ? `${target.pid} 封面` : `${target.pid} 第 ${target.page + 1} 页`;
    try {
      for (const version of target.drop) {
        mediaJob.bytes += await removeFile(version.path);
        state.media.removeCompressed(target.pid, target.page, version.quality);
      }
      mediaJob.done += 1;
    } catch (err) {
      mediaJob.failed += 1;
      mediaJob.lastError = `${target.pid}：${err.message}`;
    }
  }

  for (const target of thumbTargets) {
    if (mediaJob.stopRequested) break;
    mediaJob.current = `${target.key} 缩略图`;
    try {
      for (const item of target.drop) {
        mediaJob.bytes += await removeFile(path.join(THUMB_DIR, item.file));
        const byRank = index.get(target.key);
        if (byRank?.get(item.rank)?.file === item.file) byRank.delete(item.rank);
      }
      mediaJob.done += 1;
    } catch (err) {
      mediaJob.failed += 1;
      mediaJob.lastError = `${target.key}：${err.message}`;
    }
  }

  mediaStatsCache.at = 0;
}

async function runMediaJob(kind, preset = null) {
  // 补齐封面有自己的两段式流程（先核对地址、再补文件），不走下面的 target 循环
  if (kind === 'covers') {
    try {
      await runCoverMaintenance();
    } finally {
      // 中途抛了也得把槽位让出来，否则按钮永远停在「维护中」
      mediaJob.running = false;
      mediaJob.current = null;
      mediaStatsCache.at = 0;
    }
    return;
  }

  // 补齐缩略图同样是独立的批量流程：页、封面与动图首帧都走这两条 worker
  if (kind === 'thumbs') {
    try {
      await runThumbMaintenance(preset ?? (await thumbEntries()));
    } finally {
      mediaStatsCache.at = 0;
      mediaJob.running = false;
      mediaJob.current = null;
    }
    return;
  }

  // 补齐作者头像同样是独立的批量流程：一位作者两条请求，不走 mediaEntries 那套
  if (kind === 'avatars') {
    try {
      await runAvatarMaintenance(preset ?? avatarTargets());
    } catch (err) {
      mediaJob.lastError = err.message;
    } finally {
      mediaStatsCache.at = 0;
      mediaJob.running = false;
      mediaJob.current = null;
    }
    return;
  }

  // 清理低质量版本：主图与缩略图都按「保留最高档」处理
  if (kind === 'cleanup-low-quality') {
    try {
      await runLowQualityCleanup();
    } finally {
      mediaStatsCache.at = 0;
      mediaJob.running = false;
      mediaJob.current = null;
    }
    return;
  }

  // 重建媒体索引：扫目录校正。这件活只有一遍扫描 + 一次整份写回，
  // 不是逐条处理，所以不先进下面的 target 循环。
  if (kind === 'rebuild-index') {
    try {
      mediaJob.phase = 'scan';
      const result = await state.media.rebuild();
      mediaJob.total = result.entries;
      mediaJob.done = result.entries;
    } catch (err) {
      mediaJob.failed = 1;
      mediaJob.lastError = err.message;
    } finally {
      mediaStatsCache.at = 0;
      mediaJob.running = false;
      mediaJob.current = null;
    }
    return;
  }

  /** 进度行上的名字：动图按作品算，静态图按页算。 */
  const nameOf = (target) =>
    target.cover ? `${target.pid} 封面` : target.page === undefined ? target.pid : `${target.pid} 第 ${target.page + 1} 页`;

  // preset 由调用方算好（点按钮时就能把「一共几条」告诉界面），这里不再重复扫一遍索引
  let targets = [];
  try {
    targets = preset ?? (kind === 'cleanup-ugoira' ? await ugoiraZipEntries() : mediaEntriesOf(kind));
  } catch (err) {
    mediaJob.running = false;
    mediaJob.lastError = err.message;
    return;
  }

  mediaJob.total = targets.length;

  // 补原图尺寸按作品取页列表：一个作品几页连着做，这份列表可以共用
  const urlCache = new Map();

  for (const target of targets) {
    if (mediaJob.stopRequested) break;
    mediaJob.current = nameOf(target);
    try {
      if (kind === 'backfill') {
        // 补原图是逐页的下载：进度就报「这一页收了多少 / 一共多大」
        mediaJob.phase = 'download';
        mediaJob.received = 0;
        mediaJob.totalBytes = 0;
        const got = await downloadOriginalNow(target.pid, target.page, {
          fast: false,
          onBytes: (info) => {
            mediaJob.received = info.received;
            mediaJob.totalBytes = info.total || 0;
          },
        });
        await bumpQuota({ files: 1, bytes: got.bytes });
        mediaJob.bytes += got.bytes ?? 0;
      } else if (kind === 'compress') {
        const quality = Math.min(100, Math.max(1, Number(state.config?.download?.avifQuality) || 50));
        if (target.cover) {
          const got = await compressCoverFromOriginal(target.pid, quality);
          mediaJob.bytes += got.bytes ?? 0;
        } else {
          // 排进共用的编码队列，一个一个等：优先级低的排后面，用户当场点的照样插队
          const task = pushEncode({ kind: 'avif', pid: target.pid, page: target.page, quality });
          await waitEncode(task);
          const stat = await fsp
            .stat(path.join(IMAGES_DIR, `${target.pid}_p${target.page}_q${quality}.avif`))
            .catch(() => null);
          mediaJob.bytes += stat?.size ?? 0;
        }
      } else if (kind === 'cleanup-ugoira') {
        mediaJob.bytes += await removeFile(ugoiraZipPath(target.pid));
        // 索引里的 ugoira 标记不动：有视频就算「有图可看」，和启动扫描的口径保持一致
      } else if (kind === 'backfill-orig-sizes') {
        // 只问大小、不下载：量到就写库，下一次点这个按钮自然跳过已经量过的页
        mediaJob.bytes += await backfillOneOrigSize(target, urlCache);
      } else if (kind === 'cleanup-unbookmarked') {
        // 按作品整个删：两版、缩略图、动图包与视频都在 deleteWorkMedia 里，
        // 小说文本不在它的范围内，单独补一刀，然后把索引里那条整个摘掉
        const pid = String(target.pid);
        mediaJob.bytes += await deleteWorkMedia(pid);
        mediaJob.bytes += await removeFile(path.join(IMAGES_DIR, `${pid}.txt`));
        const entry = state.imageIndex.get(pid);
        if (entry) {
          entry.novel = false;
          if (entry.pages.size === 0 && !entry.ugoira && !entry.video) state.imageIndex.delete(pid);
        }
      } else {
        mediaJob.bytes += await removeFile(target.origPath);
        // 索引里还留着 ext，但 resolve() 以文件是否存在为准，界面不会误报
      }
      mediaJob.done += 1;
    } catch (err) {
      mediaJob.failed += 1;
      mediaJob.lastError = `${nameOf(target)}：${err.message}`;
    }
  }

  mediaStatsCache.at = 0;
  mediaJob.running = false;
  mediaJob.current = null;
}

/** 删掉一页的某一版或全部；返回释放的字节数。 */
async function deletePageMedia(pid, page, what) {
  const key = String(pid);
  const resolved = state.media.resolve(key, page);
  let bytes = 0;

  if (what === 'orig' || what === 'all') {
    bytes += await removeFile(resolved.origPath);
  }
  if (what === 'compressed' || what === 'all') {
    for (const version of resolved.avifVersions) {
      bytes += await removeFile(version.path);
      state.media.removeCompressed(key, page, version.quality);
    }
    // 兜底：索引没记到的无后缀老文件
    bytes += await removeFile(path.join(IMAGES_DIR, `${key}.avif`));
    bytes += await removeAllThumbsFor(`${key}_p${page}`);
    thumbSkip.delete(`${key}#p${page}`);
  }

  const stillOrig = what === 'orig' || what === 'all' ? false : resolved.hasOriginal;
  const stillAvif = what === 'compressed' || what === 'all' ? false : resolved.hasCompressed;
  if (!stillOrig && !stillAvif) state.media.forget(key, page);

  const entry = state.imageIndex.get(key);
  if (entry) {
    // 只删原图时页还在（压缩版仍可看）；两版都没了才从索引里去掉
    if (!stillOrig && !stillAvif) entry.pages.delete(page);
    if (entry.pages.size === 0 && !entry.ugoira && !entry.novel) state.imageIndex.delete(key);
  }

  mediaStatsCache.at = 0;
  return bytes;
}

/** 彻底删除一个作品的全部媒体：所有页的两个版本、缩略图、动图 zip / 视频 / 封面。 */
async function deleteWorkMedia(pid) {
  const key = String(pid);
  const entry = state.imageIndex.get(key);
  const pages = new Set(entry?.pages ?? []);

  // 索引里没有的页（比如手动放进来的文件）也扫一遍，别漏
  for (const item of state.media.list()) {
    const match = item.key.match(/^(\d+)_p(\d+)$/);
    if (match && match[1] === key) pages.add(Number(match[2]));
  }

  let bytes = 0;
  for (const page of pages) {
    bytes += await deletePageMedia(key, page, 'all');
  }

  bytes += await removeFile(ugoiraVideoPath(key));
  bytes += await removeFile(ugoiraZipPath(key));
  bytes += await removeFile(ugoiraMetaPath(key));
  bytes += await removeFile(ugoiraPosterPath(key));
  state.media.forgetUgoira(key);

  // 小说封面：所有质量版本的压缩版 / 原图（含旧版 images/<pid>_cover.jpg）和它的缩略图
  const coverResolved = resolveCover(key);
  for (const version of coverResolved?.avifVersions ?? []) bytes += await removeFile(version.path);
  bytes += await removeFile(path.join(IMAGES_DIR, `${key}_cover.avif`));
  for (const ext of ORIG_EXTENSIONS) bytes += await removeFile(path.join(ORIG_DIR, `${key}_cover.${ext}`));
  for (const ext of ['jpg', 'jpeg', 'png', 'webp', 'gif']) {
    bytes += await removeFile(path.join(IMAGES_DIR, `${key}_cover.${ext}`));
  }
  bytes += await removeAllThumbsFor(`${key}_cover`);
  coverThumbSkip.delete(key);
  state.media.forget(key, 'cover');

  if (entry) {
    entry.pages.clear();
    entry.ugoira = false;
    entry.video = false;
    if (!entry.novel) state.imageIndex.delete(key);
  }

  mediaStatsCache.at = 0;
  return bytes;
}


/**
 * 静态图 / 动图的整体占用（下载管理面板用）。
 *
 * 静态图（按页）和动图（按作品，一包 zip + 一段 mp4）是两种东西，不能混在一个数字里：
 * zip 占了 2 GB 而视频只有几十 MB，合起来算平均体积毫无意义。
 *
 * 要算体积就得 stat 每一个文件，一万多个逐个来会明显卡，所以：
 * 分批并发（每批 64）、结果缓存 30 秒，下载 / 压缩 / 清理后主动作废。
 */
let mediaStatsCache = { at: 0, data: null };

async function computeMediaStats() {
  if (mediaStatsCache.data && Date.now() - mediaStatsCache.at < 30000) return mediaStatsCache.data;

  /** 扫一个目录，把匹配出来的文件名折成一个 key，返回 key -> 字节数。 */
  async function scanDir(dir, keyOf) {
    const out = new Map(); // key -> bytes
    let names = [];
    try {
      names = await fsp.readdir(dir);
    } catch {
      return out;
    }

    const matched = [];
    for (const name of names) {
      const key = keyOf(name);
      if (key) matched.push([key, name]);
    }

    for (let i = 0; i < matched.length; i += 64) {
      const slice = matched.slice(i, i + 64);
      const stats = await Promise.all(
        slice.map(([, name]) => fsp.stat(path.join(dir, name)).catch(() => null)),
      );
      slice.forEach(([key], index) => {
        const stat = stats[index];
        if (stat) out.set(key, stat.size);
      });
    }
    return out;
  }

  /**
   * 同上，但按作品汇总（缩略图一页两张、小说只有一份），并把「文件数」也记下来：
   * 未收藏那一行是按文件数的，光有字节数不够。
   */
  async function scanByPid(dir, pidOf) {
    const byPid = new Map(); // pid -> { bytes, files }
    const result = { byPid, files: 0, bytes: 0 };
    let names = [];
    try {
      names = await fsp.readdir(dir);
    } catch {
      return result;
    }

    const matched = [];
    for (const name of names) {
      const pid = pidOf(name);
      if (pid) matched.push([pid, name]);
    }

    for (let i = 0; i < matched.length; i += 64) {
      const slice = matched.slice(i, i + 64);
      const stats = await Promise.all(
        slice.map(([, name]) => fsp.stat(path.join(dir, name)).catch(() => null)),
      );
      slice.forEach(([pid], index) => {
        const stat = stats[index];
        if (!stat) return;
        const entry = byPid.get(pid) ?? { bytes: 0, files: 0 };
        entry.bytes += stat.size;
        entry.files += 1;
        byPid.set(pid, entry);
        result.files += 1;
        result.bytes += stat.size;
      });
    }
    return result;
  }

  /** 扫主图 AVIF 的所有质量版本，按页/封面分别汇总。 */
  async function scanAvifVersions(dir) {
    const pageAll = new Map(); // key -> [{ quality, bytes }]
    const coverAll = new Map(); // pid -> [{ quality, bytes }]
    let names = [];
    try {
      names = await fsp.readdir(dir);
    } catch {
      /* 目录还没建 */
    }
    const matched = [];
    for (const name of names) {
      let m = name.match(/^(\d+)_p(\d+)_q(\d+)\.avif$/);
      if (m) {
        matched.push(['page', `${m[1]}_p${m[2]}`, Number(m[3]), name]);
        continue;
      }
      m = name.match(/^(\d+)_p(\d+)\.avif$/);
      if (m) {
        matched.push(['page', `${m[1]}_p${m[2]}`, LEGACY_QUALITY, name]);
        continue;
      }
      m = name.match(/^(\d+)_cover_q(\d+)\.avif$/);
      if (m) {
        matched.push(['cover', m[1], Number(m[2]), name]);
        continue;
      }
      m = name.match(/^(\d+)_cover\.avif$/);
      if (m) matched.push(['cover', m[1], LEGACY_QUALITY, name]);
    }

    for (let i = 0; i < matched.length; i += 64) {
      const slice = matched.slice(i, i + 64);
      const stats = await Promise.all(
        slice.map(([, , , name]) => fsp.stat(path.join(dir, name)).catch(() => null)),
      );
      slice.forEach(([kind, key, quality], index) => {
        const stat = stats[index];
        if (!stat) return;
        const map = kind === 'page' ? pageAll : coverAll;
        const list = map.get(key) ?? [];
        list.push({ quality, bytes: stat.size });
        map.set(key, list);
      });
    }

    const summarize = (all) => {
      const best = new Map();
      const byKey = new Map();
      let totalBytes = 0;
      let files = 0;
      let redundantBytes = 0;
      let redundantFiles = 0;
      for (const [key, list] of all) {
        list.sort((a, b) => b.quality - a.quality);
        byKey.set(key, list);
        best.set(key, list[0].bytes);
        totalBytes += list.reduce((sum, item) => sum + item.bytes, 0);
        files += list.length;
        for (let i = 1; i < list.length; i += 1) {
          redundantBytes += list[i].bytes;
          redundantFiles += 1;
        }
      }
      return { best, byKey, totalBytes, files, redundantBytes, redundantFiles };
    };

    return { pages: summarize(pageAll), covers: summarize(coverAll) };
  }

  /** 扫缩略图的所有质量档，按 key 求最高档与可清理量。 */
  async function scanThumbQuality() {
    const all = new Map(); // key -> Map<rank, { quality, rank, bytes, file }>
    let names = [];
    try {
      names = await fsp.readdir(THUMB_DIR);
    } catch {
      return { best: new Map(), redundantFiles: 0, redundantBytes: 0 };
    }
    const matched = [];
    for (const name of names) {
      const info = parseThumbName(name);
      if (info) matched.push([name, info]);
    }
    for (let i = 0; i < matched.length; i += 64) {
      const slice = matched.slice(i, i + 64);
      const stats = await Promise.all(
        slice.map(([name]) => fsp.stat(path.join(THUMB_DIR, name)).catch(() => null)),
      );
      slice.forEach(([name, info], index) => {
        const stat = stats[index];
        if (!stat) return;
        const byRank = all.get(info.key) ?? new Map();
        byRank.set(info.rank, { ...info, bytes: stat.size, file: name });
        all.set(info.key, byRank);
      });
    }

    const best = new Map();
    let redundantFiles = 0;
    let redundantBytes = 0;
    for (const [key, byRank] of all) {
      const sorted = [...byRank.values()].sort((a, b) => b.rank - a.rank);
      best.set(key, sorted[0]);
      for (let i = 1; i < sorted.length; i += 1) {
        redundantFiles += 1;
        redundantBytes += sorted[i].bytes;
      }
    }
    return { best, redundantFiles, redundantBytes };
  }

  // 页级：静态图的压缩版 / 原图，key 都是 pid_pN
  const pageKey = (pattern) => (name) => {
    const match = name.match(pattern);
    return match ? `${match[1]}_p${match[2]}` : null;
  };
  // 作品级：动图的 zip / 视频，key 就是 pid
  const pidKey = (pattern) => (name) => {
    const match = name.match(pattern);
    return match ? match[1] : null;
  };

  const [avifScan, thumbQualityScan, orig, zip, video] = await Promise.all([
    scanAvifVersions(IMAGES_DIR),
    scanThumbQuality(),
    scanDir(ORIG_DIR, pageKey(/^(\d+)_p(\d+)\.([a-z0-9]+)$/i)),
    scanDir(IMAGES_DIR, pidKey(/^(\d+)_ugoira\.zip$/)),
    scanDir(IMAGES_DIR, pidKey(/^(\d+)_ugoira\.mp4$/)),
  ]);
  const avif = avifScan.pages.best;

  // 小说封面原图 / 旧版封面（压缩版的所有质量档在 avifScan.covers 里）
  const [coverOrig, coverLegacy] = await Promise.all([
    scanDir(ORIG_DIR, pidKey(/^(\d+)_cover\.([a-z0-9]+)$/i)),
    scanDir(IMAGES_DIR, pidKey(/^(\d+)_cover\.(jpe?g|png|webp|gif)$/i)),
  ]);

  /* 缩略图命名并存：新的 `pid_p0_512.avif` / `pid_cover_512.avif`，
   * 旧的 `pid_p0.jpg` / `pid_p0_256.jpg` / `pid_p0_256s.jpg` / `pid_p0_512s.jpg`，
   * 以及 `ugoira-pid.jpg`（动图海报）。旧文件占了 2 GB 量级，
   * 只认新命名会把它们漏在统计外面，整根堆叠条都是错的。 */
  const thumbPid = (name) => {
    const match = name.match(
      /^(?:(\d+)_p\d+_\d+(?:q\d+)?\.avif|(\d+)_p\d+(?:_\d+s?)?\.jpg|ugoira-(\d+)\.jpg|(\d+)_cover_\d+(?:q\d+)?\.avif|(\d+)_cover_\d+s?\.jpg)$/,
    );
    return match ? match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] : null;
  };
  const novelPid = (name) => {
    const match = name.match(/^(\d+)\.txt$/);
    return match ? match[1] : null;
  };

  const [txt, thumbs] = await Promise.all([
    scanByPid(IMAGES_DIR, novelPid),
    scanByPid(THUMB_DIR, thumbPid),
  ]);

  const sum = (map) => {
    let bytes = 0;
    for (const size of map.values()) bytes += size;
    return bytes;
  };

  /* 小说封面：压缩版 / 原图 / 旧版 jpg 各算各的文件，加起来进「小说」这一档。
   * 同一 pid 可能同时有原图和旧版封面（手动留的），都占磁盘就都算。 */
  let coverFiles = 0;
  let coverBytes = 0;
  const coversByPid = new Map(); // pid -> { bytes, files }
  const addCoverFile = (pid, size) => {
    coverFiles += 1;
    coverBytes += size;
    const entry = coversByPid.get(pid) ?? { bytes: 0, files: 0 };
    entry.bytes += size;
    entry.files += 1;
    coversByPid.set(pid, entry);
  };
  for (const [pid, list] of avifScan.covers.byKey) {
    for (const version of list) addCoverFile(pid, version.bytes);
  }
  for (const [pid, size] of coverOrig) addCoverFile(pid, size);
  for (const [pid, size] of coverLegacy) addCoverFile(pid, size);

  /* 压缩率的分母来自库里记的原图尺寸，而不是磁盘上还剩几张原图 ——
   * 清理过原图之后比例要照旧能用，否则「想算得准就得留着占地方的大文件」这件事永远解不开。
   * 只算「这一页有压缩版、并且记过原图尺寸」的页，两边对不上就是没人量的页，跳过。 */
  const origSizes = state.db ? loadPageOrigSizes(state.db) : new Map();
  let sampleAvif = 0;
  let sampleOrig = 0;
  let samplePages = 0;
  for (const [key, size] of avif) {
    const recorded = origSizes.get(key);
    if (recorded === undefined) continue;
    sampleAvif += size;
    sampleOrig += recorded;
    samplePages += 1;
  }
  const ratio = sampleOrig > 0 ? sampleAvif / sampleOrig : null;

  /* 已清理的原图：压缩版还在、磁盘上的原图已经没了
   * （整件删掉的不算「清理原图」，那是删作品）。
   *
   * 精确大小只有量过的页才有（page_sizes）；还没量的页先用「已量样本的压缩率」反推，
   * 让这一行的总量从一开始就接近最终值，而不是等补录跑完两万多页才跳出来。
   * 估算的页数一并报给界面，它据此在数字前加 ~；全部量过之后 estimatedPages 归零。 */
  let cleanedPages = 0;
  let cleanedOrigBytes = 0;
  let cleanedEstimatedPages = 0;
  for (const [key, avifBytes] of avif) {
    if (orig.has(key)) continue;
    cleanedPages += 1;
    const recorded = origSizes.get(key);
    if (recorded !== undefined) {
      cleanedOrigBytes += recorded;
    } else if (ratio > 0) {
      cleanedOrigBytes += avifBytes / ratio;
      cleanedEstimatedPages += 1;
    }
  }
  cleanedOrigBytes = Math.round(cleanedOrigBytes);

  /* 动图压缩率：原图大小以库里的记录优先（zip 清掉之后磁盘上就量不到了），
   * 没记录才回退到磁盘上的 zip。这样「清理动图包」之后这一格的比例照样在。 */
  let bothZip = 0;
  let bothVideo = 0;
  let bothPairs = 0;
  for (const [pid, videoSize] of video) {
    const origSize = origSizes.get(`${pid}_ugoira`) ?? zip.get(pid);
    if (!(origSize > 0)) continue;
    bothZip += origSize;
    bothVideo += videoSize;
    bothPairs += 1;
  }

  let missingOriginals = 0;
  for (const key of avif.keys()) {
    if (!orig.has(key)) missingOriginals += 1;
  }
  // 「有原图没压缩」的页：批量补齐压缩就是冲它们去的
  let missingCompressed = 0;
  for (const key of orig.keys()) {
    if (!avif.has(key)) missingCompressed += 1;
  }
  // 「补原图大小」按钮还差多少页：统计口径和它的目标列表完全一致，界面拿它写按钮 tooltip
  const missingSizes = missingOrigSizeEntries().length;

  /* 动图这边同理：zip 已经清了、视频还在的那些作品，当初那包 zip 有多大。
   * 动图没有页码，库里用 pid_ugoira 这个键记一包；没记过的那一包按视频体积反推。 */
  const ugoiraRatio = bothZip > 0 ? bothVideo / bothZip : null;
  let cleanedUgoiraFiles = 0;
  let cleanedUgoiraBytes = 0;
  let cleanedUgoiraEstimated = 0;
  for (const [pid, videoBytes] of video) {
    if (zip.has(pid)) continue;
    cleanedUgoiraFiles += 1;
    const recorded = origSizes.get(`${pid}_ugoira`);
    if (recorded !== undefined) {
      cleanedUgoiraBytes += recorded;
    } else if (ugoiraRatio > 0) {
      cleanedUgoiraBytes += videoBytes / ugoiraRatio;
      cleanedUgoiraEstimated += 1;
    }
  }
  cleanedUgoiraBytes = Math.round(cleanedUgoiraBytes);

  /* 未收藏作品：磁盘上有文件、当前账号却没收藏的那些。
   *
   * 抓作者会把整份作品拉下来（不写 bookmarks），她看完不想要的部分就一直是死重量。
   * 这里按「件 / 页 / 能释放多少字节」算 —— 字节数包含清理会一并删掉的东西
   * （缩略图、动图包与视频、小说文本），否则点完清理会发现释放的数字比统计大。
   */
  let unbookmarked = null;
  if (state.uid && state.db) {
    const bookmarked = bookmarkedPids(state.db, state.uid);
    const works = new Set();
    const pages = new Set();
    let bytes = 0;
    let files = 0;

    // 页级 map 的 key 是 `pid_pN`，作品级（zip / 视频）的 key 就是 pid
    for (const [key, list] of avifScan.pages.byKey) {
      const pid = key.slice(0, key.lastIndexOf('_p'));
      if (bookmarked.has(pid)) continue;
      works.add(pid);
      pages.add(key);
      for (const version of list) {
        bytes += version.bytes;
        files += 1;
      }
    }
    for (const [key, size] of orig) {
      const pid = key.slice(0, key.lastIndexOf('_p'));
      if (bookmarked.has(pid)) continue;
      works.add(pid);
      pages.add(key);
      bytes += size;
      files += 1;
    }
    for (const [pid, size] of zip) {
      if (bookmarked.has(pid)) continue;
      works.add(pid);
      bytes += size;
      files += 1;
    }
    for (const [pid, size] of video) {
      if (bookmarked.has(pid)) continue;
      works.add(pid);
      bytes += size;
      files += 1;
    }
    for (const [pid, entry] of txt.byPid) {
      if (bookmarked.has(pid)) continue;
      works.add(pid);
      bytes += entry.bytes;
      files += entry.files;
    }
    for (const [pid, entry] of coversByPid) {
      if (bookmarked.has(pid)) continue;
      works.add(pid);
      bytes += entry.bytes;
      files += entry.files;
    }
    for (const [pid, entry] of thumbs.byPid) {
      if (bookmarked.has(pid)) continue;
      works.add(pid);
      bytes += entry.bytes;
      files += entry.files;
    }

    unbookmarked = { works: works.size, pages: pages.size, files, bytes };
  }

  const targetAvif = Math.min(100, Math.max(1, Number(state.config?.download?.avifQuality) || 50));
  const targetThumb = thumbQuality();
  let upgradeMainWithOriginal = 0;
  let upgradeMainNeedsOriginal = 0;
  for (const [key, list] of avifScan.pages.byKey) {
    if (list[0].quality >= targetAvif) continue;
    if (orig.has(key)) upgradeMainWithOriginal += 1;
    else upgradeMainNeedsOriginal += 1;
  }
  for (const key of orig.keys()) {
    if (!avifScan.pages.byKey.has(key)) upgradeMainWithOriginal += 1;
  }
  let upgradeCoverWithOriginal = 0;
  for (const [pid, list] of avifScan.covers.byKey) {
    if (list[0].quality >= targetAvif) continue;
    if (coverOrig.has(pid) || coverLegacy.has(pid)) upgradeCoverWithOriginal += 1;
  }
  for (const pid of new Set([...coverOrig.keys(), ...coverLegacy.keys()])) {
    if (!avifScan.covers.byKey.has(pid)) upgradeCoverWithOriginal += 1;
  }

  let upgradeThumbKeys = 0;
  for (const key of new Set([...avifScan.pages.byKey.keys(), ...orig.keys()])) {
    const match = key.match(/^(\d+)_p(\d+)$/);
    if (match && thumbSkip.has(`${match[1]}#p${match[2]}`)) continue;
    const best = thumbQualityScan.best.get(key);
    if (!best || best.quality < targetThumb) upgradeThumbKeys += 1;
  }
  for (const pid of new Set([...avifScan.covers.byKey.keys(), ...coverOrig.keys(), ...coverLegacy.keys()])) {
    if (coverThumbSkip.has(pid)) continue;
    const best = thumbQualityScan.best.get(`${pid}_cover`);
    if (!best || best.quality < targetThumb) upgradeThumbKeys += 1;
  }

  /* 作者头像：缓存文件也在 .thumbs 里，但它是单独一份，不算进上面的缩略图统计。
   * 缺口口径和「补齐作者头像」的目标完全一致，按钮上的数字才和实际处理数对得上。 */
  const avatars = await avatarStatus();

  const data = {
    static: {
      originals: { pages: orig.size, bytes: sum(orig) },
      compressed: { pages: avif.size, bytes: avifScan.pages.totalBytes },
      missingOriginals,
      missingCompressed,
      missingSizes,
      // 压缩后 ÷ 原始（不是省下的比例）：界面直接乘 100 显示成百分比
      ratio,
      // 这个比例是拿多少页量出来的 —— 界面据此判断要不要在前面加 ~
      ratioPages: samplePages,
      savings: ratio === null ? null : Math.max(0, Math.round((1 - ratio) * 100)),
      // 清掉的原图原本占多少：不进总占用（已经不占地方了），只单独列一行。
      // estimatedPages > 0 表示总量里还有靠压缩率反推的页，界面会在数字前加 ~
      cleanedOriginals: { pages: cleanedPages, bytes: cleanedOrigBytes, estimatedPages: cleanedEstimatedPages },
    },
    // 缩略图是派生档，删了要靠「补齐缩略图」重建；2 GB 量级，必须单独报出来
    thumbs: {
      files: thumbs.files,
      bytes: thumbs.bytes,
      redundant: { files: thumbQualityScan.redundantFiles, bytes: thumbQualityScan.redundantBytes },
    },
    // 作者头像：authors 是全部作者数，missing 是「补齐作者头像」还要处理几位
    avatars,
    // 多质量档：可清理的低质量旧版本 + 低于目标的待升级数量
    quality: {
      target: targetAvif,
      thumbTarget: targetThumb,
      redundantMain: { files: avifScan.pages.redundantFiles, bytes: avifScan.pages.redundantBytes },
      redundantCover: { files: avifScan.covers.redundantFiles, bytes: avifScan.covers.redundantBytes },
      redundantThumbs: { files: thumbQualityScan.redundantFiles, bytes: thumbQualityScan.redundantBytes },
      upgradeMain: {
        pages: upgradeMainWithOriginal + upgradeMainNeedsOriginal,
        withOriginal: upgradeMainWithOriginal,
        needsOriginal: upgradeMainNeedsOriginal,
      },
      upgradeCover: { pages: upgradeCoverWithOriginal },
      upgradeThumbs: { keys: upgradeThumbKeys },
    },
    ugoira: {
      zips: { files: zip.size, bytes: sum(zip) },
      videos: { files: video.size, bytes: sum(video) },
      ratio: bothZip > 0 ? bothVideo / bothZip : null,
      // 拿多少组「zip 与视频都在」的作品量出来的
      ratioPages: bothPairs,
      cleanedOriginals: { files: cleanedUgoiraFiles, bytes: cleanedUgoiraBytes, estimatedFiles: cleanedUgoiraEstimated },
    },
    novels: { files: txt.files, bytes: txt.bytes, covers: { files: coverFiles, bytes: coverBytes } },
    database: await databaseSize(),
    // 没有当前账号时给 null：界面据此不显示这一行，免得报一个「全都未收藏」的假数字
    unbookmarked,
  };

  mediaStatsCache = { at: Date.now(), data };
  return data;
}

/**
 * 数据库占了多大，以及 VACUUM 能回收多少。
 *
 * WAL 模式下一个库其实是三个文件，只看 .db 会少算正在等检查点的那些页。
 * 空闲页数只用来写 tooltip —— 它是「删了东西之后 VACUUM 值不值得跑」的唯一依据。
 */
async function databaseSize() {
  const file = dbPath(ROOT);
  const parts = [file, `${file}-wal`, `${file}-shm`];
  const stats = await Promise.all(parts.map((item) => fsp.stat(item).catch(() => null)));
  const bytes = stats.reduce((total, stat) => total + (stat?.size ?? 0), 0);
  // 表格里的「文件数」一列按真实文件个数报：WAL 模式下通常是 3 个（库 + -wal + -shm）
  const files = stats.filter(Boolean).length;

  let pages = 0;
  let freePages = 0;
  try {
    pages = Number(state.db?.prepare('PRAGMA page_count').get()?.page_count) || 0;
    freePages = Number(state.db?.prepare('PRAGMA freelist_count').get()?.freelist_count) || 0;
  } catch {
    // 读不到就只报体积，界面不会因此缺行
  }

  return { bytes, files, pages, freePages, ...vacuumEstimate(pages) };
}

/**
 * 从库里读出 dbstat 的真实内容字节数，套 estimateVacuumSize 算预估。
 *
 * dbstat 要扫全库：mmap 下约 40 ms（冷缓存 500 ms），跟着 30 秒的统计缓存走，
 * 不会拖慢轮询。取不到（某些构建没编 DBSTAT）就只报空闲页那部分下限。
 *
 * 别给它单独加长缓存：实测删完 20% 的行之后，dbstat 立刻就能报出新的 payload，
 * 而缓存在手的旧值会让按钮继续显示「回收不到东西」。30 秒一次可以接受。
 */
function vacuumEstimate(pageCount = 0) {
  let payloadBytes = 0;
  try {
    payloadBytes = Number(state.db?.prepare('SELECT sum(payload) AS bytes FROM dbstat').get()?.bytes) || 0;
  } catch {
    // dbstat 不可用：退回「只知道空闲页」的保守估计
    return { estimatedAfter: null, estimatedReclaim: null, estimateKind: 'freelist' };
  }

  const pageSize = Number(state.db?.prepare('PRAGMA page_size').get()?.page_size) || 4096;
  const estimate = estimateVacuumSize({ payloadBytes, pageCount, pageSize });
  if (!estimate) {
    return { estimatedAfter: null, estimatedReclaim: null, estimateKind: 'freelist' };
  }
  return {
    estimatedAfter: estimate.afterBytes,
    estimatedReclaim: estimate.reclaimBytes,
    estimateKind: 'dbstat',
  };
}

/** 记一页的进度：更新当前 worker 的页码，并累加「本次完成页数」。 */
function notePageProgress(pid, page, total) {
  const task = queue.actives.get(String(pid));
  if (task) {
    task.currentPage = page;
    task.totalPages = total;
  }
  queue.pagesDone += 1;

  // 哪一页真的落盘了：前端拿它补页条上的缺口（recentDone 只记作品，不够用）
  queue.donePages.push({ pid: String(pid), page: Number(page) });
  if (queue.donePages.length > 100) queue.donePages.splice(0, queue.donePages.length - 100);
}

/** 所有任务完成后统一记额度，作品和单页不再各记一套。 */
async function bumpQuota({ files = 0, bytes = 0, requests = 0 } = {}) {
  if (!state.guard) return;
  await state.guard.bump({
    files: Number(files) || 0,
    bytes: Number(bytes) || 0,
    requests: Number(requests) || 0,
  });
}

/* ── 任务之间那一小段空档 ─────────────────────────────────
 * 一条任务下完，worker 立刻去拿下一个，但下一个请求还得等限速闸门（接口 2 秒、
 * 图片 1 秒，撞上随机长休息就更久）。界面把刚跑完的那一行留一会儿，
 * 用这段空档慢慢淡到透明，等下一行真的开始出数据再撤掉 —— 所以这里要把
 * 「接下来还要等多久」估出来。
 */

const GHOST_MIN_MS = 300;
const GHOST_MAX_MS = 4000;

function nextRequestGapMs() {
  const now = Date.now();
  let wait = 0;

  // 接口车道（pages 接口）和图片车道各自记着下一次最早什么时候能发
  const api = state.client?.limiter;
  if (api) wait = Math.max(wait, Number(api.nextAllowedAt) - now);
  const images = state.imageLimiter;
  if (images) wait = Math.max(wait, Number(images.nextAllowedAt) - now);

  // 随机长休息期间整条链都停着，那才是真正的空档
  const pacer = state.pacer?.status?.();
  if (pacer?.paused) wait = Math.max(wait, Number(pacer.remainingMs) || 0);

  return Math.min(GHOST_MAX_MS, Math.max(GHOST_MIN_MS, wait + 150));
}

/** 记下「这个 worker 刚跑完一行」：前端拿它做淡出。 */
function noteGhost(slot, task) {
  // 快速车道下一发要不要等令牌，也算进淡出时长里 ——
  // 否则那一行淡完之后会空着等一会儿才出现下一行
  const laneGap = task.lane === 'fast' ? fastLaneBucket.waitMs() : 0;
  queue.ghosts.set(slot, {
    slot,
    key: `${slot}|${task.key}|${Date.now()}`,
    pid: String(task.pid),
    page: task.kind === 'ugoira' ? null : task.currentPage ?? task.page ?? null,
    total: task.totalPages ?? null,
    kind: task.kind,
    version: task.version ?? 'avif',
    fast: task.lane === 'fast',
    endedAt: Date.now(),
    gapMs: nextRequestGapMs() + laneGap,
  });
}

/** 下一行真的开始出数据了：上一行的淡出到此为止，不必再等它走完。 */
function clearGhost(slot) {
  if (slot === undefined || slot === null) return;
  queue.ghosts.delete(slot);
}

/**
 * 队列进度快照（`GET /api/progress`）。
 *
 * 三个来源各说各的：
 *   · 下载 —— 已收字节 / Content-Length（分块传输时总数未知，ratio 给 null）；
 *   · 压缩 —— magick -monitor 的「第几行 / 共几行」；
 *   · 动图编码 —— ffmpeg -progress 的 out_time_us / 总时长，折算成比例再乘到 0~1。
 * 只想看一眼进度时不必把整个 /api/stats 拉下来（那个还要算统计）。
 */
function progressSnapshot() {
  const downloads = [];
  for (const task of queue.actives.values()) {
    downloads.push({
      key: task.key,
      kind: task.kind,
      pid: String(task.pid),
      page: task.kind === 'ugoira' ? null : task.page ?? null,
      version: task.version ?? null,
      phase: task.phase ?? 'download',
      received: Number.isFinite(task.received) ? task.received : null,
      totalBytes: task.total || null,
      ratio: Number.isFinite(task.ratio) ? task.ratio : null,
    });
  }

  const current = encodeJob.current;
  return {
    updatedAt: Date.now(),
    downloads,
    encode: current
      ? {
          kind: current.kind,
          pid: String(current.pid),
          page: current.kind === 'ugoira' ? null : current.page,
          ratio: Math.max(0, Math.min(1, Number(current.progress) || 0)),
        }
      : null,
    // 批量任务（补原图 / 补压缩 / 清理）按「第几条」算，和单条进度不是一回事
    batch: mediaJob.running
      ? {
          kind: mediaJob.kind,
          done: mediaJob.done,
          failed: mediaJob.failed,
          total: mediaJob.total,
          current: mediaJob.current ?? null,
          received: Number.isFinite(mediaJob.received) ? mediaJob.received : null,
          totalBytes: mediaJob.totalBytes || null,
          ratio: mediaJob.total > 0 ? (mediaJob.done + mediaJob.failed) / mediaJob.total : null,
        }
      : null,
  };
}

function queueSnapshot() {
  const actives = [...queue.actives.values()];
  // 待办统计要把两条车道合起来看：界面上它们是一条列表，快速车道在前
  const allPending = [...queue.pendingFast, ...queue.pending];

  // 待办按任务算：页面任务一课一课数，动图、小说各另计
  let pendingPages = 0;
  let pendingUgoira = 0;
  let pendingOrig = 0;
  let pendingWorks = 0;
  for (const task of allPending) {
    if (task.kind === 'ugoira') {
      pendingUgoira += 1;
      continue;
    }
    if (task.kind === 'novel' || task.kind === 'cover') {
      pendingWorks += 1;
      continue;
    }
    pendingPages += 1;
    if (task.version === 'orig') pendingOrig += 1;
  }

  // 同一个作品的多个失败页归并成一条，卡片上只显示一个错误
  const failedByPid = new Map();
  for (const [key, message] of queue.failed) {
    const pid = key.split('#')[0];
    if (!failedByPid.has(pid)) failedByPid.set(pid, message);
  }

  // 刚跑完、正在淡出的那几行：过期的直接在这里清掉，前端只看到还在淡的
  const now = Date.now();
  const ghosts = [];
  for (const [slot, ghost] of queue.ghosts) {
    const left = ghost.endedAt + ghost.gapMs - now;
    if (left <= 0) {
      queue.ghosts.delete(slot);
      continue;
    }
    ghosts.push({
      slot: ghost.slot,
      key: ghost.key,
      pid: ghost.pid,
      page: ghost.page,
      total: ghost.total,
      kind: ghost.kind,
      version: ghost.version,
      fast: ghost.fast,
      // 还剩多少毫秒淡完：前端拿它当过渡时长
      gapLeftMs: left,
    });
  }

  return {
    pending: allPending.length,
    pendingPages,
    pendingUgoira,
    pendingOrig,
    // 小说（正文 + 封面）任务是按「件」而不是按「页」的
    pendingWorks,
    pagesDone: queue.pagesDone,
    // 一个 worker 一行：pid + 当前页（0-based，前端显示时 +1）
    workers: actives.map((task) => ({
      key: task.key,
      // 这个任务占的是哪个 worker 槽位：界面按槽位复用同一行，
      // 上一行淡出、下一行接手时就不会整块列表往上一跳
      slot: task.slot,
      pid: task.pid,
      page: task.kind === 'ugoira' ? null : task.currentPage ?? task.page ?? null,
      total: task.totalPages ?? null,
      kind: task.kind,
      version: task.version ?? 'avif',
      // 快速车道（用户当场点开的）：前端排在最前面并染色
      fast: task.lane === 'fast',
      // 这一条的字节进度：download 阶段是「收了 / 总大小」，compress 阶段是「行数 / 总行数」
      phase: task.phase ?? null,
      received: Number.isFinite(task.received) ? task.received : null,
      totalBytes: task.total || null,
      ratio: Number.isFinite(task.ratio) ? task.ratio : null,
      // 还没收到第一个字节：多半在限速闸门前排着，界面给个「等待」而不是空进度条
      waiting: !(Number(task.received) > 0),
    })),
    ghosts,
    // 接下来要跑的任务（快速车道永远在前）：右栏除了在跑的，再往下多列几行。
    // 两条车道的待办在这里合成一条列表 —— 前端就按 fast 标记排，不需要知道有两条队列
    next: allPending.slice(0, 24).map((task) => ({
      key: task.key,
      pid: String(task.pid),
      page: task.kind === 'ugoira' ? null : task.page ?? null,
      total: task.totalPages ?? null,
      kind: task.kind,
      version: task.version ?? 'avif',
      fast: task.lane === 'fast',
    })),
    active: actives[0]?.pid ?? null,
    activeCount: actives.length,
    activeList: [...new Set(actives.map((task) => String(task.pid)))],
    running: queue.running,
    processed: queue.processed,
    failedCount: failedByPid.size,
    // 只回传近期的，够前端把卡片状态对上就行
    doneList: [...queue.recentDone],
    // 最近落盘的页：页条、卡片上的缺口靠它补齐（idempotent，前端自己跳过已有的）
    donePages: queue.donePages.slice(-40),
    // 最近补齐封面 / 正文的小说：卡片各自翻到「有封面 / 正文已下载」
    coverDone: queue.coverDone.slice(-40),
    novelDone: queue.novelDone.slice(-40),
    failedList: [...failedByPid.entries()].slice(-50),
    // 随机休息的倒计时：前端据此显示「还剩 12 分钟」和「立即继续」按钮
    pacer: state.pacer ? state.pacer.status() : null,
  };
}

/** 记下「这个作品刚有文件落盘」，卡片据此翻状态（只留最近 600 个）。 */
function noteTouched(pid) {
  const key = String(pid);
  const index = queue.recentDone.indexOf(key);
  if (index >= 0) queue.recentDone.splice(index, 1);
  queue.recentDone.push(key);
  if (queue.recentDone.length > 600) queue.recentDone.shift();
}

/* ── 已失效的作品 ──────────────────────────────────────────
 * 下载时 pixiv 只回一句「未知错误」，实际是作品被删了。确认之后标进数据文件，
 * 之后任何入队逻辑看到 status: unavailable 就会跳过，不再白试。
 */
function markRecordUnavailable(record) {
  if (record.status === 'unavailable') return;

  record.status = 'unavailable';
  state.unavailable.add(String(record.pid));
  queue.failed.delete(String(record.pid));

  // 改的就是内存里的那一条，交给内存层写那一行
  saveArtworkFields(record);
  console.log(`[失效] ${record.pid} 已标为 unavailable（${record.source}）`);
}

/* ── 作者作品抓取（前端） ────────────────────────────────
 * 和同步相反：抓的是「某个作者名下的全部作品」，不是我收藏了什么。
 * 作品只写作品层，不碰收藏层 —— 抓回来的东西不该凭空出现在收藏列表里。
 *
 * 原子性按作者算：一个作者的作品要么整份写进库，要么一条都不写。
 * 中断 / 出错时这一位已抓到的内容全部丢弃，last_sync 不更新，下次照样从头来。
 * 这就是用户定的「断点续抓，粒度到作者」—— 库里永远不会出现只抓到一半的作者。
 *
 * 每位抓完还会顺带刷新一次资料与头像（2026-12-09 用户定）：一次 full=1 接口，
 * 头像每次都重下覆盖。这一步在作品写库之后，失败只记日志，不参与上面的原子性。
 */
const artistJob = {
  running: false,
  stopRequested: false,
  auto: false, // 这一轮是后台调度起的，还是用户手动点的
  mode: 'incremental',
  skipHours: 0,
  startedAt: 0,
  finishedAt: 0,
  current: '',
  index: 0, // 第几个作者（从 1 开始）
  total: 0, // 本轮一共要处理多少个
  artistWorksDone: 0,
  artistWorksTotal: 0,
  artistsDone: 0,
  artistsSkipped: 0,
  artistsFailed: 0,
  worksWritten: 0,
  worksNew: 0,
  looseAdded: 0, // 本次抓取累计有多少件新作品进了内存查询池（前端据此提示刷新）
  failed: [],
  log: [],
  error: '',
};

function artistSnapshot() {
  return { ...artistJob, failed: [...artistJob.failed], log: artistJob.log.slice(-12) };
}

function artistLog(text) {
  artistJob.log.push(text);
  if (artistJob.log.length > 300) artistJob.log.shift();
}

/** 作者作品详情的归一化。kind 由 ID 列表那边带过来，比从字段反推可靠。 */
function normalizeArtistWork(raw, kind) {
  return kind === 'novel' ? normalizeNovel(raw, null) : normalizeIllust(raw, null);
}

/**
 * 重算一位作者的下次检查时间。
 *
 * 规则在 src/artist-schedule.mjs：以最新作品发布时间为起点，按作品间隔的
 * 95% 分位排期，评分 ≤ 7 的再叠加亚指数惩罚。这里只负责把库里的
 * 发布时间与跨账号最高分喂进去。
 */
function scheduleNextCheck(artistId, { now = Date.now(), score } = {}) {
  return nextCheckSchedule({
    published: publishedTimesOfArtist(state.db, artistId),
    score: score === undefined ? bestArtistRating(state.db, artistId) : score,
    now,
  });
}

/**
 * 来源 / 类型两个维度是否等于「不限」。
 *
 * 类型：不选和全选都是不限 —— 每条记录都有类型，inScope 全选时谁都能过。
 * 来源：只有不选才算不限。选了（哪怕四个都选）就是「只看收藏」，未收藏的作品不进池子，
 * 见 poolFor()；所以这里不能把「来源全选」当不限。
 */
function scopeIsOpen(scope) {
  if (scope.sources.length > 0) return false;
  return scope.types.length === 0 || TYPE_KINDS.every((kind) => scope.types.includes(kind));
}

/** 按筛选范围汇总作者，作品多的排前面。 */
function artistsInScope(scope) {
  const hits = new Map();
  for (const record of poolFor(scope)) {
    if (!inScope(record, scope)) continue;
    const id = String(record.author_id ?? '').trim();
    if (!id || id === '0') continue;
    hits.set(id, (hits.get(id) ?? 0) + 1);
  }
  // 来源 / 类型都不限 = 「全部」。索引里有、但库里一件作品都还没有的作者
  // （只可能是关注同步入册的）也得算进来，否则它们永远进不了抓取范围，
  // 也就永远不会有作品 —— 死循环。
  if (scopeIsOpen(scope)) {
    for (const id of state.artists.keys()) {
      if (id !== '0') hits.set(id, hits.get(id) ?? 0);
    }
  }
  return [...hits.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

/**
 * 「当前筛选」抓取范围的作者，也是弹窗里那个计数的口径。
 *
 * 看关注时还要补上「关注了但库里一件作品都没有」的作者：他们没有来源 / 类型，
 * 任何筛选都圈不住，但左栏在只看关注时本来就会把他们列出来，抓取范围得跟上。
 */
function artistIdsForScope(scope, { followed = false } = {}) {
  let ids = artistsInScope(scope);
  if (!followed) return ids;
  ids = ids.filter((id) => state.follows.has(id));
  // 和 /api/authors 的「只看关注」补行同一套：关注了、但没被上面圈住的都补进来
  const have = new Set(ids);
  for (const id of state.follows.keys()) {
    if (!have.has(id)) ids.push(id);
  }
  return ids;
}

/**
 * 批量抓作者资料（简介 + 网页 / Twitter / Instagram / Pawoo）。
 *
 * 关注列表只能白拿简介（userComment），联系方式只在 /ajax/user/{uid}?full=1 里，
 * 所以必须按作者逐个请求。已整份抓过的（profile_at 非空）跳过 —— 这个按钮是「补齐」，
 * 重复点不会把几千位作者再请求一遍。
 */
const profileJob = {
  running: false,
  stopRequested: false,
  total: 0,
  done: 0,
  got: 0,
  failed: 0,
  current: null,
  startedAt: 0,
  finishedAt: 0,
  lastError: '',
  error: '',
};

function profileJobSnapshot() {
  return { ...profileJob };
}

/** 当前筛选里还没整份抓过资料的作者（关注联动同抓取作者作品那套）。 */
function profileTargets(params) {
  const scope = scopeOf(params);
  const followed = params.get('followed') === '1';
  return artistIdsForScope(scope, { followed }).filter((id) => {
    const row = state.artists.get(String(id));
    return !row?.profile_at;
  });
}

async function runProfileJob(ids) {
  try {
    await state.guard.assertAllowed();

    for (const id of ids) {
      if (profileJob.stopRequested) break;

      const row = state.artists.get(String(id));
      profileJob.current = row?.name || `#${id}`;
      try {
        // 批量补资料走普通车道；一件一位作者，失败只记这一位
        const body = await state.client.ajax(
          `/ajax/user/${encodeURIComponent(id)}`,
          { full: 1, lang: 'zh' },
          { fast: false },
        );
        saveArtistProfile(id, body);
        profileJob.got += 1;
      } catch (err) {
        if (err?.name === 'GuardTripped' || err?.name === 'DailyLimitReached') throw err;
        profileJob.failed += 1;
        profileJob.lastError = `${profileJob.current}：${err?.message ?? err}`;
      }

      profileJob.done += 1;
      await state.guard.bump({ requests: 1 });
    }
  } catch (err) {
    profileJob.error = err?.message ?? String(err);
  } finally {
    profileJob.running = false;
    profileJob.current = null;
    profileJob.finishedAt = Date.now();
  }
}

async function runArtistFetchJob(artistIds, { mode, skipHours, auto = false }) {
  const writer = state.dbWriter;

  try {
    // 开跑前再看一眼禁令：排队期间它可能已经被改写（手动编辑 / 另一个实例）
    await state.guard.assertAllowed();

    for (let i = 0; i < artistIds.length; i += 1) {
      if (artistJob.stopRequested) break;

      const artistId = String(artistIds[i]);
      const known = state.artists.get(artistId) ?? { artist_id: artistId, name: '', last_sync: '' };
      const label = known.name || `#${artistId}`;

      artistJob.index = i + 1;
      artistJob.current = label;
      artistJob.artistWorksDone = 0;
      artistJob.artistWorksTotal = 0;

      if (shouldSkipArtist(known.last_sync, skipHours)) {
        artistJob.artistsSkipped += 1;
        artistLog(`${label}：${skipHours} 小时内抓过，跳过`);
        continue;
      }

      const effective = resolveMode(mode, known.last_sync);
      const knownPids = new Set(pidsOfArtist(state.db, artistId));
      artistLog(
        `${label}：${effective === 'full' ? '全量' : '增量'}` +
          (knownPids.size > 0 ? `（库里已有 ${knownPids.size} 件）` : ''),
      );

      try {
        const result = await fetchArtistWorks(state.client, {
          artistId,
          mode: effective,
          knownPids,
          normalize: normalizeArtistWork,
          onProgress: async (event) => {
            artistJob.artistWorksDone = event.done;
            artistJob.artistWorksTotal = event.total;
            // 每批一次请求，记一笔（守卫按请求数巡检）
            await state.guard.bump({ requests: 1 });
          },
          shouldStop: () => artistJob.stopRequested,
        });

        // 到这一步才算「抓完了」：作品层和 last_sync 同一个事务写进去。
        // 万一崩在中间，回滚后不会留下「作品进了库、last_sync 却没更新」的半条状态。
        // 排期必须在写完之后算 —— 它读的是刚入库的发布时间。
        const at = new Date().toISOString();
        const fresh = result.records.filter((record) => !knownPids.has(String(record.pid))).length;
        const next = inTransaction(state.db, () => {
          writer.artworksOnly(result.records);
          const scheduled = scheduleNextCheck(artistId).next;
          updateArtist(state.db, artistId, {
            last_sync: at,
            next_check_at: scheduled,
          });
          return scheduled;
        });

        artistJob.artistsDone += 1;
        artistJob.worksWritten += result.records.length;
        artistJob.worksNew += fresh;
        artistJob.artistWorksDone = result.total;
        artistJob.artistWorksTotal = result.total;

        // 内存里的作者索引与作品计数跟着改，不必为一位作者重读全表。
        // **next_check_at 也要回填**：到期判断只读内存，只写库不写内存的话，
        // 这位作者在内存里仍然是「已过期」，5 分钟后的下一轮扫描又会挑中它。
        const cached = state.artists.get(artistId);
        if (cached) {
          cached.last_sync = at;
          cached.next_check_at = next;
        }
        state.artistWorks.set(artistId, artistWorkCount(state.db, artistId));

        // 每抓完一位就把新作品灌进内存查询池 —— 不等整批结束，也不用重启后端。
        // 抓的作品只写作品层，不碰文档，所以这一步是唯一让它们出现在网格里的途径。
        const addedToPool = absorbLooseForArtist(artistId);
        artistJob.looseAdded += addedToPool;

        artistLog(
          `${label}：写入 ${result.records.length} 件（新 ${fresh}）` +
            (result.skippedKnown > 0 ? `，跳过已知 ${result.skippedKnown} 件` : '') +
            (addedToPool > 0 ? `，列表新增 ${addedToPool} 件` : ''),
        );

        // 作品已经落库，这里才顺带刷新资料与头像。它们是附加信息：失败只记日志，
        // 不回滚作品、不改 last_sync —— 作品抓取的原子性口径保持不变。
        try {
          await refreshArtistProfileAndAvatar(artistId);
          artistLog(`${label}：资料与头像已刷新`);
        } catch (err) {
          if (err?.name === 'GuardTripped' || err?.name === 'DailyLimitReached') throw err;
          if (isGoneUser(err)) markAvatarMissing(artistId, err.message);
          artistLog(`${label}：资料 / 头像刷新失败（不影响作品）—— ${err?.message ?? err}`);
        }
        // 一位作者一次接口请求；小图不计（和补齐头像、抓作者信息同一口径）
        await bumpQuota({ requests: 1 });
      } catch (err) {
        // 停止与守卫是「整轮结束」，别的错误只是「这一位失败」，继续下一位
        if (err?.name === 'ArtistFetchStop' || err?.name === 'GuardTripped' || err?.name === 'DailyLimitReached') {
          throw err;
        }
        artistJob.artistsFailed += 1;
        const message = err?.message ?? String(err);
        artistJob.failed.push({ artist_id: artistId, name: label, error: message });
        artistLog(`${label}：失败，本次抓到的内容整份丢弃 —— ${message}`);

        // 自动调度不能让一个总抓不下来的作者每 5 分钟重来一次（它没写 last_sync，
        // next_check_at 还是老的，不推开的话下一轮又会第一个被挑中）。手动抓取不管这个。
        if (auto) {
          postponeArtist(artistId, AUTO_FETCH_RETRY_MS);
          artistLog(`${label}：自动调度往后推一天再试`);
        }
      }
    }
  } catch (err) {
    if (err?.name === 'ArtistFetchStop') {
      artistLog('已按请求停止');
    } else if (err?.name === 'GuardTripped' || err?.name === 'DailyLimitReached') {
      artistJob.error = err.message;
      artistLog(`守卫拦下：${err.message}`);
    } else {
      artistJob.error = err?.message ?? String(err);
      artistLog(`出错：${artistJob.error}`);
    }
  } finally {
    artistJob.running = false;
    artistJob.finishedAt = Date.now();
    artistJob.current = '';
  }
}

/* ── 后台自动抓取（第 21 条：调度循环） ────────────────────
 * 口径（2026-12-03 用户定）：
 *   · 每 5 分钟扫一次，每轮最多 3 位到期的作者；
 *   · 有下载 / 同步 / 编码 / 关注更新 / 手动作者抓取在跑，就跳过本轮；
 *   · 重启后不补跑，等常规扫描点（最多晚 5 分钟）；
 *   · 界面上给进度和暂停按钮，暂停状态存 viewer-settings.json，重启后保持。
 *
 * 「到期」只看 `artists.next_check_at`：它由作品发布节奏的 95% 分位（低分作者再叠加
 * 惩罚）+ 抖动算出，抓完一轮会重算。**从没抓过的作者不自动开跑** —— 首次是整份全量，几百上千件，
 * 该由用户自己在抓取对话框里决定，不该在开机 5 分钟后偷偷跑起来。
 */
const AUTO_FETCH_INTERVAL_MS = 5 * 60 * 1000;
const AUTO_FETCH_BATCH = 3;
const AUTO_FETCH_RETRY_MS = 24 * 60 * 60 * 1000;

const autoFetch = {
  paused: false,
  scanning: false,
  lastScanAt: 0,
  dueCount: 0,
};

/** 到期的作者，最早到期的排前面（筛选规则在 src/artist-schedule.mjs）。 */
function dueArtistsNow() {
  return dueArtists(state.artists.values());
}

/** 有别的活在做就让路。额度是共用的，别和用户当场点的下载抢。 */
function autoFetchMustYield() {
  return Boolean(
    syncJob.running ||
      artistJob.running ||
      followsJob.running ||
      queue.running ||
      queue.pending.length > 0 ||
      queue.pendingFast.length > 0 ||
      encodeJob.running ||
      encodeQueue.length > 0,
  );
}

/** 把一位作者的下次检查时间往后推（失败退避）。 */
function postponeArtist(artistId, ms) {
  const next = new Date(Date.now() + ms).toISOString();
  updateArtist(state.db, artistId, { next_check_at: next });
  const cached = state.artists.get(String(artistId));
  if (cached) cached.next_check_at = next;
}

/** 把 artistJob 重置成「这一轮开跑」的状态。手动与自动共用，口径只写一份。 */
function beginArtistJob(artistIds, { mode, skipHours, auto = false }) {
  Object.assign(artistJob, {
    running: true,
    stopRequested: false,
    auto,
    mode,
    skipHours,
    startedAt: Date.now(),
    finishedAt: 0,
    current: '',
    index: 0,
    total: artistIds.length,
    artistWorksDone: 0,
    artistWorksTotal: 0,
    artistsDone: 0,
    artistsSkipped: 0,
    artistsFailed: 0,
    worksWritten: 0,
    worksNew: 0,
    looseAdded: 0,
    failed: [],
    log: [],
    error: '',
  });
}

function autoFetchStatus() {
  const dueCount = dueArtistsNow().length;
  autoFetch.dueCount = dueCount;
  return {
    paused: autoFetch.paused,
    scanning: autoFetch.scanning,
    lastScanAt: autoFetch.lastScanAt,
    nextScanAt: autoFetch.lastScanAt ? autoFetch.lastScanAt + AUTO_FETCH_INTERVAL_MS : 0,
    due: dueCount,
    batch: AUTO_FETCH_BATCH,
    intervalMs: AUTO_FETCH_INTERVAL_MS,
  };
}

async function autoFetchScan() {
  if (autoFetch.paused || autoFetch.scanning) return;
  if (!state.uid || !state.client) return;

  autoFetch.scanning = true;
  try {
    autoFetch.lastScanAt = Date.now();
    const due = dueArtistsNow();
    autoFetch.dueCount = due.length;
    if (due.length === 0) return;
    if (autoFetchMustYield()) return; // 让路：本轮跳过，5 分钟后再看

    const ids = due.slice(0, AUTO_FETCH_BATCH).map((item) => item.id);
    beginArtistJob(ids, { mode: 'incremental', skipHours: 0, auto: true });
    artistLog(`自动调度：本轮 ${ids.length} 位（还有 ${due.length - ids.length} 位在等）`);
    await runArtistFetchJob(ids, { mode: 'incremental', skipHours: 0, auto: true });
  } catch (err) {
    console.warn(`  [自动抓取] ${err?.message ?? err}`);
  } finally {
    autoFetch.scanning = false;
  }
}

function startAutoFetchScheduler() {
  // 暂停状态跟着设置走：上次按了暂停，重启后别自己又跑起来
  void readViewerSettings()
    .then(({ data }) => {
      autoFetch.paused = Boolean(data?.autoFetchPaused);
    })
    .catch(() => {});

  const timer = setInterval(() => void autoFetchScan(), AUTO_FETCH_INTERVAL_MS);
  timer.unref?.();
}

/* ── 收藏同步（前端） ──────────────────────────────────────
 * 跑的是 src/channels.mjs 那套：buildChannels → syncKind → syncTagsForChannel。
 * 规则只有这一份，不另写一套。
 *
 * 这是**批量**任务，走普通通道（fast:false）：别因为「用户点了按钮」就当成快速请求，
 * 一次同步是几十上百个请求，图快只会换来封号。
 */
const syncJob = {
  running: false,
  stopRequested: false,
  full: false,
  dryRun: false,
  startedAt: 0,
  finishedAt: 0,
  current: '',
  channels: [],
  page: 0,
  fetched: 0,
  serverTotal: 0,
  added: 0,
  removed: 0,
  changed: 0,
  results: [],
  // 补抓收藏标签时的逐条进度（index/total）。null = 不在这个阶段。
  tagProgress: null,
  // 总账核对不上时的提示（本地记录数 vs 服务端 total）。前端在结束时显示一条
  warnings: [],
  log: [],
  error: '',
};

class SyncStopRequested extends Error {
  constructor() {
    super('同步已停止');
    this.name = 'SyncStopRequested';
  }
}

function syncSnapshot() {
  return {
    ...syncJob,
    channels: [...syncJob.channels],
    results: [...syncJob.results],
    warnings: [...syncJob.warnings],
    log: syncJob.log.slice(-10),
  };
}

function syncLog(text) {
  syncJob.log.push(text);
  if (syncJob.log.length > 200) syncJob.log.shift();
}

async function runSyncJob(channels, { full, dryRun }) {
  try {
    // 开跑前再看一眼禁令：排队期间它可能已经被改写（手动编辑 / 另一个实例）
    await state.guard.assertAllowed();

    for (const entry of channels) {
      if (syncJob.stopRequested) break;

      syncJob.current = entry.label;
      syncJob.page = 0;
      syncJob.fetched = 0;
      syncJob.serverTotal = 0;
      syncLog(`开始 ${entry.label}`);

      const sourceKey = sourceKeyOf(entry.kind, entry.visibility === 'private');
      const result = await syncKind(state.client, {
        kind: entry.kind,
        visibility: entry.visibility,
        label: entry.label,
        records: state.docs.recordsOf(sourceKey),
        // 账本里记的「本地已确认覆盖到哪一条」。只在这条通道真的追平过之后才有值；
        // 没有就退回「连续两页全已知」的旧判据。不按通道取值的话，另一条通道的
        // 新 bid 会让这条通道当场判追平（bid 是全站共用的 id 空间）。
        priorMaxBid: Number(state.docs.metaOf(sourceKey)?.maxBid) || 0,
        // 合并结果整份替换这份文件的记录：新增/移除都在这时候生效。
        // dryRun 不会走到这里（syncKind 内部判断）。
        commit: (records, meta) => {
          state.docs.replace(sourceKey, records, meta);
          rebuildRecordIndex();
        },
        limit: Number(state.config.pageSize?.[entry.kind] ?? 100),
        full,
        dryRun,
        maxPages: Number(state.config.maxPagesPerRun ?? 0),
        onProgress: async (event) => {
          syncJob.page = event.page;
          syncJob.fetched = event.fetchedSoFar;
          syncJob.serverTotal = event.serverTotal;
          // 每翻一页就是一次请求，记一笔（守卫按请求数巡检）
          await state.guard.bump({ requests: 1 });
          if (syncJob.stopRequested) throw new SyncStopRequested();
        },
      });

      const added = result.added.length;
      const removed = result.removed.length;
      const changed = result.changed.length;
      syncJob.added += added;
      syncJob.removed += removed;
      syncJob.changed += changed;
      syncJob.results.push({ label: entry.label, added, removed, changed, total: result.total });
      syncLog(`${entry.label}：新增 ${added}、移除 ${removed}、变更 ${changed}`);
      if (result.warning) {
        syncJob.warnings.push(`${entry.label}：${result.warning}`);
        syncLog(`⚠ ${entry.label}：${result.warning}`);
      }

      // 标签补抓：dry-run 不写文件，跳过；bookmarkTags.enabled 关掉就不抓
      if (state.config.bookmarkTags?.enabled && !dryRun && !syncJob.stopRequested) {
        // 全量是「逐标签反推」（几百个标签），差分是「逐作品补抓」（本次新增几条）
        syncJob.current = `${entry.label} · ${full ? '反推收藏标签' : '补抓收藏标签'}`;
        await syncTagsForChannel(state.client, {
          entry,
          config: state.config,
          records: state.docs.recordsOf(sourceKey),
          // 标签是原地改的，这里只需要把文件头的时间戳更新掉再标脏
          commit: (meta) => {
            if (meta) Object.assign(state.docs.metaOf(sourceKey) ?? {}, meta);
            state.docs.touch(sourceKey);
          },
          full,
          rebuildTags: false,
          sourceTotal: result.total,
          result,
          guard: state.guard,
          log: syncLog,
          // 每条（差分=每个作品，全量=每个标签）检查前更新进度，并给「停止」一个真正生效的位置。
          // 没有这一步时，标签阶段点停止毫无反应 —— 每条要等两秒，几十条就是一分多钟。
          onTagProgress: async (event) => {
            syncJob.tagProgress = {
              mode: event.mode ?? 'work',
              index: event.index,
              total: event.total,
              changed: event.changed,
              failed: event.failed,
              tag: event.tag ?? '',
              mapped: event.mapped ?? 0,
            };
            if (syncJob.stopRequested) throw new SyncStopRequested();
          },
        });
        syncJob.tagProgress = null;
      }
    }
  } catch (err) {
    if (err?.name === 'SyncStopRequested') {
      syncLog('已按请求停止');
    } else if (err?.name === 'GuardTripped' || err?.name === 'DailyLimitReached') {
      syncJob.error = err.message;
      syncLog(`守卫拦下：${err.message}`);
    } else {
      syncJob.error = err.message;
      syncLog(`出错：${err.message}`);
    }
  } finally {
    // 无论正常结束还是中断，标签阶段的进度都要清掉，否则界面会一直显示「补抓标签 12/32」
    syncJob.tagProgress = null;
    // 不用重载：同步改的就是内存里那一份，界面立刻能看到。
    // 只把图片索引刷一遍（新收藏的作品可能本来就在本地有图）。
    if (!dryRun) {
      try {
        await refreshIndex();
        // 同步会整批改标签，说不清改了哪几条：倒排直接按当前查询池重建一次
        state.tagIndex.rebuild(state.pool ?? state.records);
        invalidateSelectCache();
        // 批量任务结束就把这次的结果写下去，不等到下一个落盘周期
        await state.docs.flushAll();
        syncLog(`同步完成，共 ${state.records.length} 条记录`);
      } catch (err) {
        syncLog(`收尾失败：${err.message}`);
      }
    }
    syncJob.running = false;
    syncJob.finishedAt = Date.now();
    syncJob.current = '';
  }
}

/** 守卫是否在拦（拦着就一个任务都不收）。 */
function guardBlocked() {
  if (!state.guard) return null;
  const g = state.guard.status();
  if (g.blocked) return 'guard';
  if (g.dailyExhausted) return 'daily';
  return null;
}

function pageTaskKey(pid, page, version) {
  return `${pid}#p${page}#${version}`;
}

function ugoiraTaskKey(pid) {
  return `${pid}#u`;
}

function novelTaskKey(pid) {
  return `${pid}#novel`;
}

function coverTaskKey(pid) {
  return `${pid}#cover`;
}

/**
 * 这一页是否已有指定版本。
 * version='auto' 时任一版本都算有 —— 开了「保留原图」的作品只有原图，也属于已下载。
 */
function pageHas(pid, page, version) {
  const resolved = state.media?.resolve(pid, page);
  if (!resolved) return false;
  if (version === 'orig') return Boolean(resolved.hasOriginal);
  if (version === 'avif') return Boolean(resolved.hasCompressed);
  return Boolean(resolved.hasOriginal || resolved.hasCompressed);
}

/**
 * 两条车道各有一条待办数组：
 *   pendingFast  用户当场点开的（点开作品补页、大图现取、单作品补原图）—— 走快速请求链
 *   pending      批量排队进来的 —— 老老实实按限速走
 *
 * queue.queued 是**唯一的一份去重账**（排队 + 进行中都算），两条车道共用：
 * 同一个任务绝不会同时出现在两边，否则下载会重复、失败账也会记两遍。
 * 用户又点了一次已经在排队的任务，就把它提到快速车道，而不是再排一份。
 *
 * head=true 是「插到快速车道最前面」：点开作品时那一批缺页、大图现取的那一页，
 * 都该排在别人点的东西前面。
 */

/**
 * 把任务登记进去重账，但不排进待办。
 * 批量入队时先把一批攒起来，再一次性插进队头 —— 一条一条 unshift 会把顺序都翻过来。
 */
function registerTask(task, { priority = false } = {}) {
  if (queue.queued.has(task.key)) return false;
  task.lane = priority ? 'fast' : 'normal';
  // 快速车道的任务走快速请求链（不排在批量请求后面、也不等随机长休息）——
  // 不然这条车道跟普通车道一样堵，拆开就没意义了
  task.fast = Boolean(priority || task.fast);
  queue.queued.set(task.key, task);
  return true;
}

function pushTask(task, { priority = false, head = false } = {}) {
  const existing = queue.queued.get(task.key);
  if (existing) {
    if (priority) promoteTask(existing, { head });
    return false;
  }
  if (!registerTask(task, { priority })) return false;

  if (!priority) {
    queue.pending.push(task);
  } else if (head) {
    queue.pendingFast.unshift(task);
  } else {
    queue.pendingFast.push(task);
  }
  return true;
}

/**
 * 把一个已经在排队的任务提到快速车道。
 *
 * 正在跑的那个不动（请求已经发出去了，抢回来只会留下半截状态），
 * 但排队中的会整条搬到快速车道 —— 同一页只留一份，这是硬约定。
 * head=true 时再往前插到队头。
 */
function promoteTask(task, { head = false } = {}) {
  const fastLane = queue.pendingFast.indexOf(task);
  if (fastLane >= 0 && !head) return; // 已经在快速车道，且不要求插队

  const at = queue.pending.indexOf(task);
  if (at >= 0) queue.pending.splice(at, 1);
  else if (fastLane >= 0) queue.pendingFast.splice(fastLane, 1);
  else return; // 正在跑，或者已经不在待办里了

  task.lane = 'fast';
  task.fast = true;
  if (head) queue.pendingFast.unshift(task);
  else queue.pendingFast.push(task);
  kickLane('fast');
}

/** 短作品优先：让用户尽快看到更多图，而不是被一个大合集堵住。只管普通车道。 */
function sortPending() {
  queue.pending.sort((a, b) => {
    const pa = queue.pageCount.get(a.pid) ?? 1;
    const pb = queue.pageCount.get(b.pid) ?? 1;
    if (pa !== pb) return pa - pb;
    return (a.page ?? 0) - (b.page ?? 0);
  });
}

/**
 * 把一批作品的缺页排进队列。**一页一条任务**，从来没有什么「一个任务包含多页」。
 *
 * mode='first' 只排第 0 页（滚动时用）；'full' 排所有还没落盘的页；
 * pages 给了就只排这几页（点开作品时按缺页表整批排队用）。
 *
 * priority=true 是「用户点开的这一批」，进快速车道；head=true 时整批插到队头
 * （顺序按给出的页码，不会因为一条一条 unshift 翻过来）。
 * 其余一律追加，避免一次入队几千个时反复 unshift 变成 O(n²)。
 */
function enqueuePages(
  pids,
  { mode = 'first', version = 'auto', priority = false, retryFailed = false, pages = null, head = false } = {},
) {
  const blocked = guardBlocked();
  if (blocked) return { added: 0, blocked };

  const full = mode === 'full';
  const batch = [];
  // head 时要提升的老队列页：先收集、最后一次性插队（第 19 条）
  const promoted = [];
  let addedUgoira = 0;
  const pidList = Array.isArray(pids) ? pids : [...pids];

  for (const raw of pidList) {
    const pid = String(raw ?? '');
    if (!pid) continue;

    const record = state.byPid.get(pid);
    if (!record) continue;
    if (record.removed === 'yes') continue;
    if (record.status === 'unavailable') continue;
    if (record.type === 'novel') continue;

    // 动图不是「页」：转为动图任务，调用方不用自己判断类型
    if (record.type === 'ugoira') {
      addedUgoira += enqueueUgoira([pid], { priority, retryFailed }).added;
      continue;
    }

    const total = Math.max(1, Number(record.pages) || 1);
    const wanted = Array.isArray(pages) && pages.length > 0
      ? pages.map((value) => Math.max(0, Number(value) || 0)).filter((index) => index < total)
      : full
        ? Array.from({ length: total }, (_, index) => index)
        : [0];

    for (const page of wanted) {
      const key = pageTaskKey(pid, page, version);
      // 同一页只排一份：已经在排队 / 正在下的，用户又点了一次就提到快速车道
      const queued = queue.queued.get(key);
      if (queued) {
        // head 的先收起来 —— 在升序循环里逐条 unshift 会把页码整个翻过来
        if (priority) {
          if (head) promoted.push(queued);
          else promoteTask(queued);
        }
        continue;
      }
      if (retryFailed) queue.failed.delete(key);
      else if (queue.failed.has(key)) continue;
      if (pageHas(pid, page, version)) continue;

      // 图其实已经下完了，只是还在编码队列里等压：这一页的下载已经做完，
      // 不能再排一条（以前只看磁盘，压缩没跑完就会被当成「没有」，点一次重下一遍）
      if (pageQueuedForEncode(pid, page, version)) {
        if (priority) promoteEncodeTask(pid, page);
        continue;
      }

      const task = { key, kind: 'page', pid, page, version, totalPages: total };
      if (!registerTask(task, { priority })) continue;
      queue.pageCount.set(pid, total);
      batch.push(task);
    }
  }

  const addedPages = batch.length;

  if (promoted.length > 0) {
    // 第 19 条：把老队列页整批搬到快速车道队头。
    // 逐条 unshift 会让页码倒过来（表现为「从最后一页往前下」），
    // 所以扫一遍两条车道摘出来，和新排的页合成一批、按页码升序一次插入。
    const moving = new Set(promoted);
    spliceOut(queue.pending, moving);
    spliceOut(queue.pendingFast, moving);
    for (const task of promoted) {
      task.lane = 'fast';
      task.fast = true;
    }
    insertBatch(queue.pendingFast, mergeHeadPages(batch, promoted, pidList), true);
    batch.length = 0; // 已经并进上面那一批，下面别再插一次
    kickLane('fast');
  }

  if (batch.length > 0) {
    // 整批一次性插进去：一条一条 unshift 会把页码顺序整个翻过来
    insertBatch(priority ? queue.pendingFast : queue.pending, batch, priority && head);
    if (!priority) sortPending();
    kickLane(priority ? 'fast' : 'normal');
  }

  return { added: addedPages + addedUgoira, blocked: null };
}

/**
 * 把动图 zip 任务排进队列。
 *
 * zip 已经在本地就不必再下：直接把它塞进编码队列（幂等，重复调用不会重复编码）。
 */
function enqueueUgoira(pids, { priority = false, retryFailed = false } = {}) {
  const blocked = guardBlocked();
  if (blocked) return { added: 0, blocked };

  let added = 0;

  for (const raw of pids) {
    const pid = String(raw ?? '');
    const record = state.byPid.get(pid);
    if (!record || record.type !== 'ugoira') continue;
    if (record.removed === 'yes') continue;
    if (record.status === 'unavailable') continue;

    const key = ugoiraTaskKey(pid);
    const queued = queue.queued.get(key);
    if (queued) {
      if (priority) promoteTask(queued);
      continue;
    }
    if (retryFailed) queue.failed.delete(key);
    else if (queue.failed.has(key)) continue;

    const hasVideo = Boolean(state.imageIndex.get(pid)?.video);
    if (fs.existsSync(ugoiraZipPath(pid))) {
      // 有 zip 没视频：不用再排队下载，直接进编码队列
      if (!hasVideo) pushEncode({ kind: 'ugoira', pid });
      continue;
    }
    // zip 被「清理动图」删掉了、视频还在：作品照样能看，别偷偷再下一遍
    if (hasVideo) continue;

    if (pushTask({ key, kind: 'ugoira', pid, totalPages: 1 }, { priority })) added += 1;
  }

  if (added > 0) runQueue();
  return { added, blocked: null };
}

/**
 * 把小说排进队列。
 *
 * withText=true（可见即下载 / 全部下载）：正文和封面缺哪个补哪个；
 * withText=false（只下首页）：只补封面。封面也在本地、正文也在本地就跳过。
 */
function enqueueNovels(pids, { priority = false, withText = true, retryFailed = false } = {}) {
  const blocked = guardBlocked();
  if (blocked) return { added: 0, blocked };

  let added = 0;

  for (const raw of pids) {
    const pid = String(raw ?? '');
    const record = state.byPid.get(pid);
    if (!record || record.type !== 'novel') continue;
    if (record.removed === 'yes') continue;
    if (record.status === 'unavailable') continue;

    const hasText = fs.existsSync(path.join(IMAGES_DIR, `${pid}.txt`));
    const hasCover = hasLocalCover(pid);
    const needText = withText && !hasText;
    const needCover = !hasCover;
    if (!needText && !needCover) continue;

    // 缺正文走 novel（顺带下封面）；只要封面走 cover
    const kind = needText ? 'novel' : 'cover';
    const key = kind === 'novel' ? novelTaskKey(pid) : coverTaskKey(pid);
    const otherKey = kind === 'novel' ? coverTaskKey(pid) : novelTaskKey(pid);

    const queued = queue.queued.get(key);
    if (queued) {
      if (priority) promoteTask(queued);
      continue;
    }
    // 已经有 novel 任务在排队：novel 任务包含封面，不再单独排 cover
    if (kind === 'cover' && queue.queued.has(otherKey)) continue;
    if (retryFailed) queue.failed.delete(key);
    else if (queue.failed.has(key)) continue;

    if (pushTask({ key, kind, pid, withText, totalPages: 1 }, { priority })) added += 1;
  }

  if (added > 0) runQueue();
  return { added, blocked: null };
}

/**
 * 把指定的「页」排成补原图任务（批量补齐用）。
 *
 * 单作品补一页走 priority=true：插队 + 绕过限速，别让用户盯着转圈；
 * 批量补齐走普通通道，老老实实按 pacer 的节奏来。
 */
function enqueueOrigPages(targets, { priority = false, fast = false, retryFailed = false } = {}) {
  const blocked = guardBlocked();
  if (blocked) return { added: 0, blocked };

  let added = 0;

  for (const target of targets) {
    const pid = String(target.pid ?? '');
    const page = Math.max(0, Number(target.page) || 0);
    if (!pid) continue;

    const key = pageTaskKey(pid, page, 'orig');
    const queued = queue.queued.get(key);
    if (queued) {
      if (priority) promoteTask(queued);
      continue;
    }
    if (retryFailed) queue.failed.delete(key);
    else if (queue.failed.has(key)) continue;
    if (pageHas(pid, page, 'orig')) continue;

    const task = {
      key,
      kind: 'page',
      pid,
      page,
      version: 'orig',
      totalPages: Number(state.byPid.get(pid)?.pages) || 1,
      fast,
    };
    if (pushTask(task, { priority })) added += 1;
  }

  if (added > 0) {
    if (!priority) sortPending();
    runQueue();
  }

  return { added, blocked: null };
}

/**
 * 守卫触发后清空待办（两条车道一起清）。已经在跑的任务会自然结束，但不会再取新的。
 */
function stopQueueByGuard(err) {
  const dropped = [...queue.pending.splice(0), ...queue.pendingFast.splice(0)];

  // 补原图的账跟着缩，否则守卫一停，右栏永远显示「进行中」
  const droppedOrig = dropped.filter((task) => task.version === 'orig').length;
  if (droppedOrig > 0) {
    queue.origTotal = Math.max(queue.origDone + queue.origFailed, queue.origTotal - droppedOrig);
  }

  for (const key of [...queue.queued.keys()]) {
    if (queue.actives.has(key)) continue;
    queue.queued.delete(key);
  }

  const headline = String(err.message).split('\n').find((line) => line.trim()) ?? err.message;
  console.warn(`\n[防封号] ${headline.trim()}`);
  if (dropped.length > 0) console.warn(`[防封号] 已清空队列里剩余的 ${dropped.length} 个任务\n`);
}

/* ── 两条车道，各一个 worker ─────────────────────────────
 * 限速器本身是一条串行链：两个 worker 抢同一个待办，最后也只是互相等着，
 * 同时只有一个请求在飞。所以按车道拆开：
 *   normal  批量任务，按接口 2 秒 / 图片 1 秒的节奏慢慢走
 *   fast    用户当场点开的，走快速请求链（不排在批量后面、也不等随机长休息）
 * 每条车道一个 worker，两条车道才算真的并行。
 */

/* ── 快速车道的令牌桶 ─────────────────────────────────────
 * 用户当场点开一件 20 页的作品，应该立刻就开始跑 —— 卡成 1 秒一页反而莫名其妙；
 * 但连开好几件、或者一口气排了几百页，也不该一路全速。
 * 所以这里不是固定间隔，而是令牌桶：桶里最多攒 20 个，之后每秒回 1 个。
 * 短高峰随便冲，持续输出就退回 1 请求/秒。
 */
const FAST_BURST = 20;
const FAST_REFILL_PER_SEC = 1;

function createTokenBucket({ capacity, refillPerSec }) {
  let tokens = capacity;
  let at = Date.now();

  /** 按经过的时间补令牌，返回「还差多少毫秒才够一个」。 */
  const settle = () => {
    const now = Date.now();
    tokens = Math.min(capacity, tokens + ((now - at) / 1000) * refillPerSec);
    at = now;
    return tokens >= 1 ? 0 : Math.ceil(((1 - tokens) / refillPerSec) * 1000);
  };

  return {
    /** 取一个令牌；不够就等到够（返回实际等了多久，给界面估空档用）。 */
    async take() {
      for (;;) {
        const wait = settle();
        if (wait <= 0) {
          tokens -= 1;
          return;
        }
        await sleep(Math.max(50, wait));
      }
    },
    /** 现在排下一发还要等多久（只结算令牌，不消耗）。 */
    waitMs() {
      return settle();
    },
  };
}

const fastLaneBucket = createTokenBucket({ capacity: FAST_BURST, refillPerSec: FAST_REFILL_PER_SEC });

function lanePending(lane) {
  return lane === 'fast' ? queue.pendingFast : queue.pending;
}

function laneSlot(lane) {
  // 槽位号决定界面上一行停在哪：普通 0、快速 1
  return lane === 'fast' ? 1 : 0;
}

/**
 * 叫醒某条车道。
 *
 * 车道已经在跑就直接返回（任务会由那条 worker 自己取走）；空闲才起一个。
 * 收尾那一刻刚好又进来任务的情况由 finally 里的二次检查兜住 ——
 * 少了这一步，任务会永远躺在待办里没人取。
 */
function kickLane(lane) {
  const laneState = queue.lanes[lane];
  if (laneState.running) return;

  laneState.running = true;
  queue.running = true;

  void (async () => {
    try {
      // 跑空之后再兜一圈：取任务和「确认没任务」之间有窗口
      do {
        await laneWorker(lane);
      } while (lanePending(lane).length > 0);
    } catch (err) {
      // 单条任务的错误在 worker 里已经处理了，能冒到这里的都是意料之外的事：
      // 车道不能就这么静默死掉，把原因打出来，下一条任务进来时还会重新叫醒它
      console.error(`[队列] ${lane} 车道出错：${err?.message ?? err}`);
    } finally {
      laneState.running = false;
      queue.running = queue.lanes.normal.running || queue.lanes.fast.running;
    }
    if (lanePending(lane).length > 0) kickLane(lane);
  })();
}

/** 兼容老调用点：叫一下两条车道，空的那条会立刻自己退出。 */
function runQueue() {
  kickLane('normal');
  kickLane('fast');
}

/**
 * 一条车道的 worker：从它自己的待办里取任务，按 kind / version 分派。
 *
 * 页面任务只负责「一页」；动图任务只负责把 zip 落盘 —— 编排放给编码队列，
 * 编码很吃 CPU，占着下载 worker 只会拖慢整条队列。
 *
 * slot 是这个 worker 的编号（0 / 1）：队列跑完一行时用它记住「这一行正在淡出」，
 * 等它开了下一行、下一个请求真的出数据了再把那一行撤掉。
 */
async function laneWorker(lane) {
  const slot = laneSlot(lane);
  const pending = lanePending(lane);

  for (;;) {
    if (pending.length === 0) return;
    // 快速车道先过令牌桶：空桶时在这里等，等到了才把任务领出来
    if (lane === 'fast') await fastLaneBucket.take();

    const task = pending.shift();
    if (!task) return;

    task.slot = slot;
    task.startedAt = Date.now();
    queue.actives.set(task.key, task);

    try {
      if (task.kind === 'ugoira') {
        const summary = await downloadUgoiraZip(task.pid, (info) => {
          if (Number(info.received) > 0) clearGhost(slot);
          task.phase = info.phase;
          task.received = info.received;
          task.total = info.total ?? 0;
          task.ratio = info.ratio ?? (info.total > 0 ? Math.min(1, info.received / info.total) : 0);
        });
        await bumpQuota({ files: summary?.files, bytes: summary?.finalBytes });
        // 「下载之后立即开始编码」：丢进共用编码队列，排到就编
        if (state.config?.video?.autoEncode !== false) pushEncode({ kind: 'ugoira', pid: String(task.pid) });
      } else if (task.kind === 'novel') {
        await runNovelTask(task);
      } else if (task.kind === 'cover') {
        await runCoverTask(task);
      } else {
        await runPageTask(task);
      }
      task.ok = true;
    } catch (err) {
      // 作品已经没了：标进数据文件，之后不再入队、不再重试
      if (err?.unavailable) {
        const record = state.byPid.get(String(task.pid));
        if (record) await markRecordUnavailable(record);
        continue;
      }

      queue.failed.set(task.key, err.message);
      if (task.version === 'orig') {
        queue.origFailed += 1;
        queue.origLastError = `${task.pid} 第 ${task.page + 1} 页：${err.message}`;
      }

      // 守卫拦截是「整条队列都要停」，不能只把这个任务记成失败然后接着跑
      if (err?.name === 'GuardTripped' || err?.name === 'DailyLimitReached') {
        stopQueueByGuard(err);
      }
    } finally {
      queue.queued.delete(task.key);
      queue.actives.delete(task.key);
      queue.processed += 1;
      // 跑成了的这一行进入淡出：数据已经落盘，界面用「等下一个请求」的那点空档
      // 把它慢慢隐掉，下一行开始出数据时再撤（见 clearGhost）
      if (task.ok) noteGhost(slot, task);
    }
  }
}

/** 跑一页下载任务：按任务上声明的版本决定存原图还是压缩版。 */
async function runPageTask(task) {
  const { pid, page } = task;
  const wantOrig =
    task.version === 'orig' || (task.version === 'auto' && state.config?.download?.keepOriginal);

  // 任务对象就是进度表的一行：下载解压两步都往它身上写
  const onBytes = (info) => {
    // 压缩那一段的进度归编码队列那一行显示；这里只记阶段（大图那边靠它说「正在压缩」），
    // 进度条不回退，停在「下载完成」的位置
    task.phase = info.phase;
    if (info.phase === 'compress') return;
    // 这个请求真的开始收数据了：上一行的淡出可以收了
    if (Number(info.received) > 0) clearGhost(task.slot);
    task.received = info.received;
    task.total = info.total ?? 0;
    task.ratio = info.ratio ?? (info.total > 0 ? Math.min(1, info.received / info.total) : 0);
  };

  if (wantOrig) {
    const got = await downloadOriginalNow(pid, page, { fast: task.fast === true, onBytes });
    await bumpQuota({ files: 1, bytes: got.bytes });
    notePageProgress(pid, page, task.totalPages ?? 1);
    // 补原图的账只算批量维护那一批；用户自己翻页现取的原图不算进去，
    // 否则「上次补齐原图：完成 N」会莫名其妙地涨
    if (task.version === 'orig' && !task.onDemand) {
      queue.origDone += 1;
      queue.origBytes += got.bytes ?? 0;
    }
    mediaStatsCache.at = 0;
    noteTouched(pid);
    // 简介不是「页」，但同样是作品数据：首张下完顺手补一次（内部有去重）。
    // 压缩版那一路由 finishPageEncode 在编码完成后做，这里只管原图这条路
    if (Number(page) === 0) void ensureDescription(String(pid)).catch(() => {});
    return got;
  }

  const got = await downloadPageNow(pid, page, {
    fast: task.fast === true,
    totalPages: task.totalPages ?? 1,
    onBytes,
  });
  // 图已经落盘、编码任务也排好了 —— 这条下载任务到此为止，worker 立刻去拿下一个。
  // 文件数当场记（每日上限按文件也按字节卡），字节由 finishPageEncode 补记
  await bumpQuota({ files: 1, bytes: got.bytes ?? 0 });

  // 压缩版还没生成：索引、卡片状态、简介都等编码任务收尾时再动，
  // 否则卡片会先翻成「已下载」，图却还是一张空白
  return got;
}

/** 任务级的字节进度：和页面任务同一套字段，队列行直接显示。 */
function taskByteProgress(task) {
  return (info) => {
    if (Number(info.received) > 0) clearGhost(task.slot);
    task.phase = info.phase;
    if (info.phase === 'compress') return;
    task.received = info.received;
    task.total = info.total ?? 0;
    task.ratio = info.ratio ?? (info.total > 0 ? Math.min(1, info.received / info.total) : 0);
  };
}

/** 只补封面（正文已在本地、或这一批只要封面）。 */
async function runCoverTask(task) {
  const pid = String(task.pid);
  const record = state.byPid.get(pid);
  if (!record) throw new Error('记录不存在');
  await ensureCoverDownload(pid, {
    fast: task.fast === true,
    record,
    onBytes: taskByteProgress(task),
  });
}

/**
 * 小说任务：正文与封面缺哪个补哪个。
 *
 * 可见即下载走这里 —— 正文和封面都补齐；批量「只下首页」只要封面（withText=false）。
 * 详情接口只在需要正文、或封面地址还空着时才请求。
 */
async function runNovelTask(task) {
  const pid = String(task.pid);
  const record = state.byPid.get(pid);
  if (!record) throw new Error('记录不存在');

  const txtPath = path.join(IMAGES_DIR, `${pid}.txt`);
  const needText = task.withText !== false && !fs.existsSync(txtPath);
  const needCover = !hasLocalCover(pid);

  let body = null;
  if (needText || (needCover && !novelCoverUrl(record.cover_url ?? ''))) {
    body = await state.client.ajax(`/ajax/novel/${pid}`, { lang: 'zh' }, {
      fast: task.fast === true,
      bypassPacer: task.fast === true,
    });
    await bumpQuota({ requests: 1 });

    const url = novelCoverUrl(body?.coverUrl ?? '');
    if (url && url !== record.cover_url) {
      record.cover_url = url;
      await saveArtworkFields(record);
    }
  }

  if (needText && body) {
    const bytes = await writeNovelText(pid, body);
    await bumpQuota({ files: 1, bytes });
    mediaStatsCache.at = 0;
  }

  if (needCover) {
    await ensureCoverDownload(pid, {
      fast: task.fast === true,
      record,
      coverUrl: novelCoverUrl(body?.coverUrl ?? ''),
      onBytes: taskByteProgress(task),
    });
  }
}

/**
 * 下载一个动图的原包（zip + 帧时长 sidecar）。已有 zip 时直接跳过。
 * 编码不在这里做 —— 见编码队列。
 */
async function downloadUgoiraZip(pid, onBytes = null) {
  const key = String(pid);
  const record = state.byPid.get(key);
  if (!record) throw new Error('记录不存在');
  if (record.status === 'unavailable') throw new Error('作品已失效');

  let summary = { files: 0, finalBytes: 0 };

  if (!fs.existsSync(ugoiraZipPath(key))) {
    summary = await downloadRecords(state.client, {
      records: [record],
      outDir: IMAGES_DIR,
      quality: state.config?.download?.avifQuality ?? 50,
      keepOriginal: false,
      dryRun: false,
      imageLimiter: state.imageLimiter,
      proxy: state.config?.proxy,
      tempDir: TMP_DIR,
      firstPageOnly: false,
      onBytes,
    });

    if (summary.unavailable?.length > 0) {
      throw new WorkUnavailableError(summary.unavailable[0].message, { pid: key });
    }
    if (summary.failed > 0) throw new Error(summary.errors[0]?.message ?? '下载失败');
  }

  const entry = state.imageIndex.get(key) ?? { pages: new Set(), ugoira: true };
  entry.ugoira = fs.existsSync(ugoiraZipPath(key));
  state.imageIndex.set(key, entry);
  mediaStatsCache.at = 0;

  // zip 就是动图的原图：大小记一份，清了包之后压缩率还有分母
  if (entry.ugoira) {
    const stat = await fsp.stat(ugoiraZipPath(key)).catch(() => null);
    if (stat?.size) recordPageOrigSize(state.db, key, UGOIRA_ORIG_PAGE, stat.size);
  }

  // 帧时长是编码的唯一依据；下载层没写成时这里再补一次
  void ensureUgoiraMeta(key).catch(() => {});
  noteTouched(key);

  return summary;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 全量完整性校验（细致版）。
 *
 * 用 `magick identify` 把每个文件完整解码一遍。以前用的 `-ping` 只读文件头，
 * 「头完好、后半截是垃圾」这种情况就漏掉了；实测两者耗时几乎一样（AVIF 读取器
 * 本来就要解码，ping 省不下多少），没理由再省这一步。
 * 再叠 `-regard-warnings`：解码时冒出的警告也当成失败，坏得隐蔽的也能揪出来。
 *
 * 压缩版和原图都查。两万多个文件跑一轮半小时上下，所以只在用户手动触发时执行；
 * 单个文件给 60 秒上限，免得一个病态文件把整轮校验拖死。
 */
const verifyState = {
  running: false,
  checked: 0,
  total: 0,
  broken: [],
  startedAt: null,
  finishedAt: null,
};

/** 完整解码一次，判断是不是一张能读通的有效图片。 */
function inspectImage(filePath, timeoutMs = 60000) {
  return new Promise((resolve) => {
    const child = spawn('magick', ['identify', '-regard-warnings', filePath], {
      windowsHide: true,
      // stdout 没用，丢掉；stderr 也要排空，否则管道写满会把子进程卡住
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let settled = false;
    let timer = null;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(ok);
    };
    timer = setTimeout(() => {
      child.kill();
      finish(false);
    }, timeoutMs);
    child.stderr.resume();
    child.on('error', () => finish(false));
    child.on('close', (code) => finish(code === 0));
  });
}

async function runVerify() {
  if (verifyState.running) return;

  verifyState.running = true;
  verifyState.checked = 0;
  verifyState.broken = [];
  verifyState.startedAt = new Date().toISOString();
  verifyState.finishedAt = null;

  let names = [];
  try {
    names = await fsp.readdir(IMAGES_DIR);
  } catch {
    verifyState.running = false;
    return;
  }

  const targets = names
    .filter((name) => /^\d+_p\d+(?:_q\d+)?\.avif$/.test(name))
    .map((name) => ({ name, dir: IMAGES_DIR, label: name }));

  // 原图也一起查：留着原图的页，坏在原图上这一页照样是废的
  try {
    for (const name of await fsp.readdir(ORIG_DIR)) {
      const ext = path.extname(name).slice(1).toLowerCase();
      if (!ORIG_EXTENSIONS.has(ext)) continue;
      targets.push({ name, dir: ORIG_DIR, label: `orig/${name}` });
    }
  } catch {
    /* 没有原图目录就不查原图 */
  }

  verifyState.total = targets.length;

  for (const target of targets) {
    const ok = await inspectImage(path.join(target.dir, target.name));
    if (!ok) {
      verifyState.broken.push(target.label);
      // 压缩版坏了就从索引里摘掉 —— 下次浏览时它会被当作「未下载」重新排队
      if (target.dir === IMAGES_DIR) {
        const match = target.name.match(/^(\d+)_p(\d+)(?:_q\d+)?\.avif$/);
        if (match) {
          const entry = state.imageIndex.get(match[1]);
          if (entry) {
            entry.pages.delete(Number(match[2]));
            if (entry.pages.size === 0 && !entry.ugoira && !entry.novel) {
              state.imageIndex.delete(match[1]);
            }
          }
        }
      }
    }
    verifyState.checked += 1;
  }

  verifyState.running = false;
  verifyState.finishedAt = new Date().toISOString();
}

// ---- 缩略图 ----

/**
 * 跑一条 magick 命令。
 *
 * `onStderr(text)` 留给 `-monitor` 的进度；失败时先滤掉进度行再取前 200 字，
 * 否则一张大图的报错会被几百行「600 of 1200」顶掉。
 */
function runProcess(command, args, { onStderr } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stderr += text;
      onStderr?.(text);
    });
    child.on('error', (err) => reject(new Error(`${command} 启动失败: ${err.message}`)));
    child.on('close', (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`${command} 退出码 ${code}: ${stripMagickMonitor(stderr).slice(0, 200)}`)),
    );
  });
}

/**
 * 缩略图转换的并发闸门。
 *
 * 浏览器对同一域名会开 6 个并发连接，而每张缩略图都要启动一个 ImageMagick 进程。
 * 不限制的话，快速滚动会堆起一串 magick 进程抢 CPU，反而让所有图都变慢。
 * 限制到 2 个并发，整体吞吐反而更高。
 */
let activeThumbs = 0;
const thumbQueue = [];
const MAX_CONCURRENT_THUMBS = 2;

async function withThumbSlot(task) {
  if (activeThumbs >= MAX_CONCURRENT_THUMBS) {
    await new Promise((resolve) => thumbQueue.push(resolve));
  }
  activeThumbs += 1;
  try {
    return await task();
  } finally {
    activeThumbs -= 1;
    const next = thumbQueue.shift();
    if (next) next();
  }
}

/**
 * 缩略图：只有一档，短边 512、长边按比例，AVIF q40。
 *
 * 网格缩放交给浏览器的三线性过滤，不需要多档；缩略图只为降低解码和显存带宽开销。
 * 源图短边不比目标大（≤512）时不再生成 —— 再缩也缩不掉多少，直接回退到大图。
 * 2026-12-07 之前判据写的是 640，把一批 640×900 的小说封面正好卡掉了
 * （短边等于 640 被当成「太小」），封面缩略图因此大片缺失。
 * 极端比例先居中裁到 2:1 / 1:2，避免 512×几千的长条缩略图把显存拉爆。
 * 缩小用 Lanczos，ImageMagick 里质量最好的一档。
 */
const THUMB_SHORT_SIDE = 512;
const THUMB_MAX_RATIO = 2;
const THUMB_DEFAULT_QUALITY = 50;

/**
 * /api/avatar/ 没缓存时最多陪前端等多久。
 *
 * 短到不至于占满浏览器的 6 条同源连接，又够一次 ajax + 一张小图的往返；
 * 超时就回占位，前端按 X-Avatar: pending 退避重试。
 */
const AVATAR_WAIT_MS = 2500;

/** 缩略图质量走配置；运行时现读，改完不用重启。 */
function thumbQuality() {
  const q = Math.round(Number(state.config?.download?.thumbQuality));
  return Number.isFinite(q) ? Math.min(100, Math.max(1, q)) : THUMB_DEFAULT_QUALITY;
}

/** 文件名带质量后缀：改质量后旧档自动失效，按 legacy 处理。 */
function thumbFileTag() {
  return `${THUMB_SHORT_SIDE}q${thumbQuality()}`;
}

/** 前端缓存版本号，跟着质量走。 */
function thumbUrlVersion() {
  return thumbFileTag();
}

/** 缩略图质量排名：AVIF 按质量，旧 JPEG 排在 AVIF 后面（512 > 256 > 其他）。 */
function thumbRankOf(quality, ext) {
  return ext === 'avif' ? 1000 + Number(quality || 0) : Number(quality || 0);
}

/** 从缩略图文件名解析出逻辑 key 与质量。 */
function parseThumbName(name) {
  let m = name.match(/^(\d+)_p(\d+)_512q(\d+)\.avif$/);
  if (m) {
    const quality = Number(m[3]);
    return { key: `${m[1]}_p${m[2]}`, quality, ext: 'avif', rank: thumbRankOf(quality, 'avif') };
  }
  m = name.match(/^(\d+)_p(\d+)_512\.avif$/);
  if (m) return { key: `${m[1]}_p${m[2]}`, quality: 40, ext: 'avif', rank: thumbRankOf(40, 'avif') };
  m = name.match(/^(\d+)_cover_512q(\d+)\.avif$/);
  if (m) {
    const quality = Number(m[2]);
    return { key: `${m[1]}_cover`, quality, ext: 'avif', rank: thumbRankOf(quality, 'avif') };
  }
  m = name.match(/^(\d+)_cover_512\.avif$/);
  if (m) return { key: `${m[1]}_cover`, quality: 40, ext: 'avif', rank: thumbRankOf(40, 'avif') };
  m = name.match(/^(\d+)_p(\d+)(?:_(\d+))?s?\.jpg$/);
  if (m) {
    const size = Number(m[3] ?? 0);
    const rank = size >= 512 ? 30 : size >= 256 ? 20 : 10;
    return { key: `${m[1]}_p${m[2]}`, quality: 0, ext: 'jpg', rank };
  }
  m = name.match(/^(\d+)_cover_(?:(\d+))s?\.jpg$/);
  if (m) {
    const size = Number(m[2] ?? 0);
    const rank = size >= 512 ? 30 : size >= 256 ? 20 : 10;
    return { key: `${m[1]}_cover`, quality: 0, ext: 'jpg', rank };
  }
  return null;
}

/** key -> Map<rank, { quality, ext, rank, file }>；启动后第一次用到时扫一遍目录。 */
let thumbIndex = null;
let thumbIndexPromise = null;

async function getThumbIndex() {
  if (thumbIndex) return thumbIndex;
  if (!thumbIndexPromise) {
    thumbIndexPromise = (async () => {
      const map = new Map();
      let names = [];
      try {
        names = await fsp.readdir(THUMB_DIR);
      } catch {
        /* 还没有缩略图目录 */
      }
      for (const name of names) {
        const info = parseThumbName(name);
        if (!info) continue;
        const byRank = map.get(info.key) ?? new Map();
        const prev = byRank.get(info.rank);
        if (!prev || info.rank > prev.rank) byRank.set(info.rank, { ...info, file: name });
        map.set(info.key, byRank);
      }
      thumbIndex = map;
      thumbIndexPromise = null;
      return map;
    })().catch((err) => {
      thumbIndexPromise = null;
      throw err;
    });
  }
  return thumbIndexPromise;
}

/** 这个 key 下质量最高、且文件还在的那一张。 */
async function bestThumb(key) {
  const index = await getThumbIndex();
  const byRank = index.get(key);
  if (!byRank) return null;
  const sorted = [...byRank.values()].sort((a, b) => b.rank - a.rank);
  for (const item of sorted) {
    const filePath = path.join(THUMB_DIR, item.file);
    if (fs.existsSync(filePath)) return { ...item, path: filePath };
  }
  return null;
}

function rememberThumb(key, info) {
  if (!thumbIndex) return;
  const byRank = thumbIndex.get(key) ?? new Map();
  byRank.set(info.rank, { ...info, key });
  thumbIndex.set(key, byRank);
}

async function removeAllThumbsFor(key) {
  const index = await getThumbIndex();
  const byRank = index.get(key);
  if (!byRank) return 0;
  let bytes = 0;
  for (const item of byRank.values()) bytes += await removeFile(path.join(THUMB_DIR, item.file));
  index.delete(key);
  return bytes;
}

/** 短边不足、确定不生成的页/封面记下来，别每次请求都重新 identify。 */
const thumbSkip = new Set();
const coverThumbSkip = new Set();

/** 一页编码里「压制 AVIF」占的进度份额，其余给缩略图。 */
const ENCODE_MAIN_WEIGHT = 0.7;

function encodeWeights(hasThumb) {
  return hasThumb ? { main: ENCODE_MAIN_WEIGHT, thumb: 1 - ENCODE_MAIN_WEIGHT } : { main: 1, thumb: 0 };
}

/** magick identify -ping：只读头部，比解整张图快得多。 */
function identifySize(filePath) {
  return new Promise((resolve, reject) => {
    const child = spawn('magick', ['identify', '-ping', '-format', '%w %h', filePath], { windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => {
      out += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      err += chunk.toString('utf8');
    });
    child.on('error', (e) => reject(new Error(`magick identify 启动失败: ${e.message}`)));
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`magick identify 退出码 ${code}: ${err.slice(0, 200)}`));
      const [width, height] = out.trim().split(/\s+/).map(Number);
      if (!(width > 0 && height > 0)) return reject(new Error('magick identify 没返回尺寸'));
      resolve({ width, height });
    });
  });
}

function thumbPath(pid, page) {
  return path.join(THUMB_DIR, `${pid}_p${page}_${thumbFileTag()}.avif`);
}

/**
 * 生成一页的缩略图。
 *
 * 正常下载把源原图和宽高直接带进来，省一次 identify；重制/按需时走压缩版优先。
 */
async function ensureThumb(pid, page, { sourcePath = null, width = 0, height = 0 } = {}) {
  const target = thumbPath(pid, page);
  const indexKey = `${pid}_p${page}`;
  if (fs.existsSync(target)) {
    rememberThumb(indexKey, {
      quality: thumbQuality(),
      ext: 'avif',
      rank: thumbRankOf(thumbQuality(), 'avif'),
      file: path.basename(target),
    });
    return target;
  }

  const skipKey = `${pid}#p${page}`;
  if (thumbSkip.has(skipKey)) return null;

  const jobKey = `${pid}#p${page}`;
  if (state.thumbJobs.has(jobKey)) return state.thumbJobs.get(jobKey);

  const resolved = state.media?.resolve(pid, page);
  const source = sourcePath ?? resolved?.avifPath ?? resolved?.origPath ?? path.join(IMAGES_DIR, `${pid}_p${page}.avif`);
  if (!fs.existsSync(source)) return null;

  let w = Number(width) || 0;
  let h = Number(height) || 0;
  if (!(w > 0 && h > 0)) {
    const size = await identifySize(source);
    w = size.width;
    h = size.height;
  }

  if (Math.min(w, h) <= THUMB_SHORT_SIDE) {
    thumbSkip.add(skipKey);
    return null;
  }

  const job = withThumbSlot(async () => {
    await fsp.mkdir(THUMB_DIR, { recursive: true });
    const args = [source];
    // 极端比例先居中裁到 2:1 / 1:2；卡片用 cover，裁掉的边缘本来就看不到
    if (h > w * THUMB_MAX_RATIO) {
      args.push('-gravity', 'center', '-crop', `${w}x${Math.round(w * THUMB_MAX_RATIO)}+0+0`, '+repage');
    } else if (w > h * THUMB_MAX_RATIO) {
      args.push('-gravity', 'center', '-crop', `${Math.round(h * THUMB_MAX_RATIO)}x${h}+0+0`, '+repage');
    }
    args.push(
      '-filter',
      'Lanczos',
      '-resize',
      `${THUMB_SHORT_SIDE}x${THUMB_SHORT_SIDE}^`,
      '-quality',
      String(thumbQuality()),
      target,
    );
    await runProcess('magick', args);
    rememberThumb(indexKey, {
      quality: thumbQuality(),
      ext: 'avif',
      rank: thumbRankOf(thumbQuality(), 'avif'),
      file: path.basename(target),
    });
    mediaStatsCache.at = 0;
    return target;
  }).finally(() => state.thumbJobs.delete(jobKey));

  state.thumbJobs.set(jobKey, job);
  return job;
}

/** 下载完成后预生成；失败不影响成品。 */
async function generateThumb(pid, page, opts) {
  try {
    return await ensureThumb(pid, page, opts);
  } catch {
    return null;
  }
}

/** 有缩略图就给现有最高质量那张；一张都没有时才现场生成。低档不在浏览时升级。 */
async function pickThumb(pid, page) {
  const best = await bestThumb(`${pid}_p${page}`);
  if (best) return { filePath: best.path, contentType: contentTypeOfPath(best.path) };

  let got = null;
  try {
    got = await ensureThumb(pid, page);
  } catch {
    /* 生成失败也走大图兜底 */
  }
  if (got) return { filePath: got, contentType: 'image/avif' };

  const resolved = state.media?.resolve(pid, page);
  const full =
    resolved?.origPath && fs.existsSync(resolved.origPath)
      ? resolved.origPath
      : resolved?.avifPath && fs.existsSync(resolved.avifPath)
        ? resolved.avifPath
        : null;
  if (full) return { filePath: full, contentType: contentTypeOfPath(full) };
  return null;
}

/* ── 小说封面 ──────────────────────────────────────────────
 * 封面在媒体索引里是 page='cover' 的一「页」：和图片一样有原图 / 压缩版，
 * 缩略图放在 .thumbs 下、文件名带 _cover。下载走同一条图片限速 + 编码队列。
 */

function coverThumbPath(pid) {
  return path.join(THUMB_DIR, `${pid}_cover_${thumbFileTag()}.avif`);
}

/** 封面此刻在本地有什么。没有就全是 null。 */
function resolveCover(pid) {
  return state.media?.resolve(String(pid), 'cover') ?? null;
}

function hasLocalCover(pid) {
  const resolved = resolveCover(pid);
  return Boolean(resolved && (resolved.hasOriginal || resolved.hasCompressed));
}

/**
 * 封面缩略图同样只有短边 512 一档，但封面在卡片里是 contain 显示，
 * 不做比例裁切，免得把封面内容裁掉。
 */
async function ensureCoverThumb(pid, { sourcePath = null, width = 0, height = 0 } = {}) {
  const target = coverThumbPath(pid);
  const indexKey = `${pid}_cover`;
  if (fs.existsSync(target)) {
    rememberThumb(indexKey, {
      quality: thumbQuality(),
      ext: 'avif',
      rank: thumbRankOf(thumbQuality(), 'avif'),
      file: path.basename(target),
    });
    return target;
  }

  const skipKey = String(pid);
  if (coverThumbSkip.has(skipKey)) return null;

  const jobKey = `${pid}#cover`;
  if (state.coverThumbJobs.has(jobKey)) return state.coverThumbJobs.get(jobKey);

  const resolved = resolveCover(pid);
  const source = sourcePath ?? resolved?.avifPath ?? resolved?.origPath;
  if (!source || !fs.existsSync(source)) return null;

  let w = Number(width) || 0;
  let h = Number(height) || 0;
  if (!(w > 0 && h > 0)) {
    const size = await identifySize(source);
    w = size.width;
    h = size.height;
  }

  if (Math.min(w, h) <= THUMB_SHORT_SIDE) {
    coverThumbSkip.add(skipKey);
    return null;
  }

  const job = withThumbSlot(async () => {
    await fsp.mkdir(THUMB_DIR, { recursive: true });
    await runProcess('magick', [
      source,
      '-filter',
      'Lanczos',
      '-resize',
      `${THUMB_SHORT_SIDE}x${THUMB_SHORT_SIDE}^`,
      '-quality',
      String(thumbQuality()),
      target,
    ]);
    rememberThumb(indexKey, {
      quality: thumbQuality(),
      ext: 'avif',
      rank: thumbRankOf(thumbQuality(), 'avif'),
      file: path.basename(target),
    });
    mediaStatsCache.at = 0;
    return target;
  }).finally(() => state.coverThumbJobs.delete(jobKey));

  state.coverThumbJobs.set(jobKey, job);
  return job;
}

async function generateCoverThumb(pid, opts) {
  try {
    return await ensureCoverThumb(pid, opts);
  } catch {
    return null;
  }
}

/** 有缩略图就给现有最高质量那张；一张都没有时才现场生成。低档不在浏览时升级。 */
async function pickCover(pid) {
  const best = await bestThumb(`${pid}_cover`);
  if (best) return { filePath: best.path, contentType: contentTypeOfPath(best.path) };

  let got = null;
  try {
    got = await ensureCoverThumb(pid);
  } catch {
    /* 生成失败也走大图兜底 */
  }
  if (got) return { filePath: got, contentType: 'image/avif' };

  const resolved = resolveCover(pid);
  if (resolved?.avifPath && fs.existsSync(resolved.avifPath)) {
    return { filePath: resolved.avifPath, contentType: 'image/avif' };
  }
  if (resolved?.origPath && fs.existsSync(resolved.origPath)) {
    return { filePath: resolved.origPath, contentType: contentTypeOfPath(resolved.origPath) };
  }
  return null;
}

function pushRecent(list, pid, cap = 120) {
  const key = String(pid);
  list.push(key);
  if (list.length > cap) list.splice(0, list.length - cap);
}

// ---- HTTP ----

/* ── 查询计时（排查慢搜索用） ──────────────────────────────────
 * 只对列表类接口生效：/api/records、/api/pagescope、/api/tags、/api/authors。
 * 默认只在总耗时超过 200ms 时打一行日志；`PERVIEW_TIMING=1`（环境变量）或
 * 请求带 `?timing=1` 时全量打印。响应头里的 X-Server-Time / X-Server-Timing
 * 让 DevTools 不用翻日志也能看到分段。
 *
 * 这段逻辑只读时钟，不参与筛选、排序或返回结果 —— 加它前后数据必须完全一致。
 */
const TIMED_PATHS = new Set(['/api/records', '/api/pagescope', '/api/tags', '/api/authors']);
const TIMING_ALWAYS = process.env.PERVIEW_TIMING === '1';
const TIMING_SLOW_MS = Number(process.env.PERVIEW_TIMING_SLOW_MS) || 200;

/**
 * 建一个请求级计时器。路径不在名单里返回 null，调用点统一用 `timing?.mark(...)`。
 *
 * mark 记录的是「距离上一次 mark」的时间，所以调用顺序就是分段顺序。
 */
function beginTiming(url, params) {
  const path = String(url).split('?')[0];
  if (!TIMED_PATHS.has(path)) return null;

  const startedAt = performance.now();
  let last = startedAt;
  const marks = [];

  return {
    path,
    params,
    startedAt,
    marks,
    full: TIMING_ALWAYS || params.has('timing'),
    mark(label, detail = '') {
      const now = performance.now();
      marks.push({ label, ms: now - last, detail });
      last = now;
    },
    /** 响应头用的紧凑格式：scope=5,removed=7,query=402 */
    header() {
      return marks.map((item) => `${item.label}=${item.ms.toFixed(0)}`).join(',');
    },
  };
}

function logTiming(timing, total) {
  const terms = ['q', 'f', 'r', 'special']
    .map((key) => String(timing.params.get(key) ?? '').trim())
    .filter(Boolean)
    .map((text) => JSON.stringify(text.length > 40 ? `${text.slice(0, 40)}…` : text));

  const head = `[timing] ${timing.path} ${total.toFixed(0)}ms${terms.length ? ` ${terms.join(' ')}` : ''}`;
  const body = timing.marks
    .map((item) => `${item.label}=${item.ms.toFixed(0)}ms${item.detail ? `(${item.detail})` : ''}`)
    .join(' | ');

  console.log(`${head}\n  ${body}`);
}

function sendJson(res, status, payload) {
  const timing = res._timing;
  const body = JSON.stringify(payload);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  };

  if (timing) {
    timing.mark('json', `${(headers['Content-Length'] / 1024).toFixed(0)}KB`);
    const total = performance.now() - timing.startedAt;
    headers['X-Server-Time'] = total.toFixed(0);
    headers['X-Server-Timing'] = timing.header();
    if (timing.full || total >= TIMING_SLOW_MS) logTiming(timing, total);
  }

  res.writeHead(status, headers);
  res.end(body);
}

function sendFile(res, filePath, contentType, cacheControl = 'no-cache', extraHeaders = null) {
  const stat = fs.statSync(filePath);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': cacheControl,
    ...extraHeaders,
  });
  fs.createReadStream(filePath).pipe(res);
}

/**
 * 下发动图视频。
 *
 * 必须支持 Range：<video> 在拖动进度、甚至某些浏览器的首次加载里都会先发
 * `Range: bytes=0-`，只回 200 全量虽然也能放，但每次都要从头读一遍。
 */
function serveVideo(req, res, url) {
  const pid = url.split('?')[0].split('/').pop();
  if (!/^\d+$/.test(pid ?? '')) return sendJson(res, 400, { error: 'pid 不合法' });

  const filePath = ugoiraVideoPath(pid);
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return sendJson(res, 404, { error: '这个动图还没编码' });
  }

  const headers = {
    'Content-Type': 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=604800',
  };

  const range = req.headers.range;
  if (!range) {
    res.writeHead(200, { ...headers, 'Content-Length': stat.size });
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
  if (!match) return sendJson(res, 416, { error: 'Range 不合法' });

  const start = match[1] === '' ? 0 : Number(match[1]);
  const end = match[2] === '' ? stat.size - 1 : Math.min(Number(match[2]), stat.size - 1);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
    res.writeHead(416, { ...headers, 'Content-Range': `bytes */${stat.size}` });
    res.end();
    return;
  }

  res.writeHead(206, {
    ...headers,
    'Content-Length': end - start + 1,
    'Content-Range': `bytes ${start}-${end}/${stat.size}`,
  });
  fs.createReadStream(filePath, { start, end }).pipe(res);
}

/**
 * 抽动图首帧当封面。
 *
 * 首帧原本**只在编码那一刻**生成（`encodeUgoira()` 里 ffmpeg `-frames:v 1`），
 * 于是加这个特性之前编的老视频、或者海报被存储面板清过的那批，永久 404，
 * 网格上一直挂着占位图。这里按需补：mp4 在、海报不在就现场抽一帧并落盘。
 *
 * 并发用 `state.thumbJobs` 去重 —— 卡片和视频 poster 会同时要这张图。
 */

// ffmpeg 路径探测要跑子进程，按「配置值」缓存：批量补 173 张海报不该探测 173 次。
// 配置面板改路径后配置值变了，下次自然重探。
let ffmpegPathCache = { configured: null, path: '' };

async function ugoiraFfmpegPath() {
  const configured = String(state.config?.video?.ffmpegPath ?? '');
  if (ffmpegPathCache.configured === configured && ffmpegPathCache.path) return ffmpegPathCache.path;
  const { path: found } = await resolveFfmpeg(configured);
  ffmpegPathCache = { configured, path: found };
  return found;
}

async function ensureUgoiraPoster(pid) {
  const key = String(pid);
  if (!/^\d+$/.test(key)) return null;

  const target = ugoiraPosterPath(key);
  if (fs.existsSync(target)) return target;
  if (!fs.existsSync(ugoiraVideoPath(key))) return null;

  const jobKey = `poster:${key}`;
  const inFlight = state.thumbJobs.get(jobKey);
  if (inFlight) return inFlight;

  const job = withThumbSlot(async () => {
    // 排队期间可能已经被别的请求补上了
    if (fs.existsSync(target)) return target;
    const ffmpegPath = await ugoiraFfmpegPath();
    await fsp.mkdir(THUMB_DIR, { recursive: true });
    // 参数与编码时那一次保持一致，两处产物才不会有画质差异
    await runProcess(ffmpegPath, [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      ugoiraVideoPath(key),
      '-frames:v',
      '1',
      '-q:v',
      '4',
      target,
    ]);
    return fs.existsSync(target) ? target : null;
  })
    .catch(() => null)
    .finally(() => state.thumbJobs.delete(jobKey));

  state.thumbJobs.set(jobKey, job);
  return job;
}

/**
 * 动图封面（首帧）。编码时顺手生成过就直接发；没有的话现场抽一帧再发，
 * 老视频不必重新编码一遍。
 */
async function serveUgoiraPoster(res, url) {
  const pid = url.split('?')[0].split('/').pop();
  if (!/^\d+$/.test(pid ?? '')) return sendJson(res, 400, { error: 'pid 不合法' });

  const filePath = await ensureUgoiraPoster(pid);
  if (!filePath) return sendJson(res, 404, { error: '还没有封面' });
  return sendFile(res, filePath, 'image/jpeg', 'public, max-age=604800');
}

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.avif': 'image/avif',
  // favicon：16/32 的 PNG 与 ICO 兜底（serveStatic 只认这张表）
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/** 解析查询串。 */
function searchParams(url) {
  return new URL(url, 'http://127.0.0.1').searchParams;
}

/** 确保小说正文和封面在本地，缺就现抓。封面走和图片下载同一条管道。 */
async function ensureNovel(pid) {
  const key = String(pid);
  const txtPath = path.join(IMAGES_DIR, `${key}.txt`);
  const needText = !fs.existsSync(txtPath);
  const needCover = !hasLocalCover(key);
  const record = state.byPid.get(key) ?? null;

  // 正文和封面都可能单独缺失（老数据只有 txt），所以按需取详情
  let body = null;
  if (needText || (needCover && !novelCoverUrl(record?.cover_url ?? ''))) {
    // 打开小说阅读器是用户动作：走快速车道，pacer 休息时也立刻给
    body = await state.client.ajax(`/ajax/novel/${key}`, { lang: 'zh' }, { fast: true });

    const url = novelCoverUrl(body?.coverUrl ?? '');
    if (url && record && url !== record.cover_url) {
      record.cover_url = url;
      await saveArtworkFields(record);
    }
  }

  if (needText && body) await writeNovelText(key, body);

  if (needCover) {
    try {
      await ensureCoverDownload(key, {
        fast: true,
        record,
        coverUrl: novelCoverUrl(body?.coverUrl ?? ''),
      });
      // 压缩版要等编码队列压完才算「有封面」
      await waitCoverFile(key, 20000);
    } catch {
      /* 封面失败不影响阅读 */
    }
  }

  return { txtPath, cover: hasLocalCover(key) };
}

/**
 * 简介（description）只能从详情接口拿。
 *
 * 收藏列表接口虽然也带 description 字段，但实测前 100 条里只有 3 条非空，
 * 而且都是失效作品的 "-----" 占位符。真正的简介在 /ajax/illust/{pid} 里。
 *
 * 逐个补全要 1.5 万次请求（约 8.5 小时），所以改成按需：你打开哪个作品才抓哪个。
 * 简介是作品数据而不是缓存 —— 它没法从别的字段算出来，丢了就只能重新向 pixiv 要，
 * 所以抓到的值直接写进记录，跟着数据文件一起存。
 *
 * 落盘不用在这里操心：改完调一次 docs.touch(来源, { record })，内存层会立刻
 * 写那一行（换 SQLite 之后不再攒批 —— 一条 UPDATE 不值得等）。
 */

/** 抓过但确实没有简介的作品（作者没写）。只在内存里记，重启后重新确认一轮。 */
const descEmpty = new Set();

/**
 * 上次抓简介失败的作品：pid → { at, message }。同样只在内存里。
 *
 * 只用来把「还没获取」和「抓失败了」分开显示；界面上那句失败原因就来自它。
 * 失败**不进** `descEmpty` —— 那是「确定没有」，混进去就再也不会重试了。
 */
const descFailed = new Map();

/** 失败后多久内不再自动重抓（用户点刷新不受这个限制）。 */
const DESC_RETRY_AFTER_MS = 30 * 1000;

/** 这条记录算不算「简介已经有着落」：有内容，或者已经确认过确实没有。 */
function hasDescription(pid, record) {
  if (record?.description) return true;
  if (record?.type === 'novel') return true;
  return descEmpty.has(String(pid));
}

/**
 * 简介里可能带 <br>、<a> 和 `&#44;` 这类数字实体，转成纯文本再给前端。
 *
 * 具体规则在 src/html-text.mjs —— 同步层写库时用的是同一份实现，
 * 否则「存的」和「显示的」两套清洗迟早会跑偏（原来就漏解数字实体，
 * 前端 escape 一次之后 `&#44;` 就原样显示出来了）。
 */
function cleanDescription(raw) {
  return htmlToText(raw);
}

/**
 * 从详情响应里取简介文本。
 *
 * pixiv 上「简介」写 `description`、caption 写 `illustComment`，两者常常一个空一个满。
 * **必须用 `||` 回退**：`??` 只挡 null / undefined，`illustComment` 是空字符串时
 * 根本不会去看 `description` —— 这就是「网站上有简介、本地说没有」的根因。
 */
function descriptionTextOf(body) {
  return cleanDescription(body?.illustComment || body?.description || '');
}

/**
 * 这个响应算不算「有效」。
 *
 * 只有有效响应才能得出「确定没有简介」这个结论；`{}`、`{ error: true }` 这类
 * 一律当失败，让它停在「还没获取」，下次还能重试。
 */
function isDescriptionPayload(body) {
  if (!body || typeof body !== 'object' || body.error) return false;
  return 'illustComment' in body || 'description' in body;
}

/**
 * 一条作品上属于「译文」的全部字段。删除译文时一起清，
 * 免得留下 trans_hash 让界面以为还有译文。
 */
const TRANSLATION_FIELDS = ['title_trans', 'desc_trans', 'trans_hash', 'trans_at', 'trans_model'];

/**
 * 翻译对应的原文指纹。
 *
 * 不用它做缓存键，只用它判断「译文是不是还给现在这段原文」——
 * 同步更新了标题或简介之后，界面能提示「原文已变，建议重翻」，而不是悄悄展示旧译文。
 */
function translationHash(title, description) {
  return crypto.createHash('sha1').update(`${title}\n${description}`, 'utf8').digest('hex').slice(0, 16);
}

/** 正在抓简介的 pid：同一件作品被几个任务同时触发时只发一次请求。 */
const descJobs = new Map();

async function ensureDescription(pid, { fast = true } = {}) {
  const key = String(pid);
  const record = state.byPid.get(key);
  if (!record) return '';

  // 小说和部分作品的简介在同步时就拿到了，不用再请求
  if (record.description) return record.description;
  if (descEmpty.has(key)) return '';

  // 详情接口只对插画有效；小说走 /ajax/novel（正文那边已经带了）
  if (record.type === 'novel') return '';
  if (record.status === 'unavailable') return '';

  const existing = descJobs.get(key);
  if (existing) return existing;

  const job = (async () => {
    // fast：用户正在看这一条（走快速车道）；批量补简介传 false，老实排队
    let body;
    try {
      body = await state.client.ajax(`/ajax/illust/${key}`, { lang: 'zh' }, { fast });
    } catch (err) {
      descFailed.set(key, { at: Date.now(), message: err?.message ?? String(err) });
      throw err;
    }

    // 响应不完整：当失败处理，**不写 descEmpty**，下次还能重试
    if (!isDescriptionPayload(body)) {
      const message = '详情接口返回的数据不完整';
      descFailed.set(key, { at: Date.now(), message });
      throw new Error(message);
    }
    descFailed.delete(key);

    const text = descriptionTextOf(body);
    if (text) {
      record.description = text;
      // 简介是抓来的，不是用户输入：只写这一条，不重写整份
      saveArtworkFields(record);
    } else {
      // 空简介也是结论 —— 但只在「响应有效」时才敢这么下结论
      descEmpty.add(key);
    }

    return text;
  })().finally(() => descJobs.delete(key));

  descJobs.set(key, job);
  return job;
}

/**
 * 批量抓简介的任务状态。
 *
 * 简介只能按作品一件一件抓（/ajax/illust/{pid}），上万件就是上万次请求，
 * 所以和「抓取作者作品」一样要有进度和停止：跑起来时按钮就地变「停止抓取」。
 * 停止不丢已抓的 —— 每件都是独立完整的，ensureDescription 抓到就写库了。
 */
const descJob = {
  running: false,
  stopRequested: false,
  total: 0,
  done: 0,
  got: 0,
  failed: 0,
  current: null,
  startedAt: 0,
  finishedAt: 0,
  // lastError 是「这一件失败」，整轮继续；error 是整轮中断（守卫 / 额度）
  lastError: '',
  error: '',
};

function descJobSnapshot() {
  return { ...descJob };
}

/** 当前筛选里还缺简介的作品。小说不算：它的简介随列表一起入库。 */
function descriptionTargets(params) {
  const out = [];
  for (const record of selectRecords(params).list) {
    if (record.type === 'novel') continue;
    if (record.status === 'unavailable') continue;
    if (record.removed === 'yes') continue;
    if (hasDescription(record.pid, record)) continue;
    out.push(String(record.pid));
  }
  return out;
}

async function runDescriptionJob(pids) {
  try {
    // 排队期间禁令可能已被改写，和别的抓取任务一样开跑前再看一眼
    await state.guard.assertAllowed();

    for (const pid of pids) {
      if (descJob.stopRequested) break;

      descJob.current = pid;
      try {
        // 批量补简介走普通车道，不跟用户正在看的作品抢快速车道
        const text = await ensureDescription(pid, { fast: false });
        if (text) descJob.got += 1;
      } catch (err) {
        // 守卫命中 / 每日额度是整轮结束，其他错误只算这一件失败
        if (err?.name === 'GuardTripped' || err?.name === 'DailyLimitReached') throw err;
        descJob.failed += 1;
        descJob.lastError = `${pid}：${err?.message ?? err}`;
      }

      descJob.done += 1;
      // 一件一次请求，按请求数记账（守卫按请求数巡检）
      await state.guard.bump({ requests: 1 });
    }
  } catch (err) {
    descJob.error = err?.message ?? String(err);
  } finally {
    descJob.running = false;
    descJob.current = null;
    descJob.finishedAt = Date.now();
  }
}

/**
 * 简介的「立刻给答案」版本，给打开作品时那个请求用。
 *
 * 没缓存时**不在请求里等 pixiv**。以前这里要等一整个来回（fast 车道也是串行的），
 * 连着点开几件没抓过简介的作品，浏览器同源 6 个连接就被占满，/api/records
 * 和缩略图只能排队 —— 表现就是「翻得越多越卡」。
 *
 * 现在立刻回 pending，后台去抓；前端过一秒再来问一次。抓到的那一秒里
 * 界面本来就是空的，等一个来回和等一秒，观感没差别，但连接不堵了。
 *
 * 返回的 `state` 才是界面该信的东西（2026-12-07 起）：
 *   · `have`    —— 有简介
 *   · `empty`   —— 确定没有（响应有效、两个字段都空；小说与失效作品也归这里）
 *   · `pending` —— 正在抓
 *   · `error`   —— 上次抓失败了，`message` 里带原因
 * `pending: true/false` 保留着，给还没跟着改的旧前端用。
 */
function descriptionNow(pid) {
  const key = String(pid);
  const record = state.byPid.get(key);
  if (!record) return { pid: key, state: 'error', description: '', pending: false, message: '没有这件作品' };

  if (record.description) {
    return { pid: key, state: 'have', description: record.description, pending: false };
  }
  if (descEmpty.has(key)) return { pid: key, state: 'empty', description: '', pending: false };
  if (record.type === 'novel' || record.status === 'unavailable') {
    return { pid: key, state: 'empty', description: '', pending: false };
  }

  // 刚失败过的：直接照实回报，别把刚到手的错误立刻又抹成 pending；
  // 过了 30 秒说明网络状况可能变了，允许再试一次。
  const failed = descFailed.get(key);
  if (failed && Date.now() - failed.at < DESC_RETRY_AFTER_MS) {
    return { pid: key, state: 'error', description: '', pending: false, message: failed.message };
  }

  // 已经在抓了就共用那一次请求：descJobs 里有就直接回 pending
  if (!descJobs.has(key)) {
    void ensureDescription(key).catch((err) => {
      console.warn(`[简介] ${key} 抓取失败：${err.message}`);
    });
  }
  return { pid: key, state: 'pending', description: '', pending: true };
}

/**
 * 强制重取一次简介（详情页那个刷新按钮）。
 *
 * 清掉「确定没有」和「上次失败」两个记忆，直接向 pixiv 要一次 —— 不走 descJobs，
 * 那个可能正是上一轮卡住的那次。
 *
 * 三条保证（用户明确要求的）：
 *   · 拿到**非空且有效**的简介 → 写库，回 have；
 *   · 站点上确实空了：本地有就**保留旧文本**（回 have 带一句 note），本地也没有才记 empty；
 *   · 报错 / 响应无效 → 回 error，**本地简介一个字都不动**。
 */
async function refreshDescription(pid) {
  const key = String(pid);
  const record = state.byPid.get(key);
  if (!record) return { state: 'error', description: '', message: '没有这件作品' };
  if (record.type === 'novel') {
    // 小说的简介随列表入库，这里没有可重取的东西
    return record.description
      ? { state: 'have', description: record.description }
      : { state: 'empty', description: '' };
  }

  descEmpty.delete(key);
  descFailed.delete(key);

  let body;
  try {
    body = await state.client.ajax(`/ajax/illust/${key}`, { lang: 'zh' }, { fast: true });
  } catch (err) {
    const message = err?.message ?? String(err);
    descFailed.set(key, { at: Date.now(), message });
    return { state: 'error', description: '', message };
  }

  if (!isDescriptionPayload(body)) {
    const message = '详情接口返回的数据不完整';
    descFailed.set(key, { at: Date.now(), message });
    return { state: 'error', description: '', message };
  }

  const text = descriptionTextOf(body);
  if (text) {
    record.description = text;
    saveArtworkFields(record);
    return { state: 'have', description: text };
  }

  if (record.description) {
    // 站点上把简介删了/换成占位符：本地这份留着，别拿空值盖掉
    return {
      state: 'have',
      description: record.description,
      note: '站点上已经看不到这段简介了，保留的是本地已有版本',
    };
  }

  descEmpty.add(key);
  return { state: 'empty', description: '' };
}

/* ── 作者头像：缓存、失败清单、批量补齐 ─────────────────────
 * 头像存 `.cache/thumbs/avatar-<uid>.jpg`，浏览时按需拉，永久复用。
 *
 * `artists.avatar` 这一列在库里一直是空的（关注接口没往下存地址），所以头像只能
 * 逐位问 `/ajax/user/{uid}` 拿 imageBig 再下那张小图 —— 批量补齐也走这条路。
 */

/* 注销 / 查无此人的作者永远拿不到头像，全库几千位里这类不少；不记的话每点一次
 * 「补齐作者头像」都要把它们重新问一遍。记的是 uid → { at, reason }；
 * 浏览时 ensureAvatar 也先看它，命中就只给占位。想重试就删掉 data/avatar-missing.json。 */
const AVATAR_MISSING_PATH = path.join(ROOT, 'data', 'avatar-missing.json');
const avatarMissing = new Map();
let avatarMissingWriteChain = Promise.resolve();

async function loadAvatarMissing() {
  try {
    const parsed = JSON.parse(await fsp.readFile(AVATAR_MISSING_PATH, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    for (const [uid, info] of Object.entries(parsed)) {
      if (!/^\d+$/.test(uid)) continue;
      avatarMissing.set(uid, { at: String(info?.at ?? ''), reason: String(info?.reason ?? '') });
    }
  } catch {
    /* 没有这份文件就是还没失败过 */
  }
}

/** 写清单：一条串行链，两次改动挨得再近也不会交叉写坏。 */
function saveAvatarMissing() {
  const payload = {};
  for (const [uid, info] of avatarMissing) payload[uid] = info;
  const run = avatarMissingWriteChain.then(async () => {
    await fsp.mkdir(path.dirname(AVATAR_MISSING_PATH), { recursive: true });
    const tmp = `${AVATAR_MISSING_PATH}.tmp`;
    await fsp.writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    await fsp.rename(tmp, AVATAR_MISSING_PATH);
  });
  avatarMissingWriteChain = run.catch(() => {});
  return run;
}

function markAvatarMissing(uid, reason) {
  const key = String(uid);
  if (avatarMissing.has(key)) return;
  avatarMissing.set(key, { at: new Date().toISOString(), reason: String(reason ?? '') });
  void saveAvatarMissing().catch(() => {});
}

function clearAvatarMissing(uid) {
  if (!avatarMissing.delete(String(uid))) return;
  void saveAvatarMissing().catch(() => {});
}

/** 「这位作者没了」：注销 / 查无此人。私密、限速、网络错误都不算 —— 那种下次还要试。 */
function isGoneUser(err) {
  if (!err) return false;
  if (Number(err.status) === 404) return true;
  return /not found|不存在|見つかりません|削除され/i.test(String(err.message ?? ''));
}

/** 「全部作者」：作者索引 ∪ 库里有作品的作者（索引偶尔漏一两位，两边合起来才不漏）。 */
function allArtistIds() {
  const ids = new Set();
  for (const id of state.artists.keys()) {
    if (id !== '0') ids.add(String(id));
  }
  for (const record of state.byPid.values()) {
    const id = String(record.author_id ?? '').trim();
    if (id && id !== '0') ids.add(id);
  }
  return [...ids];
}

/** 补齐作者头像的目标：还没缓存、也没被记进失败清单的作者。 */
function avatarTargets() {
  return allArtistIds().filter((id) => !avatarPathOf(id) && !avatarMissing.has(id));
}

/** 头像缺口：作者总数 − 已有 − 已记失败，和「补齐作者头像」的目标同一口径。 */
async function avatarStatus() {
  const cachedSet = new Set();
  try {
    for (const name of await fsp.readdir(THUMB_DIR)) {
      const match = name.match(/^avatar-(\d+)\.jpg$/);
      if (match) cachedSet.add(match[1]);
    }
  } catch {
    /* 目录还没建 */
  }
  const ids = allArtistIds();
  let cached = 0;
  let failed = 0;
  for (const id of ids) {
    if (cachedSet.has(id)) cached += 1;
    else if (avatarMissing.has(id)) failed += 1;
  }
  return {
    authors: ids.length,
    cached,
    failed,
    missing: Math.max(0, ids.length - cached - failed),
  };
}

/**
 * 只取头像：写 `.thumbs/avatar-{uid}.jpg`，不碰作者资料（批量补齐用）。
 *
 * 和 ensureAvatar 只差一条：**不带 full=1**。用户定的口径是「补齐头像 = 只补头像」，
 * 简介和联系方式归「抓取作者信息」那颗按钮，别在这里顺手改库。
 * 返回落盘路径；这个作者压根没有头像（地址为空）时返回 null。
 */
async function fetchAvatarFile(uid, { fast = false } = {}) {
  const key = String(uid);
  if (!/^\d+$/.test(key)) return null;

  const body = await state.client.ajax(`/ajax/user/${key}`, { lang: 'zh' }, { fast });
  const url = body?.imageBig ?? body?.image;
  if (!url) return null;

  const res = await state.imageLimiter.run(
    () =>
      httpsGetWithRetry(url, {
        proxy: state.config?.proxy,
        binary: true,
        timeoutMs: 30000,
        headers: { Referer: 'https://www.pixiv.net/', 'User-Agent': 'Mozilla/5.0' },
      }),
    { fast },
  );
  if (res.status !== 200) return null;

  await fsp.mkdir(THUMB_DIR, { recursive: true });
  const target = path.join(THUMB_DIR, `avatar-${key}.jpg`);
  await fsp.writeFile(target, res.buffer);
  clearAvatarMissing(key);
  return target;
}

/**
 * 抓作者作品时顺带刷新资料与头像（2026-12-09 用户定）。
 *
 * 一位作者只问一次 `/ajax/user/{uid}?full=1`：简介、网页、社交链接和名字
 * 走 saveArtistProfile() 那套落库；头像从同一份响应里取地址，**每次都重新
 * 下载覆盖**缓存（作者换头像也能跟上）。
 *
 * 这是附加信息，不是作品抓取的一部分：失败只记日志，作品的原子写入照常。
 * 接口请求由调用方 bumpQuota({ requests: 1 }) 记账；图片下载按既有口径不计。
 */
async function refreshArtistProfileAndAvatar(uid) {
  const key = String(uid);
  if (!/^\d+$/.test(key)) return;

  const body = await state.client.ajax(
    `/ajax/user/${key}`,
    { full: 1, lang: 'zh' },
    { fast: false },
  );
  // saveArtistProfile 只 UPDATE 已有行；索引里还没有这位作者时先补一行。
  ensureArtist(state.db, key, String(body?.name ?? '').trim() || null);
  saveArtistProfile(key, body);

  const url = body?.imageBig ?? body?.image;
  if (!url) {
    markAvatarMissing(key, '没有头像地址');
    return;
  }
  const res = await state.imageLimiter.run(
    () =>
      httpsGetWithRetry(url, {
        proxy: state.config?.proxy,
        binary: true,
        timeoutMs: 30000,
        headers: { Referer: 'https://www.pixiv.net/', 'User-Agent': 'Mozilla/5.0' },
      }),
    { fast: false },
  );
  if (res.status !== 200) return;
  await fsp.mkdir(THUMB_DIR, { recursive: true });
  await fsp.writeFile(path.join(THUMB_DIR, `avatar-${key}.jpg`), res.buffer);
  // 抓到了就说明之前记的「没头像」不作数了
  clearAvatarMissing(key);
}

/** 作者头像：按需拉一次，存到 .thumbs/avatar-{uid}.jpg 永久复用。 */
/** 已落盘的头像路径；没有就返回 null（用户 id 不合法也返回 null）。 */
function avatarPathOf(uid) {
  const key = String(uid);
  if (!/^\d+$/.test(key)) return null;
  const target = path.join(THUMB_DIR, `avatar-${key}.jpg`);
  return fs.existsSync(target) ? target : null;
}

/**
 * 作者资料字段。full=1 才有简介和联系方式；关注列表只给 userComment（简介）。
 *
 * social 是个对象：`{ twitter: { url }, pawoo: { url } }`，缺的键整个不出现。
 */
function artistProfileFields(body) {
  const social = body?.social ?? {};
  const link = (key) => String(social?.[key]?.url ?? '');
  return {
    bio: String(body?.comment ?? ''),
    webpage: String(body?.webpage ?? '').trim(),
    twitter: link('twitter'),
    instagram: link('instagram'),
    pawoo: link('pawoo'),
  };
}

/** 把一份 /ajax/user?full=1 的响应落库，并同步内存里的作者索引。 */
function saveArtistProfile(uid, body) {
  const key = String(uid);
  const fields = artistProfileFields(body);
  const name = String(body?.name ?? '').trim();
  const at = new Date().toISOString();
  updateArtist(state.db, key, { ...fields, ...(name ? { name } : {}), profile_at: at });

  const row = state.artists.get(key);
  if (row) Object.assign(row, fields, name ? { name } : {}, { profile_at: at });
}

async function ensureAvatar(uid) {
  const key = String(uid);
  if (!/^\d+$/.test(key)) return null;

  const cached = avatarPathOf(key);
  const known = state.artists.get(key);
  // 头像有、资料也抓过：直接给。头像有但资料空着时仍要问一次接口 —— 只补资料，不重下图。
  if (cached && (!known || known.profile_at)) return cached;
  // 上次已经确认这人没有头像（注销 / 查无此人）：只给占位，别再一遍遍问。
  // 想重试就删掉 data/avatar-missing.json。
  if (!cached && avatarMissing.has(key)) return null;

  const target = path.join(THUMB_DIR, `avatar-${key}.jpg`);

  const jobKey = `avatar:${key}`;
  if (state.thumbJobs.has(jobKey)) return state.thumbJobs.get(jobKey);

  const job = withThumbSlot(async () => {
    // 头像只有用户把卡片滚到眼前时才取，属于用户动作，走快速车道。
    // full=1 才带简介与联系方式，顺手把作者资料补齐（只对索引里的作者，账号自己的头像不需要）。
    const body = await state.client.ajax(
      `/ajax/user/${key}`,
      known ? { full: 1, lang: 'zh' } : { lang: 'zh' },
      { fast: true },
    );
    if (known) saveArtistProfile(key, body);
    if (cached) return cached;

    const url = body.imageBig ?? body.image;
    if (!url) return null;

    // 头像只是装饰：走快速车道，别让一张可选的小图占着浏览器连接等长休息
    const res = await state.imageLimiter.run(
      () =>
        httpsGetWithRetry(url, {
          proxy: state.config?.proxy,
          binary: true,
          timeoutMs: 30000,
          headers: { Referer: 'https://www.pixiv.net/', 'User-Agent': 'Mozilla/5.0' },
        }),
      { fast: true },
    );
    if (res.status !== 200) return null;

    await fsp.mkdir(THUMB_DIR, { recursive: true });
    await fsp.writeFile(target, res.buffer);
    // 浏览时抓到了，说明之前记的「没头像」不作数了
    clearAvatarMissing(key);
    return target;
  }).finally(() => state.thumbJobs.delete(jobKey));

  state.thumbJobs.set(jobKey, job);
  return job;
}

/** 拿不到头像时给个灰色人形占位，避免列表里出现破图。 */
function serveFallbackAvatar(res, { noStore = false, headers = null } = {}) {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
    '<rect width="64" height="64" fill="#2b3038"/>' +
    '<circle cx="32" cy="25" r="11" fill="#4a5160"/>' +
    '<ellipse cx="32" cy="58" rx="19" ry="14" fill="#4a5160"/></svg>';
  // 头像还没抓到时用 no-store：否则浏览器会把占位图缓存一小时，
  // 之后即使真头像已经落盘，界面上还是那个灰人。
  res.writeHead(200, {
    'Content-Type': 'image/svg+xml',
    'Cache-Control': noStore ? 'no-store' : 'public, max-age=3600',
    ...headers,
  });
  res.end(svg);
}

/**
 * 一个作品的页数账本。
 *
 * 判断「下没下完」必须按页算而不是按作品算：多页作品只下了首张时，
 * 按作品算会说它已完成，实际上大图翻到第二页还是要现取。
 * 小说和动图各自只有一份产物，按 1 页记。
 */
function pageStats(record) {
  const pid = String(record.pid);
  const entry = state.imageIndex.get(pid);

  if (record.type === 'novel') {
    return { total: 1, have: entry?.novel ? 1 : 0 };
  }
  if (record.type === 'ugoira' || entry?.ugoira) {
    return { total: 1, have: entry?.ugoira ? 1 : 0 };
  }

  const total = Math.max(1, Number(record.pages) || 1);
  const have = entry ? Math.min(entry.pages.size, total) : 0;
  return { total, have };
}

/** 本地有没有可看的东西（任一页 / 正文 / 动图 zip）。查询里的 is:dead-* 用它分档。 */
function hasMedia(record) {
  return pageStats(record).have > 0;
}

function isComplete(record) {
  const stats = pageStats(record);
  return stats.have >= stats.total;
}

/**
 * 按查询参数筛出一批记录。
 *
 * /api/records（网格）与 /api/pagescope（右栏那 4 个数字的口径）共用这一份 ——
 * 各写一遍迟早会出现「网格里 120 个作品，右栏却说 118」这种对不上的情况。
 * 排序不在这里做：统计用不上排序，别为它白排一万多条。
 */
/**
 * 逗号分隔的参数拆成数组，去空去重。
 *
 * 前端的「来源」用的是 `public` / `private` 这种**组名**，服务端只认四个具体来源键，
 * 所以要在这里展开成 ['illustPublic','novelPublic'] 这种。不展开的话
 * `sources=public` 谁都匹配不上，界面上就是「选了一个来源 → 0 条」。
 */
const SOURCE_GROUPS = {
  public: ['illustPublic', 'novelPublic'],
  private: ['illustPrivate', 'novelPrivate'],
};

function parseList(value) {
  if (!value) return [];
  const out = [];
  for (const raw of String(value).split(',')) {
    const item = raw.trim();
    if (!item) continue;
    if (SOURCE_GROUPS[item]) out.push(...SOURCE_GROUPS[item]);
    else out.push(item);
  }
  return [...new Set(out)];
}

/**
 * 筛选范围：来源 × 类型。
 *
 *   sources  具体的四个来源键（illustPublic / illustPrivate / novelPublic / novelPrivate）
 *   types    原始的 type 值（illust / manga / novel / ugoira）
 *
 * 两个维度都要：光看来源分不出「动图」，它和插画在同一个来源里；
 * 光看类型分不出公开私密。空数组表示这一维不限。
 *
 * `source`（单数）是 2026-12-01 之前的老参数，前端已经不用了，留着给旧书签兜底。
 */
/**
 * 标签归一化的记忆表。
 *
 * `String(tag).trim().toLowerCase()` 是**纯函数**：同一个原串永远得到同一个结果。
 * 这是少数可以放心长期缓存的场合 —— 不存在失效问题，记录删了、标签改了都不影响
 * 已经算过的映射，最多多占一点内存。所以它不需要 invalidate，也不需要 TTL。
 *
 * 为什么值得：/api/tags 要遍历整个池子，35 万作品 × 平均 7 个标签 = 250 万次调用，
 * 而唯一标签只有 12 万个左右 —— 99% 都是在重复算同一个字符串。
 * 实测统计阶段 1.7 秒 → 0.7 秒。
 *
 * 上限纯粹是防极端情况：超过就整表丢掉重来，下一次统计会慢一点，结果不受影响。
 */
const TAG_NORM_CACHE_LIMIT = 400000;
const tagNormCache = new Map();

function normTag(tag) {
  const raw = String(tag ?? '');
  let value = tagNormCache.get(raw);
  if (value === undefined) {
    if (tagNormCache.size >= TAG_NORM_CACHE_LIMIT) tagNormCache.clear();
    value = raw.trim().toLowerCase();
    tagNormCache.set(raw, value);
  }
  return value;
}

function scopeOf(params) {
  const sources = parseList(params.get('sources'));
  const legacy = String(params.get('source') ?? '').trim();
  if (sources.length === 0 && legacy) sources.push(legacy);
  return { sources, types: parseList(params.get('types')) };
}

/** 一条记录是否落在筛选范围里。维度内是 OR（列表包含即命中），维度间是 AND。 */
function inScope(record, scope) {
  if (scope.sources.length > 0 && !scope.sources.includes(record.source)) return false;
  if (scope.types.length > 0 && !scope.types.includes(record.type)) return false;
  return true;
}

/**
 * 上一次的筛选结果。
 *
 * 前端每次搜索会同时发 /api/records 和 /api/pagescope，两者筛选参数完全一样；
 * 连续翻页也是同一套参数。只留上一次结果就够挡住这些重复计算 ——
 * 不设 TTL：过期时间会让「刚好翻页时重算」变成随机行为，不如只在
 * 记录 / 标签组真的变了时显式清掉（见 invalidateSelectCache 的调用点）。
 *
 * 含 is:dead-* / is:lost / missing 的查询不进缓存：它们依赖磁盘上的 imageIndex，
 * 变化比记录本身频繁，缓存住容易显示旧数字。
 */
const selectCache = { key: '', list: null };

/**
 * 让筛选缓存立刻失效。
 *
 * 记录增删、改标签、标签组编辑、同步、切账号之后都要调 ——
 * 缓存不再自动过期，漏掉一处就会一直返回旧结果。
 */
function invalidateSelectCache() {
  selectCache.key = '';
  selectCache.list = null;
}

function selectParamsKey(params) {
  // uid 必须算进 key：切账号后参数可能完全一样，不带上就会把上一个账号的
  // 筛选结果直接端给新账号（2 秒窗口内）。
  // sort 也要算：recent 档会剔除没看过的作品，和别的档位不是同一份列表。
  const parts = [state.uid];
  for (const key of ['sources', 'types', 'q', 'f', 'follow', 'r', 'special', 'tag', 'author_id', 'removed', 'missing', 'sort']) {
    parts.push(params.get(key) ?? '');
  }
  return parts.join('\u0000');
}

function selectRecords(params, timing = null) {
  const scope = scopeOf(params);
  const queryText = (params.get('q') ?? '').trim();
  // 默认过滤器（f）：与 q 各自编译后 AND，避免 `a OR b` 被外层 AND 改掉优先级
  const filterText = (params.get('f') ?? '').trim();
  // 「只看关注」（顶栏那颗开关）：同样单独编译再 AND，不拼进 f ——
  // f 里可能写着 `a OR b`，拼字符串会把优先级改掉。
  const followText = params.get('follow') === 'yes' ? 'follow:yes' : '';
  // 评分筛选（r）：前端数字按钮拼出来的 `7/10` 或 `(7/10 OR 9/10)`
  const ratingText = (params.get('r') ?? '').trim();
  // 特殊筛选（special）：左栏那两个开关拼出来的 `is:unrated` / `(is:unrated AND is:untagged)`
  const specialText = (params.get('special') ?? '').trim();
  const tag = (params.get('tag') ?? '').trim();
  const authorId = (params.get('author_id') ?? '').trim();
  const missingOnly = params.get('missing') === '1';
  const showRemoved = params.get('removed') === '1';

  // 同参数的 records / pagescope 共用一次筛选结果（不设 TTL，只留上一次）
  const cacheKey = selectParamsKey(params);
  const cacheable = !missingOnly && !/\bis:(dead|lost|unavailable)\b/i.test(`${queryText} ${filterText}`);
  if (cacheable && selectCache.list && selectCache.key === cacheKey) {
    timing?.mark('cache', 'hit');
    return { list: selectCache.list, scope };
  }

  // 池子只取一次：后面还要用同一个长度做计时对照
  const pool = poolFor(scope);
  timing?.mark('pool', `${pool.length}`);
  let list = pool.filter((r) => inScope(r, scope));
  timing?.mark('scope', `${pool.length}->${list.length}`);
  if (!showRemoved) list = list.filter((r) => r.removed !== 'yes');
  timing?.mark('removed', `${list.length}`);

  // 标签组：搜索词命中组员时展开成同义词的 OR
  const groups = state.tagGroups ? state.tagGroups.list() : [];
  // 倒排召回结果按「标签词」缓存：`tag:a AND tag:b` 里每个词只搜一次，
  // 之后每条记录只是 Set.has。一次请求里同一个词被多个条件用到也不会重复扫。
  const tagSets = new Map();
  // 召回本身（扫标签字典）的累计耗时。标签组展开后会有十几个词，
  // 分开计才知道 query 段里有多少是召回、多少是逐条过滤。
  let recallMs = 0;
  let recallCount = 0;
  const recall = (task) => {
    const started = performance.now();
    const set = task();
    recallMs += performance.now() - started;
    recallCount += 1;
    return set;
  };
  // is:dead-* 需要知道「本地有没有可看的文件」「还有没有真的元数据」，查询层不猜，由这里给
  const matchCtx = {
    hasMedia,
    hasMeta: hasUsableMeta,
    tagSet: (text) => {
      let set = tagSets.get(text);
      if (set === undefined) {
        set = recall(() => state.tagIndex.search(text));
        tagSets.set(text, set);
      }
      return set;
    },
    tagGroup: (id, members) => recall(() => state.tagIndex.groupSet(id, members)),
    // follow: 搜索条件只看作者和当前账号的关注关系，同样由这里给（查询层不碰 state）
    isFollowed: (record) => state.follows.has(String(record.author_id ?? '')),
    isPrivateFollow: (record) => state.privateFollows.has(String(record.author_id ?? '')),
  };

  // 几条条件各自编译后 AND。分开打点：搜索慢的时候要能看出是哪个词扫得久，
  // 以及每个词过滤之后还剩多少（命中率低 = 后面的词还要扫满整个池子）。
  for (const [label, text] of [['query', queryText], ['filter', filterText], ['follow', followText], ['rating', ratingText], ['special', specialText]]) {
    if (!text) continue;
    const ast = compileQuery(text, { groups });
    if (!ast) continue;
    const before = list.length;
    list = list.filter((r) => matchQuery(ast, r, matchCtx));
    timing?.mark(label, `${before}->${list.length}${recallCount ? ` recall=${recallMs.toFixed(0)}ms×${recallCount}` : ''}`);
  }

  if (tag) {
    const before = list.length;
    list = list.filter((r) => (r.bookmark_tags ?? []).includes(tag));
    timing?.mark('tag', `${before}->${list.length}`);
  }
  if (authorId) {
    const before = list.length;
    list = list.filter((r) => String(r.author_id ?? '') === authorId);
    timing?.mark('author', `${before}->${list.length}`);
  }

  // 按页判断：多页作品只下了首张也算「未下载完」
  if (missingOnly) {
    const before = list.length;
    list = list.filter((r) => !isComplete(r));
    timing?.mark('missing', `${before}->${list.length}`);
  }

  // 最近浏览：没点开过的作品不属于这一档，直接剔除。右栏 / 批量下载用的也是
  // 同一份 selectRecords，所以「网格里看到多少」和「统计多少」照样对得上。
  if (params.get('sort') === 'recent') {
    const before = list.length;
    list = list.filter((r) => Number(r.last_viewed) > 0);
    timing?.mark('viewed', `${before}->${list.length}`);
  }

  if (cacheable) {
    selectCache.key = cacheKey;
    selectCache.list = list;
  }

  return { list, scope };
}

function decorate(record) {
  const entry = state.imageIndex.get(String(record.pid));
  const pages = entry ? [...entry.pages].sort((a, b) => a - b) : [];
  const stats = pageStats(record);
  // 载入时已经洗过了，这里再兜一层：运行期被改写的简介（编辑接口等）同样不能漏
  const description = cleanDescription(record.description);
  return {
    id: record.id,
    pid: record.pid,
    type: record.type,
    title: record.title ?? '',
    description: description === '-----' ? '' : description,
    author: record.author ?? '',
    author_id: record.author_id ?? '',
    // 内存里是 UTC 毫秒；对外仍下发 pixiv 口径的 +09:00 字符串，前端零改动
    published: publishedIsoOf(record.published),
    pages: record.pages ?? '',
    width: record.width ?? '',
    height: record.height ?? '',
    x_restrict: record.x_restrict ?? 0,
    ai_type: record.ai_type ?? 0,
    text_length: record.text_length ?? '',
    tags: record.tags ?? [],
    bookmark_tags: record.bookmark_tags ?? [],
    status: record.status ?? '',
    removed: record.removed ?? '',
    // 读库时不再取这一列（见 db.mjs 的 workUrlOf）；同步进来的记录自带 url，优先用它
    url: record.url ?? workUrlOf(record.type, record.pid),
    source: record.source,
    // 有没有收藏：来源筛选一个都不选时网格里会混进作品层里那些还没收藏的，
    // 界面据此画空心红心、并把这些卡片的评分按钮藏起来
    bookmarked: Boolean(record.source),
    totalPages: stats.total,
    havePages: stats.have,
    complete: stats.have >= stats.total,
    hasImage: pages.length > 0 || Boolean(entry?.ugoira),
    hasCover: record.type === 'novel' ? hasLocalCover(record.pid) : false,
    localPages: pages,
    localNovel: Boolean(entry?.novel),
    localUgoira: Boolean(entry?.ugoira),
    localUgoiraVideo: Boolean(entry?.video),
    // 译文：原文变了（hash 不一致）时前端可以提示「建议重翻」，不自动覆盖
    title_trans: record.title_trans ?? '',
    desc_trans: record.desc_trans ?? '',
    trans_hash: record.trans_hash ?? '',
    trans_at: record.trans_at ?? 0,
    // 原文在翻译之后改过没有：界面据此提示「原文已变」，不擅自丢掉旧译文
    trans_fresh: record.trans_hash
      ? record.trans_hash === translationHash(String(record.title ?? ''), description === '-----' ? '' : description)
      : false,
    downloading: queue.queued.has(String(record.pid)),
  };
}

async function handleApi(req, res, url) {
  const params = searchParams(url);
  // 列表类接口挂一个计时器；其他接口返回 null，后续调用点全部走 `timing?.`
  const timing = beginTiming(url, params);
  if (timing) res._timing = timing;

  // 作者头像
  if (url.startsWith('/api/avatar/')) {
    const uid = url.replace(/^\/api\/avatar\//, '').split('?')[0];

    // 命中缓存就立刻给。侧栏一屏可能有二十个作者，每个都同步等 pixiv 的话，
    // 浏览器的 6 个连接会被这串慢请求占满，连本地已缓存的图都挤不进来。
    const cached = avatarPathOf(uid);
    if (cached) return sendFile(res, cached, 'image/jpeg', 'public, max-age=86400', { 'X-Avatar': 'ready' });

    // 没缓存：短暂等一会儿（≤2.5 秒），抓到了就直接发真图，省得前端先画个灰人再自己重试。
    // 上限必须短 —— 浏览器同源连接只有 6 条，一屏二十个未缓存作者都占着等，
    // 会把本地已缓存的图一起挤住（这正是当初改成「先占位、后台慢慢抓」的原因）。
    // 并发请求共用 ensureAvatar 的 avatar:<uid> job，不会重复抓。
    const ready = await Promise.race([
      ensureAvatar(uid).catch(() => null),
      sleep(AVATAR_WAIT_MS).then(() => null),
    ]);
    if (ready) return sendFile(res, ready, 'image/jpeg', 'public, max-age=86400', { 'X-Avatar': 'ready' });

    // 超时：抓取还在后台跑。占位响应带 X-Avatar: pending，前端据此退避重试。
    return serveFallbackAvatar(res, { noStore: true, headers: { 'X-Avatar': 'pending' } });
  }

  // 简介：按需从详情接口补一条
  if (url.startsWith('/api/description/')) {
    const rest = url.replace(/^\/api\/description\//, '').split('?')[0];

    // 刷新（POST）：清掉「确定没有 / 上次失败」，强制向 pixiv 重取一次。
    // 必须排在下面的普通分支前面 —— 它也 startsWith 同一个前缀。
    if (rest.endsWith('/refresh')) {
      const pid = rest.slice(0, -'/refresh'.length);
      if (!/^\d+$/.test(pid)) return sendJson(res, 400, { error: 'pid 不合法' });
      if (req.method !== 'POST') return sendJson(res, 405, { error: '刷新简介只接受 POST' });
      const result = await refreshDescription(pid);
      if (result.state === 'error') {
        const message = result.message ?? '刷新失败';
        return sendJson(res, 502, { pid, error: message, message, ...result });
      }
      return sendJson(res, 200, { pid, ...result });
    }

    const pid = rest;
    if (!/^\d+$/.test(pid)) return sendJson(res, 400, { error: 'pid 不合法' });
    // 不等网络：命中就给，没命中就回 pending 然后后台抓
    return sendJson(res, 200, descriptionNow(pid));
  }

  // 打开作品：记「最后查看时间」（账号 × 作品）。排序里「最近浏览」档靠它，
  // 没看过的作品在这一档会被剔除。
  if (url.startsWith('/api/view/') && req.method === 'POST') {
    const pid = url.replace(/^\/api\/view\//, '').split('?')[0];
    if (!/^\d+$/.test(pid)) return sendJson(res, 400, { error: 'pid 不合法' });
    const record = state.byPid.get(pid);
    if (!record) return sendJson(res, 404, { error: '没有这件作品' });
    if (!state.uid || !state.db) return sendJson(res, 409, { error: '账号未就绪' });
    const at = Date.now();
    recordView(state.db, state.uid, pid, at);
    record.last_viewed = at;
    invalidateSelectCache();
    return sendJson(res, 200, { ok: true, last_viewed: at });
  }

  // 简介批量抓取：先问数量，再开始 / 停止。
  // 这三个都带查询串（当前筛选参数），必须 startsWith —— 用 url === 会落进 unknown api。
  if (url.startsWith('/api/descriptions/preview')) {
    return sendJson(res, 200, { total: descriptionTargets(params).length });
  }

  if (url.startsWith('/api/descriptions/start') && req.method === 'POST') {
    if (descJob.running) return sendJson(res, 409, { error: '简介正在抓取' });
    const pids = descriptionTargets(params);
    if (pids.length === 0) return sendJson(res, 200, { total: 0, started: false });

    Object.assign(descJob, {
      running: true,
      stopRequested: false,
      total: pids.length,
      done: 0,
      got: 0,
      failed: 0,
      current: null,
      startedAt: Date.now(),
      finishedAt: 0,
      lastError: '',
      error: '',
    });
    void runDescriptionJob(pids);
    return sendJson(res, 200, { total: pids.length, started: true });
  }

  if (url.startsWith('/api/descriptions/stop') && req.method === 'POST') {
    if (descJob.running) descJob.stopRequested = true;
    return sendJson(res, 200, { ok: true });
  }

  // 批量抓作者资料：预览 / 开始 / 停止。同样带当前筛选参数，必须 startsWith 匹配。
  if (url.startsWith('/api/artist-profiles/preview')) {
    return sendJson(res, 200, { total: profileTargets(params).length });
  }

  if (url.startsWith('/api/artist-profiles/start') && req.method === 'POST') {
    if (profileJob.running) return sendJson(res, 409, { error: '作者资料正在抓取' });
    if (syncJob.running || artistJob.running || followsJob.running) {
      return sendJson(res, 409, { error: '有别的抓取任务在跑，等它结束再补作者信息' });
    }
    const ids = profileTargets(params);
    if (ids.length === 0) return sendJson(res, 200, { total: 0, started: false });

    Object.assign(profileJob, {
      running: true,
      stopRequested: false,
      total: ids.length,
      done: 0,
      got: 0,
      failed: 0,
      current: null,
      startedAt: Date.now(),
      finishedAt: 0,
      lastError: '',
      error: '',
    });
    void runProfileJob(ids);
    return sendJson(res, 200, { total: ids.length, started: true });
  }

  if (url.startsWith('/api/artist-profiles/stop') && req.method === 'POST') {
    if (profileJob.running) profileJob.stopRequested = true;
    return sendJson(res, 200, { ok: true });
  }

  // 小说正文（缺就现抓，含封面）
  if (url.startsWith('/api/novel/')) {
    const pid = url.replace(/^\/api\/novel\//, '').split('?')[0];
    if (!/^\d+$/.test(pid)) return sendJson(res, 400, { error: 'pid 不合法' });
    try {
      const { txtPath, cover } = await ensureNovel(pid);
      const raw = await fsp.readFile(txtPath, 'utf8');
      // 去掉开头那几行 # 抬头，正文单独返回
      const content = raw.replace(/^#[^\n]*\n/gm, '').trim();
      return sendJson(res, 200, { pid, content, cover });
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }
  }

  // 封面：小说一律先给 512 缩略图，短边不足或没生成时自动回退本地封面；
  // 插画退回首图缩略图。旧的 ?w= 参数继续接受但忽略。
  if (url.startsWith('/api/cover/')) {
    const pid = url.replace(/^\/api\/cover\//, '').split('?')[0];
    if (!/^\d+$/.test(pid)) return sendJson(res, 400, { error: 'pid 不合法' });

    if (hasLocalCover(pid)) {
      try {
        const picked = await pickCover(pid);
        if (picked) return sendFile(res, picked.filePath, picked.contentType, 'public, max-age=86400');
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
      return sendJson(res, 404, { error: '没有封面' });
    }

    const picked = await pickThumb(pid, 0);
    if (picked) return sendFile(res, picked.filePath, picked.contentType, 'public, max-age=86400');
    return sendJson(res, 404, { error: '没有封面' });
  }

  // 列表：支持按来源、布尔查询、标签、作者、缺图筛选，以及三种排序
  if (url.startsWith('/api/records')) {
    const { list } = selectRecords(params, timing);
    const sort = params.get('sort') ?? 'asc';
    const seed = Number(params.get('seed') ?? 1) || 1;
    const offset = Number(params.get('offset') ?? 0);
    const limit = Math.min(Number(params.get('limit') ?? 120), 500);

    const ordered = orderRecords(list, sort, seed);
    timing?.mark('sort', sort);
    const total = ordered.length;
    const page = ordered.slice(offset, offset + limit).map(decorate);
    timing?.mark('page', `${page.length}/${total} offset=${offset}`);
    // 池子还在后台灌的时候，这里的 total 只是「已载入的那部分」。
    // 前端必须知道自己看到的不是全集，否则会以为作品丢了。
    return sendJson(res, 200, {
      total,
      offset,
      limit,
      items: page,
      poolLoading: state.poolLoad.loading,
      poolLoaded: state.poolLoad.loaded,
      poolTotal: state.poolLoad.total,
    });
  }

  /* 右栏那 4 张卡片的账：**当前筛选下**的所有作品页。
   *
   * 网格是分页取的，前端手里只有看过的那一部分，算不出全集；这个数只能服务端来。
   * 参数和 /api/records 完全一样（同一份 selectRecords），所以「网格里看到多少」
   * 和「右栏统计多少」永远对得上。整条收藏就是不带筛选的同一件事。
   */
  if (url.startsWith('/api/pagescope')) {
    const { list, scope } = selectRecords(params, timing);

    let works = 0;
    let total = 0;
    let done = 0;
    let dead = 0;
    // 首张缺口：「只下首页」能不能点，按当前筛选这一批算，不按整个收藏算
    let firstMissing = 0;

    for (const record of list) {
      works += 1;
      // 失效 / 取消按作品记：那种没有页可算
      if (record.removed === 'yes' || record.status === 'unavailable') {
        dead += 1;
        continue;
      }
      const stats = pageStats(record);
      total += stats.total;
      done += stats.have;
      // 小说没有图片，和 /api/enqueue-all?mode=first 的口径保持一致
      if (record.type !== 'novel' && stats.have === 0) firstMissing += 1;
    }

    timing?.mark('stats', `${list.length} 条`);
    return sendJson(res, 200, {
      sources: scope.sources,
      types: scope.types,
      works,
      dead,
      firstMissing,
      pages: { total, done, missing: total - done },
    });
  }

  // 作者聚合：默认按收藏作品数降序
  if (url.startsWith('/api/authors')) {
    const scope = scopeOf(params);
    timing?.mark('start');
    const queryText = (params.get('q') ?? '').trim();
    const ast = queryText ? compileQuery(queryText) : null;
    // 作者面板的搜索同样支持 follow: —— 口径与作品列表一致
    const followCtx = {
      isFollowed: (record) => state.follows.has(String(record.author_id ?? '')),
      isPrivateFollow: (record) => state.privateFollows.has(String(record.author_id ?? '')),
    };
    const followedOnly = params.get('followed') === '1';

    const map = new Map();

    for (const record of poolFor(scope)) {
      if (!inScope(record, scope)) continue;
      if (record.removed === 'yes') continue;
      if (ast && !matchQuery(ast, record, followCtx)) continue;
      if (record.status === 'unavailable') continue;
      if (followedOnly && !state.follows.has(String(record.author_id ?? ''))) continue;

      const key = String(record.author_id || record.author || '未知');
      let entry = map.get(key);
      if (!entry) {
        entry = { author_id: key, name: record.author || '未知', count: 0, done: 0, sources: new Set() };
        map.set(key, entry);
      }
      entry.count += 1;
      entry.sources.add(record.source);
      if (state.imageIndex.has(String(record.pid))) entry.done += 1;
    }

    // 来源 / 类型都不限时，索引里有、库里还没有作品的作者也列出来（0 件 + 红点）。
    // 不列的话这些纯关注作者在左栏不出现，就没法逐个点进去抓 —— 也就永远没作品。
    // 带了搜索词（q）就不加：没有作品就无从匹配。
    const unfilteredScope = scopeIsOpen(scope);
    if (unfilteredScope && !ast) {
      for (const [artistId, artist] of state.artists) {
        if (artistId === '0' || map.has(artistId)) continue;
        if (followedOnly && !state.follows.has(artistId)) continue;
        map.set(artistId, {
          author_id: artistId,
          name: artist.name || `#${artistId}`,
          count: 0,
          done: 0,
          sources: new Set(),
        });
      }
    }

    // 只看关注时，把「关注了但一件都没收藏」的作者也补进来。
    // 不补的话这些人在左栏根本没有一行，也就没法点进去抓作品 ——
    // 而他们恰恰是最该抓的那批（一件收藏都没有，库里什么都没有）。
    if (followedOnly) {
      for (const artistId of state.follows.keys()) {
        if (map.has(artistId)) continue;
        map.set(artistId, {
          author_id: artistId,
          name: state.artists.get(artistId)?.name || `#${artistId}`,
          count: 0,
          done: 0,
          sources: new Set(),
        });
      }
    }

    // 作者评分（按账号）与「库里有几件作品」（跨账号）都挂到行上：
    // 评分用于左栏那排星星，works 用于作者页标题和「收藏了一部分」的对比
    const scores = loadRatings(state.db, state.uid);

    const authors = [...map.values()]
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .map((item) => ({
        ...item,
        sources: [...item.sources],
        works: state.artistWorks.get(item.author_id) ?? item.count,
        score: scores.get(item.author_id)?.score ?? 0,
        // 最后抓取时间：为空 = 从没完整抓过（界面显示红点，抓取时按全量）
        last_sync: state.artists.get(item.author_id)?.last_sync ?? '',
        // 下次计划：按作品更新节奏（低分再叠加惩罚）算出来的调度时间，悬停提示里要看
        next_check_at: state.artists.get(item.author_id)?.next_check_at ?? '',
        followed: state.follows.has(item.author_id),
        // 悄悄关注：只对当前账号成立，不写进作者索引
        followPrivate: state.privateFollows.has(item.author_id),
      }));

    timing?.mark('authors', `${authors.length} 位`);
    return sendJson(res, 200, { total: authors.length, authors });
  }

  /* ── 作者评分 ──────────────────────────────────────────────
   * GET  /api/artist-ratings                    当前账号给作者打的分
   * POST /api/artist-ratings { artist_id, score }  0~10，0 = 清除
   *
   * 评分是**用户数据**，按账号分开存（artist_ratings）；作者索引是跨账号共用的，
   * 只有 next_check_at 会按「所有账号里的最高分」重算 —— 切账号不该让查的频率抖。
   */
  if (url.startsWith('/api/artist-ratings')) {
    if (req.method === 'POST') {
      const body = await readBody(req);
      const artistId = String(body.artist_id ?? '').trim();
      if (!/^\d+$/.test(artistId)) return sendJson(res, 400, { error: '作者 uid 不合法' });

      const raw = Number(body.score);
      const score = Number.isFinite(raw) ? Math.max(0, Math.min(10, Math.round(raw))) : 0;
      const at = new Date().toISOString();

      inTransaction(state.db, () => {
        if (score === 0) state.dbWriter.deleteRating(state.uid, artistId);
        else state.dbWriter.rating(state.uid, artistId, score, at);
      });

      // 频率按所有账号的最高分算；起算点与间隔来自作品发布时间
      const best = bestArtistRating(state.db, artistId);
      const next = scheduleNextCheck(artistId, { score: best }).next;
      ensureArtist(state.db, artistId, body.name ?? null);
      updateArtist(state.db, artistId, { next_check_at: next });
      const cached = state.artists.get(artistId);
      if (cached) cached.next_check_at = next;
      else state.artists.set(artistId, { artist_id: artistId, name: String(body.name ?? ''), next_check_at: next });

      return sendJson(res, 200, { ok: true, artist_id: artistId, score, at, best, next_check_at: next });
    }

    const ratings = {};
    for (const [artistId, item] of loadRatings(state.db, state.uid)) {
      ratings[artistId] = item;
    }
    return sendJson(res, 200, { artist_id: null, ratings });
  }

  /* ── 作者页 ────────────────────────────────────────────────
   * GET /api/artist/:id/works?offset=&limit=
   *
   * 作品层是跨账号共用的，所以这里返回的是「库里已知的这位作者的全部作品」——
   * 收藏过的是其中一部分（带 source / id / 收藏标签），没收藏的也在，只是不能编辑收藏。
   */
  const artistMatch = url.match(/^\/api\/artist\/(\d+)(?:\/works)?(?:\?|$)/);
  if (artistMatch && req.method === 'GET') {
    const artistId = artistMatch[1];
    const offset = Math.max(0, Number(params.get('offset') ?? 0) || 0);
    const limit = Math.min(Number(params.get('limit') ?? 60) || 60, 200);

    const rows = artistWorks(state.db, state.uid, artistId, { offset, limit });
    const total = artistWorkCount(state.db, artistId);
    const artist = state.artists.get(artistId) ?? null;

    return sendJson(res, 200, {
      artist_id: artistId,
      artist: artist
        ? {
            artist_id: artist.artist_id,
            name: artist.name,
            avatar: artist.avatar,
            last_sync: artist.last_sync,
            next_check_at: artist.next_check_at,
            // last_sync 为空 = 还没完整抓过（首次抓取），界面据此显示「未抓取」
            fetched: Boolean(artist.last_sync),
          }
        : null,
      total,
      offset,
      limit,
      items: rows.map((record) => ({
        ...decorate(record),
        source: record.source ?? '',
        bookmarked: Boolean(record.source),
      })),
    });
  }

  /* ── 账号 ──────────────────────────────────────────────────
   * GET    /api/accounts                列表（不含 cookie）；?check=1 顺带后台验一次当前 cookie
   * POST   /api/accounts                新增 { cookie, name? }，先向 pixiv 验证再入库
   * POST   /api/accounts/switch         切换 { uid }
   * PATCH  /api/accounts/:uid           改名 { name }
   * POST   /api/accounts/:uid/cookie    改某个账号的 cookie（cookie 必须属于同一个 uid）
   *
   * 不提供删除：账号和 data/<uid>/ 是绑定的，从列表里删掉只会让人以为数据也没了。
   * 真不需要了，手动删 .secrets/accounts.json 里那一条。
   */
  if (url.startsWith('/api/accounts')) {
    const rest = url.split('?')[0].slice('/api/accounts'.length);
    const segments = rest.split('/').filter(Boolean).map((part) => decodeURIComponent(part));

    if (segments.length === 0) {
      if (req.method === 'GET') {
        if (params.get('check') === '1') checkCurrentAccountAuth();
        return sendJson(res, 200, { ...accountSummary(), checking: Boolean(accountAuthCheck) });
      }

      if (req.method === 'POST') {
        let body;
        try {
          body = await readBody(req);
        } catch {
          return sendJson(res, 400, { error: '请求体不是合法 JSON' });
        }

        const cookie = normalizeCookieText(body?.cookie ?? '');
        if (!cookie) return sendJson(res, 400, { error: '请填写 cookie' });

        // 用临时 client 验证，别动当前正在用的那个（验证失败也不影响现有账号）
        const probeClient = new PixivClient({
          cookie,
          proxy: state.config.proxy,
          limiter: state.client.limiter,
          userId: '',
        });

        let probe;
        try {
          probe = await probeAccount(probeClient);
        } catch (err) {
          return sendJson(res, 400, {
            code: 'COOKIE_INVALID',
            error: `Cookie 验证失败：${err.message}`,
          });
        }

        const doc = state.accounts;
        if (doc.accounts.some((item) => item.uid === probe.uid)) {
          return sendJson(res, 409, {
            code: 'ACCOUNT_EXISTS',
            error: `这个账号（uid ${probe.uid}）已经在列表里`,
            uid: probe.uid,
          });
        }

        const name = String(body?.name ?? '').trim() || probe.name;
        doc.accounts.push({ uid: probe.uid, name, cookie, invalid: false, invalidAt: 0 });
        await writeAccounts(ROOT, doc);
        state.accounts = doc;

        return sendJson(res, 200, {
          ok: true,
          added: { uid: probe.uid, name },
          ...accountSummary(),
        });
      }

      return sendJson(res, 405, { error: '只支持 GET / POST' });
    }

    if (segments.length === 1 && segments[0] === 'switch') {
      if (req.method !== 'POST') return sendJson(res, 405, { error: '只支持 POST' });

      let body;
      try {
        body = await readBody(req);
      } catch {
        return sendJson(res, 400, { error: '请求体不是合法 JSON' });
      }

      const uid = String(body?.uid ?? '').trim();
      if (!/^\d+$/.test(uid)) return sendJson(res, 400, { error: 'uid 不合法' });

      try {
        const summary = await switchAccount(uid);
        return sendJson(res, 200, { ok: true, ...summary });
      } catch (err) {
        return sendJson(res, err.status ?? 500, { error: err.message });
      }
    }

    if (segments.length === 2 && segments[1] === 'cookie') {
      const uid = segments[0];
      if (!/^\d+$/.test(uid)) return sendJson(res, 400, { error: 'uid 不合法' });
      if (req.method !== 'POST') return sendJson(res, 405, { error: '只支持 POST' });

      const doc = state.accounts;
      const account = doc.accounts.find((item) => item.uid === uid);
      if (!account) return sendJson(res, 404, { error: '没有这个账号' });

      let body;
      try {
        body = await readBody(req);
      } catch {
        return sendJson(res, 400, { error: '请求体不是合法 JSON' });
      }

      const cookie = normalizeCookieText(body?.cookie ?? '');
      if (!cookie) return sendJson(res, 400, { error: '请填写 cookie' });

      const probeClient = new PixivClient({
        cookie,
        proxy: state.config.proxy,
        limiter: state.client.limiter,
        userId: '',
      });

      let probe;
      try {
        probe = await probeAccount(probeClient);
      } catch (err) {
        return sendJson(res, 400, {
          code: 'COOKIE_INVALID',
          error: `Cookie 验证失败：${err.message}`,
        });
      }

      // 最要紧的一条：cookie 属于谁，就只认谁。对不上时**什么都不写**，
      // 把冲突交回前端，由用户决定「新增 / 切换」，绝不把别的账号的 cookie
      // 挂到这个账号名下 —— 那会让两个账号共用同一个身份。
      if (probe.uid !== uid) {
        const conflict = doc.accounts.find((item) => item.uid === probe.uid) ?? null;
        return sendJson(res, 409, {
          code: 'ACCOUNT_MISMATCH',
          error: `这个 Cookie 属于另一个账号（uid ${probe.uid}）`,
          cookieUid: probe.uid,
          cookieName: probe.name,
          existing: conflict ? { uid: conflict.uid, name: conflict.name } : null,
        });
      }

      account.cookie = cookie;
      account.invalid = false;
      account.invalidAt = 0;
      await writeAccounts(ROOT, doc);

      if (uid === state.uid) state.client.setCredentials({ cookie, userId: uid });

      return sendJson(res, 200, { ok: true, ...accountSummary() });
    }

    if (segments.length === 1 && /^\d+$/.test(segments[0])) {
      const doc = state.accounts;
      const index = doc.accounts.findIndex((item) => item.uid === segments[0]);
      if (index < 0) return sendJson(res, 404, { error: '没有这个账号' });

      if (req.method === 'PATCH') {
        let body;
        try {
          body = await readBody(req);
        } catch {
          return sendJson(res, 400, { error: '请求体不是合法 JSON' });
        }

        const name = String(body?.name ?? '').trim();
        if (!name) return sendJson(res, 400, { error: '名字不能为空' });

        doc.accounts[index].name = name;
        await writeAccounts(ROOT, doc);
        return sendJson(res, 200, { ok: true, ...accountSummary() });
      }

      if (req.method === 'DELETE') {
        return sendJson(res, 405, {
          error: '暂不支持删除账号；确实不需要的话，手动编辑 .secrets/accounts.json 移除那一条（data 目录原样保留）',
        });
      }

      return sendJson(res, 405, { error: '只支持 PATCH' });
    }

    return sendJson(res, 404, { error: '未知的账号接口' });
  }

  /* ── 后端配置 ──────────────────────────────────────────────
   * GET  返回 { config, fields }，面板照着 fields 渲染，不硬编码表单。
   * POST 接受 { patch: { 'pacer.pauseChance': 0.02 } }，逐项校验后原子写回 config.json。
   *
   * 跨站风险：服务只监听 127.0.0.1，且这是 application/json 的 POST（会触发预检），
   * 我们的响应不带 CORS 头，所以别处的网页发不过来。
   */
  // 缩略图的缓存版本号（跟配置的质量走），前端启动时取一次
  if (url === '/api/thumb-config' && req.method === 'GET') {
    return sendJson(res, 200, { version: thumbUrlVersion(), quality: thumbQuality() });
  }

  if (url === '/api/config' || url.startsWith('/api/config?')) {
    if (req.method !== 'POST') {
      // telegram.* 存在 .secrets/telegram.json，读盘时补进返回体：
      // 面板还是照同一份字段表渲染，不用为它单独写一套控件
      const telegram = await loadTelegramSettings(ROOT);
      return sendJson(res, 200, { config: { ...state.config, telegram }, fields: configFieldsForClient() });
    }

    const body = await readBody(req);
    const patch = body?.patch && typeof body.patch === 'object' ? body.patch : null;
    if (!patch) return sendJson(res, 400, { error: '缺少 patch' });

    // 以磁盘上的现文件为底，保留 _说明 之类的未知字段（用户手写的注释不能被面板吞掉）
    let current = {};
    try {
      current = JSON.parse(await fsp.readFile(CONFIG_PATH, 'utf8'));
    } catch {
      current = {};
    }

    const next = structuredClone(current);
    const touched = [];
    const livePacer = {};
    const liveGuard = {};
    const telegramPatch = {};

    try {
      for (const [dotted, raw] of Object.entries(patch)) {
        const field = CONFIG_FIELDS.find((item) => item.path === dotted);
        if (!field) return sendJson(res, 400, { error: `未知配置项：${dotted}` });

        const value = coerceConfigValue(field, raw);

        // telegram.* 不落 config.json：token 属于密钥，只能待在自己的 .secrets 文件里
        if (dotted.startsWith('telegram.')) {
          telegramPatch[dotted.slice('telegram.'.length)] = value;
          touched.push(field);
          continue;
        }

        configSet(next, dotted, value);
        touched.push(field);

        if (dotted.startsWith('pacer.')) livePacer[dotted.slice('pacer.'.length)] = value;
        if (dotted.startsWith('guard.')) liveGuard[dotted.slice('guard.'.length)] = value;
      }
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }

    await writeConfigFile(next);
    // 运行时状态要叠默认值：文件里只写用户改过的项，
    // 直接拿 next 会让 video / ai / guard 这些整段变成 undefined
    state.config = withDefaults(next);
    // 磁盘上的 output / cacheDir 是相对默认值，运行时必须换回当前账号的目录
    applyUserDataDir(state.config, ROOT, state.uid);

    /* 热应用：能改字段就生效的就地改，别让用户为了改个间隔去重启。
     * 原则是「改不动的才需要重启」——现在只剩 launch.port（要重新监听）。 */
    const applied = [];
    const touchedPaths = new Set(touched.map((field) => field.path));

    // 分享：写完 .secrets 顺手探一次，直接告诉用户「通没通、频道能不能发」
    if (Object.keys(telegramPatch).length > 0) {
      const saved = await saveTelegramSettings(ROOT, telegramPatch);
      state.config.telegram = saved;
      applied.push('分享');

      if (saved.enabled && saved.token) {
        try {
          const probe = await probeTelegram({
            token: saved.token,
            channel: saved.channel,
            proxy: state.config.proxy,
          });
          if (probe.bot) applied.push(`已连通 ${probe.bot}`);
          if (probe.chat) {
            applied.push(probe.canPost === false
              ? `频道「${probe.chat}」没有发帖权限`
              : `频道「${probe.chat}」可发帖`);
          } else if (probe.chatError) {
            applied.push(`频道探测失败：${probe.chatError}`);
          } else if (!saved.channel) {
            applied.push('还没填频道');
          }
        } catch (err) {
          // 探不通不影响保存：token 可能是刚建的、代理可能刚好断了
          applied.push(`连通性检查失败：${err.description || err.message}`);
        }
      }
    }

    if (Object.keys(livePacer).length > 0 && state.pacer) {
      state.pacer.applySettings(livePacer);
      applied.push('节奏');
    }
    if (Object.keys(liveGuard).length > 0 && state.guard?.settings) {
      Object.assign(state.guard.settings, liveGuard);
      applied.push('守卫');
    }

    if (touchedPaths.has('proxy') && state.client) {
      state.client.setProxy(next.proxy ?? '');
      applied.push('代理');
    }

    if (touchedPaths.has('intervalMs') && state.client?.limiter) {
      state.client.limiter.applySettings({ minIntervalMs: Number(next.intervalMs) || 0 });
      applied.push('接口限速');
    }

    if (touchedPaths.has('download.imageIntervalMs') && state.imageLimiter) {
      state.imageLimiter.applySettings({ minIntervalMs: Number(next.download?.imageIntervalMs) || 0 });
      applied.push('图片限速');
    }

    // 打开方式是给托盘看的：补发一行握手，launcher 收到就换成新模式
    if (touchedPaths.has('launch.browser')) {
      console.log(`[launch] browser=${next.launch?.browser ?? 'edge-app'}`);
      applied.push('打开方式');
    }

    if (touchedPaths.has('launch.maximized')) {
      console.log(`[launch] maximize=${next.launch?.maximized === false ? '0' : '1'}`);
      applied.push('窗口最大化');
    }

    if (
      touchedPaths.has('download.avifQuality') ||
      touchedPaths.has('download.thumbQuality') ||
      touchedPaths.has('download.keepOriginal')
    ) {
      mediaStatsCache.at = 0;
      applied.push('下载');
    }

    return sendJson(res, 200, {
      config: next,
      applied,
      // 只剩端口需要重启；检查逻辑留着，以后再加「改不动」的项不用动前端
      needsRestart: touched.filter((field) => field.effect === 'restart').map((field) => field.label),
    });
  }

  if (url === '/api/settings' || url.startsWith('/api/settings?')) {
    if (req.method === 'POST') {
      let body;
      try {
        body = await readBody(req);
      } catch {
        return sendJson(res, 400, { error: '请求体不是合法 JSON' });
      }

      const patch = body?.patch;
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        return sendJson(res, 400, { error: '缺少 patch 对象' });
      }

      const entries = Object.entries(patch);
      if (entries.length > 200) return sendJson(res, 400, { error: '一次提交的项太多' });
      for (const [key, value] of entries) {
        if (SETTINGS_BANNED_KEYS.has(key)) return sendJson(res, 400, { error: `非法键名：${key}` });
        if (typeof value === 'string' && value.length > 8192) {
          return sendJson(res, 400, { error: `${key} 的值过长` });
        }
      }

      try {
        const saved = await queueSettingsWrite(async () => {
          const { data } = await readViewerSettings();
          // 浅合并，不整体替换：两个标签页各改各的，不该互相盖掉
          const next = { ...data };
          for (const [key, value] of entries) next[key] = value;
          if (Buffer.byteLength(JSON.stringify(next)) > SETTINGS_MAX_BYTES) {
            const err = new Error('设置文件超过 64KB，拒绝写入');
            err.statusCode = 400;
            throw err;
          }
          await writeViewerSettings(next);
          return next;
        });
        return sendJson(res, 200, { ok: true, settings: publicSettings(saved) });
      } catch (err) {
        return sendJson(res, err.statusCode ?? 500, { error: err.message });
      }
    }

    const { exists, data } = await readViewerSettings();
    return sendJson(res, 200, { exists, settings: publicSettings(data) });
  }

  /* 分享到 Telegram：同步等待上传完成再答。一次最多几十秒（十几页要转码 + 上传），
   * 但比起挂一套任务队列，这样最简单，前端也只需要一个「正在上传」的提示。 */
  if (url === '/api/telegram/share' && req.method === 'POST') {
    let body;
    try {
      body = await readBody(req);
    } catch {
      return sendJson(res, 400, { error: '请求体不是合法 JSON' });
    }

    const pid = String(body?.pid ?? '');
    if (!/^\d+$/.test(pid)) return sendJson(res, 400, { error: 'pid 不合法' });

    const record = state.byPid?.get(pid) ?? findRecord(pid, body?.source ?? '');
    if (!record) return sendJson(res, 404, { error: '找不到这条作品' });

    const settings = await loadTelegramSettings(ROOT);
    if (!settings.enabled) return sendJson(res, 400, { error: '分享还没启用：配置 → 分享' });

    // 分享过就先拦一下：前端拿到 409 会提示「再点一次确认」，第二次带 force 过来。
    // 判断放服务端而不是只放前端 —— 前端刷新一次状态就没了，库里的记录才是真的。
    if (!body?.force) {
      const last = lastShare(state.db, state.uid, pid);
      if (last) {
        return sendJson(res, 409, {
          code: 'SHARED_BEFORE',
          error: '这个作品之前分享过',
          lastAt: last.at,
          target: last.target,
          sent: last.sent,
          omitted: last.omitted,
        });
      }
    }

    try {
      const result = await shareToTelegram({
        record,
        media: state.media,
        settings,
        proxy: state.config?.proxy ?? '',
        // 1 基页码；不传 = 快速分享（前 10 页）
        pages: Array.isArray(body?.pages) ? body.pages : undefined,
      });

      // 发成功了才记 —— 失败还留痕的话，下次会拦一个根本没发出去的作品
      logShare(state.db, {
        account: state.uid,
        pid,
        target: parseChannel(settings.channel),
        pages: Array.isArray(body?.pages) ? body.pages : null,
        sent: result.sent,
        omitted: result.omitted,
      });

      const bits = [`已分享 ${result.sent} 页`];
      if (result.omitted > 0) bits.push(`另有 ${result.omitted} 页未发`);
      if (result.skipped > 0) bits.push(`${result.skipped} 页本地缺失已跳过`);
      return sendJson(res, 200, {
        ok: true,
        ...result,
        message: `${bits.join('，')}（Telegram）`,
      });
    } catch (err) {
      console.error(`[telegram] 分享 ${pid} 失败：${err.description || err.message}`);
      return sendJson(res, 502, { error: err.description || err.message });
    }
  }

  if (url.startsWith('/api/state')) {
    return sendJson(res, 200, {
      sources: SOURCES.map((s) => ({
        key: s.key,
        label: s.label,
        count: state.bySource.get(s.key) ?? 0,
      })),
      // 按作品类型分布（illust / manga / ugoira / novel）：左栏筛选按钮上的计数
      types: [...state.byType].map(([value, count]) => ({ value, count })),
      // 作者索引的规模，给「抓取作者作品」弹窗显示「全部作者 N 位」
      artists: {
        total: state.artists.size,
        followed: state.follows?.size ?? 0,
      },
      downloaded: state.imageIndex.size,
      records: state.records.length,
      // 全部作品池的载入进度：窗口先开、池子后灌，前端靠它显示
      // 「正在载入 N / M」，并在 loading 变 false 时自动重拉一次。
      pool: {
        loading: state.poolLoad.loading,
        loaded: state.poolLoad.loaded,
        total: state.poolLoad.total,
        error: state.poolLoad.error,
        ms: state.poolLoad.ms,
      },
      account: {
        uid: state.uid,
        name: state.accounts.accounts.find((item) => item.uid === state.uid)?.name ?? '',
      },
      // 落盘状态：前端轮询时看它，写失败就在界面上提示一次
      save: state.docs.status(),
    });
  }

  // 当前来源用到的标签及数量，用于左栏的标签面板
  // include=1 时把作品本身的标签也算进来；同一作品上的同名标签只计一次，
  // 否则「收藏标签和作品标签重名」会被算成两个作品。
  //
  // 标签组：
  //   · 组的 union 是去重后的作品数（同一作品打了多个成员标签只算一次），
  //     同时也是列表里显示的数字，排序就用它 —— 显示和排序必须是同一个口径，
  //     否则会出现「显示 190 却排在 407 和 338 之间」这种看起来像 bug 的情况；
  //   · total（成员计数之和）只作为并列时的次级参考，不再参与主排序；
  //   · 组内成员按「成员计数之和」排序，并保证挨在一起；
  //   · 两个统计都跟随 include 开关，和单个标签的计数口径一致。
  if (url.startsWith('/api/tags')) {
    const scope = scopeOf(params);
    timing?.mark('start');
    const includeWork = params.get('include') === '1';
    // 作品标签的显示门槛（前端「冷门作品标签」那一项）。默认 5，传 0 表示不过滤。
    // 注意它只挡「纯作品标签」：收藏标签（own > 0）和标签组成员永远保留 ——
    // 那两类是用户自己维护的，被次数门槛筛掉会莫名其妙少东西。
    const minWorkRaw = params.get('minWork');
    const minWork = minWorkRaw === null ? 5 : Math.max(0, Math.floor(Number(minWorkRaw)) || 0);
    const counter = new Map(); // 原始标签 -> { count, own }
    const byNorm = new Map(); // 归一化标签 -> 次数（处理大小写不一致）
    const groupDocs = state.tagGroups ? state.tagGroups.list() : [];
    const groupSets = new Map(); // 组 id -> Set(pid)
    // 评分按钮的 tooltip 和各分值筛选要用：分值 -> 作品数；以及未评分 / 未打标签两档的总数。
    // 口径和标签计数一致 —— 只按来源分，不跟搜索、默认过滤器走。
    const ratingCounts = new Map();
    let unrated = 0;
    let untagged = 0;

    // 走进程级记忆表：这个循环是 250 万次调用，每次重新 trim + toLowerCase 太贵
    const norm = normTag;

    const groupOfTag = new Map();
    for (const group of groupDocs) {
      groupSets.set(group.id, new Set());
      for (const tag of group.tags) groupOfTag.set(norm(tag), group);
    }

    const bump = (tag, isOwn) => {
      const item = counter.get(tag) ?? { count: 0, own: 0 };
      item.count += 1;
      if (isOwn) item.own += 1;
      counter.set(tag, item);
      const key = norm(tag);
      byNorm.set(key, (byNorm.get(key) ?? 0) + 1);
    };

    for (const record of poolFor(scope)) {
      if (!inScope(record, scope)) continue;

      // 同一作品上的同名标签只算一次；大小写不同视为同一个（和卡片上的去重一致）
      const seen = new Set();
      const pid = String(record.pid ?? '');

      // 每条作品只算一次分：脏数据里可能挂着多个 n/10，取第一条，
      // 和卡片、详情面板显示的那颗星是同一个判断
      const ownTags = (record.bookmark_tags ?? []).filter((tag) => String(tag ?? '').trim() !== '');
      const ratingValue = ownTags.map((tag) => parseRatingTag(tag)).find((value) => value !== null);

      if (ratingValue === undefined) unrated += 1;
      else ratingCounts.set(ratingValue, (ratingCounts.get(ratingValue) ?? 0) + 1);

      // 未打标签：除了评分之外没有别的收藏标签（空标签、只有评分都算）
      const hasRealTag = ownTags.some((tag) => parseRatingTag(tag) === null);
      if (!hasRealTag) untagged += 1;

      const hit = (tag, isOwn) => {
        bump(tag, isOwn);
        const group = groupOfTag.get(norm(tag));
        if (group) groupSets.get(group.id)?.add(pid);
      };

      for (const tag of record.bookmark_tags ?? []) {
        const key = norm(tag);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        hit(tag, true);
      }

      if (!includeWork) continue;

      for (const tag of record.tags ?? []) {
        const key = norm(tag);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        hit(tag, false);
      }
    }

    const groups = groupDocs
      .map((group) => {
        const members = group.tags.map((tag) => ({
          tag,
          count: byNorm.get(norm(tag)) ?? 0,
        }));
        const total = members.reduce((sum, member) => sum + member.count, 0);
        // 代表名 = 计数最多的成员；并列时取组内靠前的那个（先加入的）
        const representative = members.reduce(
          (best, member) => (member.count > best.count ? member : best),
          members[0],
        );
        return {
          id: group.id,
          tags: [...group.tags],
          members,
          total,
          union: groupSets.get(group.id)?.size ?? 0,
          representative: representative?.tag ?? group.tags[0],
        };
      })
      .sort(
        (a, b) =>
          b.union - a.union || b.total - a.total || a.representative.localeCompare(b.representative, 'zh'),
      );

    const summaryOf = new Map(groups.map((group) => [group.id, group]));

    const list = [...counter.entries()]
      // 冷门作品标签挡在列表外：它们占了标签总数的绝大部分（35 万作品时有 78% 只出现 1–4 次），
      // 却几乎不会有人从列表里点。挡掉之后响应体从 10MB 降到 2MB 出头。
      // 收藏标签和组员不受这个门槛约束 —— 那两样是用户自己建立、自己找得到的。
      .filter(([tag, item]) => {
        if (minWork <= 0) return true;
        if (item.own > 0) return true;
        if (groupOfTag.has(norm(tag))) return true;
        return item.count >= minWork;
      })
      .map(([tag, item]) => {
        const group = groupOfTag.get(norm(tag));
        const summary = group ? summaryOf.get(group.id) : null;
        return {
          tag,
          count: item.count,
          own: item.own,
          groupId: group?.id ?? null,
          group: summary
            ? {
                id: summary.id,
                representative: summary.representative,
                size: summary.tags.length,
                total: summary.total,
                union: summary.union,
              }
            : null,
          // 同组成员共用一个排序键（组的去重计数，和卡片上显示的数字一致），
          // 组内再按自身计数排
          sortKey: summary ? summary.union : item.count,
        };
      })
      .sort((a, b) => {
        if (a.sortKey !== b.sortKey) return b.sortKey - a.sortKey;
        if (a.groupId !== b.groupId) {
          // 成员必须相邻：组间按 id 排，未分组的沉到同分值的后面
          if (!a.groupId) return 1;
          if (!b.groupId) return -1;
          return a.groupId.localeCompare(b.groupId);
        }
        return b.count - a.count || a.tag.localeCompare(b.tag, 'zh');
      });

    // 特殊筛选（未评分 / 未打标签）和评分按钮的 tooltip 就靠这几个数
    const special = {
      unrated,
      untagged,
      ratings: Object.fromEntries(ratingCounts),
    };

    timing?.mark('aggregate', `${list.length}/${counter.size} 个标签${includeWork ? ' +作品标签' : ''}${minWork > 0 ? ` · 门槛 ${minWork}` : ''}`);
    return sendJson(res, 200, { tags: list, includeWork, minWork, groups, special });
  }

  /* ── 标签组 ────────────────────────────────────────────────
   * GET 返回当前定义；POST 整体替换（编辑器保存就是一次整体提交）。
   * 校验和归一化都在 tag-groups.mjs 里，这里只负责搬进搬出。
   */
  if (url === '/api/tag-groups' || url.startsWith('/api/tag-groups?')) {
    if (!state.tagGroups) return sendJson(res, 503, { error: '标签组未初始化' });

    if (req.method === 'POST') {
      const body = await readBody(req);
      try {
        const result = await state.tagGroups.replace(body.groups ?? []);
        // 组的成员变了：组并集缓存（tag-index 里按 groupId 存）和筛选缓存都要作废
        state.tagIndex.clearGroups();
        invalidateSelectCache();
        return sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    return sendJson(res, 200, { groups: state.tagGroups.list() });
  }

  /* ── 批量转换：启动 / 停止 ────────────────────────────────── */

  // 预览：确认框里要告诉用户会影响多少作品（只算当前来源的收藏标签）
  if (url === '/api/tag-convert/plan' || url.startsWith('/api/tag-convert/plan?')) {
    if (!state.tagGroups) return sendJson(res, 503, { error: '标签组未初始化' });

    // 批量转换是往 pixiv 逐条写收藏标签，一次只能针对一个来源 —— 多选时让前端先筛窄，
    // 别在这里替用户挑一个（写错了要一条条改回来）。
    const sources = scopeOf(params).sources;
    const source = sources.length === 1 ? sources[0] : (sources[0] ?? 'illustPublic');
    const target = (params.get('target') ?? '').trim();

    if (sources.length > 1) {
      return sendJson(res, 400, { error: '批量转换一次只能处理一个来源，先把来源筛窄' });
    }
    if (!SOURCES.some((item) => item.key === source)) {
      return sendJson(res, 400, { error: '来源不合法' });
    }

    const group = target ? state.tagGroups.groupOf(target) : null;
    if (!group) return sendJson(res, 200, { total: 0, target, groupId: null });

    const items = planTagConversion({
      records: state.records,
      source,
      members: group.tags,
      target,
    });

    return sendJson(res, 200, { total: items.length, target, groupId: group.id });
  }

  if (url === '/api/tag-convert/start' && req.method === 'POST') {
    if (!state.tagGroups) return sendJson(res, 503, { error: '标签组未初始化' });

    const body = await readBody(req);
    const source = String(body.source ?? '').trim();
    const target = String(body.target ?? '').trim();

    if (!SOURCES.some((item) => item.key === source)) {
      return sendJson(res, 400, { error: '来源不合法' });
    }
    if (!target) return sendJson(res, 400, { error: '缺少目标标签' });
    if (state.convert?.running) {
      return sendJson(res, 409, { error: '已经有一个转换任务在跑，等它结束或先停止' });
    }

    const group = state.tagGroups.groupOf(target);
    if (!group) return sendJson(res, 400, { error: '这个标签不在任何标签组里' });

    const items = planTagConversion({
      records: state.records,
      source,
      members: group.tags,
      target,
    });

    if (items.length === 0) {
      return sendJson(res, 200, { started: false, total: 0, reason: '没有需要转换的作品' });
    }

    startConversion({ source, target, group, items });
    return sendJson(res, 200, { started: true, total: items.length, job: convertSnapshot() });
  }

  if (url === '/api/tag-convert/stop' && req.method === 'POST') {
    if (!state.convert?.running) {
      return sendJson(res, 200, { ok: true, stopping: false, job: convertSnapshot() });
    }
    // 只置标记：当前这一条写完才收手，已经成功的不会回退
    state.convert.stopRequested = true;
    return sendJson(res, 200, { ok: true, stopping: true, job: convertSnapshot() });
  }

  // 收藏标签的全局使用次数。卡片上的标签位按它排序，把最常用的几个优先露出来。
  // 只在启动和每次改完收藏时取一次，15k 条扫一遍是几毫秒的量级。
  if (url.startsWith('/api/tag-usage')) {
    const usage = new Map();

    for (const record of state.records) {
      const seen = new Set();
      for (const tag of record.bookmark_tags ?? []) {
        const key = String(tag ?? '').trim().toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        usage.set(key, (usage.get(key) ?? 0) + 1);
      }
    }

    return sendJson(res, 200, { usage: Object.fromEntries(usage) });
  }

  // 交给系统默认浏览器打开。Edge 的 --app 模式里 window.open 只会在 Edge 里再开一窗，
  // 所以链接点击统一走这里。
  if (url === '/api/open' && req.method === 'POST') {
    const body = await readBody(req);
    const target = String(body.url ?? '');

    if (!isPixivUrl(target)) {
      return sendJson(res, 400, { error: '只允许打开 pixiv 的链接' });
    }

    openInDefaultBrowser(new URL(target).toString());
    return sendJson(res, 200, { ok: true });
  }

  // 失效作品的搜索菜单：只放行白名单里的站点（见 EXTERNAL_OPEN_HOSTS）
  if (url === '/api/open-external' && req.method === 'POST') {
    const body = await readBody(req);
    const target = String(body.url ?? '');
    if (!isAllowedExternalUrl(target)) {
      return sendJson(res, 400, { error: '这个地址不在允许打开的站点列表里' });
    }
    openInDefaultBrowser(new URL(target).toString());
    return sendJson(res, 200, { ok: true });
  }

  /* ── 右键菜单：本地文件 ──────────────────────────────────
   * 只暴露「某一页对应的本地文件在哪」，路径由服务端算，前端不拼路径。
   * 顺便为第 16 条（原图/压缩双版本）留好口子：先找压缩版，再找 orig/ 下的任意扩展名。
   */
  if (url.startsWith('/api/localpath/') && req.method === 'GET') {
    const [pid, pageRaw] = url.split('?')[0].split('/').slice(3);
    const found = findMediaFile(pid, Number(pageRaw) || 0);
    if (!found) return sendJson(res, 404, { error: '本地还没有这个文件' });
    return sendJson(res, 200, {
      path: found.filePath,
      name: path.basename(found.filePath),
      kind: found.kind,
    });
  }

  if (url === '/api/reveal' && req.method === 'POST') {
    const body = await readBody(req);
    const found = findMediaFile(body.pid, Number(body.page) || 0);
    if (!found) return sendJson(res, 404, { error: '本地还没有这个文件' });

    const options = { detached: true, stdio: 'ignore' };
    const child =
      process.platform === 'win32'
        ? // 注意是 `/select,` 带逗号，explorer 的参数解析就认这个写法
          spawn('explorer.exe', [`/select,${found.filePath}`], options)
        : process.platform === 'darwin'
          ? spawn('open', ['-R', found.filePath], options)
          : spawn('xdg-open', [path.dirname(found.filePath)], options);
    child.on('error', (err) => console.error(`在文件夹中显示失败: ${err.message}`));
    child.unref();

    return sendJson(res, 200, { ok: true });
  }

  /* ── 队列进度 ───────────────────────────────────────────
   * GET /api/progress   当前下载 / 编码 / 批量的进度（轻量，不含统计）
   */
  if (url === '/api/progress' && req.method === 'GET') {
    return sendJson(res, 200, progressSnapshot());
  }

  /* ── 媒体版本（原图 / 压缩） ─────────────────────────────
   * GET  /api/media/stats           两版各多少页、多大、还差多少原图
   * GET  /api/media/:pid/:page      两个版本各自的信息
   * POST /api/media/original        按需补原图（缺就下）
   * POST /api/media/compress        用原图重新压一份（可指定质量）
   */
  if (url === '/api/media/stats' && req.method === 'GET') {
    return sendJson(res, 200, await computeMediaStats());
  }

  if (url.startsWith('/api/media/') && req.method === 'GET' && !url.startsWith('/api/media/job')) {
    const [pid, pageRaw] = url.split('?')[0].split('/').slice(3);
    if (!/^\d+$/.test(pid ?? '')) return sendJson(res, 400, { error: 'pid 不合法' });
    const page = Number(pageRaw) || 0;
    const info = await state.media.info(pid, page);
    // 原图删掉之后磁盘上就量不到了，详情面板还得报大小：用下载时记进库的那份
    const recordedOrigBytes = loadPageOrigSize(state.db, pid, page);
    // 详情页要等补图 / 压缩时，靠 task 告诉它「前面还排着几个」，进度条才有字可说
    return sendJson(res, 200, { ...info, recordedOrigBytes, task: pageTaskState(pid, page) });
  }

  if (url === '/api/media/original' && req.method === 'POST') {
    const body = await readBody(req);
    const pid = String(body.pid ?? '').replace(/[^\d]/g, '');
    const page = Math.max(0, Number(body.page) || 0);
    if (!pid) return sendJson(res, 400, { error: '缺少 pid' });

    if (state.media.resolve(pid, page).hasOriginal) {
      return sendJson(res, 200, { ok: true, ...(await state.media.info(pid, page)) });
    }

    // 单作品补图：插队 + 绕过限速（用户正盯着这一页）
    const queued = enqueueOrigPages([{ pid, page }], { priority: true, fast: true });
    if (queued.blocked) {
      return sendJson(res, 429, {
        error:
          queued.blocked === 'guard'
            ? '检测到 pixiv 的过度访问警告，下载已停用。确认风险后可点顶部的「恢复运行」解除。'
            : '今日下载额度已用完，明天会自动恢复。',
      });
    }

    // 等它落盘再回：前端拿到响应就会把大图切到原图，不能给一个还没写好的地址
    const deadline = Date.now() + 180000;
    while (Date.now() < deadline) {
      if (state.media.resolve(pid, page).hasOriginal) {
        return sendJson(res, 200, { ok: true, ...(await state.media.info(pid, page)) });
      }
      if (!queue.queued.has(pageTaskKey(pid, page, 'orig'))) {
        const reason = queue.failed.get(pageTaskKey(pid, page, 'orig'));
        if (reason) return sendJson(res, 502, { error: reason });
      }
      await sleep(250);
    }
    return sendJson(res, 504, { error: '补原图超时，任务还在队列里继续跑' });
  }

  if (url === '/api/media/compress' && req.method === 'POST') {
    const body = await readBody(req);
    const pid = String(body.pid ?? '').replace(/[^\d]/g, '');
    const page = Math.max(0, Number(body.page) || 0);
    if (!pid) return sendJson(res, 400, { error: '缺少 pid' });

    const quality = Math.min(
      100,
      Math.max(1, Number(body.quality) || Number(state.config?.download?.avifQuality) || 50),
    );

    const resolved = state.media.resolve(pid, page);
    if (!resolved.hasOriginal) {
      // 没有原图就压不了：压缩是派生动作，不能拿压缩版再压压缩版
      return sendJson(res, 400, { error: '这一页没有原图，无法压缩' });
    }

    // 和动图编码共用一条队列（都是 CPU 活），当场点的插到队首
    const task = pushEncode({ kind: 'avif', pid, page, quality }, { priority: true });
    try {
      await waitEncode(task);
      return sendJson(res, 200, { ok: true, ...(await state.media.info(pid, page)) });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  /* ── 媒体维护：补原图 / 补压缩 / 补缩略图 / 补作者头像 / 清理原图 / 清理动图 zip / 清理未收藏 / 删除 ──
   * 批量任务同一时间只允许一个，进度靠 /api/media/job 轮询。
   */
  if (url === '/api/media/job' && req.method === 'GET') {
    return sendJson(res, 200, pickMaintJob());
  }

  if (url === '/api/media/backfill' && req.method === 'POST') {
    if (mediaJob.running) return sendJson(res, 409, { error: '已有媒体任务在跑，等它结束' });

    const targets = mediaEntriesOf('backfill');
    queue.origTotal = targets.length;
    queue.origDone = 0;
    queue.origFailed = 0;
    queue.origBytes = 0;
    queue.origStartedAt = Date.now();
    queue.origLastError = '';

    const { added, blocked } = enqueueOrigPages(targets, { retryFailed: true });
    if (blocked) {
      return sendJson(res, 429, {
        error:
          blocked === 'guard'
            ? '检测到 pixiv 的过度访问警告，下载已停用。确认风险后可点顶部的「恢复运行」解除。'
            : '今日下载额度已用完，明天会自动恢复。',
      });
    }

    return sendJson(res, 200, { ok: true, queued: added, job: pickMaintJob() });
  }

  if (url === '/api/media/cleanup' && req.method === 'POST') {
    try {
      const targets = mediaEntriesOf('cleanup');
      const job = startMediaJob('cleanup', targets);
      return sendJson(res, 200, { ok: true, queued: targets.length, job });
    } catch (err) {
      return sendJson(res, 409, { error: err.message });
    }
  }

  // 补齐压缩：把「有原图没压缩」的页全部排进编码队列（质量用 config 里的 avifQuality）
  if (url === '/api/media/compress-all' && req.method === 'POST') {
    try {
      const targets = mediaEntriesOf('compress');
      const job = startMediaJob('compress', targets);
      return sendJson(res, 200, { ok: true, queued: targets.length, job });
    } catch (err) {
      return sendJson(res, 409, { error: err.message });
    }
  }

  // 补齐封面：先核对缺封面文件的小说的封面地址，再按下载选项把缺的文件补上
  if (url === '/api/media/covers' && req.method === 'POST') {
    try {
      const job = startMediaJob('covers');
      return sendJson(res, 200, { ok: true, job });
    } catch (err) {
      return sendJson(res, 409, { error: err.message });
    }
  }

  // 补齐缩略图：给已有本地文件、但还没生成新 AVIF 缩略图的页与小说封面补档，
  // 动图那边补的是首帧海报（`<pid>_ugoira` 目标）
  if (url === '/api/media/thumbs' && req.method === 'POST') {
    try {
      const targets = await thumbEntries();
      if (targets.length === 0) return sendJson(res, 200, { ok: true, queued: 0 });
      const job = startMediaJob('thumbs', targets);
      return sendJson(res, 200, { ok: true, queued: targets.length, job });
    } catch (err) {
      return sendJson(res, 409, { error: err.message });
    }
  }

  // 补齐作者头像：一位作者两条请求（问地址、下小图），抓不到的记进失败清单
  if (url === '/api/media/avatars' && req.method === 'POST') {
    try {
      await state.guard.assertAllowed();
    } catch (err) {
      return sendJson(res, 409, { error: err.message });
    }
    try {
      const targets = avatarTargets();
      if (targets.length === 0) return sendJson(res, 200, { ok: true, queued: 0 });
      const job = startMediaJob('avatars', targets);
      return sendJson(res, 200, { ok: true, queued: targets.length, job });
    } catch (err) {
      return sendJson(res, 409, { error: err.message });
    }
  }

  // 清理低质量版本：每个页面/封面只保留最高质量的主图与缩略图
  if (url === '/api/media/cleanup-low-quality' && req.method === 'POST') {
    try {
      const job = startMediaJob('cleanup-low-quality');
      return sendJson(res, 200, { ok: true, job });
    } catch (err) {
      return sendJson(res, 409, { error: err.message });
    }
  }

  /* 重建媒体索引：扫 images/ 与 images/orig/，以磁盘为准校正库里的索引。
   *
   * 这件事以前在**每次启动**时做（两万七千个文件 stat 两遍，冷启动近 4 秒）。
   * 索引搬进数据库之后，启动只读库，于是它变成「需要时才点」的维护动作：
   *   · 手动往 images/ 塞了文件、或从别的机器拷了图片过来；
   *   · 怀疑索引和磁盘对不上（界面显示有版本、点开却是碎图 —— 虽然 resolve()
   *     本身以文件系统为准，这类情况一般是文件真丢了）。
   * 重建只校正「有没有 / 原图扩展名」，不会碰磁盘上的文件。
   */
  if (url === '/api/media/rebuild-index' && req.method === 'POST') {
    try {
      const job = startMediaJob('rebuild-index');
      return sendJson(res, 200, { ok: true, job });
    } catch (err) {
      return sendJson(res, 409, { error: err.message });
    }
  }

  /* 整理数据库：VACUUM 把库重写一遍，回收删东西留下的空闲页。
   *
   * 这条请求会**同步占满主线程** 2~4 秒（190 MB 的库实测 2.5 秒）——
   * node:sqlite 只有同步 API，VACUUM 期间事件循环一次都不转，别的请求全排队。
   * 前端为此铺了全屏遮挡，用户不会以为是假死。
   *
   * 两个必须拦的情况：
   *   - 池子在载入：loadLooseArtworksBatched 的 stmt.iterate() 跨 await 让出事件循环，
   *     语句没结束就 VACUUM 会直接报 "cannot VACUUM - SQL statements in progress"。
   *   - 媒体任务在跑：它一样会写库，跟一次整库重写抢着来没有意义，等它停下再说。
   */
  if (url === '/api/media/vacuum' && req.method === 'POST') {
    if (state.poolLoad?.loading) {
      return sendJson(res, 409, { error: '全部作品池正在载入，等它载完再整理' });
    }
    if (mediaJob.running) {
      return sendJson(res, 409, { error: '有媒体任务在跑，等它停下再整理' });
    }

    const before = await databaseSize();
    const startedAt = Date.now();
    try {
      state.db.exec('VACUUM');
      // WAL 模式下 VACUUM 把重建后的整库先写进 -wal，主库文件要 checkpoint 才真正缩小。
      // 少这一步等于把膨胀从 .db 搬到 -wal，磁盘一个字节都没省。
      const checkpoint = state.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
      const after = await databaseSize();
      mediaStatsCache = { at: 0, data: null };
      return sendJson(res, 200, {
        ok: true,
        ms: Date.now() - startedAt,
        beforeBytes: before.bytes,
        afterBytes: after.bytes,
        reclaimed: Math.max(0, before.bytes - after.bytes),
        // busy=1 说明有别的连接压着读事务，WAL 没能截断；界面据此提示「下次重启再收一次」
        walTruncated: !Number(checkpoint?.busy),
      });
    } catch (err) {
      return sendJson(res, 500, { error: `整理失败：${err.message}` });
    }
  }

  // 停补齐原图：它跑在下载队列里，只能把「还没开始」的原图任务挑出来扔掉
  if (url === '/api/media/backfill/stop' && req.method === 'POST') {
    let dropped = 0;
    for (const lane of ['pending', 'pendingFast']) {
      for (let i = queue[lane].length - 1; i >= 0; i -= 1) {
        if (queue[lane][i].version !== 'orig') continue;
        const [task] = queue[lane].splice(i, 1);
        queue.queued.delete(task.key);
        queue.pageCount.delete(task.pid);
        dropped += 1;
      }
    }
    // 账要跟着缩，否则清空后进度条会永远停在「进行中」
    if (dropped > 0) {
      queue.origTotal = Math.max(queue.origDone + queue.origFailed, queue.origTotal - dropped);
    }
    return sendJson(res, 200, { ok: true, dropped, job: pickMaintJob() });
  }

  // 清理动图 zip：只删已经有视频的那些，视频留着照样能看
  if (url === '/api/media/cleanup-ugoira' && req.method === 'POST') {
    try {
      const targets = await ugoiraZipEntries();
      const job = startMediaJob('cleanup-ugoira', targets);
      return sendJson(res, 200, { ok: true, queued: targets.length, job });
    } catch (err) {
      return sendJson(res, 409, { error: err.message });
    }
  }

  // 补录原图尺寸：只问「多大」，不下载。随时可停，再点一次接着量剩下的
  if (url === '/api/media/backfill-orig-sizes' && req.method === 'POST') {
    try {
      const targets = missingOrigSizeEntries();
      const job = startMediaJob('backfill-orig-sizes', targets);
      return sendJson(res, 200, { ok: true, queued: targets.length, job });
    } catch (err) {
      return sendJson(res, 409, { error: err.message });
    }
  }

  // 清理未收藏作品：按作品整个删掉（两版 + 缩略图 + 动图包与视频 + 小说文本）
  if (url === '/api/media/cleanup-unbookmarked' && req.method === 'POST') {
    try {
      const targets = unbookmarkedWorkEntries();
      const job = startMediaJob('cleanup-unbookmarked', targets);
      return sendJson(res, 200, { ok: true, queued: targets.length, job });
    } catch (err) {
      return sendJson(res, 409, { error: err.message });
    }
  }

  if (url === '/api/media/job/stop' && req.method === 'POST') {
    if (mediaJob.running) mediaJob.stopRequested = true;
    return sendJson(res, 200, { ok: true, job: mediaJobSnapshot() });
  }

  if (url === '/api/media/delete' && req.method === 'POST') {
    const body = await readBody(req);
    const pid = String(body.pid ?? '').replace(/[^\d]/g, '');
    if (!pid) return sendJson(res, 400, { error: '缺少 pid' });

    if (body.scope === 'work') {
      const bytes = await deleteWorkMedia(pid);
      return sendJson(res, 200, { ok: true, bytes });
    }

    if (body.scope === 'ugoira') {
      if (body.what === 'video') {
        const bytes = await removeFile(ugoiraVideoPath(pid)) + (await removeFile(ugoiraPosterPath(pid)));
        state.media.forgetUgoira(pid);
        const entry = state.imageIndex.get(pid);
        if (entry) {
          entry.video = false;
          entry.ugoira = fs.existsSync(ugoiraZipPath(pid));
          if (!entry.ugoira && entry.pages.size === 0 && !entry.novel) state.imageIndex.delete(pid);
        }
        mediaStatsCache.at = 0;
        return sendJson(res, 200, { ok: true, bytes });
      }
      const bytes = await deleteWorkMedia(pid);
      return sendJson(res, 200, { ok: true, bytes });
    }

    const what = String(body.what ?? '');
    if (!['orig', 'compressed', 'all'].includes(what)) {
      return sendJson(res, 400, { error: 'what 只能是 orig / compressed / all' });
    }
    const page = Math.max(0, Number(body.page) || 0);
    const bytes = await deletePageMedia(pid, page, what);
    return sendJson(res, 200, { ok: true, bytes, ...(await state.media.info(pid, page)) });
  }

  /* ── 动图：zip → AV1/MP4 ───────────────────────────────── */
  if (url.startsWith('/api/ugoira/info/') && req.method === 'GET') {
    const pid = url.split('?')[0].split('/').pop();
    if (!/^\d+$/.test(pid ?? '')) return sendJson(res, 400, { error: 'pid 不合法' });
    return sendJson(res, 200, ugoiraInfo(pid));
  }

  /**
   * 「让这个动图能看」：缺 zip 就下，有 zip 就排队编码，有视频就直接说好了。
   *
   * 这套编排本来就该在后端：前端不该知道「先下 zip 再编码」这种顺序，
   * 更不该自己轮询着去驱动。它只问这一句，然后看 /api/ugoira/info 的状态。
   */
  if (url === '/api/ugoira/prepare' && req.method === 'POST') {
    const body = await readBody(req);
    const pid = String(body.pid ?? '').replace(/[^\d]/g, '');
    if (!pid) return sendJson(res, 400, { error: '缺少 pid' });

    const record = state.byPid.get(pid);
    if (!record) return sendJson(res, 404, { error: '找不到这条收藏' });
    if (record.type !== 'ugoira') return sendJson(res, 400, { error: '这不是动图' });
    if (record.status === 'unavailable') return sendJson(res, 400, { error: '作品已失效' });

    const entry = state.imageIndex.get(pid);
    const hasZip = fs.existsSync(ugoiraZipPath(pid));
    if (entry?.video) {
      return sendJson(res, 200, { state: 'ready', hasZip, hasVideo: true });
    }
    if (hasZip) {
      // 自动编码关掉时只回报「有 zip、没在编」，界面据此给出手动编码按钮
      const autoEncode = state.config?.video?.autoEncode !== false;
      if (autoEncode) pushEncode({ kind: 'ugoira', pid });
      const encoding = autoEncode || encodeQueued(pid);
      return sendJson(res, 200, {
        state: encoding ? 'encoding' : 'idle',
        hasZip: true,
        hasVideo: false,
      });
    }

    const queued = enqueueUgoira([pid], { priority: true });
    if (queued.blocked) {
      return sendJson(res, 429, {
        error:
          queued.blocked === 'guard'
            ? '检测到 pixiv 的过度访问警告，下载已停用。确认风险后可点顶部的「恢复运行」解除。'
            : '今日下载额度已用完，明天会自动恢复。',
      });
    }
    return sendJson(res, 202, { state: 'downloading', hasZip: false, hasVideo: false });
  }

  if (url === '/api/ugoira/encode' && req.method === 'POST') {
    const body = await readBody(req);
    const pid = String(body.pid ?? '').replace(/[^\d]/g, '');
    if (!pid) return sendJson(res, 400, { error: '缺少 pid' });
    if (!fs.existsSync(ugoiraZipPath(pid))) {
      return sendJson(res, 400, { error: '这个动图还没有 zip，先下载' });
    }

    // 手动编码同样走共用队列，插队；接口等它编完再回，前端照旧拿完整结果
    const task = pushEncode({ kind: 'ugoira', pid, crf: body.crf }, { priority: true });
    try {
      await waitEncode(task);
      return sendJson(res, 200, { ok: true, ...ugoiraInfo(pid) });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  if (url === '/api/ugoira/batch' && req.method === 'POST') {
    if (mediaJob.running) return sendJson(res, 409, { error: '已有媒体任务在跑，等它结束' });

    const body = await readBody(req).catch(() => ({}));
    return sendJson(res, 200, { ok: true, ...startUgoiraBatch(body.crf) });
  }

  // 编码队列的通用停止：动图编码和批量补压缩都在这一条队列里
  if (url === '/api/encode/stop' && req.method === 'POST') {
    // 只停「还没开始」的：正在编的那一个让它编完，中途杀进程会留下半个文件
    if (encodeJob.running) encodeJob.stopRequested = true;
    if (mediaJob.running && mediaJob.kind === 'compress') mediaJob.stopRequested = true;
    return sendJson(res, 200, { ok: true, encode: encodeSnapshot(), job: pickMaintJob() });
  }

  if (url === '/api/ugoira/batch/stop' && req.method === 'POST') {
    // 只停「还没开始编」的：正在编的那一个让它编完，中途停会留下半个文件
    if (encodeJob.running) encodeJob.stopRequested = true;
    return sendJson(res, 200, { ok: true, ...ugoiraSnapshot() });
  }

  /* ── AI 翻译 ─────────────────────────────────────────────
   * 只翻标题与简介，结果写进记录（title_trans / desc_trans）永久保留。
   * 手动触发，不排队、不批量 —— 想翻哪条点哪条。
   */
  if (url.startsWith('/api/translate/') && req.method === 'POST') {
    const segments = url.split('?')[0].split('/').slice(3); // [pid] 或 [pid, 'delete']
    const pid = segments[0] ?? '';
    const action = segments[1] ?? '';
    if (!/^\d+$/.test(pid)) return sendJson(res, 400, { error: 'pid 不合法' });

    const record = state.byPid.get(String(pid));
    if (!record) return sendJson(res, 404, { error: '找不到这条收藏' });

    // 删译文：只清这条作品的翻译字段，原文一个字都不动
    if (action === 'delete') {
      for (const field of TRANSLATION_FIELDS) delete record[field];
      saveArtworkFields(record);
      return sendJson(res, 200, { ok: true });
    }
    if (action) return sendJson(res, 404, { error: '未知操作' });

    if (record.status === 'unavailable' || !hasUsableMeta(record)) {
      return sendJson(res, 400, { error: '失效作品的元数据是占位值，没有可翻译的内容' });
    }

    const title = String(record.title ?? '');
    const description = cleanDescription(record.description);
    if (!title && !description) return sendJson(res, 400, { error: '这条作品没有标题和简介' });

    const ai = state.config?.ai ?? {};
    const apiKey = String(ai.apiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '');

    // 「编辑」按钮追加的提示词：只作用于这一次翻译，不写进 data/
    const body = await readBody(req);
    const extra = typeof body?.extra === 'string' ? body.extra.trim().slice(0, 800) : '';

    try {
      const result = await translateWithGoogle({
        apiKey,
        model: ai.model || 'gemma-4-31b-it',
        targetLang: ai.targetLang || '简体中文',
        baseUrl: ai.baseUrl || '',
        proxy: state.config?.proxy || '',
        title,
        description,
        extra,
      });

      record.title_trans = result.title || '';
      record.desc_trans = result.description || '';
      record.trans_hash = translationHash(title, description);
      record.trans_at = Date.now();
      record.trans_model = result.model;
      // 翻译花了额度，改完就写（译文在作品层，没收藏的作品也存得住）
      saveArtworkFields(record);

      return sendJson(res, 200, {
        ok: true,
        title_trans: record.title_trans,
        desc_trans: record.desc_trans,
        trans_hash: record.trans_hash,
        truncated: result.truncated,
        // 段数对不上时界面会退成整段显示，这里如实告诉前端
        aligned: result.aligned,
      });
    } catch (err) {
      const status = err instanceof AiError ? 400 : 500;
      return sendJson(res, status, { error: err.message });
    }
  }

  /* ── 编辑收藏 ──────────────────────────────────────────────
   * 三个接口：本地选项、从 pixiv 读最新状态、保存。
   * 保存的顺序由 src/bookmark-edit.mjs 保证：写 pixiv 成功 → 改本地。
   */

  // 对话框打开时用：当前标签 / 作品标签 / 我的标签（公开+私密合并），全部来自本地
  if (url.startsWith('/api/bookmark/meta')) {
    const pid = params.get('pid') ?? '';
    if (!/^\d+$/.test(pid)) return sendJson(res, 400, { error: 'pid 不合法' });

    const record = findRecord(pid, params.get('source') ?? '');
    if (!record) return sendJson(res, 404, { error: '找不到这条收藏' });

    const kind = kindOf(record);
    const counter = new Map();
    for (const item of state.records) {
      if (item.source !== sourceKeyOf(kind, false) && item.source !== sourceKeyOf(kind, true)) continue;
      for (const tag of item.bookmark_tags ?? []) {
        counter.set(tag, (counter.get(tag) ?? 0) + 1);
      }
    }

    const myTags = [...counter.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))
      .map(([tag, count]) => ({ tag, count }));

    return sendJson(res, 200, {
      pid: record.pid,
      kind,
      source: record.source,
      private: record.source === sourceKeyOf(kind, true),
      tags: record.bookmark_tags ?? [],
      workTags: record.tags ?? [],
      myTags,
      limit: BOOKMARK_TAG_LIMIT,
      editable: record.removed !== 'yes' && record.status !== 'unavailable',
    });
  }

  // 「从 pixiv 读取」按钮：拿网站上此刻的真实标签和可见性（1 次请求）
  if (url.startsWith('/api/bookmark/state')) {
    const pid = params.get('pid') ?? '';
    if (!/^\d+$/.test(pid)) return sendJson(res, 400, { error: 'pid 不合法' });

    const record = findRecord(pid, params.get('source') ?? '');
    if (!record) return sendJson(res, 404, { error: '找不到这条收藏' });

    try {
      const snapshot = await readEditorState(state.client, kindOf(record), pid, { fast: true });
      if (!snapshot) {
        return sendJson(res, 502, { error: '读不到 pixiv 上的收藏信息（编辑页不可用）' });
      }
      return sendJson(res, 200, { pid, tags: snapshot.tags, private: snapshot.isPrivate });
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }
  }

  // 保存。必须精确匹配，否则 /api/bookmark/xxx 也会掉进这里
  if ((url === '/api/bookmark' || url.startsWith('/api/bookmark?')) && req.method === 'POST') {
    const body = await readBody(req);
    const pid = String(body.pid ?? '');
    if (!/^\d+$/.test(pid)) return sendJson(res, 400, { error: 'pid 不合法' });

    const record = findRecord(pid, String(body.source ?? ''));
    if (!record) return sendJson(res, 404, { error: '找不到这条收藏' });
    if (record.status === 'unavailable') {
      return sendJson(res, 400, { error: '作品已失效，不能编辑收藏' });
    }
    if (record.removed === 'yes') {
      return sendJson(res, 400, { error: '这条收藏已经取消，不能再编辑' });
    }

    const { tags, error } = normalizeTags(body.tags);
    if (error) return sendJson(res, 400, { error });

    const isPrivate = Boolean(body.private);
    const kind = kindOf(record);
    // 还没收藏的作品（网格上那颗空心红心）：用作品层这条当底子新建一条用户记录
    const seed = record.source ? undefined : record;

    try {
      // 旧标签要在写之前取：writeLocalBookmark 会就地改 record.bookmark_tags
      const oldBookmarkTags = [...(record.bookmark_tags ?? [])];
      const result = await withBookmarkLock(() =>
        editBookmark({
          client: state.client,
          docs: state.docs,
          kind,
          pid,
          tags,
          isPrivate,
          source: record.source,
          seed,
        }),
      );

      // 从「未收藏」那一批里搬走：它现在有来源了，不能两边都在
      if (result.created) dropLoose(pid);

      // 内存同步成刚写入磁盘的样子，界面不必重新拉一整页
      const merged = absorbEditResult(record, result, oldBookmarkTags);

      return sendJson(res, 200, {
        ok: true,
        pid,
        moved: result.moved,
        created: Boolean(result.created),
        id: result.id,
        source: result.source,
        private: isPrivate,
        tags: result.tags,
        record: decorate(merged),
      });
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }
  }

  /* ── 取消收藏 ──────────────────────────────────────────────
   * 收藏编辑界面底部那个按钮。顺序和保存一致：先把 pixiv 上的删掉，成功之后才摘本地那一行。
   * 本地只删 bookmarks 那一行，作品层的元数据留着 —— 取消之后它回到「未收藏」那一批里，
   * 网格上还能看见（来源不限时），只是红心变回空心。取消掉的 id 不回收，留下空洞。
   */
  if (url === '/api/bookmark/remove' && req.method === 'POST') {
    const body = await readBody(req);
    const pid = String(body.pid ?? '');
    if (!/^\d+$/.test(pid)) return sendJson(res, 400, { error: 'pid 不合法' });

    const record = findRecord(pid, String(body.source ?? ''));
    if (!record) return sendJson(res, 404, { error: '找不到这件作品' });
    if (!record.source) return sendJson(res, 400, { error: '这件作品现在没有被收藏' });

    try {
      const result = await withBookmarkLock(() =>
        removeBookmark({
          client: state.client,
          docs: state.docs,
          kind: kindOf(record),
          pid,
          source: record.source,
        }),
      );

      restoreLoose(record);

      return sendJson(res, 200, { ok: true, pid, source: result.source, bookmarkId: result.bookmarkId });
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }
  }

  /* ── 快速改评分 ────────────────────────────────────────────
   * 评分就是 `n/10` 这个收藏标签，所以走同一条「写 pixiv → 改本地」的链路。
   * 差别只在：以网站上此刻的标签为基准替换，而不是用本地缓存（否则会误删别的标签）。
   */
  if (url === '/api/bookmark/rating' && req.method === 'POST') {
    const body = await readBody(req);
    const pid = String(body.pid ?? '');
    if (!/^\d+$/.test(pid)) return sendJson(res, 400, { error: 'pid 不合法' });

    const rating = Number(body.rating);
    if (!Number.isInteger(rating) || rating < 0 || rating > 10) {
      return sendJson(res, 400, { error: '评分必须是 1~10 的整数（0 表示清除）' });
    }

    const record = findRecord(pid, String(body.source ?? ''));
    if (!record) return sendJson(res, 404, { error: '找不到这条收藏' });
    // 评分就是收藏标签：没收藏的作品先收藏再评分，不在这里顺手替你收藏
    if (!record.source) return sendJson(res, 400, { error: '这件作品还没收藏，先收藏再评分' });
    if (record.status === 'unavailable') {
      return sendJson(res, 400, { error: '作品已失效，不能评分' });
    }
    if (record.removed === 'yes') {
      return sendJson(res, 400, { error: '这条收藏已经取消，不能评分' });
    }

    const kind = kindOf(record);

    try {
      // 旧标签要在写之前取：评分也是收藏标签，setBookmarkRating 会就地改它
      const oldBookmarkTags = [...(record.bookmark_tags ?? [])];
      const result = await withBookmarkLock(() =>
        setBookmarkRating({
          client: state.client,
          docs: state.docs,
          kind,
          pid,
          rating,
          source: record.source,
          drop: String(body.drop ?? ''),
        }),
      );

      const merged = absorbEditResult(record, result, oldBookmarkTags);

      return sendJson(res, 200, {
        ok: true,
        pid,
        rating: result.rating,
        tags: result.tags,
        moved: result.moved,
        id: result.id,
        source: result.source,
        record: decorate(merged),
      });
    } catch (err) {
      // 标签满了不是错误，是需要用户做一个选择：把当前的标签列表原样带回去
      if (err instanceof BookmarkTagsFullError) {
        return sendJson(res, 409, {
          error: err.message,
          code: err.code,
          tags: err.tags,
          rating: err.rating,
        });
      }
      return sendJson(res, 502, { error: err.message });
    }
  }

  // 批量入队：前端滚动时把视口内未下载的作品扔进来
  // 注意必须精确匹配 —— 用 startsWith 会把 /api/enqueue-all 也拦下来，
  // 导致「一键下载全部」一直报「缺少 pids」
  if ((url === '/api/enqueue' || url.startsWith('/api/enqueue?')) && req.method === 'POST') {
    const body = await readBody(req);
    const pids = Array.isArray(body.pids) ? body.pids : [];
    if (pids.length === 0) return sendJson(res, 400, { error: '缺少 pids' });
    if (pids.length > 500) return sendJson(res, 400, { error: '一次最多 500 个' });

    // 滚动只看封面：插画排「第 0 页」，小说排「正文 + 封面」——
    // 可见即下载的语义就是这两样都补齐
    const novelPids = pids.filter((raw) => state.byPid.get(String(raw))?.type === 'novel');
    const novelSet = new Set(novelPids.map((raw) => String(raw)));
    const pagePids = pids.filter((raw) => !novelSet.has(String(raw)));

    const pagesResult = enqueuePages(pagePids, { mode: 'first' });
    const novelResult = enqueueNovels(novelPids, { withText: true });
    return sendJson(res, 200, {
      added: pagesResult.added + novelResult.added,
      blocked: pagesResult.blocked ?? novelResult.blocked ?? null,
      queue: queueSnapshot(),
    });
  }

  // 队列状态：前端轮询这个来更新卡片
  if (url.startsWith('/api/queue/clear')) {
    // 清空要把两条车道都清 —— 只清一条的话，快速车道那一半会继续跑
    const dropped = [...queue.pending.splice(0), ...queue.pendingFast.splice(0)];
    let droppedOrig = 0;
    for (const task of dropped) {
      if (task.version === 'orig') droppedOrig += 1;
      queue.queued.delete(task.key);
      queue.pageCount.delete(task.pid);
    }
    // 补原图的账要跟着缩，否则清空队列后进度条会永远停在「进行中」
    if (droppedOrig > 0) {
      queue.origTotal = Math.max(queue.origDone + queue.origFailed, queue.origTotal - droppedOrig);
    }
    return sendJson(res, 200, { cleared: dropped.length, queue: queueSnapshot() });
  }

  if (url.startsWith('/api/queue')) {
    // 轻量快照：只读内存对象，前端 100ms 快轮询用，不走 /api/stats 那套全量统计
    return sendJson(res, 200, {
      ...queueSnapshot(),
      encode: encodeSnapshot(),
      mediaJob: pickMaintJob(),
      ugoira: ugoiraSnapshot(),
      sync: syncSnapshot(),
    });
  }

  // 跳过本轮的随机休息（界面横幅上的「立即继续」）
  if (url.startsWith('/api/pacer/skip') && req.method === 'POST') {
    if (!state.pacer) return sendJson(res, 503, { error: '节奏控制器未初始化' });
    const result = state.pacer.skip();
    return sendJson(res, 200, { ...result, pacer: state.pacer.status(), queue: queueSnapshot() });
  }

  // 解除「过度访问警告」的禁令（界面横幅上的按钮走这里）
  if (url.startsWith('/api/guard/resume') && req.method === 'POST') {
    if (!state.guard) return sendJson(res, 503, { error: '守卫未初始化' });
    const before = state.guard.status();
    await state.guard.resume();
    console.log(`[防封号] 用户手动解除了禁令（原警告 ${before.warnedAt ?? '无'}）`);
    return sendJson(res, 200, { ok: true, guard: state.guard.status() });
  }

  // 统计：给下载管理器用的总览。作品数和页数各算一套 ——
  // 「已下载 120 个作品」和「已下载 300 / 4200 页」是两回事，后者才反映真实进度。
  if (url === '/api/sync/start' && req.method === 'POST') {
    const body = await readBody(req);
    if (syncJob.running) return sendJson(res, 409, { error: '同步已经在跑了' });
    if (artistJob.running) return sendJson(res, 409, { error: '作者抓取正在跑，等它结束再同步收藏' });
    if (followsJob.running) return sendJson(res, 409, { error: '关注列表正在更新，等它结束再同步收藏' });

    const channels = buildChannels(state.config, {
      novelOnly: Boolean(body.novelOnly),
      illustOnly: Boolean(body.illustOnly),
      publicOnly: Boolean(body.publicOnly),
      privateOnly: Boolean(body.privateOnly),
    });
    if (channels.length === 0) return sendJson(res, 400, { error: '没有需要同步的收藏类型' });

    const full = Boolean(body.full);
    const dryRun = Boolean(body.dryRun);

    try {
      await state.guard.assertAllowed();
    } catch (err) {
      return sendJson(res, 409, { error: err.message });
    }

    Object.assign(syncJob, {
      running: true,
      stopRequested: false,
      full,
      dryRun,
      startedAt: Date.now(),
      finishedAt: 0,
      current: '',
      channels: channels.map((channel) => channel.label),
      page: 0,
      fetched: 0,
      serverTotal: 0,
      added: 0,
      removed: 0,
      changed: 0,
      results: [],
      tagProgress: null,
      warnings: [],
      log: [],
      error: '',
    });

    // 不等它跑完：同步可能十几分钟，接口立刻回，前端轮询 /api/stats 看进度
    void runSyncJob(channels, { full, dryRun });
    return sendJson(res, 202, { sync: syncSnapshot() });
  }

  if (url === '/api/sync/stop' && req.method === 'POST') {
    if (!syncJob.running) return sendJson(res, 200, { sync: syncSnapshot() });
    syncJob.stopRequested = true;
    syncLog('收到停止请求，等这一页走完');
    return sendJson(res, 200, { sync: syncSnapshot() });
  }

  /* ── 作者作品抓取 ──────────────────────────────────────────
   * GET  /api/artist-fetch/preview?sources,types,followed?   两种范围的作者数
   * POST /api/artist-fetch/start  { mode, skipHours, artist_id? | all? | sources,types,followed? }
   * POST /api/artist-fetch/stop
   * GET  /api/artist-fetch/status
   *
   * mode 只有 full 与 incremental 两种：incremental 遇到从没抓过的作者会自动按全量走
   * （见 src/artist-fetch.mjs 的 resolveMode），所以界面上不需要第三个「自动」按钮。
   */
  if (url.startsWith('/api/artist-fetch/preview')) {
    const all = [...state.artists.keys()].filter((id) => id !== '0').length;
    const ids = artistIdsForScope(scopeOf(params), { followed: params.get('followed') === '1' });
    return sendJson(res, 200, { filtered: ids.length, all });
  }

  if (url === '/api/artist-fetch/start' && req.method === 'POST') {
    let body;
    try {
      body = await readBody(req);
    } catch {
      return sendJson(res, 400, { error: '请求体不是合法 JSON' });
    }

    if (artistJob.running) return sendJson(res, 409, { error: '作者抓取已经在跑了' });
    if (syncJob.running) return sendJson(res, 409, { error: '收藏同步正在跑，等它结束再抓作者' });
    if (followsJob.running) return sendJson(res, 409, { error: '关注列表正在更新，等它结束再抓作者' });

    const mode = body?.mode === 'full' ? 'full' : 'incremental';
    const skipHours = Math.max(0, Number(body?.skipHours) || 0);

    let artistIds = [];
    if (body?.artist_id) {
      artistIds = [String(body.artist_id)];
    } else if (body?.all) {
      artistIds = [...state.artists.keys()].filter((id) => id !== '0');
    } else {
      const scope = scopeOf(
        new URLSearchParams({ sources: String(body?.sources ?? ''), types: String(body?.types ?? '') }),
      );
      // 「只看关注」是左栏筛选的一部分，弹窗里的计数就得和这里同一批人
      artistIds = artistIdsForScope(scope, { followed: Boolean(body?.followed) });
    }

    if (artistIds.length === 0) return sendJson(res, 400, { error: '当前筛选下没有作者' });

    try {
      await state.guard.assertAllowed();
    } catch (err) {
      return sendJson(res, 409, { error: err.message });
    }

    beginArtistJob(artistIds, { mode, skipHours });
    artistLog(`共 ${artistIds.length} 位作者，${mode === 'full' ? '全量' : '增量'}` + (skipHours > 0 ? `，${skipHours} 小时内抓过的跳过` : ''));

    // 不等它跑完：可能几百位作者、跑上一小时。前端轮询 status 看进度。
    void runArtistFetchJob(artistIds, { mode, skipHours });
    return sendJson(res, 202, { fetch: artistSnapshot() });
  }

  if (url === '/api/artist-fetch/stop' && req.method === 'POST') {
    if (!artistJob.running) return sendJson(res, 200, { fetch: artistSnapshot() });
    artistJob.stopRequested = true;
    artistLog('收到停止请求，当前作者抓完这批就停（它已抓到的内容会整份丢弃）');
    return sendJson(res, 200, { fetch: artistSnapshot() });
  }

  if (url.startsWith('/api/artist-fetch/status')) {
    return sendJson(res, 200, { fetch: artistSnapshot(), auto: autoFetchStatus() });
  }

  /* ── 后台自动抓取的开关 ───────────────────────────────────
   * POST /api/artist-schedule/pause  { paused: true|false }
   *
   * 只影响定时那一轮；手动「抓取作者作品」照旧。暂停状态落 viewer-settings.json，
   * 重启后保持 —— 用户按了暂停就是不想让它自己跑，不该下次开机又冒出来。
   * 暂停时如果正好是自动调度在跑，顺手请它停下（当前作者抓完这批就停，已抓的整份丢弃）。
   */
  if (url === '/api/artist-schedule/pause' && req.method === 'POST') {
    let body;
    try {
      body = await readBody(req);
    } catch {
      return sendJson(res, 400, { error: '请求体不是合法 JSON' });
    }

    autoFetch.paused = Boolean(body?.paused);
    if (autoFetch.paused && artistJob.running && artistJob.auto) {
      artistJob.stopRequested = true;
      artistLog('自动调度已暂停，当前这位作者抓完这批就停');
    }

    await queueSettingsWrite(async () => {
      const { data } = await readViewerSettings();
      await writeViewerSettings({ ...data, autoFetchPaused: autoFetch.paused });
    });

    return sendJson(res, 200, { auto: autoFetchStatus() });
  }

  /* ── 关注列表 ──────────────────────────────────────────────
   * GET  /api/follows        当前账号关注了谁（含最后同步时间）
   * POST /api/follows/sync   开始更新一次（平时由定时器每天补一次）
   * POST /api/follows/stop   停止正在跑的更新（不写入半份列表）
   * 进度在 /api/stats 的 follows 里，左栏轮询直接读。
   */
  if (url === '/api/follows/sync' && req.method === 'POST') {
    if (followsJob.running) return sendJson(res, 409, { error: '关注列表正在更新' });
    if (syncJob.running || artistJob.running) {
      return sendJson(res, 409, { error: '有别的抓取任务在跑，等它结束再更新关注' });
    }
    try {
      await state.guard.assertAllowed();
    } catch (err) {
      return sendJson(res, err.status ?? 500, { error: err.message });
    }
    // 一两分钟的翻页不能堵住这个请求，后台跑，进度走 followsJob
    void syncFollowingList({ log: () => {} }).catch(() => {});
    return sendJson(res, 200, { started: true, ...followsJobSnapshot() });
  }

  if (url === '/api/follows/stop' && req.method === 'POST') {
    if (followsJob.running) followsJob.stopRequested = true;
    return sendJson(res, 200, { ok: true, ...followsJobSnapshot() });
  }

  if (url.startsWith('/api/follows') && req.method === 'GET') {
    return sendJson(res, 200, {
      total: state.follows.size,
      publicCount: state.follows.size - state.privateFollows.size,
      privateCount: state.privateFollows.size,
      syncedAt: state.followsSyncedAt,
      running: followsJob.running,
      error: followsJob.error,
      ids: [...state.follows.keys()],
      privateIds: [...state.privateFollows],
    });
  }

  if (url.startsWith('/api/stats')) {
    // 磁盘上的禁令可能比内存新（手动改过 / 另一个实例写的），先同步进来
    if (state.guard) await state.guard.refresh();

    let allPagesTotal = 0;
    let allPagesDone = 0;

    const sources = SOURCES.map((source) => {
      let total = 0;
      let done = 0;
      let removed = 0;
      let unavailable = 0;
      let pagesTotal = 0;
      let pagesDone = 0;
      let firstMissing = 0; // 一张图都还没有的作品数，用来判断「只下首页」还有没有活干

      for (const record of state.records) {
        if (record.source !== source.key) continue;
        total += 1;
        if (record.removed === 'yes') {
          removed += 1;
          continue;
        }
        if (record.status === 'unavailable') {
          unavailable += 1;
          continue;
        }

        const stats = pageStats(record);
        pagesTotal += stats.total;
        pagesDone += stats.have;
        if (stats.have >= stats.total) done += 1;
        // 小说没有图片，不参与批量下首页
        if (record.type !== 'novel' && stats.have === 0) firstMissing += 1;
      }

      allPagesTotal += pagesTotal;
      allPagesDone += pagesDone;

      return {
        key: source.key,
        label: source.label,
        total,
        done,
        removed,
        unavailable,
        missing: total - done - removed - unavailable,
        firstMissing,
        pages: { total: pagesTotal, done: pagesDone, missing: pagesTotal - pagesDone },
      };
    });

    return sendJson(res, 200, {
      sources,
      queue: queueSnapshot(),
      verify: verifyState,
      records: state.records.length,
      downloaded: state.imageIndex.size,
      guard: state.guard ? state.guard.status() : null,
      convert: convertSnapshot(),
      sync: syncSnapshot(),
      ugoira: ugoiraSnapshot(),
      encode: encodeSnapshot(),
      mediaJob: pickMaintJob(),
      desc: descJobSnapshot(),
      profile: profileJobSnapshot(),
      follows: followsJobSnapshot(),
      unavailable: [...state.unavailable],
      pages: { total: allPagesTotal, done: allPagesDone, missing: allPagesTotal - allPagesDone },
      // 落盘状态跟着这个每秒一次的轮询走，前端发现写失败就提示，不用另开通道
      save: state.docs.status(),
    });
  }

  // 把「所有还没下载的」一次性塞进队列
  if (url.startsWith('/api/enqueue-all')) {
    // 范围 = 完整当前筛选（来源 × 类型 × 搜索 × 作者 × 评分 × 标签 × 默认过滤器），
    // 和右栏页数统计、/api/records 共用 selectRecords 这一套口径。
    const { list } = selectRecords(params);
    // mode=first：每个作品只补首张，不给没图的作品排队补简介
    const wantMode = params.get('mode') === 'first' ? 'first' : 'full';
    const pids = [];
    const novelPids = [];
    // 图都齐了、只差简介的作品：不用排下载任务，后台慢慢补（普通通道，别扎堆）
    const descOnly = [];

    for (const record of list) {
      if (record.removed === 'yes') continue;
      if (record.status === 'unavailable') continue;
      if (record.type === 'novel') {
        // 小说没有页：first 只补封面，full 连正文一起补
        const hasText = fs.existsSync(path.join(IMAGES_DIR, `${record.pid}.txt`));
        const hasCover = hasLocalCover(record.pid);
        if (wantMode === 'first' ? hasCover : hasText && hasCover) continue;
        novelPids.push(record.pid);
        continue;
      }
      const stats = pageStats(record);
      const hasDesc = hasDescription(record.pid, record);

      if (wantMode === 'first') {
        // 已经有任意一页就等于「首张已下」，不用再排
        if (stats.have > 0) continue;
      } else if (stats.have >= stats.total) {
        if (!hasDesc) descOnly.push(String(record.pid));
        continue;
      }

      pids.push(record.pid);
    }

    const pagesResult = enqueuePages(pids, { mode: wantMode, retryFailed: true });
    const novelResult = enqueueNovels(novelPids, { withText: wantMode !== 'first', retryFailed: true });
    const added = pagesResult.added + novelResult.added;
    const blocked = pagesResult.blocked ?? novelResult.blocked ?? null;

    // 简介不是「页」，单独顺着补；同一件作品已经抓过就跳过（内部有去重与空值记忆）
    if (descOnly.length > 0) {
      void (async () => {
        for (const pid of descOnly) await ensureDescription(pid, { fast: false }).catch(() => {});
      })();
    }

    return sendJson(res, 200, {
      candidates: pids.length + novelPids.length + descOnly.length,
      added,
      mode: wantMode,
      blocked,
      queue: queueSnapshot(),
    });
  }

  // 手动触发全量完整性校验
  if (url.startsWith('/api/verify')) {
    if (!verifyState.running) runVerify();
    return sendJson(res, 202, verifyState);
  }

  // 点开作品：把「这一件里还没下的每一页」各建一条任务，整批插到快速车道队头。
  //
  // 以前这里是「排完队原地等，等整个作品下完才回」，看着就像一个包含多页的大任务；
  // 现在只负责排队，立刻返回 —— 进度由 /api/queue 那个面板照常显示，
  // 哪一页落了盘由快照里的 donePages 告诉前端。
  if (url.startsWith('/api/download') && req.method === 'POST') {
    const body = await readBody(req);
    const pid = String(body.pid ?? '');
    if (!pid) return sendJson(res, 400, { error: '缺少 pid' });

    const record = state.byPid.get(pid);
    if (!record) return sendJson(res, 404, { error: '记录不存在' });
    if (record.status === 'unavailable') {
      return sendJson(res, 400, { error: '作品已失效，无法下载' });
    }

    const guardMessage = (blocked) =>
      blocked === 'guard'
        ? '检测到 pixiv 的过度访问警告，下载已停用。确认风险后可点顶部的「恢复运行」解除。'
        : '今日下载额度已用完，明天会自动恢复，或调大 config.json 里 guard.dailyFileLimit。';

    // 动图只有一整包：一个 zip 就是一条任务
    if (record.type === 'ugoira') {
      if (state.imageIndex.get(pid)?.video) return sendJson(res, 200, { status: 'already', total: 1 });
      const queued = enqueueUgoira([pid], { priority: true });
      if (queued.blocked) return sendJson(res, 429, { error: guardMessage(queued.blocked) });
      return sendJson(res, 202, { status: 'queued', added: queued.added, total: 1 });
    }

    const total = Math.max(1, Number(record.pages) || 1);
    const missing = [];
    for (let page = 0; page < total; page += 1) {
      if (pageHas(pid, page, 'auto')) continue;
      // 已经下完、正在编码队列里等压的：不缺「下载」，只缺压缩 —— 把它往前挪，别再下一遍
      if (pageQueuedForEncode(pid, page, 'auto')) {
        promoteEncodeTask(pid, page);
        continue;
      }
      missing.push(page);
    }
    if (missing.length === 0) return sendJson(res, 200, { status: 'already', total });

    // 用户点开作品就是一次明确的重试：之前排过失败的那些页也要重排，
    // 否则一次网络抖动就把这几页永久挡住了
    const queued = enqueuePages([pid], { priority: true, head: true, pages: missing, retryFailed: true });
    if (queued.blocked) return sendJson(res, 429, { error: guardMessage(queued.blocked) });

    return sendJson(res, 202, { status: 'queued', added: queued.added, total });
  }

  return sendJson(res, 404, { error: 'unknown api' });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

async function serveImage(req, res, url, kind) {
  const match = url.match(/^\/api\/(thumb|full)\/(\d+)\/(\d+)/);
  if (!match) return sendJson(res, 400, { error: 'bad image path' });

  const [, , pid, pageText] = match;
  const page = Number(pageText);

  if (kind === 'thumb') {
    // 只有一档 512；旧的 ?w= 参数继续接受但忽略
    try {
      const picked = await pickThumb(pid, page);
      if (!picked) return sendJson(res, 404, { error: '尚无原图' });
      return sendFile(res, picked.filePath, picked.contentType, 'public, max-age=604800');
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  // 大图：默认原图优先；显式要某一版而本地没有时，按需补那一版（第 16 条）
  try {
    const want = searchParams(url).get('v'); // 'orig' | 'compressed' | null

    if (want === 'orig') {
      const resolved = state.media?.resolve(pid, page);
      if (resolved?.origPath) {
        return sendFile(res, resolved.origPath, contentTypeOfPath(resolved.origPath), 'public, max-age=604800');
      }
      // 用户明确要原图：缺就下，别偷偷退回压缩版
      const filePath = await ensurePage(pid, page, 'orig');
      if (!filePath) return sendJson(res, 404, { error: '这一页拿不到原图' });
      return sendFile(res, filePath, contentTypeOfPath(filePath), 'public, max-age=604800');
    }

    if (want === 'compressed') {
      const resolved = state.media?.resolve(pid, page);
      if (resolved?.avifPath) {
        return sendFile(res, resolved.avifPath, 'image/avif', 'public, max-age=604800');
      }
      // 有原图就现压一份；没有原图才退回下载压缩版
      if (resolved?.hasOriginal) {
        const filePath = await compressPage(pid, page, Number(state.config?.download?.avifQuality) || 50);
        return sendFile(res, filePath, 'image/avif', 'public, max-age=604800');
      }
      const filePath = await ensurePage(pid, page, 'avif');
      if (!filePath) return sendJson(res, 404, { error: '这一页拿不到压缩版' });
      return sendFile(res, filePath, 'image/avif', 'public, max-age=604800');
    }

    // 没指定版本：原图优先，其次压缩版，都没有就按 keepOriginal 决定下哪版
    const resolved = state.media?.resolve(pid, page);
    if (resolved?.origPath) {
      return sendFile(res, resolved.origPath, contentTypeOfPath(resolved.origPath), 'public, max-age=604800');
    }
    if (resolved?.avifPath) {
      return sendFile(res, resolved.avifPath, 'image/avif', 'public, max-age=604800');
    }

    const version = state.config?.download?.keepOriginal ? 'orig' : 'avif';
    const filePath = await ensurePage(pid, page, version);
    if (!filePath) return sendJson(res, 404, { error: '这一页拿不到（作品已失效或页数不存在）' });
    return sendFile(res, filePath, contentTypeOfPath(filePath), 'public, max-age=604800');
  } catch (err) {
    return sendJson(res, 502, { error: err.message });
  }
}

function serveStatic(req, res, url) {
  const clean = url.split('?')[0];
  const name = clean === '/' ? 'index.html' : clean.slice(1);

  // 白名单 + 防穿越：只允许 web 目录下的纯文件名
  if (!/^[\w.-]+$/.test(name)) {
    res.writeHead(400);
    res.end('bad path');
    return;
  }

  const filePath = path.join(WEB_DIR, name);
  if (!filePath.startsWith(WEB_DIR + path.sep)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end('not found');
    return;
  }

  const ext = path.extname(name).toLowerCase();
  sendFile(res, filePath, CONTENT_TYPES[ext] ?? 'application/octet-stream');
}

const server = http.createServer(async (req, res) => {
  try {
    const url = req.url ?? '/';

    if (url.startsWith('/api/thumb/') || url.startsWith('/api/full/')) {
      const kind = url.startsWith('/api/thumb/') ? 'thumb' : 'full';
      return await serveImage(req, res, url, kind);
    }

    if (url.startsWith('/api/video/')) return serveVideo(req, res, url);
    if (url.startsWith('/api/ugoira/poster/')) return await serveUgoiraPoster(res, url);

    if (url.startsWith('/api/')) {
      return await handleApi(req, res, url);
    }

    return serveStatic(req, res, url);
  } catch (err) {
    console.error('请求处理失败:', err);
    if (!res.headersSent) sendJson(res, 500, { error: err.message });
  }
});

function listen(port, attempt = 0) {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && attempt < 20) {
      listen(port + 1, attempt + 1);
    } else {
      console.error('启动失败:', err.message);
      process.exit(1);
    }
  });
  server.listen(port, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${port}`;
    console.log(`服务已启动: ${url}`);
    instanceLock?.setPort(port);
    // 机器可读的握手行：端口可能因占用自动 +1，launcher（PLAN 11.4）不许自己拼 URL，
    // 只认这一行。改格式就等于改契约，两边要一起改。
    console.log(`[launch] url=${url}`);
    // 托盘按这一行决定「打开前端」用哪种方式；配置里改了会再补发一次
    console.log(`[launch] browser=${state.config?.launch?.browser ?? 'edge-app'}`);
    // 同一行的道理：托盘的「打开前端」要在 C# 里自己拼参数，也得知道要不要最大化
    console.log(`[launch] maximize=${state.config?.launch?.maximized === false ? '0' : '1'}`);
    if (!process.argv.includes('--no-open')) openBrowser(url);
  });
}

function findEdge() {
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  return candidates.find((p) => fs.existsSync(p));
}

/**
 * 某一页在本地对应的文件：先找压缩版，再找原图目录里任意扩展名。
 * 第 16 条落地后原图会是 images/orig/<pid>_p<n>.<ext>，扩展名不固定，所以得扫目录。
 */
function findMediaFile(pid, page) {
  const safePid = String(pid ?? '').replace(/[^\d]/g, '');
  const safePage = Math.max(0, Number(page) || 0);
  if (!safePid) return null;

  const resolved = state.media?.resolve(safePid, safePage);
  if (resolved?.avifPath) return { filePath: resolved.avifPath, kind: 'compressed' };
  if (resolved?.origPath) return { filePath: resolved.origPath, kind: 'original' };

  // 兜底：索引没记到的老文件
  const avif = path.join(IMAGES_DIR, `${safePid}_p${safePage}.avif`);
  if (fs.existsSync(avif)) return { filePath: avif, kind: 'compressed' };

  const origDir = path.join(IMAGES_DIR, 'orig');
  const prefix = `${safePid}_p${safePage}.`;
  try {
    for (const name of fs.readdirSync(origDir)) {
      if (name.startsWith(prefix)) return { filePath: path.join(origDir, name), kind: 'original' };
    }
  } catch {
    /* 还没有 orig 目录 */
  }

  // 动图没有页码，右键要的是视频本身（没编码时才退回 zip）
  const video = path.join(IMAGES_DIR, `${safePid}_ugoira.mp4`);
  if (fs.existsSync(video)) return { filePath: video, kind: 'video' };
  const zip = path.join(IMAGES_DIR, `${safePid}_ugoira.zip`);
  if (fs.existsSync(zip)) return { filePath: zip, kind: 'archive' };

  return null;
}

function findChrome() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA ?? '', 'Google/Chrome/Application/chrome.exe'),
  ];
  return candidates.find((p) => p && fs.existsSync(p));
}

/**
 * 应用窗口（edge-app / chrome-app）的启动参数。
 *
 * 抽出来是因为托盘 launcher 里有一份同样的拼法（launcher/PERView.cs: OpenFrontEnd），
 * 两边参数顺序改了要一起改。
 *
 * 别再往这里加 `--start-maximized`：实测（2026-12-09）Chromium 对 `--app` 窗口直接忽略它，
 * 传了也白传。最大化现在由启动器在窗口出来后用 Win32 ShowWindow 做，node 侧只负责发
 * `[launch] maximize=` 告诉它开没开。
 *
 * `--window-size` 只影响第一次出现在盘上的尺寸：应用窗口会记住上次的尺寸/位置，
 * 那玩意优先级比它高。
 */
function buildAppArgs(url) {
  return [`--app=${url}`, '--window-size=1500,950'];
}

/**
 * 按 launch.browser 打开前端：
 *   edge-app / chrome-app  无地址栏的应用窗口（看着像独立程序）
 *   default                系统默认浏览器的普通标签页
 *   none                   只起服务，用户自己开
 */
function openBrowser(url) {
  const mode = state.config?.launch?.browser ?? 'edge-app';

  if (mode === 'none') {
    console.log(`浏览器：none，请手动打开 ${url}`);
    return;
  }

  if (mode === 'default') {
    // 复用上面的实现：rundll32 不经过 cmd 解析，URL 里的特殊字符不会被当成命令
    openInDefaultBrowser(url);
    console.log('已在默认浏览器中打开。');
    return;
  }

  const isChrome = mode === 'chrome-app';
  const exe = isChrome ? findChrome() : findEdge();
  if (!exe) {
    console.log(`没找到 ${isChrome ? 'Chrome' : 'Edge'}，请手动打开 ${url}`);
    return;
  }
  // 动作行：启动器收到这行就开始等应用窗口出来，好让它在 C# 侧用 Win32 最大化
  // （Chromium 的 --start-maximized 对 --app 窗口无效）。必须打在 spawn 之前 ——
  // 窗口可能几百毫秒后就出现，反了就等不到。
  // 只在实际开窗时打：`--no-open`（托盘重启那一路）不会走到这里。
  console.log('[launch] opening=app');
  spawn(exe, buildAppArgs(url), {
    detached: true,
    stdio: 'ignore',
  }).unref();
  console.log('已在应用窗口中打开。');
}

/* ── 优雅退出（PLAN 11.5） ────────────────────────────────
 * 三个触发源：控制台 Ctrl+C（SIGINT）、stdin 收到 `shutdown` 一行（launcher 用）、
 * stdin EOF（父进程死了，管道关闭 —— 顺带治「关掉窗口 node 还在跑」的孤儿问题）。
 *
 * 不新增 HTTP 接口：退出这种能力不该暴露在本地端口上，任何网页都能 POST 到 127.0.0.1。
 * 跨进程退出也不用 SIGINT：Windows 上别的进程发 SIGINT 会被忽略，实际是 TerminateProcess。
 */
let shuttingDown = false;

async function gracefulShutdown(reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[launch] shutting-down (${reason})`);

  // 1. 不再领新任务。排队中的直接丢弃，在途的（每条车道一个）等它自己跑完。
  syncJob.stopRequested = true;
  if (state.convert?.running) state.convert.stopRequested = true;
  const dropped = [...queue.pending.splice(0), ...queue.pendingFast.splice(0)];
  // 编码队列里还没开始的也一并放掉，等待中的接口会拿到「正在退出」
  encodeJob.stopRequested = true;
  for (const task of encodeQueue.splice(0)) {
    encodeJob.total = Math.max(0, encodeJob.total - 1);
    // 下载队列借道进来的任务会留下临时原图，退出前顺手清掉
    task.onDrop?.();
    for (const waiter of task.waiters) waiter.reject?.(new Error('正在退出'));
  }
  for (const key of [...queue.queued.keys()]) {
    if (!queue.actives.has(key)) queue.queued.delete(key);
  }
  if (dropped.length > 0) console.log(`[launch] 丢弃 ${dropped.length} 个待办`);

  // 2. 解除 pacer 的等待，否则「优雅退出」可能干等几十分钟。
  //    只解除等待，不打断正在压制的 magick —— 那一步直接写目标 .avif，半途被杀会留破图。
  try {
    state.pacer?.skip?.();
  } catch {
    /* 节奏器没建好也无所谓，退出优先 */
  }

  // 3. 等在途任务落地。上限 20 秒：真卡住了也不能一直不退。
  const deadline = Date.now() + 20000;
  while (queue.actives.size > 0 && Date.now() < deadline) {
    await sleep(100);
  }
  if (queue.actives.size > 0) {
    console.log(`[launch] 还有 ${queue.actives.size} 个任务没跑完，等超时了，直接退`);
  }

  // 4. 内存里还没落盘的改动先写掉，再关库。正常情况下此刻是干净的（改完就写），
  //    这一步是给「刚才那次写失败、还在等重试」留的兜底。
  try {
    await state.docs.flushAll();
    state.docs.stop();
    state.db?.close();
  } catch {
    /* 写不进去也不能挡着退出 */
  }

  // 5. 关服务器。keep-alive 连接可能连着不放，所以自己也压一个上限。
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 3000);
    server.close(() => {
      clearTimeout(timer);
      resolve();
    });
  });

  // 6. 握手行：「软退」和「崩溃」在 launcher 那边必须能区分开
  console.log('[launch] bye');
  process.exit(0);
}

/**
 * stdin 是不是「管道」。只在管道上启用 shutdown 通道：
 * 空设备（NUL / /dev/null，stdio:'ignore' 就是它）会立刻 EOF，监听 end 会让服务刚起来就退。
 *
 * 不能用 isFIFO()：Windows 的匿名管道 fstat 出来四个判断全是 false（mode 0x1），
 * 所以改成排除法 —— 控制台（TTY）、普通文件、字符设备（空设备）、块设备都不算管道。
 */
function stdinIsPipe() {
  try {
    if (process.stdin.isTTY) return false;
    const st = fs.fstatSync(0);
    return !st.isFile() && !st.isCharacterDevice() && !st.isBlockDevice() && !st.isSocket();
  } catch {
    return false;
  }
}

function setupExitHandlers() {
  process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));

  if (!stdinIsPipe()) return;

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    const lines = String(chunk).split(/\r?\n/);
    if (lines.some((line) => line.trim() === 'shutdown')) void gracefulShutdown('stdin');
  });
  process.stdin.on('end', () => void gracefulShutdown('stdin-eof'));
  process.stdin.on('error', () => void gracefulShutdown('stdin-error'));
  process.stdin.resume();
}

/* ── 多账号 ──────────────────────────────────────────────────
 * 收藏 JSON、标签组、标签缓存按账号分目录（data/<uid>/、.cache/<uid>/）；
 * images/ 按 pid 存图，跨账号天然共用；守卫额度也共用一个账本。
 * 账号库本身由 src/accounts.mjs 管，这里只负责「启动时定下来、切换时换过去」。
 */

/** 旧版单账号布局的 cookie 来源：config.cookie 优先，其次 cookieFile。 */
async function readLegacyCookie() {
  const inline = normalizeCookieText(state.config?.cookie ?? '');
  if (inline) return inline;

  const file = path.join(ROOT, state.config?.cookieFile ?? '.secrets/cookies.txt');
  try {
    return normalizeCookieText(await fsp.readFile(file, 'utf8'));
  } catch {
    return '';
  }
}

/**
 * 识别账号的超时上限。
 *
 * 第一次建库要联网认人，但**启动不能一直等**：代理挂了、pixiv 慢、断网时，
 * resolveUserId 内部会先试接口再试首页 HTML，两段超时叠起来能到一分钟以上，
 * 期间界面根本打不开。超过这个时间就退回旧版 data/ 布局（数据不动），下次再试。
 */
const ACCOUNT_PROBE_TIMEOUT_MS = 15000;

function withTimeout(promise, ms, message) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** 用给定 cookie 探测 uid 与昵称。失败或超时都抛错，由调用方决定怎么降级。 */
async function probeAccount(client) {
  return withTimeout(
    (async () => {
      const uid = String(await client.resolveUserId());
      let name = uid;
      try {
        const body = await client.ajax(`/ajax/user/${uid}`, { lang: 'zh' }, { fast: true });
        name = String(body?.name ?? body?.userId ?? uid).trim() || uid;
      } catch {
        // 昵称只是装饰，拿不到就退回 uid
      }
      return { uid, name };
    })(),
    ACCOUNT_PROBE_TIMEOUT_MS,
    '识别账号超时',
  );
}

/**
 * 启动时把「当前用哪个账号、数据在哪个目录」定下来。
 *
 * 三种情况：
 *   1. 账号库里有选中项 → 直接用；
 *   2. 没有账号库，但能读到 cookie → 探一次 uid，建库，并把旧版平铺的数据归位；
 *   3. 连 cookie 都没有 → 退回旧版 data/ 布局（不报错，界面照常能看已下载的图）。
 *
 * 第 2 步探测失败（离线 / cookie 失效）也走第 3 种：宁可先用旧布局，
 * 也不能因为一次网络抖动把数据目录指到错误的地方。
 */
async function initAccounts() {
  const doc = await readAccounts(ROOT);
  let current = doc.accounts.find((item) => item.uid === doc.current) ?? null;

  if (!current) {
    const legacyCookie = await readLegacyCookie();
    if (!legacyCookie) {
      state.accounts = doc;
      console.log('  账号：未配置 cookie，使用旧版 data/ 布局');
      return;
    }

    state.client.setCredentials({ cookie: legacyCookie, userId: state.config.userId ?? '' });

    let probe;
    try {
      probe = await probeAccount(state.client);
    } catch (err) {
      state.accounts = doc;
      console.log(`  账号：自动识别失败（${err.message}），暂用旧版 data/ 布局`);
      return;
    }

    const known = doc.accounts.find((item) => item.uid === probe.uid);
    if (known) {
      current = known;
      known.cookie = legacyCookie;
    } else {
      current = { uid: probe.uid, name: probe.name, cookie: legacyCookie };
      doc.accounts.push(current);
    }
    doc.current = current.uid;
    await writeAccounts(ROOT, doc);
  }

  state.accounts = doc;
  state.uid = current.uid;
  state.dataDir = userPaths(ROOT, current.uid).dataDir;
  applyUserDataDir(state.config, ROOT, current.uid);
  await ensureUserDirs(ROOT, current.uid);
  state.client.setCredentials({ cookie: current.cookie, userId: current.uid });
  console.log(
    `  账号：${current.name}（uid ${current.uid}） → ${path.relative(ROOT, state.dataDir)}`,
  );

  // 第一次启用多账号：把平铺在 data/ 与 .cache/ 根下的旧文件归位。只搬一次，
  // 搬完（且没有遗留）才打标记；中途失败下次启动会接着搬。
  if (!doc.legacyMigrated) {
    const result = await migrateLegacyData(ROOT, current.uid, (text) =>
      console.log(`  [迁移] ${text}`),
    );
    if (result.moved.length > 0) {
      console.log(
        `  [迁移] ${result.moved.length} 个文件已归位到 ${path.relative(ROOT, result.dataDir)}`,
      );
    }
    if (result.remaining === 0) {
      doc.legacyMigrated = true;
      await writeAccounts(ROOT, doc);
    }
  }
}

/** 账号列表的对外形态（不含 cookie）。 */
function accountSummary() {
  const current = state.accounts.current || state.uid;
  return {
    current,
    uid: state.uid,
    accounts: state.accounts.accounts.map((item) => ({
      uid: item.uid,
      name: item.name,
      current: item.uid === current,
      // Cookie 失效标记：由真实请求的鉴权结果维护（见 noteAccountAuth），重启后仍保留
      invalid: Boolean(item.invalid),
      invalidAt: Number(item.invalidAt) || 0,
    })),
  };
}

/**
 * 记一次鉴权结果。只在状态真的翻转时写盘，避免每个成功请求都去碰账号库。
 */
let authFlagTail = Promise.resolve();

function applyAuthFlag(uid, ok) {
  const account = state.accounts.accounts.find((item) => item.uid === uid);
  if (!account) return;

  const invalid = !ok;
  if (Boolean(account.invalid) === invalid) return;

  account.invalid = invalid;
  account.invalidAt = invalid ? Date.now() : 0;

  if (invalid) {
    console.log(`[账号] ${account.name} 的 Cookie 已失效，请到右上角账号菜单更新`);
  }

  authFlagTail = authFlagTail
    .then(() => writeAccounts(ROOT, state.accounts))
    .catch(() => {});
}

/**
 * 把一次请求的鉴权结果记到「当前账号」头上。
 *
 * 只认 client.userId 与 state.uid 一致的响应：切换账号时可能有旧请求迟到，
 * 不能把上一个账号的失败算到新账号头上。
 */
function noteAccountAuth(ok) {
  const uid = state.client?.userId;
  if (!uid || uid !== state.uid) return;
  applyAuthFlag(uid, ok);
}

/**
 * 后台验一次当前账号还能不能用。结果不直接返回，而是落到账号库与内存，
 * 前端稍后再拉一次列表就能看到标记。
 *
 * 用临时 client 而不是主 client：这样结果和发起时的 uid 绑在一起，
 * 中途切账号也不会张冠李戴。30 秒内不重复踢，避免反复开菜单反复请求 pixiv。
 */
let accountAuthCheck = null;
let lastAuthCheckAt = 0;

function checkCurrentAccountAuth() {
  const uid = state.uid;
  if (!uid || accountAuthCheck) return;
  if (Date.now() - lastAuthCheckAt < 30000) return;

  const account = state.accounts.accounts.find((item) => item.uid === uid);
  if (!account) return;

  lastAuthCheckAt = Date.now();

  const checker = new PixivClient({
    cookie: account.cookie,
    proxy: state.config.proxy,
    limiter: state.client.limiter,
    userId: uid,
    onAuthState: (status) => {
      // 已经切到别的账号了，这次结果作废
      if (state.uid !== uid) return;
      applyAuthFlag(uid, status === 'ok');
    },
  });

  accountAuthCheck = checker
    .ajax('/ajax/user/extra', { lang: 'zh' }, { fast: true })
    .catch(() => {})
    .finally(() => {
      accountAuthCheck = null;
    });
}

/** 切账号前检查有没有正在跑的任务 —— 有就拒绝，免得写回时两套数据串了。 */
function accountSwitchBlocked() {
  if (queue.queued.size > 0 || queue.running) return '还有下载任务在跑或排队';
  if (syncJob.running) return '收藏同步正在运行';
  if (state.convert?.running) return '批量转换标签正在运行';
  if (encodeJob.running || encodeQueue.length > 0) return '编码队列还有任务';
  if (mediaJob.running) return '媒体维护正在运行';
  return '';
}

/**
 * 切到另一个账号：热换 cookie + uid，重读数据与标签组，images 索引不动（共用）。
 * 不走重启 —— 用户点在右上角就该立刻看到另一个账号的收藏。
 */
async function switchAccount(uid) {
  const doc = state.accounts;
  const target = doc.accounts.find((item) => item.uid === String(uid));
  if (!target) {
    const err = new Error('没有这个账号');
    err.status = 404;
    throw err;
  }

  const blocked = accountSwitchBlocked();
  if (blocked) {
    const err = new Error(blocked);
    err.status = 409;
    throw err;
  }

  // 切之前先把旧账号没写完的写下去。晚一步 dataDir 就变了，这些改动会跟着
  // 新账号的路径落盘 —— 等于把 A 的收藏写进 B 的文件。
  await state.docs.flushAll();

  state.client.setCredentials({ cookie: target.cookie, userId: target.uid });
  state.uid = target.uid;
  // 新账号第一次开菜单要能立刻验一次，别被上一个账号的冷却时间挡住
  lastAuthCheckAt = 0;
  state.dataDir = userPaths(ROOT, target.uid).dataDir;
  applyUserDataDir(state.config, ROOT, target.uid);
  await ensureUserDirs(ROOT, target.uid);

  doc.current = target.uid;
  await writeAccounts(ROOT, doc);
  state.accounts = doc;

  // 上一个账号的内存痕迹要清掉：失效标记、批量转换快照、失败账与「最近完成」
  // 都是跟这一套收藏走的，串到另一个账号会让卡片莫名显示失败或已下载。
  state.unavailable.clear();
  state.convert = null;
  queue.failed.clear();
  queue.recentDone.splice(0);
  queue.donePages.splice(0);
  // 内存里的文档整批换掉：新账号少一份文件时，不能把旧账号那份留着顶上
  state.docs.clear();
  // 换账号后：筛选缓存、组并集缓存都不能再用了（组 id 可能同名不同人）
  invalidateSelectCache();
  state.tagIndex.clearGroups();

  await loadRecords();
  // 关注是账号维度的：换人之后必须换一份，否则「只看关注」会把上个账号的人算进来
  await loadFollowsIntoState();
  // 标签组跟着账号走，但存在共用的库里（tag_groups.account），不再有单独的文件
  state.tagGroups = createTagGroupStore({
    db: state.db,
    account: state.uid,
    log: (text) => console.log(`  [标签组] ${text}`),
  });

  console.log(
    `[账号] 已切换到 ${target.name}（uid ${target.uid}），${state.records.length} 条记录`,
  );
  return accountSummary();
}

async function main() {
  // 单实例：必须在碰数据库和 images/ 之前。两个进程同时写同一份
  // data/PERView.db 和同一批文件，会真的把数据写乱。
  const lock = await acquireInstanceLock();
  if (!lock.ok) {
    console.error(formatBusyMessage(lock.info));
    process.exit(3);
  }
  instanceLock = lock;

  await fsp.mkdir(THUMB_DIR, { recursive: true });
  await fsp.mkdir(TMP_DIR, { recursive: true });
  await fsp.mkdir(ORIG_DIR, { recursive: true });

  // 数据库：收藏 / 作品 / 作者 / 媒体索引的唯一落盘处。
  // 必须赶在建媒体索引之前打开 —— 索引现在存在库里（以前是 images/media.json）。
  // 库不存在时**不在启动里偷偷从 JSON 建库** —— 迁移是显式动作，跑
  // `npm run migrate:sqlite`。这里只把话说清楚，别让人对着一屏空列表发懵。
  try {
    state.db = openDb(dbPath(ROOT), { create: false });
  } catch (err) {
    console.error(`\n找不到数据库：${path.relative(ROOT, dbPath(ROOT))}`);
    console.error('  先把 data/ 里的收藏 JSON 导进来：npm run migrate:sqlite');
    console.error(`  （${err.message}）\n`);
    process.exit(1);
  }
  state.dbWriter = createWriter(state.db);

  // 媒体索引：整份从库里读进内存。**不再扫目录** —— 扫两万七千个文件校正的事儿
  // 挪到了「媒体维护 → 重建媒体索引」，启动路径上不再有这笔开销。
  // 建好要赶在读记录之前：下面的 scanImages 会用它的原图扩展名信息。
  state.media = createMediaStore(IMAGES_DIR, {
    db: state.db,
    log: (text) => console.log(`  [媒体] ${text}`),
  });
  const mediaLoad = state.media.load();
  console.log(
    `  媒体索引：${mediaLoad.entries} 个条目` +
      (mediaLoad.imported ? '（刚从 media.json 迁入，原文件已删除）' : ''),
  );

  state.config = await loadConfig();
  setupExitHandlers();
  // 这一行是特意留的：这个开关以前会「静默关闭」（config.json 没写 bookmarkTags 段），
  // 同步进来的作品就是没有标签，界面上一点提示也没有。现在至少启动时能看见状态。
  console.log(`  收藏标签：同步时${state.config.bookmarkTags.enabled ? '会' : '不会'}抓取`);

  // 节奏控制要在两个限速器之前建好：接口和图片共用同一本账，
  // 休息时整条下载线一起停，而不是各停各的。
  state.pacer = new RequestPacer({ ...DEFAULT_PACER, ...(state.config.pacer ?? {}) }, {
    log: (text) => console.log(`  [节奏] ${text}`),
  });

  state.client = new PixivClient({
    cookie: await readLegacyCookie(),
    proxy: state.config.proxy,
    limiter: new RateLimiter(state.config.intervalMs ?? 2000, 250, state.pacer),
    userId: state.config.userId,
    // 真实请求的鉴权结果直接维护账号的「Cookie 已失效」标记，不用额外巡检
    onAuthState: (status) => noteAccountAuth(status === 'ok'),
  });
  state.imageLimiter = new RateLimiter(
    state.config.download?.imageIntervalMs ?? 1000,
    250,
    state.pacer,
  );

  state.guard = createGuard({
    client: state.client,
    statePath: path.join(ROOT, '.secrets', 'guard-state.json'),
    thresholds: { ...DEFAULT_GUARD, ...(state.config.guard ?? {}) },
    log: (text) => console.log(`  ${text}`),
  });

  // 账号库决定 dataDir，必须在读记录之前定下来
  await initAccounts();

  // 写盘崩溃留下的 .tmp 顺手清掉。只认一小时以前的 —— 别的进程可能正在写自己那份
  const sweptTemps = await sweepTempFiles(state.dataDir).catch(() => []);
  if (sweptTemps.length > 0) console.log(`  清掉遗留临时文件：${sweptTemps.length} 个`);

  // 数据库在上面就开好了（媒体索引用它），这里只补上内存副本。

  // 内存副本。改完就写，不做防抖 —— 单条改动是一条 UPDATE，没有等的理由。
  // 写失败时脏标记留着，靠重试定时器再试，数据始终在内存里。
  state.docs = createLiveDocs({
    save: saveDoc,
    log: (text) => console.warn(`  [落盘] ${text}`),
    onError: ({ where, message }) => {
      console.warn(`  [落盘] ${where} 写不进去：${message}`);
    },
  });

  // 只读收藏（约 0.6 秒）。全部作品池那 60 万条不在这里等 ——
  // 窗口先开出来，池子在 listen 之后由 startPoolLoad() 后台灌。
  await loadBookmarkRecords();
  await loadArtistsIntoState();
  await loadFollowsIntoState();
  await loadAvatarMissing();
  await refreshIndex();

  // 索引里记着每一页原图的字节数（老版本就有），把它们灌进库。
  // 幂等，每次启动跑一遍：库被重建、或者某几行漏了，都能自己补回来。
  // 必须放在 openDb 之后 —— 它在上面几步之前还没开。
  backfillPageOrigSizes();

  // 标签组跟着账号走，但存在共用的库里（tag_groups.account），不再有单独的文件
  state.tagGroups = createTagGroupStore({
    db: state.db,
    account: state.uid,
    log: (text) => console.log(`  [标签组] ${text}`),
  });

  console.log(
    `收藏已加载 ${state.records.length} 条，${state.imageIndex.size} 个作品已下载；全部作品随后载入。`,
  );

  const guardStatus = state.guard.status();
  if (guardStatus.blocked) {
    console.warn(
      '\n⚠️  上次检测到 pixiv 的「过度访问警告」，下载队列已停用。' +
        '\n   在界面底部横幅上点「我已了解，恢复运行」。\n',
    );
  } else if (guardStatus.dailyExhausted) {
    console.warn(`\n⚠️  今日下载额度已用完（${guardStatus.daily.files} 个文件），明天自动恢复。\n`);
  }

  // 预热到 pixiv 的连接：走代理建隧道 + TLS 要三秒左右，不预热的话
  // 「第一次编辑收藏 / 打开第一张封面」都得先付这笔握手钱。
  // 不 await —— 启动不等它；失败也无所谓（没代理或 cookie 过期时本地浏览照常可用）。
  if (state.client.cookie) {
    state.client.ajax('/ajax/user/extra', { lang: 'zh' }).catch(() => {});
  }

  // 关注列表每天自动补一次（距上次超过 24 小时才真去拉，且会避开同步/抓取）
  startFollowsScheduler();

  // 端口来自 config.launch.port（默认 7788）；占用时 listen() 自动 +1，
  // 所以 launcher 必须认 [launch] url= 那行握手，不能自己拼。
  const preferredPort = Number(state.config.launch?.port) || BASE_PORT;
  listen(preferredPort);

  // listen() 内部是异步的（回调里打 [launch] url= 那行握手，启动器靠它开窗口）。
  // 往后推一个 tick 再开始灌池子，保证握手先出去、窗口先弹出来。
  const poolTask = new Promise((resolve) => {
    setImmediate(() => resolve(startPoolLoad()));
  }).then((task) => task);

  // 「到期的作者」那套扫描会调 absorbLooseForArtist，它要往 state.looseRecords 里补东西 ——
  // 池子还没就绪时跑会补进一份不完整的列表，所以等它载完再启动。
  // 这是 5 分钟一轮的活，晚十几秒开始没有任何影响。
  void poolTask.then(() => {
    if (state.poolLoad.error) {
      console.warn('  全部作品池没载进来，自动抓取调度暂不启动（重启程序可重试）');
      return;
    }
    startAutoFetchScheduler();
  });
}

main().catch((err) => {
  console.error('初始化失败:', err);
  process.exit(1);
});
