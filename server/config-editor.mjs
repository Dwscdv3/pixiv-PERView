/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import fsp from 'node:fs/promises';
import path from 'node:path';

export async function readConfigFile(file) {
  try {
    const data = JSON.parse(await fsp.readFile(file, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('配置文件格式错误');
    return data;
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new Error('无法读取现有配置，请先检查文件格式和权限');
  }
}

/* ── 后端配置：字段表 / 校验 / 原子写 ────────────────────────
 * 面板由这张表驱动，前端不硬编码表单 —— 以后接 AI 翻译，只需要往表里加几行。
 *
 * effect 决定改完怎么生效：
 *   live    立即生效（pacer 参数、AVIF 质量这类运行时现读的）
 *   restart 需要重启查看器（端口需要重新监听）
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
const privateFields = new Set(['ai.apiKey', 'telegram.token']);

export function publicConfig(config) {
  const result = {};
  for (const { path } of CONFIG_FIELDS) {
    const value = path.split('.').reduce((object, key) => object?.[key], config);
    if (value == null || typeof value === 'object' || privateFields.has(path)) continue;
    if (typeof value === 'string' && /^https?:\/\/[^/]*@/i.test(value)) continue;
    configSet(result, path, value);
  }
  return result;
}

export function configFieldsForClient(config = {}) {
  return CONFIG_FIELDS.map((field) => {
    if (!privateFields.has(field.path)) return field;
    const configured = Boolean(field.path.split('.').reduce((obj, key) => obj?.[key], config));
    const placeholder = configured ? '已配置，留空保持，输入 - 清除' : '未配置';
    return { ...field, type: 'password', placeholder };
  });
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

// 只生成变更计划。写盘和热应用由调用者依次执行，校验失败时原始配置保持不变。
export function planConfigPatch(current, patch) {
  const next = structuredClone(current);
  const touched = [];
  const livePacer = {};
  const liveGuard = {};
  const telegramPatch = {};

  for (const [dotted, raw] of Object.entries(patch)) {
    const field = CONFIG_FIELDS.find((item) => item.path === dotted);
    if (!field) throw new Error(`未知配置项：${dotted}`);
    const value = coerceConfigValue(field, privateFields.has(dotted) && raw === '-' ? '' : raw);
    touched.push(field);

    // telegram.* 单独写入 .secrets/telegram.json。
    if (dotted.startsWith('telegram.')) {
      telegramPatch[dotted.slice('telegram.'.length)] = value;
      continue;
    }
    configSet(next, dotted, value);
    if (dotted.startsWith('pacer.')) livePacer[dotted.slice('pacer.'.length)] = value;
    if (dotted.startsWith('guard.')) liveGuard[dotted.slice('guard.'.length)] = value;
  }

  return { next, touched, livePacer, liveGuard, telegramPatch };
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
export async function writeConfigFile(file, config) {
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await fsp.writeFile(tmp, serializeConfig(config), 'utf8');
  await fsp.rename(tmp, file);
}
