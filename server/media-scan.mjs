/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { LEGACY_QUALITY } from './media.mjs';

/** 缩略图排名同时用于缩略图索引和面板统计。 */
export function thumbRankOf(quality, ext) {
  return ext === 'avif' ? 1000 + Number(quality || 0) : Number(quality || 0);
}

export function parseThumbName(name) {
  // 无 q 的旧缩略图是 q40，主图的 LEGACY_QUALITY 对它不适用。
  const avif = name.match(/^(\d+_(?:p\d+|cover))_512(?:q(\d+))?\.avif$/);
  if (avif) {
    const quality = Number(avif[2] ?? 40);
    return { key: avif[1], quality, ext: 'avif', rank: thumbRankOf(quality, 'avif') };
  }
  const jpeg = name.match(/^(\d+_p\d+)(?:_(\d+))?s?\.jpg$/) ?? name.match(/^(\d+_cover)_(\d+)s?\.jpg$/);
  if (!jpeg) return null;
  const size = Number(jpeg[2] ?? 0);
  const rank = size >= 512 ? 30 : size >= 256 ? 20 : 10;
  return { key: jpeg[1], quality: 0, ext: 'jpg', rank };
}

// 统计是尽力读取的快照。缺目录或 stat 失败的文件跳过，结果不能作为删除依据。
// 先按名字筛选，再分批测量。按 readdir 的顺序归并，保留同键旧文件的覆盖顺序。
async function scanDirectory(io, dir, classify, capture) {
  const names = await io.readdir(dir).catch(() => []);
  const batch = [];
  async function flush() {
    const stats = await Promise.all(batch.map(({ name }) => io.stat(path.join(dir, name)).catch(() => null)));
    for (let i = 0; i < batch.length; i += 1) {
      const stat = stats[i];
      if (!stat) continue;
      batch[i].accept(stat.size);
      if (capture && stat.isFile()) {
        const name = batch[i].name;
        const pid = /^(?:ugoira-)?(\d+)[_.]/.exec(name)?.[1];
        if (pid) capture(pid, { path: path.join(dir, name), bytes: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino });
      }
    }
    batch.length = 0;
  }
  for (const name of names) {
    const accept = classify(name);
    if (!accept) continue;
    batch.push({ name, accept });
    if (batch.length === 64) await flush();
  }
  if (batch.length) await flush();
}

function addFile(map, pid, bytes) {
  const item = map.get(pid) ?? { bytes: 0, files: 0 };
  item.bytes += bytes;
  item.files += 1;
  map.set(pid, item);
}

function addVersion(map, key, quality, bytes) {
  const versions = map.get(key) ?? [];
  versions.push({ quality, bytes });
  map.set(key, versions);
}

// 所有路径由入口传入。三个目录各列举一次，头像只判断文件名。
export async function scanMediaFiles({ images, originals, thumbnails, capture }, io = fsp) {
  const pages = new Map();
  const covers = new Map();
  const orig = new Map();
  const coverOrig = new Map();
  const coverLegacy = new Map();
  const zip = new Map();
  const video = new Map();
  const texts = new Map();
  const illustrations = new Map();
  const thumbs = new Map();
  const thumbRanks = new Map();
  const avatarIds = new Set();

  function image(name) {
    const avif = name.match(/^(\d+)_(p\d+|cover)(?:_q(\d+))?\.avif$/);
    if (avif) {
      const [, pid, part, q] = avif;
      const quality = Number(q ?? LEGACY_QUALITY);
      return part === 'cover'
        ? (bytes) => addVersion(covers, pid, quality, bytes)
        : (bytes) => addVersion(pages, pid + '_' + part, quality, bytes);
    }
    const animation = name.match(/^(\d+)_ugoira\.(zip|mp4)$/);
    if (animation) return (bytes) => (animation[2] === 'zip' ? zip : video).set(animation[1], bytes);
    const text = name.match(/^(\d+)\.txt$/);
    if (text) return (bytes) => addFile(texts, text[1], bytes);
    // 上传插图跨账号共享，只计占用。前缀不命中 capture 的 PID 规则，不进入批量删除。
    const illustration = name.match(/^novel-(\d+)-\d+\.img$/);
    if (illustration) return bytes => addFile(illustrations, illustration[1], bytes);
    const cover = name.match(/^(\d+)_cover\.(jpe?g|png|webp|gif)$/i);
    if (cover) return (bytes) => coverLegacy.set(cover[1], bytes);
  }

  function original(name) {
    const page = name.match(/^(\d+)_p(\d+)\.(?:jpe?g|png|gif|webp)$/i);
    if (page) return (bytes) => orig.set(page[1] + '_p' + page[2], bytes);
    const cover = name.match(/^(\d+)_cover\.(?:jpe?g|png|gif|webp)$/i);
    if (cover) return (bytes) => coverOrig.set(cover[1], bytes);
  }

  function thumbnail(name) {
    const avatar = name.match(/^avatar-(\d+)\.jpg$/);
    if (avatar) {
      avatarIds.add(avatar[1]);
      return;
    }
    // 占用含动图海报和各代缩略图。仅能参与择优显示的文件进入质量排名。
    const info = parseThumbName(name);
    const pid = name.match(/^(\d+)_(?:(?:p\d+|cover)_\d+(?:q\d+)?\.avif|(?:p\d+(?:_\d+s?)?|cover_\d+s?)\.jpg)$/)?.[1]
      ?? name.match(/^ugoira-(\d+)\.jpg$/)?.[1];
    if (!pid && !info) return;
    return (bytes) => {
      if (pid) addFile(thumbs, pid, bytes);
      if (!info) return;
      const ranks = thumbRanks.get(info.key) ?? new Map();
      ranks.set(info.rank, { quality: info.quality, rank: info.rank, bytes });
      thumbRanks.set(info.key, ranks);
    };
  }

  await Promise.all([
    scanDirectory(io, images, image, capture),
    scanDirectory(io, originals, original, capture),
    scanDirectory(io, thumbnails, thumbnail, capture),
  ]);
  return { pages, covers, orig, coverOrig, coverLegacy, zip, video, texts, illustrations, thumbs, thumbRanks, avatarIds };
}

// 同一账号的并发读取复用一次扫描。失效时直接丢弃本次引用，旧请求结束不能回填新缓存。
export function createMediaStatsCache(load, now = Date.now) {
  let entry;
  function invalidate() {
    entry = undefined;
  }
  function read(uid) {
    if (entry && entry.uid === uid && now() < entry.expires) return entry.promise;
    const current = { uid, expires: Infinity };
    current.promise = load(uid).then((data) => {
      current.expires = now() + 30_000;
      return data;
    }, (err) => {
      if (current === entry) invalidate();
      throw err;
    });
    entry = current;
    return current.promise;
  }
  return { read, invalidate };
}
