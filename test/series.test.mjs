/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createWriter, openDb } from '../src/db.mjs';
import { normalizeIllust, normalizeNovel } from '../src/pixiv.mjs';
import { seriesFields, seriesPage } from '../src/series.mjs';
import { createSeriesService, rememberSeries } from '../server/series.mjs';

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'PERView-series-'));
  const db = openDb(path.join(dir, 'test.db'), { create: true });
  t.after(async () => {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const state = { db, uid: '42', dbWriter: createWriter(db), byPid: new Map() };
  const requests = [];
  const responses = [];
  const service = createSeriesService({ state, async request(url, params) {
    requests.push([url, params]);
    const data = responses.shift();
    if (!data) throw new Error('离线');
    return data;
  } });
  for (const [pid, type] of [['11', 'novel'], ['22', 'novel'], ['33', 'manga']]) {
    state.byPid.set(pid, { pid, type, title: '本地 ' + pid });
  }
  return { ...service, state, requests, responses, db };
}

test('同步列表和详情保存系列归属，缺字段保留旧值，同名或同号的漫画与小说不混用', async t => {
  const { state, db } = await fixture(t);
  const novel = normalizeNovel({ id: 11, seriesId: 9, seriesTitle: '海岸' });
  const manga = normalizeIllust({ id: 33, illustType: 1, illust_series: { illustSeriesId: '9', illustSeriesTitle: '长夜' } });
  state.dbWriter.artworksOnly([novel, manga]);
  rememberSeries(state.dbWriter, 'novel', '11', { seriesNavData: { seriesId: 9, order: 2 } });
  state.dbWriter.artwork(normalizeNovel({ id: 11 }));
  assert.deepEqual(seriesFields({ seriesId: '../33' }), {});
  assert.deepEqual(db.prepare('SELECT * FROM series_works ORDER BY pid').all().map(row => Object.values(row)),
    [['novel', '11', '9', '海岸', 2], ['manga', '33', '9', '长夜', null]]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM bookmarks').get().n, 0);
});

test('漫画按页合并标题，排除推荐，保留不可访问项和远端页序，末页只有一话', async t => {
  const { read, state, responses, requests } = await fixture(t);
  state.dbWriter.series('manga', '33', { id: '9', title: '海岸' });
  responses.push({
    page: { total: 3, series: [{ workId: 33, order: 3 }, { workId: 44, order: 2 }] },
    thumbnails: { illust: [{ id: 55, title: '推荐' }, { id: 33, title: '第三话' }, { id: 44, isMasked: true }] },
  }, { page: { total: 3, series: [{ workId: 66, order: 1 }] } });
  const page = await read('42', '33', 1);
  assert.deepEqual(page.entries.map(x => [x.pid, x.title, x.local, x.available]),
    [['33', '第三话', true, true], ['44', '', false, false]]);
  assert.equal(page.more, true);
  assert.equal((await read('42', '33', 2)).more, false);
  assert.deepEqual(requests, [['/ajax/series/9', { p: 1 }], ['/ajax/series/9', { p: 2 }]]);
  assert.throws(() => seriesPage('manga', { id: '9' }, 1, { thumbnails: { illust: [] } }), /不完整/);
});

test('漫画首屏可定位早期话数，刷新后旧分页失效，翻页按需加载', async t => {
  const { read, state, responses, requests } = await fixture(t);
  const seriesNavData = { seriesId: 9, title: '海岸', order: 1 };
  rememberSeries(state.dbWriter, 'manga', '33', { seriesNavData });
  const page = { total: 3, series: [{ workId: 55, order: 3 }, { workId: 44, order: 2 }] };
  responses.push({ page }, { page: { total: 3, series: [{ workId: 33, order: 1 }] } });
  assert.equal((await read('42', '33', 1)).locate, 2);
  assert.equal(requests.length, 1);
  assert.equal((await read('42', '33', 2)).more, false);
  responses.push({ id: '33', seriesNavData }, { page });
  await read('42', '33', 1, true);
  await assert.rejects(read('42', '33', 2), /离线/);
  assert.equal(requests.length, 5);
});

test('小说按需补详情，同一请求去重，刷新失败保留目录，离线仅回退到当前账号可用的内容', async t => {
  const { read, state, responses, requests, db } = await fixture(t);
  const detail = { id: '11', seriesNavData: { seriesId: 9, title: '海岸', order: 1 } };
  responses.push(detail, [{ id: 11, title: '一' }, { id: 22, title: '二' }, { id: 99, title: '三' }]);
  const a = read('42', '11', 1);
  assert.equal(a, read('42', '11', 1));
  const data = await a;
  assert.deepEqual(data.entries.map(x => x.local), [true, true, false]);
  assert.deepEqual((await read('42', '22', 1)).entries, data.entries);
  assert.deepEqual(requests.map(x => x[0]), ['/ajax/novel/11', '/ajax/novel/series/9/content_titles']);
  responses.push(detail, []);
  assert.match((await read('42', '11', 1, true)).warning, /刷新失败/);
  assert.equal((await read('42', '11', 1)).entries.length, 3);
  state.uid = '43';
  await assert.rejects(read('42', '11', 1), /已变更/);
  const partial = await read('43', '11', 1);
  assert.match(partial.warning, /仅显示/);
  assert.deepEqual(partial.entries.map(x => x.title), ['本地 11', '本地 22']);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM series_pages').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM artworks').get().n, 0);
});

test('账号或作品变更时丢弃迟到响应，空归属与残缺详情分开处理', async t => {
  const { read, state, responses, db } = await fixture(t);
  responses.push({}, { id: '11', seriesNavData: null }, { id: '11', title: '独立作品', content: '全文' });
  await assert.rejects(read('42', '11', 1), /未能确认/);
  assert.deepEqual((await read('42', '11', 1)).entries, []);
  assert.deepEqual((await read('42', '11', 1)).entries, []);
  await assert.rejects(read('42', '11', 2), /无效/);
  state.dbWriter.series('novel', '11', { id: '9', title: '旧书' });
  for (const replace of [() => { state.uid = '43'; }, () => state.byPid.set('11', { type: 'novel' })]) {
    responses.push([{ id: '11', title: '晚到' }]);
    const pending = read(state.uid, '11', 1);
    replace();
    await assert.rejects(pending, /已变更/);
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM series_pages').get().n, 0);
});
