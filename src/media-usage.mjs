/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// 主图和封面保留每个文件。缩略图按旧索引的排名去重后再比较。
// 同质量沿用目录顺序中第一张作为最高档，所有版本都计入磁盘占用。
function summarizeVersions(groups) {
  const best = new Map();
  let bytes = 0;
  let files = 0;
  let bestBytes = 0;
  for (const [key, versions] of groups) {
    let top;
    for (const version of versions.values()) {
      files += 1;
      bytes += version.bytes;
      if (!top || (version.rank ?? version.quality) > (top.rank ?? top.quality)) top = version;
    }
    if (!top) continue;
    best.set(key, top);
    bestBytes += top.bytes;
  }
  return { bytes, best, redundant: { files: files - best.size, bytes: bytes - bestBytes } };
}

function totals(entries) {
  let bytes = 0;
  let files = 0;
  for (const entry of entries.values()) {
    bytes += entry.bytes;
    files += entry.files;
  }
  return { files, bytes };
}

function sum(sizes) {
  let bytes = 0;
  for (const size of sizes.values()) bytes += size;
  return bytes;
}

// 静态页只采信登记的原始字节数。动图在缺登记时额外接受磁盘 zip 作为样本。
// 已清理的原图优先用实测值，缺值时按样本比例估算，不把估算量算入当前占用。
function compression(compressed, originals, sizes, animated = false) {
  const recorded = (key) => sizes.get(animated ? key + '_ugoira' : key);
  let sample = 0;
  let sampleOrig = 0;
  let sampleCompressed = 0;
  for (const [key, bytes] of compressed) {
    const size = recorded(key) ?? (animated ? originals.get(key) : undefined);
    if (size === undefined || (animated && size <= 0)) continue;
    sample += 1;
    sampleOrig += size;
    sampleCompressed += bytes;
  }
  const ratio = sampleOrig > 0 ? sampleCompressed / sampleOrig : null;
  let cleaned = 0;
  let cleanedBytes = 0;
  let estimated = 0;
  for (const [key, bytes] of compressed) {
    if (originals.has(key)) continue;
    cleaned += 1;
    const size = recorded(key);
    if (size !== undefined) cleanedBytes += size;
    else if (ratio > 0) {
      cleanedBytes += bytes / ratio;
      estimated += 1;
    }
  }
  return { ratio, sample, cleaned, cleanedBytes: Math.round(cleanedBytes), estimated };
}

// 按当前账号统计，其他账号可能仍然收藏。这个数字不能直接用作清理名单。
function unbookmarkedUsage(files, bookmarked) {
  if (!bookmarked) return null;
  const works = new Set();
  const pages = new Set();
  let bytes = 0;
  let count = 0;
  function add(pid, size, n = 1, page) {
    if (bookmarked.has(pid)) return;
    works.add(pid);
    if (page) pages.add(page);
    bytes += size;
    count += n;
  }
  for (const [key, versions] of files.pages) {
    const pid = key.split('_')[0];
    for (const version of versions) add(pid, version.bytes, 1, key);
  }
  for (const [key, size] of files.orig) add(key.split('_')[0], size, 1, key);
  for (const [pid, versions] of files.covers) {
    for (const version of versions) add(pid, version.bytes);
  }
  for (const map of [files.zip, files.video, files.coverOrig, files.coverLegacy]) {
    for (const [pid, size] of map) add(pid, size);
  }
  for (const map of [files.texts, files.thumbs]) {
    for (const [pid, entry] of map) add(pid, entry.bytes, entry.files);
  }
  return { works: works.size, pages: pages.size, files: count, bytes };
}

function upgradeCounts(files, main, covers, thumbs, options) {
  const { target, thumbTarget, thumbSkip, coverThumbSkip } = options;
  let withOriginal = 0;
  let needsOriginal = 0;
  let coverCount = 0;
  let keys = 0;
  const needsThumb = (key) => (thumbs.best.get(key)?.quality ?? -1) < thumbTarget;
  for (const key of new Set([...main.best.keys(), ...files.orig.keys()])) {
    if ((main.best.get(key)?.quality ?? -1) < target) {
      if (files.orig.has(key)) withOriginal += 1;
      else needsOriginal += 1;
    }
    if (!thumbSkip.has(key.replace('_p', '#p')) && needsThumb(key)) keys += 1;
  }
  for (const pid of new Set([...covers.best.keys(), ...files.coverOrig.keys(), ...files.coverLegacy.keys()])) {
    if ((covers.best.get(pid)?.quality ?? -1) < target && (files.coverOrig.has(pid) || files.coverLegacy.has(pid))) {
      coverCount += 1;
    }
    if (!coverThumbSkip.has(pid) && needsThumb(pid + '_cover')) keys += 1;
  }
  return {
    target, thumbTarget,
    redundantMain: main.redundant,
    redundantCover: covers.redundant,
    redundantThumbs: thumbs.redundant,
    upgradeMain: { pages: withOriginal + needsOriginal, withOriginal, needsOriginal },
    upgradeCover: { pages: coverCount },
    upgradeThumbs: { keys },
  };
}

// 面板只计数。执行补录时通过 visit 收集 PID 和页码，调用方负责排序。
export function missingPageSizes(imageIndex, known, visit) {
  let count = 0;
  for (const [pid, entry] of imageIndex) {
    if (entry.novel) continue;
    for (const page of entry.pages) {
      if (known.has(pid + '_p' + page)) continue;
      count += 1;
      visit?.(String(pid), Number(page));
    }
  }
  return count;
}

export function mediaUsage(files, options) {
  const { orig, zip, video, coverOrig, coverLegacy } = files;
  const main = summarizeVersions(files.pages);
  const covers = summarizeVersions(files.covers);
  const thumbs = summarizeVersions(files.thumbRanks);
  const compressed = new Map();
  for (const [key, version] of main.best) compressed.set(key, version.bytes);
  const still = compression(compressed, orig, options.sizes);
  const animated = compression(video, zip, options.sizes, true);
  let missingCompressed = 0;
  for (const key of orig.keys()) {
    if (!main.best.has(key)) missingCompressed += 1;
  }
  const coverFiles = covers.best.size + covers.redundant.files + coverOrig.size + coverLegacy.size;
  const coverBytes = covers.bytes + sum(coverOrig) + sum(coverLegacy);

  return {
    static: {
      originals: { pages: orig.size, bytes: sum(orig) },
      compressed: { pages: compressed.size, bytes: main.bytes },
      missingOriginals: still.cleaned,
      missingCompressed,
      missingSizes: options.missingSizes,
      ratio: still.ratio,
      ratioPages: still.sample,
      savings: still.ratio === null ? null : Math.max(0, Math.round((1 - still.ratio) * 100)),
      cleanedOriginals: { pages: still.cleaned, bytes: still.cleanedBytes, estimatedPages: still.estimated },
    },
    thumbs: { ...totals(files.thumbs), redundant: thumbs.redundant },
    avatars: options.avatars,
    quality: upgradeCounts(files, main, covers, thumbs, options),
    ugoira: {
      zips: { files: zip.size, bytes: sum(zip) },
      videos: { files: video.size, bytes: sum(video) },
      ratio: animated.ratio,
      ratioPages: animated.sample,
      cleanedOriginals: { files: animated.cleaned, bytes: animated.cleanedBytes, estimatedFiles: animated.estimated },
    },
    novels: {
      ...totals(files.texts), covers: { files: coverFiles, bytes: coverBytes },
      illustrations: totals(files.illustrations),
    },
    database: options.database,
    unbookmarked: unbookmarkedUsage(files, options.bookmarked),
  };
}
