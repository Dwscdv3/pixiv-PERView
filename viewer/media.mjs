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

const ORIG_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif']);

export function createMediaStore(imagesDir, { log = () => {} } = {}) {
  const origDir = path.join(imagesDir, 'orig');
  const indexPath = path.join(imagesDir, 'media.json');

  /** key -> { ext?, quality?, origBytes?, avifBytes?, origAt?, avifAt? } */
  let files = {};
  let saveTimer = null;

  const keyOf = (pid, page) => `${pid}_p${page}`;

  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      files = parsed?.files && typeof parsed.files === 'object' ? parsed.files : {};
    } catch {
      files = {};
    }
  }

  async function saveNow() {
    const tmp = `${indexPath}.tmp`;
    await fsp.mkdir(imagesDir, { recursive: true });
    await fsp.writeFile(tmp, `${JSON.stringify({ version: 1, files }, null, 2)}\n`, 'utf8');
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
    for (const name of names) {
      const match = name.match(/^(\d+)_p(\d+)\.avif$/);
      if (!match) continue;
      const key = keyOf(match[1], match[2]);
      seen.add(key);
      const entry = files[key] ?? {};
      files[key] = { ...entry, quality: entry.quality ?? LEGACY_QUALITY };
    }

    let origNames = [];
    try {
      origNames = await fsp.readdir(origDir);
    } catch {
      /* 还没有原图目录 */
    }
    for (const name of origNames) {
      const match = name.match(/^(\d+)_p(\d+)\.([a-z0-9]+)$/i);
      if (!match) continue;
      const ext = match[3].toLowerCase();
      if (!ORIG_EXTENSIONS.has(ext)) continue;
      const key = keyOf(match[1], match[2]);
      seen.add(key);
      const entry = files[key] ?? {};
      files[key] = { ...entry, ext };
    }

    // 手动删过文件的条目要清掉，否则界面会显示一个不存在的版本
    for (const key of Object.keys(files)) {
      if (!seen.has(key)) delete files[key];
    }

    await saveNow();
    return { entries: seen.size };
  }

  /** 磁盘上实际存在的路径；索引只是加速，存在性以文件系统为准。 */
  function resolve(pid, page) {
    const key = keyOf(pid, page);
    const entry = files[key] ?? null;

    const avifPath = path.join(imagesDir, `${key}.avif`);
    const hasCompressed = fs.existsSync(avifPath);

    let origPath = null;
    if (entry?.ext) {
      const candidate = path.join(origDir, `${key}.${entry.ext}`);
      if (fs.existsSync(candidate)) origPath = candidate;
    }
    if (!origPath) {
      // 索引里没有扩展名（比如手动放进来的文件）：扫一遍目录
      try {
        const prefix = `${key}.`;
        for (const name of fs.readdirSync(origDir)) {
          if (!name.startsWith(prefix)) continue;
          const ext = name.slice(prefix.length).toLowerCase();
          if (!ORIG_EXTENSIONS.has(ext)) continue;
          origPath = path.join(origDir, name);
          break;
        }
      } catch {
        /* 还没有原图目录 */
      }
    }

    return {
      key,
      hasCompressed,
      hasOriginal: Boolean(origPath),
      avifPath: hasCompressed ? avifPath : null,
      origPath,
      ext: origPath ? path.extname(origPath).slice(1).toLowerCase() : entry?.ext ?? null,
      quality: entry?.quality ?? (hasCompressed ? LEGACY_QUALITY : null),
    };
  }

  /** 文件信息（体积、时间），只对存在的版本 stat。 */
  async function info(pid, page) {
    const resolved = resolve(pid, page);
    const out = { ...resolved, origBytes: null, avifBytes: null, origAt: null, avifAt: null };

    if (resolved.origPath) {
      const st = await fsp.stat(resolved.origPath).catch(() => null);
      if (st) {
        out.origBytes = st.size;
        out.origAt = st.mtimeMs;
      }
    }
    if (resolved.avifPath) {
      const st = await fsp.stat(resolved.avifPath).catch(() => null);
      if (st) {
        out.avifBytes = st.size;
        out.avifAt = st.mtimeMs;
      }
    }
    return out;
  }

  function setOriginal(pid, page, { ext, bytes }) {
    const key = keyOf(pid, page);
    files[key] = { ...files[key], ext, origBytes: bytes, origAt: Date.now() };
    save();
  }

  function setCompressed(pid, page, { quality, bytes }) {
    const key = keyOf(pid, page);
    files[key] = { ...files[key], quality, avifBytes: bytes, avifAt: Date.now() };
    save();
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
    forget,
    flush: saveNow,
    has: (pid, page) => Boolean(files[keyOf(pid, page)]),
  };
}
