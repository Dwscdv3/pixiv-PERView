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
 * 把作品分享到 Telegram 频道。
 *
 * 只用 Bot API 的**发送**接口：不轮询、不挂 webhook、不保存 offset。
 * 这一点是刻意的 —— 用户可能把这个 bot 同时挂在别处轮询，
 * 一旦我们调 getUpdates 并带上 offset，就等于把消息从对方的队列里删掉。
 * 所以这里一个读接口都不碰，频道地址也全靠本地解析。
 *
 * 实测约束（2026-12-07 验证）：
 *   · sendPhoto 不接受 AVIF，服务端直接 400 IMAGE_PROCESS_FAILED（不是白名单拦截，是解码失败）
 *   · sendDocument 什么都能传，但对方看到的是文件，要下载才能看
 *   · 所以图片一律转 JPEG，长边 2560 / q88 —— 实测转完体积几乎不变
 */
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { httpsRequest } from './http.mjs';

export const TELEGRAM_DEFAULTS = { enabled: false, token: '', channel: '' };

const API_ROOT = 'https://api.telegram.org';
const MAX_CAPTION = 1024;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MEDIA_GROUP = 10;
/** 不指定页码时的默认行为：只发前 10 页（一组相册的量），其余在文案里交代。 */
const QUICK_PAGES = 10;
const JPEG_LONG_EDGE = 2560;
const JPEG_QUALITY = 88;
/** 上传之间留一点缝，别把频道刷成一堵墙。 */
const SEND_GAP_MS = 400;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ── 凭据 ──────────────────────────────────────────────── */

export function telegramSecretsPath(root) {
  return path.join(root, '.secrets', 'telegram.json');
}

/** 只认这三个键：文件里就算写了别的也别带进运行时。 */
function pickSettings(raw) {
  const out = { ...TELEGRAM_DEFAULTS };
  if (!raw || typeof raw !== 'object') return out;
  out.enabled = Boolean(raw.enabled);
  out.token = typeof raw.token === 'string' ? raw.token.trim() : '';
  out.channel = typeof raw.channel === 'string' ? raw.channel.trim() : '';
  return out;
}

export async function loadTelegramSettings(root) {
  try {
    const text = await fsp.readFile(telegramSecretsPath(root), 'utf8');
    return pickSettings(JSON.parse(text));
  } catch (err) {
    if (err.code === 'ENOENT') return { ...TELEGRAM_DEFAULTS };
    // 文件坏掉不该让整个配置面板打不开：退回默认值，日志里留一句
    if (err instanceof SyntaxError) {
      console.warn(`[telegram] .secrets/telegram.json 不是合法 JSON，已按默认值处理`);
      return { ...TELEGRAM_DEFAULTS };
    }
    throw err;
  }
}

export async function saveTelegramSettings(root, patch) {
  const current = await loadTelegramSettings(root);
  const next = pickSettings({ ...current, ...patch });
  const file = telegramSecretsPath(root);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  // token 是密钥，落盘就 0600（Windows 上这个参数基本无效，但至少不是全世界可读）
  await fsp.writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await fsp.rename(tmp, file);
  return next;
}

/**
 * 频道地址 → chat_id。
 *
 * 认三种写法：`@username`、`-1001234567890`、`https://t.me/c/1234567890/17`。
 * 私有频道的分享链接里那串数字是「内部 id」，前面补 -100 就是 chat_id ——
 * 这样就不用为了拿 id 去调 getUpdates（会把消息从别处轮询的队列里删掉）。
 */
export function parseChannel(input) {
  const text = String(input ?? '').trim();
  if (!text) return null;

  if (/^@[A-Za-z][A-Za-z0-9_]{4,}$/.test(text)) return text;

  // 纯数字：-100… 原样用；只抄了后半截的内部 id 补上 -100；
  // 短号（用户 id）原样放行 —— 频道栏不该填它，但调试时发给自己最方便
  if (/^-?\d+$/.test(text)) {
    if (text.startsWith('-')) return text;
    if (text.length >= 10) return `-100${text}`;
    return text;
  }

  const privateLink = text.match(/t\.me\/c\/(\d+)/i);
  if (privateLink) return `-100${privateLink[1]}`;

  const publicLink = text.match(/t\.me\/([A-Za-z][A-Za-z0-9_]{4,})/i);
  if (publicLink) return `@${publicLink[1]}`;

  return null;
}

/* ── 文案 ──────────────────────────────────────────────── */

export function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** pixiv 的简介是 HTML 片段，转成能塞进 caption 的纯文本。 */
export function cleanText(html) {
  if (!html) return '';
  const stripped = String(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div)>/gi, '\n')
    .replace(/<[^>]*>/g, '');
  return stripped
    .replace(/&(#[xX]?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity) => {
      if (entity.startsWith('#')) {
        const hex = entity[1] === 'x' || entity[1] === 'X';
        const code = parseInt(hex ? entity.slice(2) : entity.slice(1), hex ? 16 : 10);
        return Number.isInteger(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      }
      return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function workUrl(record) {
  if (record?.url) return record.url;
  const pid = record?.pid ?? '';
  return record?.type === 'novel'
    ? `https://www.pixiv.net/novel/show.php?id=${pid}`
    : `https://www.pixiv.net/artworks/${pid}`;
}

/**
 * 三段式文案，跟参考项目 telegram-bot-pixiv-memories 一致：
 *
 *   <a href="作品">标题</a>
 *   by <a href="作者">作者</a>
 *   <blockquote expandable>简介…还有 N 页未分享</blockquote>
 *
 * 标题优先用译文：这个频道是给自己看的，日文原名点链接就能看到。
 * `omitted` 是没发出去的页数，跟参考项目一样塞在折叠块的末尾。
 */
export function buildCaption(record, { omitted = 0 } = {}) {
  const title = String(record?.title_trans ?? '').trim() || String(record?.title ?? '').trim() || '（无标题）';
  const header = `<a href="${workUrl(record)}">${escapeHtml(title)}</a>`;

  const author = String(record?.author ?? '').trim();
  const authorId = String(record?.author_id ?? '').trim();
  const authorLine = author
    ? (authorId ? `by <a href="https://www.pixiv.net/users/${authorId}">${escapeHtml(author)}</a>` : `by ${escapeHtml(author)}`)
    : '';

  const body = cleanText(record?.desc_trans) || cleanText(record?.description);
  const note = omitted > 0 ? `另有 ${omitted} 页未分享` : '';

  // 折叠块里"><a href>" 不算长度（Telegram 按解析后的文本计数），这里按纯文本文的
  const wrapperLength = '<blockquote expandable></blockquote>'.length + 1;
  const budget = MAX_CAPTION - header.length - authorLine.length - wrapperLength
    - (note ? note.length + 2 : 0);
  const clip = (text) => (text.length <= budget ? text : budget > 1 ? `${text.slice(0, budget - 1).trimEnd()}…` : '');

  const parts = [header, authorLine].filter(Boolean);
  const inner = [clip(body), note].filter(Boolean).join('\n\n');
  if (inner) parts.push(`<blockquote expandable>${escapeHtml(inner)}</blockquote>`);
  return parts.join('\n');
}

/**
 * 把前端传来的页码收敛成 0 基索引数组。
 *
 * **入参是 1 基页码**，跟参考项目 telegram-bot-pixiv-memories 的
 * `parsePageSelection` 同一套约定（那边也是 1,3,5-7 这种写法），
 * 免得界面上显示"第 1 页"、请求里却传 0，两边各记一套。
 *
 * 什么都不传 = 快速分享：前 10 页。传了但一个都不合法就直接报错 ——
 * 那种情况说明前端算错了，静静退回「前 10 页」会让人以为选择生效了。
 */
export function normalizePages(pages, total) {
  const quick = () => Array.from({ length: Math.min(total, QUICK_PAGES) }, (_, i) => i);
  // 空数组当作「没指定」：界面上清空后是不允许点的，真收到空数组说明是接口调用
  if (pages === undefined || pages === null) return quick();
  if (!Array.isArray(pages)) throw new Error('pages 必须是数组');
  if (pages.length === 0) return quick();

  const picked = new Set();
  for (const raw of pages) {
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > total) continue;
    picked.add(value - 1);
  }
  if (picked.size === 0) throw new Error(`没有可分享的页码（这个作品共 ${total} 页）`);
  return [...picked].sort((a, b) => a - b);
}

/* ── 上传 ──────────────────────────────────────────────── */

function buildMultipart(fields, files) {
  const boundary = `----perview${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`;
  const chunks = [];

  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    chunks.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      'utf8',
    ));
  }

  for (const [field, file] of Object.entries(files)) {
    chunks.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${file.name}"\r\n` +
      `Content-Type: ${file.mime}\r\n\r\n`,
      'utf8',
    ));
    chunks.push(file.buffer);
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }

  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

/**
 * 调一个 Bot API 方法。所有方法都能走 JSON POST，只有带文件时改用 multipart。
 *
 * 返回 result；`ok: false` 时把 description 原样抛出来 —— 用户看到的是
 * 「Bad Request: not enough rights」，比「分享失败」有用得多。
 */
async function telegramCall(method, { token, proxy, fields, files, timeoutMs = 120000 }) {
  if (!token) throw new Error('还没有填 Bot Token');
  const url = `${API_ROOT}/bot${token}/${method}`;

  const options = { method: 'POST', proxy, timeoutMs, binary: false };
  if (files && Object.keys(files).length > 0) {
    const form = buildMultipart(fields ?? {}, files);
    options.headers = { 'Content-Type': form.contentType };
    options.body = form.body;
  } else {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(fields ?? {});
  }

  const res = await httpsRequest(url, options);
  let data = null;
  try {
    data = JSON.parse(res.body);
  } catch {
    throw new Error(`Telegram 返回了非 JSON（HTTP ${res.status}）`);
  }

  if (!data.ok) {
    const err = new Error(`Telegram 拒绝（${data.error_code}）：${data.description}`);
    err.errorCode = data.error_code;
    err.description = data.description;
    throw err;
  }
  return data.result;
}

/** 探一次 token 和频道：保存设置时用来告诉用户「到底通没通」。 */
export async function probeTelegram({ token, channel, proxy }) {
  const out = { bot: null, chat: null, canPost: null };
  if (!token) return out;

  const me = await telegramCall('getMe', { token, proxy, timeoutMs: 20000 });
  out.bot = me?.username ? `@${me.username}` : String(me?.id ?? '');

  const chatId = parseChannel(channel);
  if (!chatId) return out;
  try {
    const chat = await telegramCall('getChat', { token, proxy, fields: { chat_id: chatId }, timeoutMs: 20000 });
    out.chat = chat?.title ?? chat?.username ?? chatId;
    if (chat?.type === 'channel') out.canPost = chat?.can_post_messages ?? 'unknown';
  } catch (err) {
    out.chatError = err.description || err.message;
  }
  return out;
}

function runMagick(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('magick', args, { windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (err) => reject(new Error(`magick 启动失败：${err.message}`)));
    child.on('close', (code) => (code === 0
      ? resolve()
      : reject(new Error(`magick 退出码 ${code}：${stderr.slice(0, 200)}`))));
  });
}

/**
 * 一张本地图 → 可以直接 sendPhoto 的字节。
 *
 * JPEG/PNG 且不超限就原样发（省一次有损重编码）；其余（AVIF / WebP / 超限）
 * 一律转 JPEG。透明底铺白，否则 PNG 会被转成黑底。
 *
 * 扩展名按**实际读到的文件**判断，不用 media.resolve() 给的 ext ——
 * 那个字段描述的是原图，原图被清理掉以后仍会留着旧值，
 * 照着它判断会把 <pid>_p0.avif 当 JPEG 传上去（Telegram 直接 IMAGE_PROCESS_FAILED）。
 */
async function preparePhoto(srcPath, { pid, page, tmpDir }) {
  const stat = await fsp.stat(srcPath);
  const actualExt = path.extname(srcPath).slice(1).toLowerCase();
  const name = `pixiv-${pid}-p${page}`;

  if ((actualExt === 'jpg' || actualExt === 'jpeg' || actualExt === 'png') && stat.size <= MAX_PHOTO_BYTES * 0.95) {
    return {
      buffer: await fsp.readFile(srcPath),
      name: `${name}.${actualExt === 'jpeg' ? 'jpg' : actualExt}`,
      mime: actualExt === 'png' ? 'image/png' : 'image/jpeg',
      asDocument: false,
    };
  }

  const target = path.join(tmpDir, `${name}.jpg`);
  await runMagick([
    srcPath,
    '-strip',
    '-background', 'white',
    '-alpha', 'remove',
    '-alpha', 'off',
    '-resize', `${JPEG_LONG_EDGE}x${JPEG_LONG_EDGE}>`,
    '-quality', String(JPEG_QUALITY),
    target,
  ]);

  const buffer = await fsp.readFile(target);
  return {
    buffer,
    name: `${name}.jpg`,
    mime: 'image/jpeg',
    // 转完还超 10MB 的话，只能当文件发；这种图基本不存在，但不能让它把整次分享挂掉
    asDocument: buffer.length > MAX_PHOTO_BYTES,
  };
}

/** 相册：一次最多 10 个，超出分多组发。只有第一组的第一张带 caption。 */
async function sendPhotos(photos, { chatId, caption, token, proxy }) {
  const ids = [];

  const push = async (method, fields, files) => {
    const result = await telegramCall(method, { token, proxy, fields, files });
    // sendMediaGroup 返回的是消息数组，其余方法返回单条
    if (Array.isArray(result)) ids.push(...result.map((item) => item?.message_id ?? null));
    else ids.push(result?.message_id ?? null);
    await sleep(SEND_GAP_MS);
  };

  const single = photos.length === 1;
  if (single) {
    await push('sendPhoto', {
      chat_id: chatId,
      caption,
      parse_mode: 'HTML',
    }, {
      photo: { name: photos[0].name, mime: photos[0].mime, buffer: photos[0].buffer },
    });
    return ids;
  }

  let first = true;
  for (let start = 0; start < photos.length; start += MEDIA_GROUP) {
    const chunk = photos.slice(start, start + MEDIA_GROUP);
    const files = {};
    const media = chunk.map((photo, index) => {
      const key = `p${start + index}`;
      files[key] = { name: photo.name, mime: photo.mime, buffer: photo.buffer };
      const item = { type: 'photo', media: `attach://${key}` };
      if (first && index === 0 && caption) {
        item.caption = caption;
        item.parse_mode = 'HTML';
      }
      return item;
    });
    await push('sendMediaGroup', { chat_id: chatId, media: JSON.stringify(media) }, files);
    first = false;
  }
  return ids;
}

async function sendDocuments(docs, { chatId, caption, token, proxy }) {
  const ids = [];
  for (let index = 0; index < docs.length; index++) {
    const doc = docs[index];
    const result = await telegramCall('sendDocument', {
      token,
      proxy,
      fields: {
        chat_id: chatId,
        ...(index === 0 && caption ? { caption, parse_mode: 'HTML' } : {}),
      },
      files: { document: { name: doc.name, mime: doc.mime, buffer: doc.buffer } },
    });
    ids.push(result?.message_id ?? null);
    await sleep(SEND_GAP_MS);
  }
  return ids;
}

/**
 * 分享一条记录到频道。
 *
 * 插画 / 漫画：选中的页面当相册发；动图：发编码好的 mp4；
 * 小说：没有分页图，只发文案和链接（封面要发的话另说）。
 *
 * `pages` 是 **1 基**页码数组，不传就是快速分享（前 10 页）；
 * 没发出去的页数会写进 caption 的折叠块。
 */
export async function shareRecord({ record, media, settings, proxy, pages }) {
  if (!record) throw new Error('找不到这条作品');
  if (!settings?.enabled) throw new Error('分享还没启用（设置 → 分享）');
  if (!settings.token) throw new Error('还没有填 Bot Token');
  const chatId = parseChannel(settings.channel);
  if (!chatId) throw new Error('频道地址看不懂：填 @username、-100… 或 t.me/c/… 链接');

  const token = settings.token;
  const pid = String(record.pid);
  const total = Math.max(1, Number(record.pages) || 1);
  const selected = normalizePages(pages, total);
  // 没发的页数写进折叠块（快速分享只发前 10 页时，这句就是唯一的交代）
  const omitted = Math.max(0, total - selected.length);
  const caption = buildCaption(record, { omitted });

  if (record.type === 'novel') {
    const result = await telegramCall('sendMessage', {
      token,
      proxy,
      fields: { chat_id: chatId, text: caption, parse_mode: 'HTML', link_preview_options: { is_disabled: false } },
    });
    return { kind: 'novel', sent: 1, skipped: 0, total: 1, selected: 1, omitted: 0, messageIds: [result?.message_id ?? null] };
  }

  if (record.type === 'ugoira') {
    const video = media?.resolveUgoira?.(pid);
    if (video?.videoPath) {
      const stat = await fsp.stat(video.videoPath);
      if (stat.size > MAX_FILE_BYTES) throw new Error(`动图 mp4 超过 50MB（${(stat.size / 1048576).toFixed(1)}MB），Bot 发不了`);
      const result = await telegramCall('sendVideo', {
        token,
        proxy,
        fields: { chat_id: chatId, caption, parse_mode: 'HTML', supports_streaming: true },
        files: { video: { name: `pixiv-${pid}.mp4`, mime: 'video/mp4', buffer: await fsp.readFile(video.videoPath) } },
      });
      return { kind: 'ugoira', sent: 1, skipped: 0, total: 1, selected: 1, omitted: 0, messageIds: [result?.message_id ?? null] };
    }
    // 还没编码就退回首帧静图，总比什么都不发强
  }

  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'perview-share-'));
  const photos = [];
  let skipped = 0;

  try {
    for (const page of selected) {
      const resolved = media?.resolve?.(pid, page);
      const srcPath = resolved?.origPath ?? resolved?.avifPath;
      if (!srcPath) { skipped += 1; continue; }
      photos.push(await preparePhoto(srcPath, { pid, page, tmpDir }));
    }

    if (photos.length === 0) {
      throw new Error('本地还没有这些页的图片，先在详情面板下载');
    }

    const images = photos.filter((item) => !item.asDocument);
    const docs = photos.filter((item) => item.asDocument);
    const messageIds = [];

    if (images.length > 0) {
      messageIds.push(...await sendPhotos(images, { chatId, caption, token, proxy }));
    }
    if (docs.length > 0) {
      // 图片都发失败过或没有图片时，才让文件那批带 caption，免得不带文案
      messageIds.push(...await sendDocuments(docs, {
        chatId,
        caption: images.length === 0 ? caption : '',
        token,
        proxy,
      }));
    }

    return {
      kind: record.type ?? 'illust',
      sent: photos.length,
      skipped,
      total,
      selected: selected.length,
      omitted,
      messageIds,
    };
  } finally {
    fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
