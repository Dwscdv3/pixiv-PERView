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
 * 媒体索引：每一页有哪些版本、原图是什么扩展名、压缩用的什么质量。
 *
 * 为什么要有这个索引，而不是每次去扫目录：
 *   · 原图扩展名不固定（jpg / png / gif / webp…），扫目录能知道「有」，但不知道「质量」；
 *   · 压缩质量是派生参数，文件名里看不出来（老文件干脆没有 _q 后缀）；
 *   · 动图的 crf / frames / durationMs 完全没法从文件推导；
 *   · 体积和写入时间：不记就得每次 stat 两万多个文件。
 *
 * 存储：`data/PERView.db` 的 media_files / media_versions 两张表。
 * 内存里仍然常驻一份 —— resolve() / info() 是热路径，每张卡片都要查。
 * 库是唯一落盘处，启动时整份读进来，**不扫目录**。
 *
 * 扫目录校正（原 scan）变成了「媒体维护 → 重建媒体索引」的手动动作：
 * 延迟到用户点按钮，而不是每次启动都白跑两万七千次 stat。
 * 索引短暂不完整时界面自有兜底 —— resolve() 以文件系统为准，缺文件就返回「没有」。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { inTransaction } from '../src/db.mjs';

/** 改造前所有 AVIF 都是按默认质量压的，没有记录时可安全假设 50。 */
export const LEGACY_QUALITY = 50;

export const ORIG_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif']);

/**
 * 「这个文件算有内容」的门槛，和 server.mjs 的 MIN_VALID_BYTES 保持一致。
 *
 * 只拦 0 字节和写了一半就断的情况 —— 收藏里有像素画，几百字节的合法图很常见，
 * 阈值放大就会把它们误判成没下载、反复重下。
 */
const MIN_VALID_BYTES = 64;

/** media_files 的列序，写库语句和映射都按它来。 */
const FILE_COLUMNS = [
  'key',
  'pid',
  'ext',
  'orig_bytes',
  'orig_at',
  'crf',
  'video_bytes',
  'frames',
  'duration_ms',
  'width',
  'height',
  'encoded_at',
];

/** 分批 stat 出一个目录里各文件的大小。两万个文件一次开句柄会被系统限流。 */
async function readSizes(dir, names, batchSize = 400) {
  const sizes = new Map();
  for (let i = 0; i < names.length; i += batchSize) {
    await Promise.all(
      names.slice(i, i + batchSize).map(async (name) => {
        sizes.set(name, (await fsp.stat(path.join(dir, name))).size);
      }),
    );
  }
  return sizes;
}

/** 同步版的单文件判定，给每次查询用（stat 一次，比 existsSync 只多一点点）。 */
function isUsableFile(target) {
  try {
    const stat = fs.statSync(target);
    return stat.isFile() && stat.size >= MIN_VALID_BYTES;
  } catch {
    return false;
  }
}

/** `12345678_p12` / `12345678_cover` / `12345678_ugoira` → `12345678`。 */
function pidOfKey(key) {
  return String(key).split('_')[0];
}

/**
 * @param imagesDir 图片目录（原图在 images/orig 下）
 * @param db        已打开的数据库句柄 —— 索引的落盘处
 * @param log       日志回调
 */
export function createMediaStore(imagesDir, { db, log = () => {} } = {}) {
  if (!db) throw new Error('createMediaStore 需要数据库句柄：媒体索引现在存在库里');
  const origDir = path.join(imagesDir, 'orig');
  const legacyIndexPath = path.join(imagesDir, 'media.json');

  /** key -> { ext?, origBytes?, origAt?, avifVersions?: { "<质量>": { file, bytes?, at? } }, 动图那几个 } */
  let files = {};
  let revision = 0;

  const keyOf = (pid, page) => (page === 'cover' ? `${pid}_cover` : `${pid}_p${page}`);
  /** 动图的 key 不带页码：一个 pid 只有一段视频。 */
  const ugoiraKeyOf = (pid) => `${pid}_ugoira`;

  /* ── 库表语句 ─────────────────────────────────────────── */

  const stmtSelectFiles = db.prepare('SELECT * FROM media_files');
  const stmtSelectVersions = db.prepare('SELECT * FROM media_versions');
  const stmtCountFiles = db.prepare('SELECT count(*) AS c FROM media_files');
  const stmtDeleteFiles = db.prepare('DELETE FROM media_files');
  const stmtDeleteVersions = db.prepare('DELETE FROM media_versions');
  const stmtDeleteFile = db.prepare('DELETE FROM media_files WHERE key = ?');
  const stmtDeleteFileVersions = db.prepare('DELETE FROM media_versions WHERE key = ?');
  const stmtDeleteVersion = db.prepare('DELETE FROM media_versions WHERE key = ? AND quality = ?');
  const stmtInsertFile = db.prepare(
    `INSERT INTO media_files (${FILE_COLUMNS.join(', ')}) VALUES (${FILE_COLUMNS.map(() => '?').join(', ')})`,
  );
  const stmtInsertVersion = db.prepare(
    `INSERT INTO media_versions (key, quality, file, bytes, at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(key,quality) DO UPDATE SET file=excluded.file, bytes=excluded.bytes, at=excluded.at`,
  );
  // 整行覆盖：内存里本来就有全量，省得为每个字段各维护一条 UPDATE
  const stmtUpsertFile = db.prepare(
    `INSERT INTO media_files (${FILE_COLUMNS.join(', ')}) VALUES (${FILE_COLUMNS.map(() => '?').join(', ')})
     ON CONFLICT(key) DO UPDATE SET ${FILE_COLUMNS.filter((name) => name !== 'key')
       .map((name) => `${name} = excluded.${name}`)
       .join(', ')}`,
  );

  /** 一行 media_files → 内存里的 entry（形状和以前 JSON 里的完全一致）。 */
  function rowToEntry(row) {
    const entry = {};
    if (row.ext) entry.ext = row.ext;
    if (row.orig_bytes != null) entry.origBytes = row.orig_bytes;
    if (row.orig_at != null) entry.origAt = row.orig_at;
    // 动图那几个字段名不变：内存里的 bytes 是视频体积，库里叫 video_bytes
    if (row.crf != null) entry.crf = row.crf;
    if (row.video_bytes != null) entry.bytes = row.video_bytes;
    if (row.frames != null) entry.frames = row.frames;
    if (row.duration_ms != null) entry.durationMs = row.duration_ms;
    if (row.width != null) entry.width = row.width;
    if (row.height != null) entry.height = row.height;
    if (row.encoded_at != null) entry.encodedAt = row.encoded_at;
    return entry;
  }

  /** 内存 entry → media_files 那一行的参数。 */
  function entryToRowArgs(key, entry) {
    return [
      key,
      pidOfKey(key),
      entry.ext ?? null,
      entry.origBytes ?? null,
      entry.origAt ?? null,
      entry.crf ?? null,
      entry.bytes ?? null,
      entry.frames ?? null,
      entry.durationMs ?? null,
      entry.width ?? null,
      entry.height ?? null,
      entry.encodedAt ?? null,
    ];
  }

  /** 写一个 key 的完整文件行（整行覆盖）。 */
  function writeFileRow(key, entry = files[key] ?? {}) {
    stmtUpsertFile.run(...entryToRowArgs(key, entry));
    revision++;
  }

  /* ── 加载：库里优先，空库时一次性导入旧的 media.json ────── */

  /**
   * 把内存里的整份索引写回库。只在「导入」和「重建」时用 ——
   * 平时的单条改动走 writeFileRow / stmtInsertVersion，绝不整份重写。
   */
  function persistAll(snapshot = files) {
    inTransaction(db, () => {
      stmtDeleteVersions.run();
      stmtDeleteFiles.run();
      for (const [key, entry] of Object.entries(snapshot)) {
        stmtInsertFile.run(...entryToRowArgs(key, entry));
        for (const [quality, version] of Object.entries(entry.avifVersions ?? {})) {
          if (!version?.file) continue;
          stmtInsertVersion.run(key, Number(quality), version.file, version.bytes ?? null, version.at ?? null);
        }
      }
    });
    revision++;
  }

  /**
   * 从 media.json 一次性导入（老版本升级上来时用）。
   *
   * 导入并校验成功后**删掉那个文件** —— 它从这一刻起不再是索引，留着只会让人
   * 以为改它有效。条数对不上就保留原文件，留给下一次重试。
   */
  function importLegacyJson() {
    if (!fs.existsSync(legacyIndexPath)) return 0;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(legacyIndexPath, 'utf8'));
    } catch (err) {
      log(`media.json 解析失败，留在原地不导入：${err.message}`);
      return 0;
    }
    const legacy = parsed?.files && typeof parsed.files === 'object' ? parsed.files : {};

    // 老索引一页只有一个 quality / avifBytes；迁移成质量版本表
    for (const [key, entry] of Object.entries(legacy)) {
      if (!entry || typeof entry !== 'object') continue;
      if (!entry.avifVersions) entry.avifVersions = {};
      if (entry.quality != null || entry.avifBytes != null) {
        const quality = String(entry.quality ?? LEGACY_QUALITY);
        if (!entry.avifVersions[quality]) {
          entry.avifVersions[quality] = {
            file: `${key}.avif`,
            bytes: entry.avifBytes ?? null,
            at: entry.avifAt ?? null,
          };
        }
      }
      delete entry.quality;
      delete entry.avifBytes;
      delete entry.avifAt;
    }

    files = legacy;
    persistAll();

    const stored = Number(stmtCountFiles.get().c) || 0;
    if (stored !== Object.keys(files).length) {
      log(`media.json 导入后条数对不上（库 ${stored} / 文件 ${Object.keys(files).length}），保留原文件`);
      return stored;
    }
    try {
      fs.rmSync(legacyIndexPath, { force: true });
      log(`媒体索引已从 media.json 迁入数据库（${stored} 条），原文件已删除`);
    } catch (err) {
      log(`媒体索引已入库，但删不掉 media.json：${err.message}`);
    }
    return stored;
  }

  /**
   * 启动时调用一次：把库里的索引读进内存。**不扫目录、不写盘。**
   * 库为空且还有 media.json 时，顺手把它导入。
   */
  function load() {
    const rows = stmtSelectFiles.all();
    if (rows.length === 0) {
      const imported = importLegacyJson();
      return { entries: imported, imported: imported > 0 };
    }

    const map = new Map();
    for (const row of rows) map.set(row.key, rowToEntry(row));
    for (const version of stmtSelectVersions.all()) {
      const entry = map.get(version.key);
      // 没有宿主的版本行理论上不会出现；真出现就是脏数据，丢掉比留着安全
      if (!entry) continue;
      entry.avifVersions ??= {};
      entry.avifVersions[String(version.quality)] = {
        file: version.file,
        bytes: version.bytes ?? null,
        at: version.at ?? null,
      };
    }
    files = Object.fromEntries(map);
    return { entries: rows.length, imported: false };
  }

  /* ── 扫目录校正（手动触发，不在启动路径上） ──────────────── */

  /**
   * 扫目录重建索引。**不再在启动时调用** —— 它是「媒体维护 → 重建媒体索引」那个按钮。
   *
   * 只记「有没有」和原图扩展名，不逐页 stat 压缩版（体积按需在 info() 里现读）；
   * 原图本来就要 stat（判有效性和拿扩展名），顺手把大小一起回填。
   *
   * 校正以磁盘为准，但**保留磁盘上看不出来的字段**：crf / frames / durationMs、
   * 各质量档的 bytes / at、老文件的质量归属。所以是「内存里合并 + 整份写回」，不是清空重建。
   */
  async function rebuild() {
    // 重建是「以磁盘为准修正现有索引」，不是从零开始 —— 先把库里的读进来
    if (Object.keys(files).length === 0) load();
    const seen = new Set();

    const initial = revision;
    const next = {};
    const names = await fsp.readdir(imagesDir);
    const sizes = await readSizes(imagesDir, names);

    /** key -> { [quality]: { file, tagged } }；同质量优先带后缀的明确版本 */
    const diskVersions = new Map();
    const addAvifVersion = (key, quality, file, tagged) => {
      const byQuality = diskVersions.get(key) ?? {};
      const prev = byQuality[quality];
      if (!prev || (!prev.tagged && tagged)) byQuality[quality] = { file, tagged };
      diskVersions.set(key, byQuality);
      seen.add(key);
    };

    for (const name of names) {
      let match = name.match(/^(\d+)_p(\d+)_q(\d+)\.avif$/);
      if (match) {
        if ((sizes.get(name) ?? 0) < MIN_VALID_BYTES) continue;
        addAvifVersion(keyOf(match[1], match[2]), Number(match[3]), name, true);
        continue;
      }
      match = name.match(/^(\d+)_p(\d+)\.avif$/);
      if (match) {
        // 0 字节 / 写到一半断掉的当没下载
        if ((sizes.get(name) ?? 0) < MIN_VALID_BYTES) continue;
        addAvifVersion(keyOf(match[1], match[2]), LEGACY_QUALITY, name, false);
        continue;
      }
      match = name.match(/^(\d+)_cover_q(\d+)\.avif$/);
      if (match) {
        if ((sizes.get(name) ?? 0) < MIN_VALID_BYTES) continue;
        addAvifVersion(keyOf(match[1], 'cover'), Number(match[2]), name, true);
        continue;
      }
      match = name.match(/^(\d+)_cover\.avif$/);
      if (match) {
        if ((sizes.get(name) ?? 0) < MIN_VALID_BYTES) continue;
        addAvifVersion(keyOf(match[1], 'cover'), LEGACY_QUALITY, name, false);
        continue;
      }
      // 旧版小说封面直接放在 images/ 下（<pid>_cover.jpg），当原图登记
      match = name.match(/^(\d+)_cover\.(jpe?g|png|webp|gif)$/i);
      if (match) {
        if ((sizes.get(name) ?? 0) < MIN_VALID_BYTES) continue;
        const key = keyOf(match[1], 'cover');
        seen.add(key);
        next[key] = { ...(files[key] ?? {}), ext: match[2].toLowerCase() };
      }
    }

    const origNames = await fsp.readdir(origDir);
    const origSizes = await readSizes(origDir, origNames);
    for (const name of origNames) {
      const match = name.match(/^(\d+)_p(\d+)\.([a-z0-9]+)$/i);
      if (match) {
        const ext = match[3].toLowerCase();
        if (!ORIG_EXTENSIONS.has(ext)) continue;
        const size = origSizes.get(name) ?? 0;
        if (size < MIN_VALID_BYTES) continue;
        const key = keyOf(match[1], match[2]);
        seen.add(key);
        next[key] = { ...(files[key] ?? {}), ext };
        continue;
      }
      const coverMatch = name.match(/^(\d+)_cover\.([a-z0-9]+)$/i);
      if (coverMatch) {
        const ext = coverMatch[2].toLowerCase();
        if (!ORIG_EXTENSIONS.has(ext)) continue;
        if ((origSizes.get(name) ?? 0) < MIN_VALID_BYTES) continue;
        const key = keyOf(coverMatch[1], 'cover');
        seen.add(key);
        next[key] = { ...(files[key] ?? {}), ext };
      }
    }

    // 动图视频：索引只记「有」，体积 / CRF 这类信息在 setUgoira 时写入
    for (const name of names) {
      const match = name.match(/^(\d+)_ugoira\.mp4$/);
      if (!match) continue;
      if ((sizes.get(name) ?? 0) < MIN_VALID_BYTES) continue;
      const key = ugoiraKeyOf(match[1]);
      seen.add(key);
      next[key] = { ...(files[key] ?? {}) };
    }

    // 用磁盘上的 AVIF 版本重建索引；同质量旧条目保留 bytes / at，只更新文件名
    for (const [key, byQuality] of diskVersions) {
      const entry = next[key] ?? { ...files[key] };
      const versions = {};
      for (const [quality, info] of Object.entries(byQuality)) {
        versions[quality] = { ...entry.avifVersions?.[quality], file: info.file, bytes: sizes.get(info.file) };
      }
      entry.avifVersions = versions;
      next[key] = entry;
    }
    for (const [key, entry] of Object.entries(next)) {
      if (!diskVersions.has(key)) delete entry.avifVersions;
    }
    if (revision !== initial) throw new Error('扫描期间媒体索引有变动，请稍后重新扫描');
    persistAll(next);
    files = next;
    return { entries: seen.size };
  }

  /* ── 查询 ─────────────────────────────────────────────── */

  /** 磁盘上实际存在的路径；索引只是加速，存在性以文件系统为准。 */
  // 仅在同一个同步批次内共享目录快照。文件仍逐个校验，跨请求重新读取。
  function batchResolver() {
    let byKey;
    function originals(key) {
      if (!byKey) {
        byKey = new Map();
        for (const name of fs.readdirSync(origDir)) {
          const base = name.split('.', 1)[0];
          if (!byKey.has(base)) byKey.set(base, []);
          byKey.get(base).push(name);
        }
      }
      return byKey.get(key) ?? [];
    }
    return (pid, page) => resolve(pid, page, originals);
  }

  function resolve(pid, page, originals = null) {
    const key = keyOf(pid, page);
    const entry = files[key] ?? null;

    const versions = [];
    for (const [qualityText, version] of Object.entries(entry?.avifVersions ?? {})) {
      const quality = Number(qualityText);
      const fileName = version?.file ?? `${key}_q${qualityText}.avif`;
      const candidate = path.join(imagesDir, fileName);
      // 0 字节的空壳要当成没有，否则界面会端出一张碎图
      if (!isUsableFile(candidate)) continue;
      versions.push({
        quality,
        file: fileName,
        path: candidate,
        bytes: version?.bytes ?? null,
        at: version?.at ?? null,
      });
    }
    // 兜底：索引里没有、但磁盘还留着无后缀老文件
    const legacyPath = path.join(imagesDir, `${key}.avif`);
    if (!versions.some((item) => item.quality === LEGACY_QUALITY) && isUsableFile(legacyPath)) {
      versions.push({ quality: LEGACY_QUALITY, file: `${key}.avif`, path: legacyPath, bytes: null, at: null });
    }
    versions.sort((a, b) => b.quality - a.quality);
    const best = versions[0] ?? null;

    let origPath = null;
    if (entry?.ext) {
      const candidate = path.join(origDir, `${key}.${entry.ext}`);
      if (isUsableFile(candidate)) origPath = candidate;
    }
    if (!origPath && page !== 'cover') {
      // 索引里没有扩展名（比如手动放进来的文件）：扫一遍目录。
      // 封面不走这一步 —— 小说可能上万本、大部分没有封面，逐个扫目录会把
      // /api/records 拖垮；封面文件由重建索引登记，之后自然认得。
      try {
        const prefix = `${key}.`;
        for (const name of originals ? originals(key) : fs.readdirSync(origDir)) {
          if (!name.startsWith(prefix)) continue;
          const ext = name.slice(prefix.length).toLowerCase();
          if (!ORIG_EXTENSIONS.has(ext)) continue;
          const candidate = path.join(origDir, name);
          if (!isUsableFile(candidate)) continue;
          origPath = candidate;
          break;
        }
      } catch {
        /* 还没有原图目录 */
      }
    }
    // 旧版封面直接放在 images/ 下（<pid>_cover.jpg），没有进 orig 目录。
    // 重建索引会给这类文件记上扩展名；有扩展名才查，没扩展名就是真没有。
    if (!origPath && page === 'cover' && entry?.ext) {
      const candidate = path.join(imagesDir, `${key}.${entry.ext}`);
      if (isUsableFile(candidate)) origPath = candidate;
    }

    return {
      key,
      hasCompressed: versions.length > 0,
      hasOriginal: Boolean(origPath),
      avifPath: best?.path ?? null,
      avifQuality: best?.quality ?? null,
      avifVersions: versions,
      avifBytes: best?.bytes ?? null,
      avifAt: best?.at ?? null,
      // 兼容旧调用：quality / avifPath 都指最高质量那一档
      quality: best?.quality ?? null,
      origPath,
      ext: origPath ? path.extname(origPath).slice(1).toLowerCase() : entry?.ext ?? null,
    };
  }

  /** 文件信息（体积、时间），只对存在的版本 stat。 */
  async function info(pid, page) {
    const resolved = resolve(pid, page);
    const out = { ...resolved, origBytes: null, avifBytes: null, origAt: null, avifAt: null, avifVersions: [] };

    if (resolved.origPath) {
      const st = await fsp.stat(resolved.origPath).catch(() => null);
      if (st) {
        out.origBytes = st.size;
        out.origAt = st.mtimeMs;
      }
    }
    const versions = [];
    for (const version of resolved.avifVersions) {
      const st = await fsp.stat(version.path).catch(() => null);
      versions.push({
        quality: version.quality,
        file: version.file,
        bytes: st?.size ?? version.bytes ?? null,
        at: st?.mtimeMs ?? version.at ?? null,
      });
    }
    out.avifVersions = versions;
    const best = versions[0] ?? null;
    out.avifBytes = best?.bytes ?? null;
    out.avifAt = best?.at ?? null;
    return out;
  }

  /* ── 单条写入（改完立刻落盘，不攒批） ───────────────────── */

  function setOriginal(pid, page, { ext, bytes }) {
    const key = keyOf(pid, page);
    files[key] = { ...files[key], ext, origBytes: bytes, origAt: Date.now() };
    writeFileRow(key);
  }

  function setCompressed(pid, page, { quality, bytes, file }) {
    const key = keyOf(pid, page);
    const q = String(quality);
    const name = file ?? `${key}_q${quality}.avif`;
    const entry = { ...files[key] };
    entry.avifVersions = {
      ...(entry.avifVersions ?? {}),
      [q]: { file: name, bytes, at: Date.now() },
    };
    inTransaction(db, () => {
      writeFileRow(key, entry);
      stmtInsertVersion.run(key, Number(quality), name, bytes ?? null, entry.avifVersions[q].at);
    });
    files[key] = entry;
  }

  function removeCompressed(pid, page, quality) {
    const key = keyOf(pid, page);
    const entry = files[key];
    if (!entry?.avifVersions) return;
    stmtDeleteVersion.run(key, Number(quality));
    revision++;
    delete entry.avifVersions[String(quality)];
    if (Object.keys(entry.avifVersions).length === 0) delete entry.avifVersions;
  }

  /* ── 动图视频 ─────────────────────────────────────────── */

  function resolveUgoira(pid) {
    const key = ugoiraKeyOf(pid);
    const videoPath = path.join(imagesDir, `${key}.mp4`);
    const hasVideo = fs.existsSync(videoPath);
    const entry = files[key] ?? null;

    // 手动编码或索引没记过体积时，以磁盘为准
    let bytes = entry?.bytes ?? null;
    if (hasVideo && bytes === null) {
      try {
        bytes = fs.statSync(videoPath).size;
      } catch {
        /* 刚被删 */
      }
    }

    return {
      key,
      hasVideo,
      videoPath: hasVideo ? videoPath : null,
      crf: entry?.crf ?? null,
      bytes,
      frames: entry?.frames ?? null,
      durationMs: entry?.durationMs ?? null,
      width: entry?.width ?? null,
      height: entry?.height ?? null,
      encodedAt: entry?.encodedAt ?? null,
    };
  }

  function setUgoira(pid, { crf, bytes, frames, durationMs, width, height }) {
    const key = ugoiraKeyOf(pid);
    files[key] = {
      ...files[key],
      crf,
      bytes,
      frames,
      durationMs,
      width: width ?? files[key]?.width ?? null,
      height: height ?? files[key]?.height ?? null,
      encodedAt: Date.now(),
    };
    writeFileRow(key);
  }

  function forgetUgoira(pid) {
    const key = ugoiraKeyOf(pid);
    inTransaction(db, () => {
      stmtDeleteFileVersions.run(key);
      stmtDeleteFile.run(key);
    });
    delete files[key];
    revision++;
  }

  /** 给批量任务用：把索引摊平成一维，调用方自己过滤。 */
  function list() {
    return Object.entries(files).map(([key, value]) => ({ key, ...value }));
  }

  function forget(pid, page) {
    const key = keyOf(pid, page);
    inTransaction(db, () => {
      stmtDeleteFileVersions.run(key);
      stmtDeleteFile.run(key);
    });
    delete files[key];
    revision++;
  }

  return {
    dirs: { imagesDir, origDir },
    /** 启动时调一次：从库读进内存。旧的 media.json 在这里一次性导入并删除。 */
    load,
    /** 媒体维护里手动触发：扫目录校正索引，整份写回库。 */
    rebuild,
    resolve,
    batchResolver,
    hasCoverEntry: (pid) => Boolean(files[keyOf(pid, 'cover')]),
    info,
    setOriginal,
    setCompressed,
    removeCompressed,
    forget,
    /** 把内存整份写回库。留给「怀疑库和内存不一致」的场合，平时用不到。 */
    flush: persistAll,
    has: (pid, page) => Boolean(files[keyOf(pid, page)]),
    resolveUgoira,
    setUgoira,
    forgetUgoira,
    list,
  };
}
