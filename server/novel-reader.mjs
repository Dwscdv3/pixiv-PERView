/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { inTransaction } from '../src/db.mjs';

// 仅识别下载器写的四行抬头。保留正文内的 #、段首空格和作者的空行。
export function novelContent(raw) {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const header = /^# [^\n]*\n# 作者: [^\n]*\n# 作品: https:\/\/www\.pixiv\.net\/novel\/show\.php\?id=\d+\n# 字数: \d+\n/;
  return header.test(text) ? text.replace(header, '').replace(/\n$/, '') : text;
}

export function readReading(db, uid, pid) {
  if (!uid) return { uid: '', position: 0, marks: [] };
  const progress = db.prepare('SELECT position, percent FROM novel_progress WHERE account=? AND pid=?').get(uid, pid);
  const marks = db.prepare('SELECT position, note, updated, end_position AS end FROM novel_marks WHERE account=? AND pid=? ORDER BY position')
    .all(uid, pid);
  return { uid, position: progress?.position ?? 0, percent: progress?.percent ?? 0, marks };
}

function reject(message, statusCode = 400) {
  throw Object.assign(new Error(message), { statusCode });
}

// 一次只改一个位置。进度独立于书签，旧标签页不能覆写其他标签页修改过的备注。
export function saveReading(db, uid, pid, change) {
  if (!uid || change?.uid !== uid) reject('当前账号已变更，请重新打开小说', 409);
  const { op, position, note = '', updated = 0 } = change;
  if (!Number.isSafeInteger(position) || position < 0 || position > 0x7fffffff) reject('阅读位置无效');
  if (op === 'progress') {
    const { percent = 0 } = change;
    if (!Number.isInteger(percent) || percent < 0 || percent > 100) reject('阅读进度无效');
    db.prepare('INSERT OR REPLACE INTO novel_progress(account,pid,position,percent) VALUES (?,?,?,?)')
      .run(uid, pid, position, percent);
    return { position, percent };
  }
  if (!['mark', 'delete'].includes(op) || typeof note !== 'string' || note.length > 240) reject('书签参数无效');
  const end = change.end ?? null;
  if (end !== null && (!Number.isInteger(end) || end <= position || end > 0x7fffffff)) reject('选区无效');
  return inTransaction(db, () => {
    const args = [uid, pid, position];
    const old = db.prepare('SELECT updated,end_position FROM novel_marks WHERE account=? AND pid=? AND position=?').get(...args);
    if ((old?.updated ?? 0) !== updated) reject('书签已变更，请重新打开小说', 409);
    if (op === 'delete') {
      db.prepare('DELETE FROM novel_marks WHERE account=? AND pid=? AND position=?').run(...args);
    } else {
      db.prepare('INSERT OR REPLACE INTO novel_marks(account,pid,position,note,updated,end_position) VALUES (?,?,?,?,?,?)')
        .run(...args, note.trim(), Math.max(Date.now(), updated + 1), change.end === undefined ? old?.end_position ?? null : end);
    }
    return readReading(db, uid, pid);
  });
}

function uploadIds(text) {
  return new Set(Array.from(text.matchAll(/\[uploadedimage:(\d{1,20})\]/g), match => match[1]));
}

function imageUrl(value) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && /^i\d*\.pximg\.net$/.test(url.hostname) &&
        !url.port && !url.username && !url.password && /\.(?:jpe?g|png|gif|webp|avif)$/i.test(url.pathname)) {
      return url.href;
    }
  } catch { /* 地址缺失或不合法 */ }
  return null;
}

// 存已有正文引用的地址，补取详情时仍以本地正文为准。上游漏项保留已知地址。
export function rememberImages(db, pid, text, images) {
  const ids = uploadIds(text);
  if (!ids.size || !images) return;
  inTransaction(db, () => {
    const put = db.prepare('INSERT OR REPLACE INTO novel_images VALUES (?,?,?)');
    for (const id of ids) {
      const item = images[id];
      const url = imageUrl(item?.origin) ?? imageUrl(item?.preview);
      if (url) put.run(pid, id, url);
    }
  });
}

export async function writeAtomic(file, data) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
}

function imageType(data) {
  if (data.length < 12) return null;
  if (data.readUIntBE(0, 3) === 0xffd8ff) return 'jpg';
  if (data.readUInt32BE(0) === 0x89504e47) return 'png';
  if (data.toString('ascii', 0, 3) === 'GIF') return 'gif';
  if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (data.toString('ascii', 4, 12) === 'ftypavif') return 'avif';
  return null;
}

// GET/HEAD 永远只读文件。点击补图才读映射、补详情、走限速器。不同图片共享详情请求。
export function createNovelImages({ dir, database, detail, download, saved }) {
  const pending = new Map();
  function once(key, start) {
    if (!pending.has(key)) pending.set(key, start().finally(() => pending.delete(key)));
    return pending.get(key);
  }

  async function local(pid, id) {
    const file = path.join(dir, 'novel-' + pid + '-' + id + '.img');
    let handle;
    try {
      handle = await fs.open(file, 'r');
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(12), 0, 12, 0);
      const type = imageType(buffer.subarray(0, bytesRead));
      return type ? { file, type } : null;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    } finally {
      await handle?.close();
    }
  }

  function fetchImage(pid, id) {
    return once(pid + ':' + id, async () => {
      if (await local(pid, id)) return;
      const db = database();
      const text = novelContent(await fs.readFile(path.join(dir, pid + '.txt'), 'utf8'));
      if (!uploadIds(text).has(id)) reject('正文未引用此图', 404);
      const lookup = () => imageUrl(db.prepare('SELECT url FROM novel_images WHERE pid=? AND image_id=?').get(pid, id)?.url);
      let url = lookup();
      if (!url) {
        await once(pid, async () => rememberImages(db, pid, text, (await detail(pid))?.images));
        url = lookup();
      }
      if (!url) reject('作品未提供可用的插图地址', 404);
      const data = await download(url);
      if (!imageType(data)) reject('插图格式无效', 502);
      await writeAtomic(path.join(dir, 'novel-' + pid + '-' + id + '.img'), data);
      await saved(data.length);
    });
  }

  return { local, fetchImage };
}
