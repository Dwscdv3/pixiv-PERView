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
 * 为什么要单独记账，而不是每次去猜：
 *   · 原图扩展名不固定（jpg / png / gif / webp…），靠扫目录能知道「有」，但不知道「质量」；
 *   · 压缩质量是派生参数，文件名里看不出来；
 *   · 老文件（改造前压的）一律按 50 记 —— 用户确认没改过全局质量。
 *
 * 存储位置固定 images/media.json，和图片放在一起，删除媒体时一并维护。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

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

/** 分批 stat 出一个目录里各文件的大小。两万个文件一次开句柄会被系统限流。 */
async function readSizes(dir, names, batchSize = 400) {
  const sizes = new Map();
  for (let i = 0; i < names.length; i += batchSize) {
    await Promise.all(
      names.slice(i, i + batchSize).map(async (name) => {
        try {
          sizes.set(name, (await fsp.stat(path.join(dir, name))).size);
        } catch {
          sizes.set(name, 0);
        }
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

export function createMediaStore(imagesDir, { log = () => {} } = {}) {
  const origDir = path.join(imagesDir, 'orig');
  const indexPath = path.join(imagesDir, 'media.json');

  /** key -> { ext?, avifVersions?: { "<质量>": { file, bytes?, at? } }, origBytes?, origAt? } */
  let files = {};
  let saveTimer = null;

  const keyOf = (pid, page) => (page === 'cover' ? `${pid}_cover` : `${pid}_p${page}`);
  /** 动图的 key 不带页码：一个 pid 只有一段视频。 */
  const ugoiraKeyOf = (pid) => `${pid}_ugoira`;

  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      files = parsed?.files && typeof parsed.files === 'object' ? parsed.files : {};
    } catch {
      files = {};
    }
    // 老索引一页只有一个 quality/avifBytes；迁移成质量版本表
    for (const [key, entry] of Object.entries(files)) {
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
  }

  async function saveNow() {
    const tmp = `${indexPath}.tmp`;
    await fsp.mkdir(imagesDir, { recursive: true });
    await fsp.writeFile(tmp, `${JSON.stringify({ version: 2, files }, null, 2)}\n`, 'utf8');
    await fsp.rename(tmp, indexPath);
  }

  /** 防抖写盘：连续下载几百页时不要每页都重写一遍整个索引。 */
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveNow().catch((err) => log(`媒体索引写盘失败：${err.message}`));
    }, 400);
  }

  /**
   * 扫目录校正索引。
   * 只记「有没有」和原图扩展名，不 stat 每个文件 —— 一万多个文件逐个 stat 启动会明显变慢，
   * 体积这类信息按需在 info() 里现读。
   *
   * 例外：原图本来就要 stat（判有效性和拿扩展名），顺手把大小一起回去给调用方，
   * 免得「把原图大小记进库」那一步再扫一遍同样的目录。
   */
  async function scan() {
    load();
    const seen = new Set();

    let names = [];
    try {
      names = await fsp.readdir(imagesDir);
    } catch {
      /* 目录还没建 */
    }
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
        files[key] = { ...(files[key] ?? {}), ext: match[2].toLowerCase() };
      }
    }

    let origNames = [];
    try {
      origNames = await fsp.readdir(origDir);
    } catch {
      /* 还没有原图目录 */
    }
    const origSizes = await readSizes(origDir, origNames);
    // 目录里每个原图的实际字节数（文件名 → 大小），给「回填原图大小」直接拿去用
    const origFileSizes = new Map();
    for (const name of origNames) {
      const match = name.match(/^(\d+)_p(\d+)\.([a-z0-9]+)$/i);
      if (match) {
        const ext = match[3].toLowerCase();
        if (!ORIG_EXTENSIONS.has(ext)) continue;
        const size = origSizes.get(name) ?? 0;
        if (size < MIN_VALID_BYTES) continue;
        origFileSizes.set(name, size);
        const key = keyOf(match[1], match[2]);
        seen.add(key);
        const entry = files[key] ?? {};
        files[key] = { ...entry, ext };
        continue;
      }
      const coverMatch = name.match(/^(\d+)_cover\.([a-z0-9]+)$/i);
      if (coverMatch) {
        const ext = coverMatch[2].toLowerCase();
        if (!ORIG_EXTENSIONS.has(ext)) continue;
        if ((origSizes.get(name) ?? 0) < MIN_VALID_BYTES) continue;
        const key = keyOf(coverMatch[1], 'cover');
        seen.add(key);
        files[key] = { ...(files[key] ?? {}), ext };
      }
    }

    // 动图视频：索引只记「有」，体积/CRF 这类信息在 setUgoira 时写入
    for (const name of names) {
      const match = name.match(/^(\d+)_ugoira\.mp4$/);
      if (!match) continue;
      if ((sizes.get(name) ?? 0) < MIN_VALID_BYTES) continue;
      const key = ugoiraKeyOf(match[1]);
      seen.add(key);
      files[key] = { ...(files[key] ?? {}) };
    }

    // 用磁盘上的 AVIF 版本重建索引；同质量旧条目保留 bytes/at，只更新文件名
    for (const [key, byQuality] of diskVersions) {
      const entry = files[key] ?? {};
      const versions = {};
      for (const [quality, info] of Object.entries(byQuality)) {
        versions[quality] = { ...(entry.avifVersions?.[quality] ?? {}), file: info.file };
      }
      entry.avifVersions = versions;
      files[key] = entry;
    }
    for (const [key, entry] of Object.entries(files)) {
      if (!diskVersions.has(key)) {
        delete entry.avifVersions;
        continue;
      }
      const byQuality = diskVersions.get(key);
      for (const quality of Object.keys(entry.avifVersions ?? {})) {
        if (!byQuality[quality]) delete entry.avifVersions[quality];
      }
      if (Object.keys(entry.avifVersions ?? {}).length === 0) delete entry.avifVersions;
    }

    // 手动删过文件的条目要清掉，否则界面会显示一个不存在的版本
    for (const key of Object.keys(files)) {
      if (!seen.has(key)) delete files[key];
    }

    await saveNow();
    return { entries: seen.size, origFileSizes };
  }

  /** 磁盘上实际存在的路径；索引只是加速，存在性以文件系统为准。 */
  function resolve(pid, page) {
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
      // /api/records 拖垮；封面文件由 scan() 建索引，重启后自然认得。
      try {
        const prefix = `${key}.`;
        for (const name of fs.readdirSync(origDir)) {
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
    // scan 会给这类文件记上扩展名；有扩展名才查，没扩展名就是真没有。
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
      // 兼容旧调用：quality/avifPath 都指最高质量那一档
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

  function setOriginal(pid, page, { ext, bytes }) {
    const key = keyOf(pid, page);
    files[key] = { ...files[key], ext, origBytes: bytes, origAt: Date.now() };
    save();
  }

  function setCompressed(pid, page, { quality, bytes, file }) {
    const key = keyOf(pid, page);
    const q = String(quality);
    const name = file ?? `${key}_q${quality}.avif`;
    const entry = files[key] ?? {};
    entry.avifVersions = {
      ...(entry.avifVersions ?? {}),
      [q]: { file: name, bytes, at: Date.now() },
    };
    files[key] = entry;
    save();
  }

  function removeCompressed(pid, page, quality) {
    const key = keyOf(pid, page);
    const entry = files[key];
    if (!entry?.avifVersions) return;
    delete entry.avifVersions[String(quality)];
    if (Object.keys(entry.avifVersions).length === 0) delete entry.avifVersions;
    save();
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
    save();
  }

  function forgetUgoira(pid) {
    delete files[ugoiraKeyOf(pid)];
    save();
  }

  /** 给批量任务用：把索引摊平成一维，调用方自己过滤。 */
  function list() {
    return Object.entries(files).map(([key, value]) => ({ key, ...value }));
  }

  function forget(pid, page) {
    delete files[keyOf(pid, page)];
    save();
  }

  return {
    dirs: { imagesDir, origDir },
    scan,
    resolve,
    info,
    setOriginal,
    setCompressed,
    removeCompressed,
    forget,
    flush: saveNow,
    has: (pid, page) => Boolean(files[keyOf(pid, page)]),
    resolveUgoira,
    setUgoira,
    forgetUgoira,
    list,
  };
}
