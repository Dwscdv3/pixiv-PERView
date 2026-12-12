/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPoolStage, createRecordSelector, createTagPanel, listTags, recordPage } from '../server/catalog.mjs';
import { createMediaStore } from '../server/media.mjs';
import { createTagIndex } from '../src/tag-index.mjs';
import { compileQuery, matches, haystackOf } from '../src/query.mjs';
import { openDb } from '../src/db.mjs';

const params = (query) => new URLSearchParams(query);
const identity = (row) => row;
function fixture(pool) {
  const tagIndex = createTagIndex();
  tagIndex.rebuild(pool);
  return {
    uid: 'A', pool, records: pool.filter((r) => r.source), tagIndex,
    follows: new Set(), privateFollows: new Set(), imageIndex: new Map(),
  };
}

test('排序只做一次，翻页仍实时装饰，随机种子、最近浏览、账号变化都不能复用旧页', async () => {
  let reads = 0;
  const pool = Array.from({ length: 40 }, (_, i) => ({
    pid: String(i), id: i, get published() { reads++; return i; },
  }));
  const view = fixture(pool);
  const select = createRecordSelector(() => view, { trackMedia: true });
  const first = await select.page(params('sort=pubDesc&limit=3&f=-is:lost'), {}, identity);
  const sorted = reads;
  assert.ok(sorted > 0);
  assert.equal(first.items[0].pid, '39');
  const next = await select.page(params('sort=pubDesc&offset=3&limit=3&f=-is:lost'), {}, (r) => r.pid);
  assert.deepEqual(next.items, ['36', '35', '34']);
  assert.equal(reads, sorted);
  for (const seed of [3, 4, 3]) {
    const q = params('sort=random&seed=' + seed);
    assert.deepEqual(await select.page(q, {}, identity), recordPage(pool, q, {}, identity));
  }
  const recent = () => select.page(params('sort=recent'), {}, identity);
  assert.equal((await recent()).total, 0);
  pool[1].last_viewed = 12;
  select.viewed();
  assert.equal((await recent()).total, 1);
  Object.assign(view, { uid: 'B', pool: [] });
  assert.equal((await recent()).total, 0);
});

test('媒体变化刷新计数，失效作品恢复可见时也重做筛选', async () => {
  const view = fixture([{ pid: '1', type: 'novel' }, { pid: '2', status: 'unavailable' }]);
  const select = createRecordSelector(() => view, { trackMedia: true });
  let checks = 0;
  let cover = false;
  const q = params('f=-is:lost');
  const count = () => select.counts(q, () => { checks++; return cover; });
  assert.equal((await count()).works, 1);
  assert.equal((await count()).firstMissing, 1);
  assert.equal(checks, 1);
  cover = true;
  select.mediaChanged(false);
  assert.equal((await count()).firstMissing, 0);
  view.imageIndex.set('2', { pages: new Set([0]) });
  select.mediaChanged();
  assert.equal((await count()).works, 2);
});

test('分批读库期间的收藏、取消、刷新按当前对象去重，旧标签不残留', () => {
  const loose = [{ pid: '1', tags: ['old'] }, { pid: '2', tags: ['old'] }, { pid: '3', tags: ['keep'] }];
  const next = createPoolStage();
  loose.forEach(next.add);
  const changed = [{ pid: '2', tags: ['new'] }, { pid: '4', tags: ['new'] }];
  const { tagIndex, loose: result } = next.finish(loose, [{ pid: '1', bookmark_tags: ['own'] }], changed);
  assert.deepEqual(result.map((r) => r.pid), ['2', '4', '3']);
  assert.equal(result[0], changed[0]);
  assert.deepEqual(tagIndex.search('old'), new Set());
  assert.deepEqual(tagIndex.search('new'), new Set([2, 4]));
  assert.deepEqual(tagIndex.search('own'), new Set([1]));
});

test('标签统计让出执行权、合并同一请求，失效后重新统计，切号拒绝回填', async () => {
  const view = fixture(Array.from({ length: 520 }, (_, pid) => ({ pid, tags: ['cat'] })));
  const q = params('include=1&minWork=0');
  let turns = 0;
  const panel = createTagPanel(() => view, async () => { turns++; }, 0);
  const expected = JSON.stringify(listTags(view, q));
  assert.deepEqual(await Promise.all([panel.read(q), panel.read(q)]), [expected, expected]);
  assert.equal(await panel.read(q), expected);
  assert.equal(turns, 1);
  panel.invalidate();
  const inFlight = panel.read(q);
  view.pool[0].tags = ['fox'];
  panel.invalidate();
  assert.equal(await inFlight, JSON.stringify(listTags(view, q)));
  panel.invalidate();
  const old = panel.read(q);
  view.uid = 'B';
  panel.invalidate();
  await assert.rejects(old, /切换/);
});

test('散作分字段全文检索与原搜索串一致，覆盖大小写、空格、标签与跨字段', () => {
  const row = { pid: '328', title: 'Hello', author: 'World', tags: ['xYz', ' 蓝色 '], bookmark_tags: ['8/10'] };
  const index = fixture([row]).tagIndex;
  for (const term of ['hello', 'WORLD', 'owor', '328', '蓝色', 'xy', '8/10']) {
    const ast = compileQuery(term);
    const expected = haystackOf(row).includes(term.toLowerCase());
    assert.equal(matches(ast, row), expected);
    assert.equal(matches(ast, row, { fullTextTags: true, tagSet: index.search }), expected);
  }
});

test('批量解析只在当前批次复用目录，复查文件且不吞掉下一批新文件', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'PERView-resolver-'));
  const db = openDb(path.join(root, 'test.db'), { create: true });
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  await mkdir(path.join(root, 'orig'));
  const media = createMediaStore(root, { db });
  const name = (n) => path.join(root, 'orig', n + '_p0.jpg');
  await writeFile(name(1), Buffer.alloc(200));
  const resolve = media.batchResolver();
  assert.equal(resolve(1, 0).hasOriginal, true);
  await rm(name(1));
  assert.equal(resolve(1, 0).hasOriginal, false);
  await writeFile(name(2), Buffer.alloc(200));
  assert.equal(resolve(2, 0).hasOriginal, false);
  assert.deepEqual(media.batchResolver()(2, 0), media.resolve(2, 0));
  assert.equal(media.hasCoverEntry(2), false);
  media.setOriginal(2, 'cover', { ext: 'jpg', bytes: 200 });
  assert.equal(media.hasCoverEntry(2), true);
});
