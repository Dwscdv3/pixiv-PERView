/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { createRecordSelector } from '../server/catalog.mjs';

const read = (name) => readFileSync(new URL('../web/' + name, import.meta.url), 'utf8');
const scripts = [...read('index.html').matchAll(/<script src="([\w.-]+)\?v=\d+"><\/script>/g)].map((m) => m[1]);

// 浏览器使用普通脚本。按页面顺序运行无 DOM 依赖的文件，手动推进定时器和请求。
function browser(api, local = {}) {
  let timer;
  const context = vm.createContext({
    URLSearchParams,
    localStorage: { getItem: () => JSON.stringify(local), setItem() {} },
    console: { warn() {} },
    clearTimeout: () => { timer = null; },
    setTimeout(fn, delay) {
      timer = { fn, delay };
      return 1;
    },
  });
  for (const name of scripts.slice(0, scripts.indexOf('app.js'))) {
    if (['preferences.js', 'filters.js', 'media-panel.js'].includes(name)) vm.runInContext(read(name), context, { filename: name });
  }
  const preferences = context.createViewerPreferences(api);
  const state = {
    filters: { sources: new Set(), types: new Set() },
    seed: 45, query: '', tag: '', authorId: '',
  };
  return {
    ...preferences, state, filters: context.createListFilters(state, preferences.settings),
    tick(delay = 200) {
      assert.equal(timer?.delay, delay);
      const { fn } = timer;
      timer = null;
      return fn();
    },
  };
}

test('页面加载顺序正确，远程偏好升级后供筛选使用，重置不丢侧栏状态', async () => {
  for (const name of ['preferences.js', 'filters.js', 'media-panel.js']) {
    assert.ok(scripts.includes(name) && scripts.indexOf(name) < scripts.indexOf('app.js'));
  }
  for (const name of scripts) new vm.Script(read(name), { filename: name });
  const page = browser(async () => ({ settings: {
    ratio: '640:900', defaultFilter: '-is:unavailable', leftOpen: false, sort: 'recent', unknown: true,
  } }), { sort: 'random' });
  await page.loadSettings();
  assert.equal(page.settings.ratio, '32:45');
  assert.equal(page.settings.defaultFilter, '-is:lost');
  assert.equal(page.settings.unknown, undefined);
  assert.equal(page.filters.effectiveSort(), 'recent');
  page.resetSettings();
  assert.equal(page.settings.leftOpen, false);
  assert.equal(page.settings.sort, 'desc');
  assert.equal(page.filters.effectiveSort(), 'pubDesc');
  const offline = browser(async () => { throw Error('offline'); }, { sort: 'random' });
  await offline.loadSettings();
  assert.equal(offline.filters.listParams().get('seed'), '45');
});

test('保存响应只确认已发送快照，保留同键改回、不同键连改和数组变化', async () => {
  const writes = [];
  let finish;
  const page = browser(async (_, { body }) => {
    writes.push(JSON.parse(body).patch);
    if (writes.length === 1) await new Promise((resolve) => { finish = resolve; });
  });
  page.settings.leftOpen = false;
  page.settings.ratingFilter = [7];
  page.saveSettings();
  const pending = page.tick();
  page.settings.leftOpen = true;
  page.settings.rightOpen = false;
  page.settings.ratingFilter.push(8);
  page.saveSettings();
  await page.tick(); // 第一次请求仍在执行
  finish();
  await pending;
  await page.tick();
  assert.deepEqual(writes, [
    { leftOpen: false, ratingFilter: [7] },
    { leftOpen: true, rightOpen: false, ratingFilter: [7, 8] },
  ]);
});

test('失败后退避重试，成功后不再发送已确认字段', async () => {
  const writes = [];
  const page = browser(async (_, { body }) => {
    writes.push(JSON.parse(body).patch);
    if (writes.length < 3) throw Error('offline');
  });
  page.settings.sort = 'asc';
  page.saveSettings();
  await page.tick();
  await page.tick(1500);
  await page.tick(3000);
  page.settings.cardWidth = 300;
  page.saveSettings();
  await page.tick();
  assert.deepEqual(writes, [{ sort: 'asc' }, { sort: 'asc' }, { sort: 'asc' }, { cardWidth: 300 }]);
});

test('前端筛选参数直传后端，评分按钮覆盖评分词，未收藏与单来源各用原排序', () => {
  const { state, settings, filters } = browser();
  const records = [
    { pid: '1', type: 'novel', source: 'novelPrivate', author_id: '2', bookmark_tags: ['7/10'] },
    { pid: '2', type: 'novel', source: 'novelPublic', author_id: '2', bookmark_tags: ['8/10'] },
  ];
  const view = { uid: 'A', records, pool: records, follows: new Set(['2']), privateFollows: new Set() };
  const { selectRecords } = createRecordSelector(() => view);
  assert.equal(filters.listParams().get('sort'), 'pubDesc');
  state.filters.sources.add('private');
  state.filters.types.add('novel');
  state.query = '9/10';
  settings.followedOnly = true;
  settings.ratingFilter = [8, 7];
  settings.specialFilter = ['untagged'];
  assert.equal(filters.singleSource(), 'novelPrivate');
  const params = filters.listParams();
  assert.equal(params.get('sort'), 'desc');
  assert.equal(params.get('r'), '(7/10 OR 8/10)');
  assert.equal(params.get('q'), null);
  assert.equal(params.get('follow'), 'yes');
  assert.equal(params.get('special'), 'is:untagged');
  assert.deepEqual(selectRecords(params).list.map((r) => r.pid), ['1']);
});

test('存储面板按 Windows 的方式截去多余小数并切换单位，保留估算标记', () => {
  const context = vm.createContext({});
  vm.runInContext(read('media-panel.js'), context);
  const render = context.createMediaPanel('');
  const gb = 1024 ** 3;
  for (const [bytes, size] of [
    [1023, '1023 B'], [1024, '1.00 KB'], [1340, '1.30 KB'], [1000 * 1024, '0.97 MB'],
    [123.4 * 1024 ** 2, '123 MB'], [9.999 * gb, '9.99 GB'], [10 * gb, '10.0 GB'],
    [99.99 * gb, '99.9 GB'], [100 * gb, '100 GB'], [1000 * gb - 1, '999 GB'],
    [1000 * gb, '0.97 TB'], [1024 * gb - 1, '0.99 TB'], [1536 * gb, '1.50 TB'],
  ]) {
    const { title, html } = render({
      static: { originals: { bytes }, cleanedOriginals: { bytes, estimatedPages: 1 } },
    });
    assert.equal(title, '共 ' + size);
    assert.ok(html.includes('>~' + size + '</span>'));
  }
});

test('存储面板不重复累加清理项，估算标记和按钮取决于实际统计', () => {
  const context = vm.createContext({});
  vm.runInContext(read('media-panel.js'), context);
  const render = context.createMediaPanel('');
  const empty = render({});
  assert.equal(empty.title, '');
  assert.doesNotMatch(empty.html, /data-clean="cleanup-unbookmarked"/);
  assert.match(empty.html, /data-vacuum="1"[^>]* disabled/);
  const { title, html } = render({
    static: {
      compressed: { bytes: 512 * 1024, pages: 2 }, ratio: 0.25, ratioPages: 1,
      cleanedOriginals: { pages: 2, bytes: 2 * 1024 ** 2, estimatedPages: 1 },
    },
    database: { bytes: 2 * 1024 ** 2, estimatedReclaim: 1048576 },
    unbookmarked: { bytes: 512 * 1024, works: 2, files: 3, pages: 2 },
  });
  assert.equal(title, '共 2.50 MB');
  assert.match(html, /~25\.0%/);
  assert.match(html, /~2\.00 MB/);
  assert.ok(html.includes('所有账号均未收藏的作品'));
  assert.match(html, /data-clean="cleanup-unbookmarked"/);
  assert.doesNotMatch(html, /data-vacuum="1"[^>]* disabled/);
  assert.match(html, /data-clean="cleanup"[^>]* disabled/);
});
