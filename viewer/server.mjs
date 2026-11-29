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
 *   2. 缩略图由 ImageMagick 现场转成 360px JPEG 并落盘缓存。AVIF 解码比 JPEG 慢 3~5 倍，
 *      网格里直接铺原图会让滚动卡住，这一步是必做的而不是优化。
 *   3. 只服务 viewer 目录下的白名单静态文件，且路径经过校验 —— 本地服务也不能留穿越漏洞。
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

import { readDocument, writeRecords } from '../src/store.mjs';
import { downloadRecords, downloadSinglePage, detectGone, WorkUnavailableError } from '../src/download.mjs';
import { PixivClient } from '../src/pixiv.mjs';
import {
  BOOKMARK_TAG_LIMIT,
  BookmarkTagsFullError,
  editBookmark,
  normalizeTags,
  readEditorState,
  setBookmarkRating,
  sourceKeyOf,
} from '../src/bookmark-edit.mjs';
import { RateLimiter, httpsGetWithRetry } from '../src/http.mjs';
import { compileQuery, matches as matchQuery } from './query.mjs';
import { createTagGroupStore } from './tag-groups.mjs';
import { planTagConversion } from '../src/tag-convert.mjs';
import { createGuard, DEFAULT_GUARD } from '../src/guard.mjs';
import { RequestPacer, DEFAULT_PACER } from '../src/pacer.mjs';
import { withDefaults } from '../src/config.mjs';
import { buildChannels, syncTagsForChannel } from '../src/channels.mjs';
import { syncKind } from '../src/sync.mjs';
import { hasUsableMeta } from '../src/placeholder.mjs';
import { createMediaStore } from './media.mjs';
import { encodeUgoira, resolveFfmpeg } from './ugoira.mjs';
import { translateWithGoogle, AiError } from '../src/ai.mjs';
import { htmlToText } from '../src/html-text.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const IMAGES_DIR = path.join(ROOT, 'images');
// 队列连续下载时复用同一个临时目录，由服务端负责生命周期
const TMP_DIR = path.join(IMAGES_DIR, '.tmp');
const ORIG_DIR = path.join(IMAGES_DIR, 'orig');
const THUMB_DIR = path.join(ROOT, 'viewer', '.thumbs');
const VIEWER_DIR = path.join(ROOT, 'viewer');
const CONFIG_PATH = path.join(ROOT, 'config.json');
const TAG_GROUPS_PATH = path.join(ROOT, 'data', 'tag-groups.json');

const BASE_PORT = 7788;

/**
 * 判定「文件是否为可用图片」的快速门槛。
 *
 * 实测很反直觉：一张 64×64 的纯色 AVIF 只有 300 字节。收藏里存在像素画、纯色图这类
 * 极小作品，阈值一旦设成几百字节就会把它们误判成损坏、反复重下。
 * 所以这里压到 64 字节，只拦「0 字节」和「写了一半就断」这种明显情况；
 * 真正的判定交给 magick identify -ping（见 /api/verify）。
 */
const MIN_VALID_BYTES = 64;

const SOURCES = [
  { key: 'illustPublic', file: 'bookmarks-illust.json', label: '插画·公开', kind: 'illust' },
  { key: 'illustPrivate', file: 'bookmarks-illust-private.json', label: '插画·私密', kind: 'illust' },
  { key: 'novelPublic', file: 'bookmarks-novel.json', label: '小说·公开', kind: 'novel' },
  { key: 'novelPrivate', file: 'bookmarks-novel-private.json', label: '小说·私密', kind: 'novel' },
];

/** 来源键 → 数据文件的绝对路径。写回本地时用，和读入用的是同一份映射。 */
const DATA_FILES = Object.fromEntries(
  SOURCES.map((source) => [source.key, path.join(ROOT, 'data', source.file)]),
);

// ---- 状态 ----

const state = {
  records: [], // 全部记录，带 source 标记
  byPid: new Map(), // pid -> 记录，入队和队列快照里高频查
  bySource: new Map(), // sourceKey -> 记录数
  imageIndex: new Map(), // `${pid}` -> { pages: Set<number>, ugoira: bool }
  thumbJobs: new Map(), // 缩略图生成去重
  client: null,
  imageLimiter: null,
  config: null,
  guard: null, // 防封号守卫，见 src/guard.mjs
  pacer: null, // 请求节奏（随机长休息），见 src/pacer.mjs
  tagGroups: null, // 标签组，见 viewer/tag-groups.mjs
  media: null, // 原图 / 压缩版的索引，见 viewer/media.mjs
  convert: null, // 正在跑的「组内标签批量转换」任务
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
  pending: [], // 任务数组，按「作品页数少 → 多」排序
  queued: new Map(), // key -> 任务（排队 + 进行中）
  actives: new Map(), // key -> 任务
  failed: new Map(), // key -> 错误信息
  running: false,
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
};

/**
 * 编码队列：AVIF 压缩与动图视频**共用一个槽位**，串行跑。
 *
 * 两者都是 magick / ffmpeg 的 CPU 活，同时跑只会互相拖慢；
 * 放在一个队列里还顺带解决了「下载完的动图要立刻开编」——
 * 下完的 zip 直接 push 进来排队，不用另开一套调度。
 */
const encodeQueue = []; // { kind:'avif'|'ugoira', pid, page?, quality?, crf?, waiters[] }
const encodeJob = {
  running: false,
  stopRequested: false,
  current: null, // { kind, pid, page? }
  total: 0, // 本批共多少个（含自动排进来的）
  done: 0,
  failed: 0,
  startedAt: 0,
  lastError: '',
};

/** 媒体维护任务（批量补原图 / 批量清理原图），两个共用一个槽位。 */
const mediaJob = {
  kind: '',
  running: false,
  stopRequested: false,
  total: 0,
  done: 0,
  failed: 0,
  bytes: 0,
  current: null,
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
 *   restart 需要重启查看器（限速间隔、代理、userId、cookie 都已烘进 client / limiter）
 *   cli     查看器还没读，目前只有命令行在用 —— 这是**临时状态**：
 *           第 7 条（收藏同步搬进前端）落地后，这些字段要重新标成 live / restart。
 *   none    代码里还没有任何实现（AI 那组），面板里锁住
 */
const CONFIG_FIELDS = [
  // 启动
  { path: 'launch.browser', group: '启动', label: '打开方式', type: 'select', options: ['edge-app', 'default', 'chrome-app', 'none'], effect: 'live', def: 'edge-app', help: 'edge-app / chrome-app：无地址栏的应用窗口；default：系统默认浏览器；none：只起服务不打开。保存后托盘的「打开前端」也会立刻改用新模式' },
  { path: 'launch.port', group: '启动', label: '端口（被占用时自动 +1）', type: 'int', min: 1024, max: 65535, effect: 'restart', def: 7788, help: '唯一需要重启的项；重启后旧页面会自动尝试跳到新端口' },

  // 常规
  { path: 'proxy', group: '常规', label: '代理', type: 'url', effect: 'live', def: 'http://127.0.0.1:7897', help: '所有出站请求都走它；写错不如留空' },
  { path: 'intervalMs', group: '常规', label: '接口请求间隔（毫秒）', type: 'int', min: 0, max: 600000, step: 100, effect: 'live', def: 2000, help: '安全范围：Powerful Pixiv Downloader 默认 1600ms，仍有用户触发 429；本项目默认 2000ms，低于 1000ms 风险明显上升，0 = 完全不限速（不建议）' },
  { path: 'userId', group: '常规', label: '账号 userId', type: 'string', effect: 'live', help: '留空则启动时向 pixiv 询问；多账号切换落地后这一项会改成只读' },
  { path: 'cookie', group: '常规', label: 'Cookie', type: 'text', effect: 'live', help: '留空则从 cookieFile 读；改完立即生效，并会清掉旧的 CSRF 缓存' },
  { path: 'cookieFile', group: '常规', label: 'Cookie 文件', type: 'path', effect: 'live', def: '.secrets/cookies.txt' },

  // 同步
  { path: 'pageSize.illust', group: '同步', label: '每页条数·插画', type: 'int', min: 1, max: 500, effect: 'live', def: 100 },
  { path: 'pageSize.novel', group: '同步', label: '每页条数·小说', type: 'int', min: 1, max: 500, effect: 'live', def: 100 },
  { path: 'maxPagesPerRun', group: '同步', label: '每次最多翻几页（0 = 不限）', type: 'int', min: 0, max: 100000, effect: 'live', def: 0 },

  // 下载
  { path: 'download.avifQuality', group: '下载', label: 'AVIF 质量', type: 'int', min: 1, max: 100, effect: 'live', def: 50 },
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
];

/**
 * 给面板的字段表：把「密钥从哪来」塞进输入框的 placeholder。
 *
 * 服务端允许留空、退回读 GEMINI_API_KEY / GOOGLE_API_KEY（命令行习惯），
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

    const pageMatch = name.match(/^(\d+)_p(\d+)\.avif$/);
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

async function loadRecords() {
  const all = [];
  const counts = new Map();

  for (const source of SOURCES) {
    const filePath = path.join(ROOT, 'data', source.file);
    let document;
    try {
      document = await readDocument(filePath);
    } catch (err) {
      console.warn(`读取 ${source.file} 失败: ${err.message}`);
      continue;
    }
    counts.set(source.key, document.records.length);
    for (const record of document.records) {
      all.push({ ...record, source: source.key });
    }
  }

  state.records = all;
  state.bySource = counts;
  state.byPid = new Map(all.map((record) => [String(record.pid), record]));
}

async function refreshIndex() {
  state.imageIndex = await scanImages();
}

/** 按 pid 找内存记录。给了 source 就按来源精确定位 —— 同一个 pid 两边都可能有。 */
function findRecord(pid, source) {
  const key = String(pid);

  if (source) {
    const exact = state.records.find((r) => String(r.pid) === key && r.source === source);
    if (exact) return exact;
  }

  return (
    state.records.find(
      (r) => String(r.pid) === key && r.removed !== 'yes' && r.status !== 'unavailable',
    ) ??
    state.records.find((r) => String(r.pid) === key) ??
    null
  );
}

/** 编辑跨文件搬迁后来源计数会变，重算一遍（只动计数，不重读文件）。 */
function reindexSources() {
  const counts = new Map();
  for (const record of state.records) {
    counts.set(record.source, (counts.get(record.source) ?? 0) + 1);
  }
  state.bySource = counts;
}

/**
 * 收藏编辑的串行闸门。
 *
 * 「写 pixiv → 写本地」不是一个原子操作，两个请求并发跑会互相覆盖
 * 同一个 JSON 文件。这里一次只放一个过去，代价是编辑时要排队，可以接受。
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
function absorbEditResult(record, result) {
  const merged = { ...record, ...result.record, source: result.source };
  // 空标签在磁盘上是「删字段」，展开运算不会覆盖旧值，得显式清空
  merged.bookmark_tags = result.record.bookmark_tags ?? [];
  merged.private_bookmark = /Private$/.test(result.source) ? 'yes' : 'no';
  delete merged.removed;

  const index = state.records.indexOf(record);
  if (index >= 0) state.records[index] = merged;
  reindexSources();
  return merged;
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
        const result = await withBookmarkLock(() =>
          editBookmark({
            client: state.client,
            files: DATA_FILES,
            kind: item.kind,
            pid: item.pid,
            tags: item.after,
            isPrivate: item.isPrivate,
            source,
            fast: false,
          }),
        );
        absorbEditResult(record, result);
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

    const pageMatch = name.match(/^(\d+)_p(\d+)\.avif$/);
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
 * 立刻下载用户正在看的那一页 —— **不进后台队列**。
 *
 * 走后台队列的话，这一页要排在几百个批量任务后面，还可能撞上一轮随机长休息；
 * 而用户正盯着它，界面会一直转圈。所以单页请求直接跑，只保留两件事：
 * 同一页的并发请求共享一个 Promise、以及额度记账（和队列 worker 里那份一致）。
 */
async function fetchPageNow(pid, page, version = 'avif') {
  const jobKey = `${pid}#${page}#${version}`;
  const existing = queue.pageJobs.get(jobKey);
  if (existing) return existing;

  const job = (async () => {
    const result =
      version === 'orig'
        ? await downloadOriginalNow(pid, page, { fast: true })
        : await downloadPageNow(pid, page);
    await bumpQuota({ files: 1, bytes: result.bytes });
    return result.filePath;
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
 * 真正下载一页：落盘 → 更新索引 → 生成缩略图。
 *
 * fast=true 是「用户正盯着这一页」（大图翻页、单作品补图），不排队、不等随机休息；
 * 队列里的普通任务传 fast=false，老老实实按 pacer 的节奏走。
 */
async function downloadPageNow(pid, page, { fast = true, totalPages = 1 } = {}) {
  await downloadSinglePage(state.client, {
    pid,
    page,
    outDir: IMAGES_DIR,
    tmpDir: TMP_DIR,
    imageLimiter: state.imageLimiter,
    proxy: state.config?.proxy,
    quality: state.config?.download?.avifQuality ?? 50,
    bypassPacer: fast,
    fast,
  });

  notePageProgress(pid, page, totalPages);

  const entry = state.imageIndex.get(pid) ?? { pages: new Set(), ugoira: false };
  entry.pages.add(page);
  state.imageIndex.set(pid, entry);

  await generateThumbLevels(pid, page);

  const filePath = path.join(IMAGES_DIR, `${pid}_p${page}.avif`);
  let bytes = 0;
  try {
    bytes = (await fsp.stat(filePath)).size;
  } catch {
    /* 读不到大小就只记文件数 */
  }

  state.media?.setCompressed(pid, page, {
    quality: Number(state.config?.download?.avifQuality) || 50,
    bytes,
  });
  mediaStatsCache.at = 0;

  return { filePath, bytes };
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
async function downloadOriginalNow(pid, page, { fast = false } = {}) {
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
  mediaStatsCache.at = 0; // 下载管理里的统计要跟着变

  const key = String(pid);
  const entry = state.imageIndex.get(key) ?? { pages: new Set(), ugoira: false };
  entry.pages.add(page);
  state.imageIndex.set(key, entry);

  void generateThumbLevels(key, page);
  return { filePath, bytes: res.buffer.length, ext };
}

/**
 * 用原图压一份 AVIF。压缩是派生动作，没有原图就不做（不能拿压缩版再压压缩版）。
 * 写完后删掉旧缩略图，否则界面上还是旧画质的缓存。
 */
async function compressPage(pid, page, quality) {
  const resolved = state.media.resolve(pid, page);
  if (!resolved.hasOriginal) throw new Error('这一页没有原图，无法压缩');

  const target = path.join(IMAGES_DIR, `${pid}_p${page}.avif`);
  await runProcess('magick', [resolved.origPath, '-quality', String(quality), target]);

  for (const size of THUMB_SIZES) {
    await fsp.rm(path.join(THUMB_DIR, `${pid}_p${page}_${size}s.jpg`), { force: true }).catch(() => {});
  }

  const stat = await fsp.stat(target).catch(() => null);
  state.media.setCompressed(pid, page, { quality, bytes: stat?.size ?? 0 });
  void generateThumbLevels(pid, page);
  mediaStatsCache.at = 0; // 统计缓存作废，右栏下次轮询就能看到新数字

  return target;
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
  };
}

/**
 * 编一个动图：zip 解帧 → SVT-AV1 → MP4 + 首帧海报，结果写进媒体索引。
 * 质量与预设来自配置（video.crf / video.preset），调用方可以临时覆盖 CRF。
 */
async function encodeOneUgoira(pid, crfOverride) {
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
        : `${current.pid} 第 ${current.page + 1} 页`
      : null,
    currentPid: current ? String(current.pid) : null,
    queued: encodeQueue.length,
    total: encodeJob.total,
    done: encodeJob.done,
    failed: encodeJob.failed,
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

  const existing = encodeQueue.find(same);
  if (existing) {
    if (priority) {
      encodeQueue.splice(encodeQueue.indexOf(existing), 1);
      encodeQueue.unshift(existing);
    }
    return existing;
  }

  const queued = { ...task, pid: String(task.pid), waiters: [] };
  if (priority) encodeQueue.unshift(queued);
  else encodeQueue.push(queued);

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

      try {
        if (task.kind === 'avif') await compressPage(task.pid, task.page, task.quality);
        else await encodeOneUgoira(task.pid, task.crf);

        encodeJob.done += 1;
        for (const waiter of task.waiters) waiter.resolve?.();
      } catch (err) {
        encodeJob.failed += 1;
        encodeJob.lastError = `${
          task.kind === 'avif' ? `${task.pid} 第 ${task.page + 1} 页` : task.pid
        }：${err.message}`;
        console.warn(`编码失败：${encodeJob.lastError}`);
        for (const waiter of task.waiters) waiter.reject?.(err);
      }
    }

    if (encodeJob.stopRequested) {
      for (const task of encodeQueue.splice(0)) {
        encodeJob.total -= 1;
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

function ugoiraSnapshot() {
  let total = 0;
  let encoded = 0;
  let pending = 0;
  for (const record of state.records) {
    if (record.type !== 'ugoira') continue;
    total += 1;
    const entry = state.imageIndex.get(String(record.pid));
    if (entry?.video) encoded += 1;
    else if (entry?.ugoira) pending += 1;
  }
  return { total, encoded, pending, job: encodeSnapshot() };
}

/** 把所有「有 zip、没视频」的动图排进编码队列。 */
function startUgoiraBatch(crf) {
  const targets = state.records
    .filter((record) => {
      if (record.type !== 'ugoira') return false;
      const entry = state.imageIndex.get(String(record.pid));
      return Boolean(entry?.ugoira) && !entry?.video;
    })
    .map((record) => String(record.pid));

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
  const pending = queue.pending.filter((task) => task.version === 'orig').length;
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
function pickMaintJob() {
  const cleanup = mediaJobSnapshot();
  const backfill = backfillSnapshot();
  if (cleanup.running) return cleanup;
  if (backfill.running) return backfill;
  if ((backfill.startedAt || 0) >= (cleanup.startedAt || 0) && backfill.total > 0) return backfill;
  return cleanup;
}

function startMediaJob(kind) {
  if (mediaJob.running) throw new Error('已经有一个媒体任务在跑');
  if (encodeJob.running) throw new Error('编码队列正在跑（AVIF 压缩 / 动图编码），等它结束再试');
  Object.assign(mediaJob, {
    kind,
    running: true,
    stopRequested: false,
    total: 0,
    done: 0,
    failed: 0,
    bytes: 0,
    current: null,
    startedAt: Date.now(),
    lastError: '',
  });
  void runMediaJob(kind);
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
  const out = [];
  for (const entry of state.media.list()) {
    const match = entry.key.match(/^(\d+)_p(\d+)$/);
    if (!match) continue;
    const pid = match[1];
    const page = Number(match[2]);
    const resolved = state.media.resolve(pid, page);
    if (kind === 'backfill' && resolved.hasCompressed && !resolved.hasOriginal) {
      out.push({ pid, page });
    }
    if (kind === 'cleanup' && resolved.hasCompressed && resolved.hasOriginal) {
      out.push({ pid, page, origPath: resolved.origPath });
    }
  }
  return out;
}

async function runMediaJob(kind) {
  let targets = [];
  try {
    targets = mediaEntriesOf(kind);
  } catch (err) {
    mediaJob.running = false;
    mediaJob.lastError = err.message;
    return;
  }

  mediaJob.total = targets.length;

  for (const target of targets) {
    if (mediaJob.stopRequested) break;
    mediaJob.current = `${target.pid} 第 ${target.page + 1} 页`;
    try {
      if (kind === 'backfill') {
        const got = await downloadOriginalNow(target.pid, target.page, { fast: false });
        await bumpQuota({ files: 1, bytes: got.bytes });
        mediaJob.bytes += got.bytes ?? 0;
      } else {
        mediaJob.bytes += await removeFile(target.origPath);
        // 索引里还留着 ext，但 resolve() 以文件是否存在为准，界面不会误报
      }
      mediaJob.done += 1;
    } catch (err) {
      mediaJob.failed += 1;
      mediaJob.lastError = `${target.pid} 第 ${target.page + 1} 页：${err.message}`;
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
    bytes += await removeFile(resolved.avifPath);
    for (const size of THUMB_SIZES) {
      bytes += await removeFile(path.join(THUMB_DIR, `${key}_p${page}_${size}s.jpg`));
    }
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
 * 原图 / 压缩版的整体统计（下载管理面板用）。
 *
 * 要算体积就得 stat 每一页，一万多个文件逐个来会明显卡，所以：
 * 分批并发（每批 64）、结果缓存 30 秒，下载或压缩后主动作废。
 */
let mediaStatsCache = { at: 0, data: null };

async function computeMediaStats() {
  if (mediaStatsCache.data && Date.now() - mediaStatsCache.at < 30000) return mediaStatsCache.data;

  async function scanDir(dir, pattern) {
    const out = new Map(); // key -> bytes
    let names = [];
    try {
      names = await fsp.readdir(dir);
    } catch {
      return out;
    }

    const matched = [];
    for (const name of names) {
      const match = name.match(pattern);
      if (match) matched.push([`${match[1]}_p${match[2]}`, name]);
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

  const avif = await scanDir(IMAGES_DIR, /^(\d+)_p(\d+)\.avif$/);
  const orig = await scanDir(ORIG_DIR, /^(\d+)_p(\d+)\.([a-z0-9]+)$/i);

  let compressedBytes = 0;
  for (const size of avif.values()) compressedBytes += size;
  let originalBytes = 0;
  for (const size of orig.values()) originalBytes += size;

  // 压缩比只统计「两版都在」的页，否则拿不同页的总体积比出来的数字没意义
  let bothAvif = 0;
  let bothOrig = 0;
  for (const [key, size] of avif) {
    const origSize = orig.get(key);
    if (origSize === undefined) continue;
    bothAvif += size;
    bothOrig += origSize;
  }

  let missingOriginals = 0;
  for (const key of avif.keys()) {
    if (!orig.has(key)) missingOriginals += 1;
  }

  const data = {
    originals: { pages: orig.size, bytes: originalBytes },
    compressed: { pages: avif.size, bytes: compressedBytes },
    missingOriginals,
    savings: bothOrig > 0 ? Math.max(0, Math.round((1 - bothAvif / bothOrig) * 100)) : null,
  };

  mediaStatsCache = { at: Date.now(), data };
  return data;
}

/** 记一页的进度：更新当前 worker 的页码，并累加「本次完成页数」。 */
function notePageProgress(pid, page, total) {
  const task = queue.actives.get(String(pid));
  if (task) {
    task.currentPage = page;
    task.totalPages = total;
  }
  queue.pagesDone += 1;
}

/** 所有任务完成后统一记额度，作品和单页不再各记一套。 */
async function bumpQuota({ files = 0, bytes = 0 } = {}) {
  if (!state.guard) return;
  await state.guard.bump({ files: Number(files) || 0, bytes: Number(bytes) || 0 });
}

function queueSnapshot() {
  const actives = [...queue.actives.values()];

  // 待办按任务算：页面任务一课一课数，动图另计
  let pendingPages = 0;
  let pendingUgoira = 0;
  let pendingOrig = 0;
  for (const task of queue.pending) {
    if (task.kind === 'ugoira') {
      pendingUgoira += 1;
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

  return {
    pending: queue.pending.length,
    pendingPages,
    pendingUgoira,
    pendingOrig,
    pagesDone: queue.pagesDone,
    // 一个 worker 一行：pid + 当前页（0-based，前端显示时 +1）
    workers: actives.map((task) => ({
      pid: task.pid,
      page: task.kind === 'ugoira' ? null : task.currentPage ?? task.page ?? null,
      total: task.totalPages ?? null,
      kind: task.kind,
      version: task.version ?? 'avif',
    })),
    active: actives[0]?.pid ?? null,
    activeCount: actives.length,
    activeList: [...new Set(actives.map((task) => String(task.pid)))],
    running: queue.running,
    processed: queue.processed,
    failedCount: failedByPid.size,
    // 只回传近期的，够前端把卡片状态对上就行
    doneList: [...queue.recentDone],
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
async function markRecordUnavailable(record) {
  if (record.status === 'unavailable') return;

  record.status = 'unavailable';
  state.unavailable.add(String(record.pid));
  queue.failed.delete(String(record.pid));

  const file = DATA_FILES[record.source];
  if (!file) return;

  try {
    const doc = await readDocument(file);
    const target = doc.records.find((item) => String(item.pid) === String(record.pid));
    if (!target) return;
    target.status = 'unavailable';
    await writeRecords(file, doc.records, doc.meta);
    console.log(`[失效] ${record.pid} 已标为 unavailable（${record.source}）`);
  } catch (err) {
    console.error(`[失效] ${record.pid} 写盘失败：${err.message}`);
  }
}

/* ── 收藏同步（前端） ──────────────────────────────────────
 * 跑的就是 cli.mjs 那套：buildChannels → syncKind → syncTagsForChannel。
 * 抽到 src/channels.mjs 之后两边共用一份，命令行和界面不会各跑各的口径。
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
    // 开跑前再看一眼禁令：排队期间命令行可能刚写下「过度访问警告」
    await state.guard.assertAllowed();

    for (const entry of channels) {
      if (syncJob.stopRequested) break;

      syncJob.current = entry.label;
      syncJob.page = 0;
      syncJob.fetched = 0;
      syncJob.serverTotal = 0;
      syncLog(`开始 ${entry.label}`);

      const filePath = path.resolve(ROOT, entry.file);
      const result = await syncKind(state.client, {
        kind: entry.kind,
        visibility: entry.visibility,
        label: entry.label,
        filePath,
        limit: Number(state.config.pageSize?.[entry.kind] ?? 100),
        full,
        dryRun,
        maxPages: Number(state.config.maxPagesPerRun ?? 0),
        onProgress: async (event) => {
          syncJob.page = event.page;
          syncJob.fetched = event.fetchedSoFar;
          syncJob.serverTotal = event.serverTotal;
          // 每翻一页就是一次请求，照命令行的做法记账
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

      // 标签补抓：dry-run 不写文件，跳过；关掉的话照命令行的开关走
      if (state.config.bookmarkTags?.enabled && !dryRun && !syncJob.stopRequested) {
        // 全量是「逐标签反推」（几百个标签），差分是「逐作品补抓」（本次新增几条）
        syncJob.current = `${entry.label} · ${full ? '反推收藏标签' : '补抓收藏标签'}`;
        await syncTagsForChannel(state.client, {
          entry,
          config: state.config,
          filePath,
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
    // 同步只改磁盘 JSON，内存里还是启动时那一份 —— 不重载就会出现「同步了却看不到」
    if (!dryRun) {
      try {
        await loadRecords();
        await refreshIndex();
        syncLog(`已重载 ${state.records.length} 条记录`);
      } catch (err) {
        syncLog(`重载失败：${err.message}`);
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

function pushTask(task, priority) {
  if (queue.queued.has(task.key)) return false;
  queue.queued.set(task.key, task);
  if (priority) queue.pending.unshift(task);
  else queue.pending.push(task);
  return true;
}

/** 短作品优先：让用户尽快看到更多图，而不是被一个大合集堵住。 */
function sortPending() {
  queue.pending.sort((a, b) => {
    const pa = queue.pageCount.get(a.pid) ?? 1;
    const pb = queue.pageCount.get(b.pid) ?? 1;
    if (pa !== pb) return pa - pb;
    return (a.page ?? 0) - (b.page ?? 0);
  });
}

/**
 * 把一批作品的缺页排进队列。
 *
 * mode='first' 只排第 0 页（滚动时用）；'full' 排所有还没落盘的页
 * —— 点开一件 12 页的作品、只下过首张，这里就会建 11 个任务。
 *
 * priority=true 是「用户点开的这一个」，插到队首；其余一律追加，
 * 避免一次入队几千个时反复 unshift 变成 O(n²)。
 */
function enqueuePages(pids, { mode = 'first', version = 'auto', priority = false, retryFailed = false } = {}) {
  const blocked = guardBlocked();
  if (blocked) return { added: 0, blocked };

  const full = mode === 'full';
  let added = 0;

  for (const raw of pids) {
    const pid = String(raw ?? '');
    if (!pid) continue;

    const record = state.byPid.get(pid);
    if (!record) continue;
    if (record.removed === 'yes') continue;
    if (record.status === 'unavailable') continue;
    if (record.type === 'novel') continue;

    // 动图不是「页」：转为动图任务，调用方不用自己判断类型
    if (record.type === 'ugoira') {
      added += enqueueUgoira([pid], { priority, retryFailed }).added;
      continue;
    }

    const total = Math.max(1, Number(record.pages) || 1);
    const pages = full ? Array.from({ length: total }, (_, index) => index) : [0];

    for (const page of pages) {
      const key = pageTaskKey(pid, page, version);
      if (queue.queued.has(key)) continue;
      if (retryFailed) queue.failed.delete(key);
      else if (queue.failed.has(key)) continue;
      if (pageHas(pid, page, version)) continue;

      if (pushTask({ key, kind: 'page', pid, page, version, totalPages: total }, priority)) {
        queue.pageCount.set(pid, total);
        added += 1;
      }
    }
  }

  if (added > 0) {
    if (!priority) sortPending();
    runQueue();
  }

  return { added, blocked: null };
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
    if (queue.queued.has(key)) continue;
    if (retryFailed) queue.failed.delete(key);
    else if (queue.failed.has(key)) continue;

    if (fs.existsSync(ugoiraZipPath(pid))) {
      // 有 zip 没视频：不用再排队下载，直接进编码队列
      if (!state.imageIndex.get(pid)?.video) pushEncode({ kind: 'ugoira', pid });
      continue;
    }

    if (pushTask({ key, kind: 'ugoira', pid, totalPages: 1 }, priority)) added += 1;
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
    if (queue.queued.has(key)) continue;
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
    if (pushTask(task, priority)) added += 1;
  }

  if (added > 0) {
    if (!priority) sortPending();
    runQueue();
  }

  return { added, blocked: null };
}

const QUEUE_CONCURRENCY = 2;

/**
 * 守卫触发后清空待办。已经在跑的几个任务会自然结束，但不会再取新任务。
 */
function stopQueueByGuard(err) {
  const dropped = queue.pending.splice(0);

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

/** 两个 worker 并行：下载受 1 秒限速约束，但 AVIF 压制是 CPU 活，能重叠起来。 */
async function runQueue() {
  if (queue.running) return;
  queue.running = true;

  try {
    // 队列刚跑空时可能刚好又有新任务进来（比如翻页触发的单页任务），
    // 再兜一圈，避免任务被落在 pending 里没人处理
    do {
      await Promise.all(Array.from({ length: QUEUE_CONCURRENCY }, () => queueWorker()));
    } while (queue.pending.length > 0);
  } finally {
    queue.running = false;
  }
}

/**
 * 队列 worker：从 pending 里取任务，按 kind / version 分派。
 *
 * 页面任务只负责「一页」；动图任务只负责把 zip 落盘 —— 编排放给编码队列，
 * 编码很吃 CPU，占着下载 worker 只会拖慢整条队列。
 */
async function queueWorker() {
  for (;;) {
    const task = queue.pending.shift();
    if (!task) return;

    queue.actives.set(task.key, task);

    try {
      if (task.kind === 'ugoira') {
        const summary = await downloadUgoiraZip(task.pid);
        await bumpQuota({ files: summary?.files, bytes: summary?.finalBytes });
        // 「下载之后立即开始编码」：丢进共用编码队列，排到就编
        if (state.config?.video?.autoEncode !== false) pushEncode({ kind: 'ugoira', pid: String(task.pid) });
      } else {
        await runPageTask(task);
      }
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
    }
  }
}

/** 跑一页下载任务：按任务上声明的版本决定存原图还是压缩版。 */
async function runPageTask(task) {
  const { pid, page } = task;
  const wantOrig =
    task.version === 'orig' || (task.version === 'auto' && state.config?.download?.keepOriginal);

  if (wantOrig) {
    const got = await downloadOriginalNow(pid, page, { fast: task.fast === true });
    await bumpQuota({ files: 1, bytes: got.bytes });
    notePageProgress(pid, page, task.totalPages ?? 1);
    if (task.version === 'orig') {
      queue.origDone += 1;
      queue.origBytes += got.bytes ?? 0;
    }
  } else {
    const got = await downloadPageNow(pid, page, {
      fast: task.fast === true,
      totalPages: task.totalPages ?? 1,
    });
    await bumpQuota({ files: 1, bytes: got.bytes });
  }

  mediaStatsCache.at = 0;
  noteTouched(pid);
  // 简介不是「页」，但同样是作品数据：首张下完顺手补一次（内部有去重）
  if (page === 0) void ensureDescription(String(pid)).catch(() => {});
}

/**
 * 下载一个动图的原包（zip + 帧时长 sidecar）。已有 zip 时直接跳过。
 * 编码不在这里做 —— 见编码队列。
 */
async function downloadUgoiraZip(pid) {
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

  // 帧时长是编码的唯一依据；下载层没写成时这里再补一次
  void ensureUgoiraMeta(key).catch(() => {});
  noteTouched(key);

  return summary;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 全量完整性校验。
 *
 * 用 `magick identify -ping` 只读文件头，不解像素，比真正解码快得多。
 * 发现坏文件就从索引里摘掉 —— 下次浏览时它会被当作「未下载」重新排队。
 *
 * 1.5 万个文件要跑十几分钟，所以只在用户手动触发时执行。
 */
const verifyState = {
  running: false,
  checked: 0,
  total: 0,
  broken: [],
  startedAt: null,
  finishedAt: null,
};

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

  const targets = names.filter((name) => /^\d+_p\d+\.avif$/.test(name));
  verifyState.total = targets.length;

  for (const name of targets) {
    const filePath = path.join(IMAGES_DIR, name);
    try {
      await runProcess('magick', ['identify', '-ping', filePath]);
    } catch {
      verifyState.broken.push(name);
      const match = name.match(/^(\d+)_p(\d+)\.avif$/);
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
    verifyState.checked += 1;
  }

  verifyState.running = false;
  verifyState.finishedAt = new Date().toISOString();
}

// ---- 缩略图 ----

function runProcess(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (err) => reject(new Error(`${command} 启动失败: ${err.message}`)));
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} 退出码 ${code}: ${stderr.slice(0, 200)}`)),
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
 * 缩略图级别。下载时就把 256 / 512 两档生成好并永久保存；
 * 请求时按目标宽度挑不小于它的最小级别，都不够就直接给原图（原图是最高层级）。
 *
 * 关键是按**短边**缩放（`256x256^`）：网格用的是 object-fit: cover，
 * 只保证长边够大时短边会被放大而发虚，所以要让短边达到目标尺寸。
 * 文件名带 `s` 后缀标记新算法，旧缓存自然失效、按需重建。
 */
const THUMB_SIZES = [256, 512];

async function ensureThumbSize(pid, page, size) {
  const target = path.join(THUMB_DIR, `${pid}_p${page}_${size}s.jpg`);
  if (fs.existsSync(target)) return target;

  // 缩略图源：有压缩版用压缩版，只有原图就压原图 —— 双版本之后不能再假定 avif 一定在
  const resolved = state.media?.resolve(pid, page);
  const source = resolved?.avifPath ?? resolved?.origPath ?? path.join(IMAGES_DIR, `${pid}_p${page}.avif`);
  if (!fs.existsSync(source)) return null;

  const jobKey = `${pid}_${page}_${size}s`;
  if (state.thumbJobs.has(jobKey)) return state.thumbJobs.get(jobKey);

  const job = withThumbSlot(async () => {
    await fsp.mkdir(THUMB_DIR, { recursive: true });
    // ^ 表示「填满」：短边缩到 size，长边按比例更大
    await runProcess('magick', [source, '-thumbnail', `${size}x${size}^`, '-quality', '82', target]);
    return target;
  }).finally(() => state.thumbJobs.delete(jobKey));

  state.thumbJobs.set(jobKey, job);
  return job;
}

/** 把一张图的所有级别都生成好。下载完成后调用，这样后续请求全部命中缓存。 */
async function generateThumbLevels(pid, page) {
  for (const size of THUMB_SIZES) {
    try {
      await ensureThumbSize(pid, page, size);
    } catch {
      /* 单档失败不影响其他档 */
    }
  }
}

/** 按目标宽度选级别；都不够就退回原图。 */
async function pickThumb(pid, page, wantWidth) {
  for (const size of THUMB_SIZES) {
    if (size < wantWidth) continue;
    const got = await ensureThumbSize(pid, page, size);
    if (got) return { filePath: got, contentType: 'image/jpeg' };
  }

  const original = path.join(IMAGES_DIR, `${pid}_p${page}.avif`);
  if (fs.existsSync(original)) return { filePath: original, contentType: 'image/avif' };
  return null;
}

// ---- HTTP ----

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendFile(res, filePath, contentType, cacheControl = 'no-cache') {
  const stat = fs.statSync(filePath);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': cacheControl,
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

/** 动图封面（首帧）。编码时顺手生成，网格与视频 poster 都用它。 */
function serveUgoiraPoster(res, url) {
  const pid = url.split('?')[0].split('/').pop();
  if (!/^\d+$/.test(pid ?? '')) return sendJson(res, 400, { error: 'pid 不合法' });

  const filePath = ugoiraPosterPath(pid);
  if (!fs.existsSync(filePath)) return sendJson(res, 404, { error: '还没有封面' });
  return sendFile(res, filePath, 'image/jpeg', 'public, max-age=604800');
}

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.avif': 'image/avif',
};

/** 解析查询串。 */
function searchParams(url) {
  return new URL(url, 'http://127.0.0.1').searchParams;
}

/** 确定性 PRNG，用于「随机排序」——同一个种子必须每次洗出同样的顺序，否则翻页会重复。 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffle(list, seed) {
  const rand = mulberry32(seed);
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * 排序。id 是收藏序号，升序 = 最早收藏在前。
 * 随机排序必须带种子，否则分页请求之间顺序会变，出现重复和漏项。
 */
function orderRecords(list, sort, seed) {
  if (sort === 'desc') return list.slice().sort((a, b) => Number(b.id) - Number(a.id));
  if (sort === 'random') return seededShuffle(list, seed);
  return list.slice().sort((a, b) => Number(a.id) - Number(b.id));
}

/** 确保小说正文和封面在本地，缺就现抓。封面来自详情接口的 coverUrl。 */
async function ensureNovel(pid) {
  const key = String(pid);
  const txtPath = path.join(IMAGES_DIR, `${key}.txt`);
  const coverPath = path.join(IMAGES_DIR, `${key}_cover.jpg`);
  const needText = !fs.existsSync(txtPath);
  const needCover = !fs.existsSync(coverPath);

  // 正文和封面都可能单独缺失（老数据只有 txt），所以按需取详情
  if (needText || needCover) {
    // 打开小说阅读器是用户动作：走快速车道，pacer 休息时也立刻给
    const body = await state.client.ajax(`/ajax/novel/${key}`, { lang: 'zh' }, { fast: true });

    if (needText) {
      const content = body.content ?? '';
      const wordCount = body.textCount || content.replace(/\s/g, '').length;

      const header = [
        `# ${body.title ?? ''}`,
        `# 作者: ${body.userName ?? ''}`,
        `# 作品: https://www.pixiv.net/novel/show.php?id=${key}`,
        `# 字数: ${wordCount}`,
        '',
      ].join('\n');

      await fsp.writeFile(txtPath, `${header}${content}\n`, 'utf8');

      const entry = state.imageIndex.get(key) ?? { pages: new Set(), ugoira: false };
      entry.novel = true;
      state.imageIndex.set(key, entry);
    }

    if (needCover && body.coverUrl) {
      try {
        const res = await state.imageLimiter.run(() =>
          httpsGetWithRetry(body.coverUrl, {
            proxy: state.config?.proxy,
            binary: true,
            timeoutMs: 60000,
            headers: { Referer: 'https://www.pixiv.net/', 'User-Agent': 'Mozilla/5.0' },
          }),
        );
        if (res.status === 200) await fsp.writeFile(coverPath, res.buffer);
      } catch {
        /* 封面失败不影响阅读 */
      }
    }
  }

  return { txtPath, coverPath };
}

/**
 * 简介（description）只能从详情接口拿。
 *
 * 收藏列表接口虽然也带 description 字段，但实测前 100 条里只有 3 条非空，
 * 而且都是失效作品的 "-----" 占位符。真正的简介在 /ajax/illust/{pid} 里。
 *
 * 逐个补全要 1.5 万次请求（约 8.5 小时），所以改成按需：你打开哪个作品才抓哪个。
 * 简介是作品数据而不是缓存 —— 它没法从别的字段算出来，丢了就只能重新向 pixiv 要，
 * 所以抓到的值直接写进 data/ 里的记录，不另存一份 .cache。
 */
const pendingDescPids = new Set();
let descSaveTimer = null;

/** 抓过但确实没有简介的作品（作者没写）。只在内存里记，重启后重新确认一轮。 */
const descEmpty = new Set();

/** 这条记录算不算「简介已经有着落」：有内容，或者已经确认过确实没有。 */
function hasDescription(pid, record) {
  if (record?.description) return true;
  if (record?.type === 'novel') return true;
  return descEmpty.has(String(pid));
}

/** 简介改了就攒着，1.5 秒后批量写回，免得每抓一条都重写几 MB 的数据文件。 */
function queueDescriptionSave(pid) {
  pendingDescPids.add(String(pid));
  if (descSaveTimer) return;
  descSaveTimer = setTimeout(() => {
    descSaveTimer = null;
    void flushDescriptionSaves();
  }, 1500);
}

/**
 * 把攒下的简介与译文写回 data/。
 *
 * 只动这几个字段，其余字段以文件里的为准 —— 收藏标签的编辑走的是
 * 「读文件 → 改 → 写」，这里若拿内存整份覆盖，会把刚写进去的标签改动冲掉。
 */
async function flushDescriptionSaves() {
  const pids = [...pendingDescPids];
  pendingDescPids.clear();
  if (pids.length === 0) return;

  // 简介和译文都挂在这条队列上：两者都是「抓一次就该落盘」的作品数据
  const SYNC_FIELDS = ['description', 'title_trans', 'desc_trans', 'trans_hash', 'trans_at', 'trans_model'];

  // 按来源分组，一个文件只读写一遍
  const bySource = new Map();
  for (const pid of pids) {
    const record = state.byPid.get(pid);
    if (!record?.source) continue;
    if (!bySource.has(record.source)) bySource.set(record.source, new Set());
    bySource.get(record.source).add(pid);
  }

  for (const [source, wanted] of bySource) {
    const filePath = DATA_FILES[source];
    if (!filePath) continue;
    try {
      const doc = await readDocument(filePath);
      let changed = 0;
      for (const record of doc.records) {
        const key = String(record.pid);
        if (!wanted.has(key)) continue;
        const current = state.byPid.get(key);
        // 记录在这段时间里被同步移除了：别拿空值把文件里的内容抹掉
        if (!current) continue;

        let touched = false;
        for (const field of SYNC_FIELDS) {
          const fresh = current[field];
          if (fresh === undefined) {
            // 译文被删掉了（内存里字段整个 delete）：文件里也要清，
            // 否则重启又从文件读回来，删了等于没删
            if (TRANSLATION_FIELDS.includes(field) && record[field] !== undefined) {
              delete record[field];
              touched = true;
            }
            continue;
          }
          const before = record[field];
          const same = typeof fresh === 'number' ? Number(before) === fresh : String(before ?? '') === String(fresh ?? '');
          if (same) continue;
          record[field] = fresh;
          touched = true;
        }
        if (touched) changed += 1;
      }
      if (changed > 0) await writeRecords(filePath, doc.records, doc.meta);
    } catch (err) {
      console.warn(`简介写回 ${source} 失败：${err.message}`);
    }
  }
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
    const body = await state.client.ajax(`/ajax/illust/${key}`, { lang: 'zh' }, { fast });
    const text = cleanDescription(body.illustComment ?? body.description ?? '');

    if (text) {
      record.description = text;
      queueDescriptionSave(key);
    } else {
      // 空简介也是结论：记下来，别在每轮「全部下载」里反复请求同一个作品
      descEmpty.add(key);
    }

    return text;
  })().finally(() => descJobs.delete(key));

  descJobs.set(key, job);
  return job;
}

/** 作者头像：按需拉一次，存到 .thumbs/avatar-{uid}.jpg 永久复用。 */
/** 已落盘的头像路径；没有就返回 null（用户 id 不合法也返回 null）。 */
function avatarPathOf(uid) {
  const key = String(uid);
  if (!/^\d+$/.test(key)) return null;
  const target = path.join(THUMB_DIR, `avatar-${key}.jpg`);
  return fs.existsSync(target) ? target : null;
}

async function ensureAvatar(uid) {
  const cached = avatarPathOf(uid);
  if (cached) return cached;

  const key = String(uid);
  if (!/^\d+$/.test(key)) return null;
  const target = path.join(THUMB_DIR, `avatar-${key}.jpg`);

  const jobKey = `avatar:${key}`;
  if (state.thumbJobs.has(jobKey)) return state.thumbJobs.get(jobKey);

  const job = withThumbSlot(async () => {
    // 头像只有用户把卡片滚到眼前时才取，属于用户动作，走快速车道
    const body = await state.client.ajax(`/ajax/user/${key}`, { lang: 'zh' }, { fast: true });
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
    return target;
  }).finally(() => state.thumbJobs.delete(jobKey));

  state.thumbJobs.set(jobKey, job);
  return job;
}

/** 拿不到头像时给个灰色人形占位，避免列表里出现破图。 */
function serveFallbackAvatar(res, { noStore = false } = {}) {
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
    published: record.published ?? '',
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
    url: record.url ?? '',
    source: record.source,
    totalPages: stats.total,
    havePages: stats.have,
    complete: stats.have >= stats.total,
    hasImage: pages.length > 0 || Boolean(entry?.ugoira),
    hasCover: record.type === 'novel' ? fs.existsSync(path.join(IMAGES_DIR, `${record.pid}_cover.jpg`)) : false,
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

  // 作者头像
  if (url.startsWith('/api/avatar/')) {
    const uid = url.replace(/^\/api\/avatar\//, '').split('?')[0];

    // 命中缓存就立刻给。侧栏一屏可能有二十个作者，每个都同步等 pixiv 的话，
    // 浏览器的 6 个连接会被这串慢请求占满，连本地已缓存的图都挤不进来。
    const cached = avatarPathOf(uid);
    if (cached) return sendFile(res, cached, 'image/jpeg', 'public, max-age=86400');

    // 没缓存：先给占位，后台慢慢抓；下次渲染时自然就有了（占位响应不被缓存）
    ensureAvatar(uid).catch(() => {});
    return serveFallbackAvatar(res, { noStore: true });
  }

  // 简介：按需从详情接口补一条
  if (url.startsWith('/api/description/')) {
    const pid = url.replace(/^\/api\/description\//, '').split('?')[0];
    if (!/^\d+$/.test(pid)) return sendJson(res, 400, { error: 'pid 不合法' });
    try {
      const description = await ensureDescription(pid);
      return sendJson(res, 200, { pid, description });
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }
  }

  // 小说正文（缺就现抓，含封面）
  if (url.startsWith('/api/novel/')) {
    const pid = url.replace(/^\/api\/novel\//, '').split('?')[0];
    if (!/^\d+$/.test(pid)) return sendJson(res, 400, { error: 'pid 不合法' });
    try {
      const { txtPath, coverPath } = await ensureNovel(pid);
      const raw = await fsp.readFile(txtPath, 'utf8');
      // 去掉开头那几行 # 抬头，正文单独返回
      const content = raw.replace(/^#[^\n]*\n/gm, '').trim();
      return sendJson(res, 200, { pid, content, cover: fs.existsSync(coverPath) });
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }
  }

  // 封面：小说用抓下来的 jpg，插画退回首图缩略图
  if (url.startsWith('/api/cover/')) {
    const pid = url.replace(/^\/api\/cover\//, '').split('?')[0];
    if (!/^\d+$/.test(pid)) return sendJson(res, 400, { error: 'pid 不合法' });

    const coverPath = path.join(IMAGES_DIR, `${pid}_cover.jpg`);
    if (fs.existsSync(coverPath)) {
      return sendFile(res, coverPath, 'image/jpeg', 'public, max-age=604800');
    }

    const picked = await pickThumb(pid, 0, 512);
    if (picked) return sendFile(res, picked.filePath, picked.contentType, 'public, max-age=604800');
    return sendJson(res, 404, { error: '没有封面' });
  }

  // 列表：支持按来源、布尔查询、标签、作者、缺图筛选，以及三种排序
  if (url.startsWith('/api/records')) {
    const source = params.get('source') ?? 'illustPublic';
    const queryText = (params.get('q') ?? '').trim();
    // 默认过滤器（f）：与 q 各自编译后 AND，避免 `a OR b` 被外层 AND 改掉优先级
    const filterText = (params.get('f') ?? '').trim();
    // 评分筛选（r）：前端数字按钮拼出来的 `7/10` 或 `(7/10 OR 9/10)`。
    // 同样独立编译再 AND —— 塞进 q 的话，用户写的 `a OR b` 会把它的优先级吃掉
    const ratingText = (params.get('r') ?? '').trim();
    const tag = (params.get('tag') ?? '').trim();
    const authorId = (params.get('author_id') ?? '').trim();
    const missingOnly = params.get('missing') === '1';
    const showRemoved = params.get('removed') === '1';
    const sort = params.get('sort') ?? 'asc';
    const seed = Number(params.get('seed') ?? 1) || 1;
    const offset = Number(params.get('offset') ?? 0);
    const limit = Math.min(Number(params.get('limit') ?? 120), 500);

    let list = state.records.filter((r) => r.source === source);
    if (!showRemoved) list = list.filter((r) => r.removed !== 'yes');

    // 标签组：搜索词命中组员时展开成同义词的 OR
    const groups = state.tagGroups ? state.tagGroups.list() : [];
    // is:dead-* 需要知道「本地有没有可看的文件」「还有没有真的元数据」，查询层不猜，由这里给
    const matchCtx = { hasMedia, hasMeta: hasUsableMeta };

    if (queryText) {
      const ast = compileQuery(queryText, { groups });
      if (ast) list = list.filter((r) => matchQuery(ast, r, matchCtx));
    }

    if (filterText) {
      const filterAst = compileQuery(filterText, { groups });
      if (filterAst) list = list.filter((r) => matchQuery(filterAst, r, matchCtx));
    }

    if (ratingText) {
      const ratingAst = compileQuery(ratingText, { groups });
      if (ratingAst) list = list.filter((r) => matchQuery(ratingAst, r, matchCtx));
    }

    if (tag) list = list.filter((r) => (r.bookmark_tags ?? []).includes(tag));
    if (authorId) list = list.filter((r) => String(r.author_id ?? '') === authorId);

    if (missingOnly) {
      // 按页判断：多页作品只下了首张也算「未下载完」
      list = list.filter((r) => !isComplete(r));
    }

    list = orderRecords(list, sort, seed);

    const total = list.length;
    const page = list.slice(offset, offset + limit).map(decorate);
    return sendJson(res, 200, { total, offset, limit, items: page });
  }

  // 作者聚合：默认按收藏作品数降序
  if (url.startsWith('/api/authors')) {
    const source = params.get('source');
    const queryText = (params.get('q') ?? '').trim();
    const ast = queryText ? compileQuery(queryText) : null;

    const map = new Map();

    for (const record of state.records) {
      if (source && record.source !== source) continue;
      if (record.removed === 'yes') continue;
      if (ast && !matchQuery(ast, record)) continue;
      if (record.status === 'unavailable') continue;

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

    const authors = [...map.values()]
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .map((item) => ({ ...item, sources: [...item.sources] }));

    return sendJson(res, 200, { total: authors.length, authors });
  }

  /* ── 后端配置 ──────────────────────────────────────────────
   * GET  返回 { config, fields }，面板照着 fields 渲染，不硬编码表单。
   * POST 接受 { patch: { 'pacer.pauseChance': 0.02 } }，逐项校验后原子写回 config.json。
   *
   * 跨站风险：服务只监听 127.0.0.1，且这是 application/json 的 POST（会触发预检），
   * 我们的响应不带 CORS 头，所以别处的网页发不过来。
   */
  if (url === '/api/config' || url.startsWith('/api/config?')) {
    if (req.method !== 'POST') {
      return sendJson(res, 200, { config: state.config, fields: configFieldsForClient() });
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

    try {
      for (const [dotted, raw] of Object.entries(patch)) {
        const field = CONFIG_FIELDS.find((item) => item.path === dotted);
        if (!field) return sendJson(res, 400, { error: `未知配置项：${dotted}` });

        const value = coerceConfigValue(field, raw);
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

    /* 热应用：能改字段就生效的就地改，别让用户为了改个间隔去重启。
     * 原则是「改不动的才需要重启」——现在只剩 launch.port（要重新监听）。 */
    const applied = [];
    const touchedPaths = new Set(touched.map((field) => field.path));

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

    // 凭据：cookie 为空时回到文件，和启动时的规则保持一致
    if (touchedPaths.has('cookie') || touchedPaths.has('cookieFile') || touchedPaths.has('userId')) {
      let cookie = next.cookie ?? '';
      if (!cookie) {
        const file = path.join(ROOT, next.cookieFile ?? '.secrets/cookies.txt');
        try {
          cookie = (await fsp.readFile(file, 'utf8')).trim();
        } catch {
          cookie = '';
        }
      }
      state.client?.setCredentials({ cookie, userId: next.userId ?? '' });
      applied.push('账号凭据');
    }

    // 打开方式是给托盘看的：补发一行握手，launcher 收到就换成新模式
    if (touchedPaths.has('launch.browser')) {
      console.log(`[launch] browser=${next.launch?.browser ?? 'edge-app'}`);
      applied.push('打开方式');
    }

    if (
      touchedPaths.has('download.avifQuality') ||
      touchedPaths.has('download.keepOriginal')
    ) {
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

  if (url.startsWith('/api/state')) {
    return sendJson(res, 200, {
      sources: SOURCES.map((s) => ({
        key: s.key,
        label: s.label,
        count: state.bySource.get(s.key) ?? 0,
      })),
      downloaded: state.imageIndex.size,
      records: state.records.length,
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
    const source = params.get('source') ?? 'illustPublic';
    const includeWork = params.get('include') === '1';
    const counter = new Map(); // 原始标签 -> { count, own }
    const byNorm = new Map(); // 归一化标签 -> 次数（处理大小写不一致）
    const groupDocs = state.tagGroups ? state.tagGroups.list() : [];
    const groupSets = new Map(); // 组 id -> Set(pid)

    const norm = (tag) => String(tag ?? '').trim().toLowerCase();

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

    for (const record of state.records) {
      if (record.source !== source) continue;

      // 同一作品上的同名标签只算一次；大小写不同视为同一个（和卡片上的去重一致）
      const seen = new Set();
      const pid = String(record.pid ?? '');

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

    return sendJson(res, 200, { tags: list, includeWork, groups });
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

    const source = params.get('source') ?? 'illustPublic';
    const target = (params.get('target') ?? '').trim();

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
    const info = await state.media.info(pid, Number(pageRaw) || 0);
    return sendJson(res, 200, info);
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

  /* ── 媒体维护：批量补原图 / 批量清理原图 / 删除 ──────────
   * 批量任务同一时间只允许一个，进度靠 /api/media/job 轮询。
   */
  if (url === '/api/media/job' && req.method === 'GET') {
    return sendJson(res, 200, pickMaintJob());
  }

  if (url === '/api/media/backfill' && req.method === 'POST') {
    if (mediaJob.running) return sendJson(res, 409, { error: '清理任务在跑，等它结束' });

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
      return sendJson(res, 200, { ok: true, job: startMediaJob('cleanup') });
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
    if (mediaJob.running) return sendJson(res, 409, { error: '清理任务在跑，等它结束' });

    const body = await readBody(req).catch(() => ({}));
    return sendJson(res, 200, { ok: true, ...startUgoiraBatch(body.crf) });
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
      queueDescriptionSave(pid);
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
      queueDescriptionSave(pid); // 和简介共用同一条写回队列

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

    try {
      const result = await withBookmarkLock(() =>
        editBookmark({
          client: state.client,
          files: DATA_FILES,
          kind,
          pid,
          tags,
          isPrivate,
          source: record.source,
        }),
      );

      // 内存同步成刚写入磁盘的样子，界面不必重新拉一整页
      const merged = absorbEditResult(record, result);

      return sendJson(res, 200, {
        ok: true,
        pid,
        moved: result.moved,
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
    if (record.status === 'unavailable') {
      return sendJson(res, 400, { error: '作品已失效，不能评分' });
    }
    if (record.removed === 'yes') {
      return sendJson(res, 400, { error: '这条收藏已经取消，不能评分' });
    }

    const kind = kindOf(record);

    try {
      const result = await withBookmarkLock(() =>
        setBookmarkRating({
          client: state.client,
          files: DATA_FILES,
          kind,
          pid,
          rating,
          source: record.source,
          drop: String(body.drop ?? ''),
        }),
      );

      const merged = absorbEditResult(record, result);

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

    // 滚动只看封面：每个作品排一个「第 0 页」任务，够卡片显示就行
    const { added, blocked } = enqueuePages(pids, { mode: 'first' });
    return sendJson(res, 200, { added, blocked: blocked ?? null, queue: queueSnapshot() });
  }

  // 队列状态：前端轮询这个来更新卡片
  if (url.startsWith('/api/queue/clear')) {
    const dropped = queue.pending.splice(0);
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
    return sendJson(res, 200, queueSnapshot());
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

  if (url.startsWith('/api/stats')) {
    // 命令行那边可能刚写了禁令，先把磁盘状态同步进来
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
      unavailable: [...state.unavailable],
      pages: { total: allPagesTotal, done: allPagesDone, missing: allPagesTotal - allPagesDone },
    });
  }

  // 把「所有还没下载的」一次性塞进队列
  if (url.startsWith('/api/enqueue-all')) {
    const source = params.get('source');
    // mode=first：每个作品只补首张，不给没图的作品排队补简介
    const wantMode = params.get('mode') === 'first' ? 'first' : 'full';
    const pids = [];
    // 图都齐了、只差简介的作品：不用排下载任务，后台慢慢补（普通通道，别扎堆）
    const descOnly = [];

    for (const record of state.records) {
      if (source && record.source !== source) continue;
      if (record.removed === 'yes') continue;
      if (record.status === 'unavailable') continue;
      if (record.type === 'novel') continue; // 小说没有图片，不参与图片批量下载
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

    const { added, blocked } = enqueuePages(pids, { mode: wantMode, retryFailed: true });

    // 简介不是「页」，单独顺着补；同一件作品已经抓过就跳过（内部有去重与空值记忆）
    if (descOnly.length > 0) {
      void (async () => {
        for (const pid of descOnly) await ensureDescription(pid, { fast: false }).catch(() => {});
      })();
    }

    return sendJson(res, 200, {
      candidates: pids.length + descOnly.length,
      added,
      mode: wantMode,
      blocked: blocked ?? null,
      queue: queueSnapshot(),
    });
  }

  // 手动触发全量完整性校验
  if (url.startsWith('/api/verify')) {
    if (!verifyState.running) runVerify();
    return sendJson(res, 202, verifyState);
  }

  // 单个下载（点开大图时用）：按缺页建 N 个任务，阻塞等到全部落盘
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

    // 动图只有一整包：zip 到了就算完成，编码会自己排进编码队列
    if (record.type === 'ugoira') {
      if (state.imageIndex.get(pid)?.video) return sendJson(res, 200, { status: 'already', files: 1 });

      const queued = enqueueUgoira([pid], { priority: true });
      if (queued.blocked) return sendJson(res, 429, { error: guardMessage(queued.blocked) });

      const deadline = Date.now() + 180000;
      while (Date.now() < deadline) {
        if (fs.existsSync(ugoiraZipPath(pid))) return sendJson(res, 200, { status: 'ok', files: 1 });
        const reason = queue.failed.get(ugoiraTaskKey(pid));
        if (reason && !queue.queued.has(ugoiraTaskKey(pid))) return sendJson(res, 502, { error: reason });
        await sleep(250);
      }
      return sendJson(res, 504, { error: '下载超时，已转入后台队列继续' });
    }

    const total = Math.max(1, Number(record.pages) || 1);
    const missing = [];
    for (let page = 0; page < total; page += 1) {
      if (!pageHas(pid, page, 'auto')) missing.push(page);
    }
    if (missing.length === 0) return sendJson(res, 200, { status: 'already', files: total });

    const queued = enqueuePages([pid], { mode: 'full', priority: true });
    if (queued.blocked) return sendJson(res, 429, { error: guardMessage(queued.blocked) });

    const deadline = Date.now() + 180000;
    while (Date.now() < deadline) {
      let present = 0;
      for (let page = 0; page < total; page += 1) {
        if (pageHas(pid, page, 'auto')) present += 1;
      }
      if (present >= total) return sendJson(res, 200, { status: 'ok', files: present });

      // 缺的页既不在队列也没在跑，说明它们已经失败了 —— 别让前端干等三分钟
      const stillQueued = missing.some((page) => queue.queued.has(pageTaskKey(pid, page, 'auto')));
      if (!stillQueued) {
        const reason = missing.map((page) => queue.failed.get(pageTaskKey(pid, page, 'auto'))).find(Boolean);
        if (reason) return sendJson(res, 502, { error: reason });
        return sendJson(res, 200, { status: 'partial', files: present });
      }

      await sleep(250);
    }

    return sendJson(res, 504, { error: '下载超时，已转入后台队列继续' });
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
    const wantWidth = Number(searchParams(url).get('w') ?? 0) || 256;
    try {
      const picked = await pickThumb(pid, page, wantWidth);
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

  // 白名单 + 防穿越：只允许 viewer 目录下的纯文件名
  if (!/^[\w.-]+$/.test(name)) {
    res.writeHead(400);
    res.end('bad path');
    return;
  }

  const filePath = path.join(VIEWER_DIR, name);
  if (!filePath.startsWith(VIEWER_DIR + path.sep)) {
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
    if (url.startsWith('/api/ugoira/poster/')) return serveUgoiraPoster(res, url);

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
    // 机器可读的握手行：端口可能因占用自动 +1，launcher（PLAN 11.4）不许自己拼 URL，
    // 只认这一行。改格式就等于改契约，两边要一起改。
    console.log(`[launch] url=${url}`);
    // 托盘按这一行决定「打开前端」用哪种方式；配置里改了会再补发一次
    console.log(`[launch] browser=${state.config?.launch?.browser ?? 'edge-app'}`);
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
  spawn(exe, [`--app=${url}`, '--window-size=1500,950'], { detached: true, stdio: 'ignore' }).unref();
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

  // 1. 不再领新任务。排队中的直接丢弃，在途的（最多 QUEUE_CONCURRENCY 个）等它自己跑完。
  syncJob.stopRequested = true;
  if (state.convert?.running) state.convert.stopRequested = true;
  const dropped = queue.pending.splice(0);
  // 编码队列里还没开始的也一并放掉，等待中的接口会拿到「正在退出」
  encodeJob.stopRequested = true;
  for (const task of encodeQueue.splice(0)) {
    encodeJob.total = Math.max(0, encodeJob.total - 1);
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

  // 4. 简介攒在内存里还没落盘的先写掉，否则刚抓到的那几条会跟着进程一起没了
  try {
    await flushDescriptionSaves();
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

async function main() {
  await fsp.mkdir(THUMB_DIR, { recursive: true });
  await fsp.mkdir(TMP_DIR, { recursive: true });
  await fsp.mkdir(ORIG_DIR, { recursive: true });

  // 媒体索引要在读记录之前建好：下面的 scanImages 会用它的原图扩展名信息
  state.media = createMediaStore(IMAGES_DIR, { log: (text) => console.log(`  [媒体] ${text}`) });
  const mediaScan = await state.media.scan();
  console.log(`  媒体索引：${mediaScan.entries} 页（含原图与压缩版）`);

  state.config = await loadConfig();
  setupExitHandlers();
  // 这一行是特意留的：这个开关以前会「静默关闭」（config.json 没写 bookmarkTags 段），
  // 同步进来的作品就是没有标签，界面上一点提示也没有。现在至少启动时能看见状态。
  console.log(`  收藏标签：同步时${state.config.bookmarkTags.enabled ? '会' : '不会'}抓取`);
  await loadRecords();
  await refreshIndex();

  state.tagGroups = createTagGroupStore(TAG_GROUPS_PATH, {
    log: (text) => console.log(`  [标签组] ${text}`),
  });

  const cookieFile = path.join(ROOT, state.config.cookieFile ?? '.secrets/cookies.txt');
  let cookie = state.config.cookie ?? '';
  if (!cookie && fs.existsSync(cookieFile)) cookie = (await fsp.readFile(cookieFile, 'utf8')).trim();

  // 节奏控制要在两个限速器之前建好：接口和图片共用同一本账，
  // 休息时整条下载线一起停，而不是各停各的。
  state.pacer = new RequestPacer({ ...DEFAULT_PACER, ...(state.config.pacer ?? {}) }, {
    log: (text) => console.log(`  [节奏] ${text}`),
  });

  state.client = new PixivClient({
    cookie,
    proxy: state.config.proxy,
    limiter: new RateLimiter(state.config.intervalMs ?? 2000, 250, state.pacer),
    userId: state.config.userId,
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

  console.log(`已加载 ${state.records.length} 条记录，${state.imageIndex.size} 个作品已下载。`);

  const guardStatus = state.guard.status();
  if (guardStatus.blocked) {
    console.warn(
      '\n⚠️  上次检测到 pixiv 的「过度访问警告」，下载队列已停用。' +
        '\n   在界面点「恢复运行」，或执行 node src/cli.mjs resume。\n',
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

  // 端口来自 config.launch.port（默认 7788）；占用时 listen() 自动 +1，
  // 所以 launcher 必须认 [launch] url= 那行握手，不能自己拼。
  const preferredPort = Number(state.config.launch?.port) || BASE_PORT;
  listen(preferredPort);
}

main().catch((err) => {
  console.error('初始化失败:', err);
  process.exit(1);
});
