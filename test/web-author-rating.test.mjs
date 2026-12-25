/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

// 只运行作者评分、侧栏请求及作者行生成，手动交付模拟响应，不启动服务。
const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
const post = source.indexOf('function postJson(');
const postEnd = source.indexOf('\n}', post) + 2;
const start = source.indexOf('const artistRatingWrites =');
const rate = source.indexOf('async function rateArtist(');
const end = source.indexOf('\n}', rate) + 2;
assert.ok(post >= 0 && postEnd > post && start > postEnd && rate > start && end > rate);
const panel = source.indexOf('let sidePanelSeq =');
const load = source.indexOf('async function loadSidePanel(');
const buckets = source.indexOf('const AUTHOR_SCORE_BUCKETS =');
const render = source.indexOf('function renderAuthors(');
assert.ok(panel > postEnd && load > panel && buckets > load && render > buckets && render < rate);
const script = new vm.Script([
  source.slice(post, postEnd),
  source.slice(panel, source.indexOf('\n}', load) + 2),
  source.slice(buckets, source.indexOf('\n}', render) + 2),
  source.slice(start, end),
].join('\n'), { filename: 'web/app.js' });

function setup() {
  const a = { author_id: '42', name: '甲', score: 7, next_check_at: 101 };
  const b = { author_id: '56', name: '乙', score: 3, next_check_at: 102 };
  const state = { authors: [a, b], sidePanel: 'authors', sideQuery: '' };
  const calls = [], reads = [], draws = [], notices = [];
  const els = Object.fromEntries(['sideList', 'authorFilter', 'addAuthor', 'autoFetchBar', 'followsSyncWrap',
    'tagIncludeWork', 'onlyGroups', 'hidePopularTags', 'tagMinWork'].map((key) => [key, {}]));
  const sidebarView = { items: [], source: '/api/authors?sources=public', empty: '' };
  const page = vm.createContext({
    state, els, sidebarView, settings: {}, glassUI: null, autoFetchLast: null, followsRunning: false,
    scopeParams: () => 'sources=public',
    escapeHtml: String,
    renderSideTabs() {}, renderAuthorSort() {}, renderRatingFilter() {}, renderSpecialFilter() {},
    applyTagPanelVisibility() {}, renderTags() {},
    setSidebarItems(items, empty) {
      Object.assign(sidebarView, { items, empty });
      draws.push([state.sidePanel, ...items.map((item) => item.data.score)]);
    },
    toast(message) { notices.push(message); },
    api(path, options) {
      const job = Promise.withResolvers();
      if (!options) {
        reads.push({ ...job, path });
        return job.promise;
      }
      calls.push({ ...job, path, method: options.method, body: JSON.parse(options.body) });
      return job.promise;
    },
  });
  script.runInContext(page);
  return { page, a, b, state, calls, reads, draws, notices };
}

const turn = () => new Promise((resolve) => setImmediate(resolve));

test('未挂载作者的行高跟随单行侧栏，按评分分组时仍使用同一估值', () => {
  const { page } = setup();
  for (const sort of ['count', 'score']) {
    page.settings.authorSort = sort;
    for (const height of [40, 44, 46]) {
      page.glassUI = height === 46 ? null : { sideHeights: { row: height } };
      page.renderAuthors();
      const rows = page.sidebarView.items.filter((item) => item.kind === 'author');
      assert.equal(rows.length, 2);
      for (const row of rows) assert.equal(row.estimate, height);
    }
  }
});

test('作者改分和清除失败都恢复原分，随后可以正常重试', async () => {
  for (const score of [9, 7]) {
    const { page, a, calls, notices } = setup();
    const task = page.rateArtist('42', score);
    const next = score === 7 ? 0 : score;
    assert.equal(a.score, next);
    assert.equal(calls[0].path, '/api/artist-ratings');
    assert.equal(calls[0].method, 'POST');
    assert.deepEqual(calls[0].body, { artist_id: '42', name: '甲', score: next });
    calls[0].reject(new Error('写入失败'));
    await task;
    assert.equal(a.score, 7);
    assert.equal(a.next_check_at, 101);
    assert.match(notices[0], /写入失败/);
    const retry = page.rateArtist('42', score);
    calls[1].resolve({ score: next, next_check_at: 204 });
    await retry;
    assert.equal(a.score, next);
    assert.equal(a.next_check_at, 204);
  }
});

test('切到标签、重新加载或换掉作者记录后，迟到的评分不替换当前列表', async () => {
  for (const mode of ['tags', 'reload', 'replace']) {
    for (const ok of [true, false]) {
      const { page, a, calls, reads, state, draws } = setup();
      const task = page.rateArtist('42', 9);
      assert.equal(draws.length, 1);
      if (mode === 'tags') state.sidePanel = 'tags';
      const reload = mode === 'reload' ? page.loadSidePanel() : null;
      if (mode === 'replace') state.authors = [{ ...a, score: 5 }];
      if (ok) calls[0].resolve({ score: 9, next_check_at: 200 });
      else calls[0].reject(new Error('失败'));
      await task;
      assert.equal(draws.length, 1, mode);
      assert.equal(state.authors[0].score, mode === 'replace' ? 5 : ok ? 9 : 7);
      if (reload) {
        await turn();
        reads[0].reject(new Error('列表失败'));
        assert.equal(await reload, false);
        assert.equal(draws.length, 1);
      }
    }
  }
});

test('静默刷新与改分都失败时，当前作者仍要撤销乐观显示', async () => {
  const { page, a, calls, reads, draws } = setup();
  const save = page.rateArtist('42', 9);
  const refresh = page.loadSidePanel({ silent: true });
  calls[0].reject(new Error('评分失败'));
  await save;
  await turn();
  reads[0].reject(new Error('列表失败'));
  assert.equal(await refresh, false);
  assert.equal(a.score, 7);
  assert.deepEqual(draws.map((d) => d[1]), [9, 7]);
});

test('刷新和评分交错时，读到的旧分数不能覆盖已保存的最后一次评分', async () => {
  for (const readFirst of [true, false]) {
    const { page, a, calls, reads, draws, state } = setup();
    const refresh = () => page.loadSidePanel({ silent: true });
    let loading = readFirst ? refresh() : null;
    const first = page.rateArtist('42', 8);
    const last = page.rateArtist('42', 10);
    if (!loading) loading = refresh();
    if (readFirst) reads[0].resolve({ authors: [{ ...a, score: 7 }] });
    calls[0].resolve({ score: 8 });
    await first;
    assert.equal(reads.length, Number(readFirst));
    assert.equal(state.authors[0].score, 10);
    calls[1].resolve({ score: 10 });
    await last;
    await turn();
    assert.equal(reads.length, Number(readFirst) + 1);
    const current = { ...a, score: 10, count: 12 };
    reads.at(-1).resolve({ authors: [current] });
    assert.equal(await loading, true);
    assert.equal(state.authors[0], current);
    assert.equal(draws.at(-1)[1], 10);
  }
});

test('换来源、换面板或首次加载中补刷失败，搜索不能复活旧范围的作者', async () => {
  for (const mode of ['follow', 'tags', 'initial']) {
    const { page, state, reads, draws } = setup();
    if (mode === 'follow') page.settings.followedOnly = true;
    if (mode === 'tags') state.sidePanel = 'tags';
    const first = mode === 'initial' ? page.loadSidePanel() : null;
    const next = page.loadSidePanel({ silent: true });
    if (first) {
      reads[0].resolve({ authors: [{ author_id: '99', score: 6 }] });
      assert.equal(await first, undefined);
    }
    state.sideQuery = '甲';
    page.renderAuthors();
    assert.equal(draws.length, 0, mode);
    assert.match(page.els.sideList.innerHTML, /加载中/);
    reads.at(-1).reject(new Error('列表失败'));
    assert.equal(await next, false);
    page.renderAuthors();
    assert.equal(draws.length, 0, mode);
    assert.match(page.els.sideList.innerHTML, /加载失败/);
  }
});

test('同作者连续操作按点击顺序保存，后一次失败回退到已确认值，其他作者可并行', async () => {
  const { page, a, b, calls, notices, draws } = setup();
  const first = page.rateArtist('42', 8);
  const second = page.rateArtist(42, 10);
  const other = page.rateArtist('56', 9);
  assert.deepEqual(calls.map((c) => c.body.artist_id), ['42', '56']);
  assert.deepEqual([a.score, b.score], [10, 9]);
  calls[1].resolve({ score: 9, next_check_at: 305 });
  await other;
  assert.equal(b.next_check_at, 305);
  calls[0].resolve({ score: 8, next_check_at: 301 });
  await first;
  assert.deepEqual(calls.map((c) => c.body.score), [8, 9, 10]);
  assert.equal(a.score, 10);
  assert.equal(draws.at(-1)[1], 10);
  calls[2].reject(new Error('最后一次失败'));
  await second;
  assert.equal(a.score, 8);
  assert.equal(a.next_check_at, 301);
  assert.match(notices.at(-1), /最后一次失败/);
});

test('点相同分值按可见分数清除，先前的失败不阻塞后续操作', async () => {
  const { page, a, calls } = setup();
  const first = page.rateArtist('42', 10);
  const clear = page.rateArtist('42', 10);
  assert.equal(a.score, 0);
  assert.equal(calls.length, 1);
  calls[0].reject(new Error('暂时失败'));
  await first;
  assert.equal(a.score, 0);
  assert.equal(calls[1].body.score, 0);
  calls[1].resolve({ score: 0, next_check_at: null });
  await clear;
  assert.equal(a.score, 0);
  assert.equal(a.next_check_at, null);
});

test('同作者连改都失败只报告最后一次，失效的行不能再提交', async () => {
  const { page, a, state, calls, notices } = setup();
  const writes = [5, 8, 9].map((n) => page.rateArtist('42', n));
  for (const [i, job] of writes.entries()) {
    assert.equal(calls.length, i + 1);
    assert.equal(a.score, 9);
    calls[i].reject(new Error('失败 ' + i));
    await job;
  }
  assert.equal(a.score, 7);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /失败 2/);
  state.sidePanel = 'tags';
  await page.rateArtist('42', 4);
  state.sidePanel = 'authors';
  state.authors = [];
  await page.rateArtist('42', 6);
  assert.equal(calls.length, 3);
});
