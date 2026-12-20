/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRecordSelector, listAuthors, listTags, recordPage } from '../server/catalog.mjs';
import { addArtist, artistIdFromInput } from '../server/artist-profile.mjs';
import { countSelection, countSources, pageStats } from '../src/catalog-scope.mjs';
import { createTagIndex } from '../src/tag-index.mjs';
import {
  artistWorks, createWriter, loadLooseArtworks, loadLooseArtworksBatched,
  loadArtists, loadLooseByArtist, loadRecords, openDb, recordView,
} from '../src/db.mjs';

const params = (query) => new URLSearchParams(query);
const ids = (records) => records.map((r) => r.pid);

function fixture() {
  const records = [
    { pid: '1', author_id: '10', type: 'manga', source: 'illustPublic', pages: 3, last_viewed: 24,
      bookmark_tags: ['Cat', '7/10', '9/10'], tags: ['CAT', 'dog', 'rare'] },
    { pid: '2', author_id: '20', type: 'ugoira', source: 'illustPrivate', bookmark_tags: ['8/10'] },
    { pid: '3', author_id: '20', type: 'novel', source: 'novelPublic', status: 'unavailable' },
    { pid: '4', author_id: '10', type: 'novel', source: 'novelPrivate', removed: 'yes', status: 'unavailable' },
  ];
  const pool = [...records, { pid: '5', author_id: '10', type: 'illust', tags: ['dog'] }];
  const tagIndex = createTagIndex();
  tagIndex.rebuild(pool);
  const tagGroups = { list: () => [{ id: 'g', tags: ['cat', 'dog'] }] };
  return {
    uid: 'A', records, pool, tagIndex, tagGroups,
    imageIndex: new Map([['1', { pages: new Set([0]) }], ['2', { ugoira: true }]]),
    follows: new Set(['10', '30']), privateFollows: new Set(['10']),
    artists: new Map([['30', { name: 'Zero' }]]), artistWorks: new Map([['10', 12]]),
  };
}

test('手动添加只接受正整数 UID 或 pixiv 用户主页，排除作品号链接', () => {
  for (const input of [' 42 ', 'https://www.pixiv.net/users/42?x=1', 'https://pixiv.net/en/users/42/artworks']) {
    assert.equal(artistIdFromInput(input), '42');
  }
  for (const input of [null, '', '0', '-42', '42x', 'https://www.pixiv.net/artworks/42',
    'https://other.example/users/42', 'https://pixiv.net/users/0', '9'.repeat(100)]) {
    assert.equal(artistIdFromInput(input), null);
  }
});

test('添加作者持久化资料，零作品可见，不改变关注，重复添加不再请求', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'perview-artist-'));
  const file = path.join(dir, 'fixture.db');
  let db = openDb(file, { create: true });
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  const view = fixture();
  let requests = 0;
  const context = {
    db, getArtists: () => view.artists, current: () => true,
    guard: { assertAllowed() {}, bump(delta) { requests += delta.requests; } },
    client: { async ajax(url, params) {
      assert.equal(url, '/ajax/user/42');
      assert.equal(params.full, 1);
      return { userId: '42', name: ' 新作者 ', comment: '简介' };
    } },
  };
  const result = await addArtist('https://www.pixiv.net/users/42', context);
  assert.deepEqual(result, { added: true, artist_id: '42', name: '新作者' });
  const row = (query) => listAuthors(view, params(query), new Map()).authors.find((a) => a.author_id === '42');
  assert.equal(row('').name, '新作者');
  assert.equal(row('').works, 0);
  assert.equal(row('').last_sync, '');
  assert.equal(row('followed=1'), undefined);
  assert.equal(row('types=novel'), undefined);
  assert.equal((await addArtist('42', context)).added, false);
  assert.equal(requests, 1);
  db.close();
  db = openDb(file);
  const saved = loadArtists(db);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].artist_id, '42');
  assert.equal(saved[0].bio, '简介');
  assert.equal(saved[0].profile_at, view.artists.get('42').profile_at);
});

test('添加作者时遇到错误、身份不符或切换账号，不发布占位记录', async () => {
  const artists = new Map();
  let requests = 0;
  let active = true;
  const context = {
    getArtists: () => artists, current: () => active,
    guard: { assertAllowed() {}, bump(delta) { requests += delta.requests; } },
    client: { async ajax() { throw new Error('网络错误'); } },
  };
  await assert.rejects(addArtist('0', context), { status: 400 });
  await assert.rejects(addArtist('42', context), /网络错误/);
  context.client.ajax = async () => ({ userId: 43, name: '另一位作者' });
  await assert.rejects(addArtist('42', context), { status: 502 });
  for (const failed of [true, false]) {
    active = true;
    context.client.ajax = async () => {
      active = false;
      if (failed) throw new Error('旧账号错误');
      return { userId: 42, name: '迟到的结果' };
    };
    await assert.rejects(addArtist('42', context), { status: 409 });
  }
  assert.equal(requests, 4);
  assert.equal(artists.size, 0);
});

test('旧版单来源与多来源交替请求，缓存命中和强制重算一致', () => {
  const view = fixture();
  const { selectRecords, invalidateSelectCache } = createRecordSelector(() => view);
  for (const [query, expected] of [
    ['', ['1', '2', '3', '5']],
    ['source=illustPublic', ['1']],
    ['source=illustPrivate', ['2']],
    ['source=illustPublic', ['1']],
    ['sources=private&source=illustPublic', ['2']],
    ['sources=public,private', ['1', '2', '3']],
    ['sources=private&removed=1', ['2', '4']],
  ]) {
    const { list } = selectRecords(params(query));
    assert.deepEqual(ids(list), expected);
    assert.equal(selectRecords(params(query + '&offset=2')).list, list);
    invalidateSelectCache();
    assert.deepEqual(selectRecords(params(query)).list, list);
  }
});

test('切账号替换视图，最近浏览、标签组和关注条件分别生效', () => {
  let view = fixture();
  const { selectRecords } = createRecordSelector(() => view);
  const query = (q) => ids(selectRecords(params(q)).list);
  assert.deepEqual(query('q=tag:cat&follow=yes'), ['1', '5']);
  assert.deepEqual(query('q=tag:cat&follow=yes&r=7/10'), ['1']);
  assert.deepEqual(query('q=follow:private&f=is:unrated'), ['5']);
  assert.deepEqual(query('tag=Cat'), ['1']);
  assert.deepEqual(query('sort=recent'), ['1']);
  assert.deepEqual(query('follow=yes'), ['1', '5']);
  view = { ...view, uid: 'B', follows: new Set(['20']) };
  assert.deepEqual(query('follow=yes'), ['2', '3']);
});

test('分页不改缓存，来源统计和范围统计共享页数规则', () => {
  const view = fixture();
  const { selectRecords } = createRecordSelector(() => view);
  const { list, scope } = selectRecords(params('sources=public,private&removed=1'));
  const page = recordPage(list, params('sort=random&seed=41&offset=1&limit=2'),
    { loading: true, loaded: 4, total: 5 }, (r) => r.pid);
  assert.equal(page.total, 4);
  assert.equal(page.items.length, 2);
  assert.equal(page.poolLoading, true);
  assert.deepEqual(ids(list), ['1', '2', '3', '4']);
  const selected = countSelection(list, scope, view.imageIndex);
  const totals = countSources(view.records, scope.sources.map((key) => ({ key })), view.imageIndex);
  assert.deepEqual(selected.pages, { total: 4, done: 2, missing: 2 });
  assert.deepEqual(totals.pages, selected.pages);
  assert.equal(selected.dead, 2);
  assert.equal(totals.sources.find((row) => row.key === 'novelPrivate').removed, 1);
  assert.equal(selected.firstMissing, 0);
  assert.deepEqual(pageStats({ pid: '6', type: 'novel' }, view.imageIndex), { total: 1, have: 0 });
  const missing = () => ids(selectRecords(params('missing=1')).list);
  assert.deepEqual(missing(), ['1', '3', '5']);
  view.imageIndex.get('1').pages.add(1).add(2);
  assert.deepEqual(missing(), ['3', '5']);
});

test('标签按作品去重，组成员绕过冷门门槛，多个评分只计首个', () => {
  const summary = listTags(fixture(), params('include=1'));
  assert.deepEqual(summary.special, { unrated: 3, untagged: 4, ratings: { 7: 1, 8: 1 } });
  const [group] = summary.groups;
  assert.equal(group.total, 3);
  assert.equal(group.union, 2);
  assert.equal(group.representative, 'dog');
  assert.deepEqual(summary.tags.filter((t) => t.groupId).map((t) => [t.tag, t.own]), [['dog', 0], ['Cat', 1]]);
  assert.ok(!summary.tags.some((t) => t.tag === 'rare'));
  assert.equal(listTags(fixture(), params('sources=public')).groups[0].union, 1);
});

test('作者行保留零作品关注、跨账号作品总数和本账号评分', () => {
  const scores = new Map([['10', { score: 4 }]]);
  const { authors } = listAuthors(fixture(), params('followed=1'), scores);
  assert.deepEqual(authors.map((a) => [a.author_id, a.count, a.works, a.score, a.followPrivate]),
    [['10', 2, 12, 4, true], ['30', 0, 0, 0, false]]);
});

test('临时库的五条读取路径保留作品字段、账号差异、浏览时间和各自的排序', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'PERView-catalog-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = openDb(path.join(dir, 'fixture.db'), { create: true });
  try {
    const writer = createWriter(db);
    for (const pid of ['1', '2', '3']) {
      writer.artwork({ pid, author_id: '10', title_trans: 'T' + pid, tags: ['a'], published: 123 });
    }
    writer.bookmark({ pid: '1', bid: 21, bookmark_tags: ['x'] }, { account: 'A', source: 'illustPrivate' });
    writer.bookmark({ pid: '2', bid: 33 }, { account: 'B', source: 'illustPublic' });
    recordView(db, 'A', '2', 900);
    recordView(db, 'B', '2', 800);
    const loose = loadLooseArtworks(db, 'A');
    assert.deepEqual(ids(loose), ['2', '3']);
    assert.equal(loose[0].last_viewed, 900);
    assert.equal(loose[0].source, undefined);
    assert.equal(loose[0].title_trans, 'T2');
    assert.deepEqual(await loadLooseArtworksBatched(db, 'A', { batchSize: 1 }), loose);
    assert.deepEqual(loadLooseByArtist(db, 'A', '10'), loose);
    assert.deepEqual(ids(loadLooseArtworks(db, 'B')), ['1', '3']);
    const works = artistWorks(db, 'A', '10');
    assert.deepEqual(ids(works), ['3', '2', '1']);
    assert.deepEqual(works[1], loose[0]);
    assert.deepEqual(works[2], loadRecords(db, 'A').get('illustPrivate')[0]);
    assert.equal(works[2].id, 21);
    assert.equal(loadRecords(db, 'B').get('illustPublic')[0].last_viewed, 800);
  } finally {
    db.close();
  }
});
