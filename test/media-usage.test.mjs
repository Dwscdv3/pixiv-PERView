/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { createMediaStatsCache, scanMediaFiles } from '../server/media-scan.mjs';
import { mediaUsage, missingPageSizes } from '../src/media-usage.mjs';

const dirs = { images: 'images', originals: 'orig', thumbnails: 'thumbs' };

function disk(files) {
  const reads = [];
  const stats = [];
  return {
    reads, stats,
    async readdir(dir) {
      reads.push(dir);
      if (!files[dir]) throw Error('missing directory');
      return Object.keys(files[dir]);
    },
    async stat(file) {
      stats.push(file);
      const size = files[path.dirname(file)][path.basename(file)];
      if (size === null) throw Error('removed during scan');
      return { size };
    },
  };
}

function usage(files, overrides = {}) {
  return mediaUsage(files, {
    sizes: new Map(), missingSizes: 0, bookmarked: null,
    target: 70, thumbTarget: 50, thumbSkip: new Set(), coverThumbSkip: new Set(),
    ...overrides,
  });
}

test('每个目录只读一遍，每张缩略图只量一次，保留旧版本计数和质量口径', async () => {
  const io = disk({
    images: {
      '1_p0.avif': 25, '1_p0_q80.avif': 50, '1_p1_q20.avif': 20, '1_p2.avif': null,
      '2_cover.jpg': 40, '2_cover_q30.avif': 10, '2_cover.avif': 20, '2.txt': 12, junk: 500,
    },
    orig: { '1_p0.JPG': 100, '3_p0.png': 300, '2_cover.png': 80 },
    thumbs: {
      '1_p0_512.avif': 20, '1_p0_512q70.avif': 30, '1_p0_256s.jpg': 10, 'ugoira-4.jpg': 5,
      '2_cover_512.avif': 20, 'avatar-23.jpg': 55,
    },
  });
  const files = await scanMediaFiles(dirs, io);
  assert.deepEqual(io.reads.sort(), ['images', 'orig', 'thumbs']);
  assert.equal(new Set(io.stats).size, io.stats.length);
  assert.equal(io.stats.length, 16);
  assert.ok(files.avatarIds.has('23'));
  const result = usage(files, {
    sizes: new Map([['1_p0', 200]]), bookmarked: new Set(['1']),
    thumbSkip: new Set(['3#p0']), coverThumbSkip: new Set(['2']),
  });
  assert.deepEqual(result.static.compressed, { pages: 2, bytes: 95 });
  assert.equal(result.static.ratio, 0.25);
  assert.equal(result.static.missingCompressed, 1);
  assert.deepEqual(result.static.cleanedOriginals, { pages: 1, bytes: 80, estimatedPages: 1 });
  assert.deepEqual(result.quality.upgradeMain, { pages: 2, withOriginal: 1, needsOriginal: 1 });
  assert.deepEqual(result.quality.redundantMain, { files: 1, bytes: 25 });
  assert.deepEqual(result.quality.redundantCover, { files: 1, bytes: 10 });
  assert.deepEqual(result.quality.upgradeCover, { pages: 1 });
  assert.deepEqual(result.quality.upgradeThumbs, { keys: 1 });
  assert.deepEqual(result.thumbs, { files: 5, bytes: 85, redundant: { files: 2, bytes: 30 } });
  assert.deepEqual(result.novels, {
    files: 1, bytes: 12, covers: { files: 4, bytes: 150 }, illustrations: { files: 0, bytes: 0 },
  });
  assert.deepEqual(result.unbookmarked, { works: 3, pages: 1, files: 8, bytes: 487 });
});

test('动图优先使用已记录的原始体积，缺登记才用 zip，未登录不显示未收藏行', async () => {
  const files = await scanMediaFiles(dirs, disk({ images: {
    '4_ugoira.mp4': 100, '4_ugoira.zip': 200, '5_ugoira.mp4': 20, '6_ugoira.mp4': 30, '7_ugoira.mp4': 50,
    '7_ugoira.zip': 400, '8_p1.avif': 30,
  } }));
  const result = usage(files, { sizes: new Map([['4_ugoira', 500], ['5_ugoira', 100]]) });
  assert.equal(result.ugoira.ratio, 170 / 1000);
  assert.equal(result.ugoira.ratioPages, 3);
  assert.deepEqual(result.ugoira.cleanedOriginals, { files: 2, bytes: Math.round(100 + 30 / 0.17), estimatedFiles: 1 });
  assert.equal(result.static.ratio, null);
  assert.equal(result.unbookmarked, null);
});

test('补原图大小的计数和收集条件相同，跳过小说', () => {
  const images = new Map([['12', { pages: new Set([0, 1, 3]) }], ['13', { novel: true }]]);
  const sizes = new Map([['12_p1', 500]]);
  const targets = [];
  assert.equal(missingPageSizes(images, sizes), 2);
  missingPageSizes(images, sizes, (pid, page) => targets.push([pid, page]));
  assert.deepEqual(targets, [['12', 0], ['12', 3]]);
});

test('同账号并发共享扫描，换号和显式失效后旧响应不能覆盖新结果，失败可重试', async () => {
  let time = 0;
  const requests = [];
  const cache = createMediaStatsCache((uid) => new Promise((resolve, reject) => {
    requests.push({ uid, resolve, reject });
  }), () => time);
  const a = cache.read('A');
  assert.equal(cache.read('A'), a);
  const b = cache.read('B');
  cache.invalidate();
  const fresh = cache.read('B');
  assert.deepEqual(requests.map((r) => r.uid), ['A', 'B', 'B']);
  requests[2].resolve(10);
  requests[1].resolve(20);
  requests[0].resolve(30);
  assert.deepEqual(await Promise.all([a, b, fresh]), [30, 20, 10]);
  time = 29_999;
  assert.equal(await cache.read('B'), 10);
  time = 30_000;
  const retry = cache.read('B');
  requests[3].reject(Error('busy'));
  await assert.rejects(retry, /busy/);
  const next = cache.read('B');
  requests[4].resolve(40);
  assert.equal(await next, 40);
});
