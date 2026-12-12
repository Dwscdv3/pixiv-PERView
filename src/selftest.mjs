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
 * 自测。只覆盖纯数据逻辑，不碰网络。
 *
 * 两部分：
 *   1. store —— JSON 序列化必须逐字节幂等，否则每次同步都会制造假 diff。
 *   2. sync  —— 用假接口喂数据，验证增量断点、id 分配、取消标记、安全阀。
 */
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  diffRecords,
  parse,
  readDocument,
  readRecords,
  serialize,
  sortRecords,
  sweepTempFiles,
  writeRecords,
} from './store.mjs';
import { createLiveDocs } from './live-docs.mjs';
import { novelCoverUrl } from './pixiv.mjs';
import {
  applyDelta,
  bestArtistRating,
  bookmarkedPids,
  counts,
  createWriter,
  estimateVacuumSize,
  inTransaction,
  lastShare,
  loadArtists,
  loadFollows,
  logShare,
  loadLooseArtworks,
  loadLooseByArtist,
  loadPageOrigSize,
  loadPageOrigSizes,
  loadRatings,
  loadTagGroups,
  loadRecords,
  openDb,
  pidsOfArtist,
  publishedTimesOfArtist,
  readMetaValue,
  recordPageOrigSize,
  recordView,
  replaceFollows,
  toRecord,
  writeMetaValue,
  UGOIRA_ORIG_PAGE,
  VACUUM_FILL_RATIO,
} from './db.mjs';
import { createStringPool } from './intern.mjs';
import {
  ArtistFetchStop,
  fetchArtistWorks,
  pickPendingIds,
  resolveMode,
  shouldSkipArtist,
} from './artist-fetch.mjs';
import { normalizeTags, parseEditorPage, writeLocalBookmark } from './bookmark-edit.mjs';
import { applyRating, findRating, parseRatingTag, stripRating } from './rating.mjs';
import { keepPreviousMeta, syncKind, SyncAbort } from './sync.mjs';
import { RequestPacer } from './pacer.mjs';
import { withDefaults } from './config.mjs';
import { buildCaption, normalizePages, parseChannel } from './telegram.mjs';
import { RateLimiter } from './http.mjs';
import { planTagConversion } from './tag-convert.mjs';
import { dueArtists, nextCheckSchedule, periodDays, scorePenalty } from './artist-schedule.mjs';
import { createTagGroupStore, normalizeGroups } from './tag-groups.mjs';
import { insertBatch, mergeHeadPages, spliceOut } from './queue-order.mjs';
import {
  acquireInstanceLock,
  formatBusyMessage,
  lockTarget,
} from '../server/instance-lock.mjs';
import { hasUsableMeta, isPlaceholderText } from './placeholder.mjs';
import { compileQuery, matches as matchQuery, haystackOf, invalidateHaystack } from './query.mjs';
import { createTagIndex } from './tag-index.mjs';
import { buildTranslatePrompt, parseTranslation, splitParagraphs } from './ai.mjs';
import { normalizeDelays } from '../server/ugoira.mjs';
import { decodeHtmlEntities, htmlToText } from './html-text.mjs';
import { orderRecords, seededShuffle } from './record-order.mjs';
import {
  applyUserDataDir,
  migrateLegacyData,
  readAccounts,
  userPaths,
  writeAccounts,
} from './accounts.mjs';

let passed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.error(`  FAIL ${name}`);
    console.error(`       ${err.message}`);
    process.exitCode = 1;
  }
}

const sample = [
  {
    id: 2,
    pid: '120000003',
    type: 'manga',
    title: '标题里带引号 "x"、反斜杠 \\ 和换行\n第二行',
    author: '作者名',
    author_id: '100',
    published: '2024-05-01T12:00:00+09:00',
    pages: 3,
    width: 1200,
    height: 1697,
    tags: ['原创', 'a,b', 'say "hi"'],
    bookmark_tags: ['私藏分类', '10/10'],
    x_restrict: 1,
    ai_type: 0,
    private_bookmark: 'no',
    url: 'https://www.pixiv.net/artworks/120000003',
  },
  {
    id: 1,
    pid: '120000001',
    type: 'illust',
    title: '普通标题',
    author: 'Another',
    author_id: '200',
    published: '2024-01-01T00:00:00+09:00',
    pages: 1,
    tags: [],
    x_restrict: 0,
    private_bookmark: 'yes',
    url: 'https://www.pixiv.net/artworks/120000001',
  },
];

/** 假接口：ids 是服务端收藏列表（index 0 = 最新收藏），按 offset/limit 切片返回。 */
/**
 * 假服务器给的收藏 id（bid）。真实值在 2026-12 是 3.4e10 量级，
 * 这里用 4e10 + 作品号的写法：既落在真实量级上（不会被当成迁移期的伪值），
 * 又保持「作品号越大 = 收藏越新」的顺序，方便断言。
 */
const bidOf = (pid) => 40_000_000_000 + Number(pid);

function makeFakeServer(ids) {
  return {
    calls: 0,
    lastVisibility: null,
    async fetchBookmarkPage(kind, offset, { limit, visibility = 'public' }) {
      this.calls += 1;
      this.lastVisibility = visibility;
      const slice = ids.slice(offset, offset + limit);
      return {
        total: ids.length,
        items: slice.map((id) => ({
          item: {
            id: String(id),
            title: `作品 ${id}`,
            userName: '作者',
            userId: '1',
            createDate: '2024-01-01T00:00:00+09:00',
            pageCount: 1,
            tags: ['tag'],
            illustType: 0,
          },
          bookmark: { id: String(bidOf(id)), private: visibility === 'private' },
        })),
      };
    },
  };
}

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'PERView-test-'));
const tempFile = path.join(tempRoot, 'bookmarks.json');

const baseOptions = {
  kind: 'illust',
  visibility: 'public',
  label: '插画',
  limit: 20,
  full: false,
  dryRun: false,
  maxPages: 0,
};

/**
 * 内存文档的测试替身，接口与 src/live-docs.mjs 一致。
 *
 * 运行时同步和编辑都只改内存，落盘是另一件事 —— 所以这里也不必写文件：
 * 断言直接看内存里的数组，正是界面上看到的那一份。
 */
function createTestDocs(initial = {}) {
  const store = new Map();
  for (const [key, value] of Object.entries(initial)) {
    store.set(key, { key, records: value.records ?? [], meta: value.meta ?? {} });
  }

  return {
    has: (key) => store.has(key),
    recordsOf: (key) => store.get(key)?.records ?? null,
    metaOf: (key) => store.get(key)?.meta ?? null,
    entries: () => [...store.values()],
    register(key, { records = [], meta = {} } = {}) {
      store.set(key, { key, records, meta });
    },
    replace(key, records, meta) {
      const doc = store.get(key);
      if (!doc) throw new Error(`内存里没有 ${key} 这份文档`);
      doc.records = records;
      if (meta) doc.meta = meta;
    },
    // 测试替身不落盘，只记住「谁被标脏了」——要断言内容直接看数组
    touched: [],
    removed: [],
    touch(key, options = {}) {
      this.touched.push({ key, ...options });
    },
    remove(key, pid) {
      this.removed.push({ key, pid: String(pid) });
    },
  };
}

/** 跑一次 syncKind：records 取当前内存数组，水位取自文档 meta，commit 之后换上新数组。 */
function runSync(client, docs, key, extra = {}) {
  return syncKind(client, {
    ...baseOptions,
    records: docs.recordsOf(key),
    // 水位只从账本读，不从记录里现算 —— 和运行时一个口径
    priorMaxBid: Number(docs.metaOf(key)?.maxBid) || 0,
    commit: (records, meta) => docs.replace(key, records, meta),
    ...extra,
  });
}

console.log('store —— JSON 格式\n');

await test('序列化后再解析，字段完全一致', () => {
  const { records } = parse(serialize(sample));
  assert.equal(records.length, 2);
  const first = records.find((r) => r.pid === '120000003');
  assert.equal(first.title, sample[0].title);
  assert.deepEqual(first.tags, sample[0].tags);
  assert.deepEqual(first.bookmark_tags, sample[0].bookmark_tags);
  assert.equal(first.pages, 3);
  assert.equal(first.id, 2);
});

await test('读写往返是幂等的（不产生假 diff）', () => {
  const once = serialize(sortRecords(sample), { lastSync: '固定值' });
  const twice = serialize(sortRecords(parse(once).records), { lastSync: '固定值' });
  assert.equal(once, twice);
});

await test('标题里的引号、反斜杠、换行都能原样还原', () => {
  const back = parse(serialize(sample)).records.find((r) => r.pid === '120000003');
  assert.equal(back.title, sample[0].title);
});

await test('标签里的逗号和引号原样还原', () => {
  const back = parse(serialize(sample)).records.find((r) => r.pid === '120000003');
  assert.deepEqual(back.tags, ['原创', 'a,b', 'say "hi"']);
});

await test('标签数组内联成一行，不会把文件撑开', () => {
  const text = serialize(sample);
  assert.ok(text.includes('"tags": ["原创", "a,b"'), '标签数组应在一行内');
});

await test('空标签数组不写进文件', () => {
  const text = serialize([{ ...sample[1], tags: [], bookmark_tags: [] }]);
  assert.ok(!text.includes('"tags"'));
  assert.ok(!text.includes('"bookmark_tags"'));
});

await test('_meta 能正确写入与读回', () => {
  const text = serialize(sample, {
    kindLabel: '插画（公开）',
    lastSync: '2026-11-18 00:00:00',
    sourceTotal: 99,
  });
  const { meta } = parse(text);
  assert.equal(meta.kind, '插画（公开）');
  assert.equal(meta.count, 2);
  assert.equal(meta.sourceTotal, 99);
});

await test('按 id 升序排列，最早收藏的排最前', () => {
  assert.deepEqual(
    sortRecords(sample).map((r) => r.id),
    [1, 2],
  );
});

await test('没有 id 的旧记录排在最后，且不打乱有序号的部分', () => {
  const mixed = [
    { pid: '9', id: 5 },
    { pid: '8' },
    { pid: '7', id: 1 },
  ];
  assert.deepEqual(
    sortRecords(mixed).map((r) => r.pid),
    ['7', '9', '8'],
  );
});

await test('差分能识别新增、移除、字段变更', () => {
  const diff = diffRecords(
    [
      { pid: '1', title: 'A' },
      { pid: '2', title: 'B' },
    ],
    [
      { pid: '1', title: 'A改' },
      { pid: '3', title: 'C' },
    ],
  );
  assert.equal(diff.added.length, 1);
  assert.equal(diff.removed.length, 1);
  assert.equal(diff.changed.length, 1);
  assert.equal(diff.changed[0].fields[0].key, 'title');
});

await test('收藏标签变化能被差分捕获', () => {
  const diff = diffRecords(
    [{ pid: '1', bookmark_tags: ['旧分类'] }],
    [{ pid: '1', bookmark_tags: ['新分类'] }],
  );
  assert.equal(diff.changed.length, 1);
  assert.equal(diff.changed[0].fields[0].key, 'bookmark_tags');
});

await test('没有变化时差分为空', () => {
  const diff = diffRecords(sample, structuredClone(sample));
  assert.equal(diff.added.length + diff.removed.length + diff.changed.length, 0);
});

await test('undefined、空字符串、空数组之间不算字段变更', () => {
  const before = [{ pid: '1', title: 'A', status: undefined, tags: [] }];
  const after = [{ pid: '1', title: 'A', status: '', tags: [] }];
  assert.equal(diffRecords(before, after).changed.length, 0);
});

await test('非法 JSON 给出可定位的报错', () => {
  assert.throws(() => parse('{ 这不是 json ]'), /不是合法的 JSON/);
});

await test('空文件解析为空记录', () => {
  assert.deepEqual(parse('').records, []);
});

console.log('\nsync —— 收藏顺序键、增量与安全阀\n');

const serverIds = Array.from({ length: 100 }, (_, i) => 200 - i); // 200..101，index 0 最新
const syncDocs = createTestDocs({ illustPublic: {} });

await test('首次全量：id 就是收藏 id（bid），越新越大', async () => {
  const result = await runSync(makeFakeServer(serverIds), syncDocs, 'illustPublic', { full: true });
  assert.equal(result.added.length, 100);

  const records = syncDocs.recordsOf('illustPublic');
  assert.equal(records.length, 100);

  const oldest = records.find((r) => r.pid === '101');
  const newest = records.find((r) => r.pid === '200');
  assert.equal(Number(oldest.id), bidOf(101), '最早的那条取它的 bid');
  assert.equal(Number(newest.id), bidOf(200), '最新的那条取它的 bid');
  assert.equal(Number(oldest.bid), Number(oldest.id), 'id 与 bid 是同一个值');
  assert.equal(Number(syncDocs.metaOf('illustPublic').maxBid), bidOf(200), '追平后账本记下最新那条');
});

await test('上一次被页数上限截断：水位不动，下一次继续往深翻', async () => {
  const docs = createTestDocs({ illustPublic: {} });

  const truncated = await runSync(makeFakeServer(serverIds), docs, 'illustPublic', { maxPages: 1 });
  assert.equal(truncated.pages, 1, '确实只翻了 1 页');
  assert.equal(docs.metaOf('illustPublic').maxBid, undefined, '没追平就不能推进水位');
  assert.equal(docs.recordsOf('illustPublic').length, 20);

  const resumed = await runSync(makeFakeServer(serverIds), docs, 'illustPublic', {});
  assert.ok(resumed.pages > 1, `应当继续往深翻，实际 ${resumed.pages} 页`);
  assert.equal(docs.recordsOf('illustPublic').length, 100, '这次才补齐');
  assert.equal(Number(docs.metaOf('illustPublic').maxBid), bidOf(200), '补齐之后才记水位');

  // 第三次：水位已经在账本里，增量第 1 页就该停
  const later = makeFakeServer(serverIds);
  await runSync(later, docs, 'illustPublic', {});
  assert.equal(later.calls, 1, `有了水位就第 1 页停，实际 ${later.calls} 页`);
});

await test('二次增量：翻到收藏 id 回落就停，不多发请求', async () => {
  const fresh = makeFakeServer(serverIds);
  const result = await runSync(fresh, syncDocs, 'illustPublic', {});
  assert.equal(result.added.length, 0);
  assert.equal(fresh.calls, 1, `应该第 1 页就判定追平，实际 ${fresh.calls} 页`);
  assert.match(result.stoppedReason, /收藏 id 回落/);
});

await test('新增收藏的 id 用新 bid，已有记录的值不变', async () => {
  const withNew = makeFakeServer([300, 299, 298, ...serverIds]);
  const result = await runSync(withNew, syncDocs, 'illustPublic', {});
  assert.equal(result.added.length, 3);

  const records = syncDocs.recordsOf('illustPublic');
  assert.equal(records.find((r) => r.pid === '101').id, bidOf(101), '最老的那条不动');
  assert.equal(records.find((r) => r.pid === '298').id, bidOf(298));
  assert.equal(records.find((r) => r.pid === '300').id, bidOf(300), '最新的是最大 bid');
});

await test('重新收藏：bid 变了就当新记录，旧标签不跟着回来', async () => {
  const docs = createTestDocs({
    illustPublic: {
      records: [
        {
          pid: '301',
          // 旧记录的 bid 比这次抓到的更小 —— 中间被取消过一次，又重新收藏了
          id: bidOf(301) - 1000,
          bid: bidOf(301) - 1000,
          type: 'illust',
          title: '作品 301',
          bookmark_tags: ['旧分类'],
        },
      ],
      // 水位已建立 = 本地 bid 可信，这时「bid 变了」才是重新收藏的证据
      meta: { maxBid: bidOf(301) - 1000 },
    },
  });

  const result = await runSync(makeFakeServer([301]), docs, 'illustPublic', {});
  const record = docs.recordsOf('illustPublic')[0];

  assert.equal(Number(record.id), bidOf(301), '顺序键换成新的 bid');
  assert.equal(record.bookmark_tags, undefined, '旧分类属于上一条收藏记录，不该留下');
  assert.ok(
    result.changed.some((item) => item.fields.some((f) => f.key === 'id')),
    '这次替换应当被算作字段变更加入摘要',
  );
});

await test('小说量级的 bid（比 1e9 还小）照样算真实值', async () => {
  // 实测：插画收藏 id 在 2.5e9–4e10，小说却是 6.8e8–3.7e9 —— 两套空间交叠，
  // 任何「小于某个数就是迁移期伪值」的阈值都会把小说判错。这里用小说量级的值守住这一点。
  const oldBid = 683_990_804;
  const newBid = 685_000_000;
  const docs = createTestDocs({
    novelPrivate: {
      records: [
        { pid: '9001', id: oldBid, bid: oldBid, type: 'novel', title: '小说', bookmark_tags: ['旧分类'] },
      ],
      meta: { maxBid: oldBid },
    },
  });

  const client = {
    calls: 0,
    async fetchBookmarkPage() {
      this.calls += 1;
      return {
        total: 1,
        items: [
          {
            item: {
              id: '9001',
              title: '小说',
              userName: '作者',
              userId: '1',
              createDate: '2024-01-01T00:00:00+09:00',
              textCount: 100,
            },
            bookmark: { id: String(newBid), private: true },
          },
        ],
      };
    },
  };

  await runSync(client, docs, 'novelPrivate', { kind: 'novel', visibility: 'private' });
  const record = docs.recordsOf('novelPrivate')[0];

  assert.equal(Number(record.bid), newBid, '涨了 bid 就是重新收藏');
  assert.equal(record.bookmark_tags, undefined, '旧标签不该跟着回来');
});

await test('迁移期伪 bid：增量只把它补成真实值，别的字段一律不动', async () => {
  const docs = createTestDocs({
    illustPublic: {
      records: [
        { pid: '302', id: 7, bid: 7, type: 'illust', title: '本地标题', bookmark_tags: ['留着'] },
      ],
    },
  });

  await runSync(makeFakeServer([302]), docs, 'illustPublic', {});
  const record = docs.recordsOf('illustPublic')[0];

  assert.equal(Number(record.bid), bidOf(302), '伪值要换成真实 bid');
  assert.equal(Number(record.id), bidOf(302));
  assert.equal(record.title, '本地标题', '标题不该被增量覆盖');
  assert.deepEqual(record.bookmark_tags, ['留着'], '标签不该被增量覆盖');
});

await test('全量发现取消收藏时只打 removed 标记，不删除记录', async () => {
  const shrunk = makeFakeServer([300, 299, 298, ...serverIds.slice(0, 95)]);
  const result = await runSync(shrunk, syncDocs, 'illustPublic', { full: true });

  assert.equal(result.removed.length, 5, '应报告 5 条新标记');
  assert.equal(result.localAfter, 103, '记录数不该减少');

  const after = syncDocs.recordsOf('illustPublic');
  const marked = after.filter((r) => r.removed === 'yes');
  assert.equal(marked.length, 5);
  assert.ok(
    marked.every((r) => r.title && Number(r.id) > 0),
    '被标记的记录原始内容应完整保留',
  );
});

await test('重新收藏会清除 removed 标记，记录数不变', async () => {
  await runSync(makeFakeServer([300, 299, 298, ...serverIds]), syncDocs, 'illustPublic', { full: true });
  const after = syncDocs.recordsOf('illustPublic');
  assert.equal(after.filter((r) => r.removed === 'yes').length, 0);
  assert.equal(after.length, 103);
});

await test('全量遇到结果异常缩水时中止，且内存一点都不改', async () => {
  const before = [...syncDocs.recordsOf('illustPublic')];
  const collapsed = makeFakeServer(serverIds.slice(0, 5));

  let aborted = false;
  try {
    await runSync(collapsed, syncDocs, 'illustPublic', { full: true });
  } catch (err) {
    aborted = err instanceof SyncAbort;
  }

  assert.ok(aborted, '应该抛出 SyncAbort');
  assert.deepEqual(syncDocs.recordsOf('illustPublic'), before, '中止时内存不能被动过');
});

await test('dry-run 不写入内存', async () => {
  const before = [...syncDocs.recordsOf('illustPublic')];
  await runSync(makeFakeServer([300, 299, 298, ...serverIds]), syncDocs, 'illustPublic', {
    full: true,
    dryRun: true,
  });
  assert.deepEqual(syncDocs.recordsOf('illustPublic'), before);
});

await test('本地被 --max-pages 截断后，增量能自愈补全而不是误判追平', async () => {
  const partialDocs = createTestDocs({ illustPublic: {} });

  await runSync(makeFakeServer(serverIds), partialDocs, 'illustPublic', { maxPages: 1 });
  assert.equal(partialDocs.recordsOf('illustPublic').length, 20);

  const srv = makeFakeServer(serverIds);
  const result = await runSync(srv, partialDocs, 'illustPublic', {});
  assert.equal(result.localAfter, 100, '应该补齐到 100 条');
  assert.equal(srv.calls, 5, `应该翻 5 页，实际 ${srv.calls} 页`);
});

await test('配置缺段时用默认值补齐（bookmarkTags 曾因此静默失效）', () => {
  // config.json 里只写了两项，其余必须来自默认值 —— 查看器以前直接返回 JSON.parse 的结果，
  // 没写的段就是 undefined，`config.bookmarkTags?.enabled` 恒为假，同步时永远不抓收藏标签。
  const merged = withDefaults({
    intervalMs: 3000,
    output: { illustPublic: 'x.json' },
    _说明: '给人看的，不该混进配置',
  });

  assert.equal(merged.intervalMs, 3000, '文件里的值优先');
  assert.equal(merged.bookmarkTags.enabled, true, '缺这一段也要有默认开关');
  assert.equal(merged.guard.enabled, true);
  assert.equal(merged.pageSize.illust, 100, '整段缺失时用默认值');
  assert.equal(merged.output.illustPublic, 'x.json', '写了半段，写的那个生效');
  assert.equal(merged.output.novelPublic, 'data/bookmarks-novel.json', '没写的键不能被半段合并吃掉');
  assert.equal('_说明' in merged, false, '下划线说明字段不进配置');
});

await test('增量误判追平（本地缺尾部）时提示总账对不上', async () => {
  // 1000 条，先被页数上限截断、只落了头部 960 条。覆盖率 96% 刚好过「追平」的阈值，
  // 于是下次增量在第二页就停了，尾部 40 条再也补不上 ——
  // 这正是「收藏改了可见性、位置留在列表中间」那类洞的形状。
  const bigIds = Array.from({ length: 1000 }, (_, i) => 5000 - i);
  const gapDocs = createTestDocs({ illustPublic: {} });

  const first = await runSync(makeFakeServer(bigIds), gapDocs, 'illustPublic', { maxPages: 48 });
  assert.equal(first.localAfter, 960, '截断后应只落 960 条');

  const result = await runSync(makeFakeServer(bigIds), gapDocs, 'illustPublic', {});
  assert.equal(result.localAfter, 960, '这次确实没补上');
  assert.ok(result.warning, '应该提示总账对不上');
  assert.match(result.warning, /差 40 条/);
});

await test('旧数据缺 id 时拒绝增量同步，全量可完成迁移', async () => {
  const legacyDocs = createTestDocs({
    illustPublic: { records: [{ pid: '111', title: '旧数据' }] },
  });

  let aborted = false;
  try {
    await runSync(makeFakeServer(serverIds), legacyDocs, 'illustPublic', {});
  } catch (err) {
    aborted = err instanceof SyncAbort;
  }
  assert.ok(aborted, '应该拒绝并要求先跑全量');

  await runSync(makeFakeServer(serverIds), legacyDocs, 'illustPublic', { full: true });
  const migrated = legacyDocs.recordsOf('illustPublic');
  assert.equal(migrated.filter((r) => Number(r.id) > 0).length, migrated.length);
});

await test('私密通道确实以 visibility=private 发起请求', async () => {
  const srv = makeFakeServer(serverIds);
  await syncKind(srv, {
    ...baseOptions,
    filePath: path.join(tempRoot, 'vis.json'),
    visibility: 'private',
  });
  assert.equal(srv.lastVisibility, 'private');
});

console.log('\npacer —— 概率触发的随机休息\n');

// 概率和时长都压到毫秒级：测的是触发 / 计数 / 放行的逻辑，而不是真的等半小时
const fastPacer = (over = {}) =>
  new RequestPacer({
    pauseChance: 1,
    perRequestMs: 1000,
    minPauseMs: 60,
    maxPauseMs: 60,
    shape: 1,
    ...over,
  });

await test('pauseChance=0 时永不休息', async () => {
  const pacer = fastPacer({ pauseChance: 0 });
  const started = Date.now();
  for (let i = 0; i < 10; i += 1) await pacer.gate();
  assert.ok(Date.now() - started < 100, '不该有任何等待');
  assert.equal(pacer.status().paused, false);
  assert.equal(pacer.status().count, 10);
  assert.equal(pacer.status().pauses, 0);
});

await test('命中概率就整队停下，休息完继续', async () => {
  const pacer = fastPacer();
  const started = Date.now();
  await pacer.gate(); // 第一次就命中（pauseChance=1）
  const elapsed = Date.now() - started;

  assert.ok(elapsed >= 50, `命中后应该等一段，实际 ${elapsed}ms`);
  assert.equal(pacer.status().paused, false, '休息结束后不该还挂着暂停');
  assert.equal(pacer.status().count, 1, '休息后从 0 重算，这次请求算 1');
  assert.equal(pacer.status().pauses, 1);
});

await test('期望时长随连续请求数线性增长，并被上下限夹住', async () => {
  const pacer = new RequestPacer({
    pauseChance: 0,
    perRequestMs: 5000,
    minPauseMs: 60000,
    maxPauseMs: 5400000,
  });

  for (let i = 0; i < 100; i += 1) await pacer.gate({ bypass: true });
  assert.equal(pacer.status().count, 100);
  assert.equal(pacer.status().expectedPauseMs, 500000, '100 次 × 5 秒');
  assert.equal(pacer.expectedPauseMs(1), 60000, '低于下限时夹到下限');
  assert.equal(pacer.expectedPauseMs(5000), 5400000, '超过上限时夹到上限');
});

await test('连续请求数随时间回落：每 5 秒减 1，最少到 0', async () => {
  const pacer = new RequestPacer({ pauseChance: 0, decayMs: 5000 });
  const t0 = Date.now();
  pacer.count = 10;
  pacer.decayAt = t0;

  assert.equal(pacer.decay(t0 + 4999), 0, '不到 5 秒不该扣');
  assert.equal(pacer.count, 10);
  assert.equal(pacer.decay(t0 + 5000), 1, '满 5 秒扣 1');
  assert.equal(pacer.count, 9);
  assert.equal(pacer.decay(t0 + 26000), 4, '再隔 21 秒累计扣 4（共 5 个周期）');
  assert.equal(pacer.count, 5);
  assert.equal(pacer.decay(t0 + 600000), 5, '最多扣到 0');
  assert.equal(pacer.count, 0);
  assert.equal(pacer.decay(t0 + 900000), 0, '已经是 0 就不再扣');
  assert.equal(pacer.count, 0);
});

await test('status() 报告的是回落之后的计数与期望时长', async () => {
  const pacer = new RequestPacer({
    pauseChance: 0,
    perRequestMs: 5000,
    decayMs: 5000,
    minPauseMs: 60000,
    maxPauseMs: 5400000,
  });
  const t0 = Date.now();
  pacer.count = 100;
  pacer.decayAt = t0;

  const status = pacer.status(t0 + 60000); // 12 个回落周期
  assert.equal(status.count, 88);
  assert.equal(status.expectedPauseMs, 440000, '88 次 × 5 秒');
  assert.equal(pacer.status().limits.decayMs, 5000);
});

await test('空闲很久之后重新开始，不会被补扣', async () => {
  const pacer = new RequestPacer({ pauseChance: 0, decayMs: 5000 });
  pacer.count = 0;
  pacer.decayAt = Date.now() - 600000; // 假装已经空了 10 分钟

  await pacer.gate();
  assert.equal(pacer.status().count, 1, '新一轮从 1 开始，而不是负值或 0');
});

await test('抽样均值贴近期望，且不越界', async () => {
  const pacer = new RequestPacer({
    pauseChance: 0,
    perRequestMs: 1000,
    minPauseMs: 1000,
    maxPauseMs: 600000,
    shape: 2,
  });

  const mean = 120000;
  const rounds = 3000;
  let sum = 0;
  for (let i = 0; i < rounds; i += 1) {
    const ms = pacer.samplePause(mean);
    assert.ok(ms >= 1000 && ms <= 600000, `抽样越界: ${ms}`);
    sum += ms;
  }

  const avg = sum / rounds;
  assert.ok(Math.abs(avg - mean) / mean < 0.1, `均值偏离过大: ${Math.round(avg)}`);
});

await test('skip() 能提前结束休息', async () => {
  const pacer = fastPacer({ minPauseMs: 20000, maxPauseMs: 20000 });
  const started = Date.now();

  const pending = pacer.gate(); // 必定命中，开始 20 秒休息
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(pacer.status().paused, true, '这时应该正在休息');

  const result = pacer.skip();
  await pending;

  assert.equal(result.skipped, true);
  assert.ok(Date.now() - started < 2000, '跳过之后不该继续等满 20 秒');
  assert.equal(pacer.status().skips, 1);
});

await test('bypass 照常计数但不想休息', async () => {
  const pacer = fastPacer({ minPauseMs: 20000, maxPauseMs: 20000 });

  const started = Date.now();
  await pacer.gate({ bypass: true });
  await pacer.gate({ bypass: true });
  assert.ok(Date.now() - started < 1000, '手动请求不该被休息卡住');
  assert.equal(pacer.status().paused, false, '手动请求自己不开启休息');
  assert.equal(pacer.status().total, 2);
  assert.equal(pacer.status().count, 2, '手动请求照样计入连续请求数');

  // 下一个后台请求才会真的停下来，且期望时长按 2 次算
  const pending = pacer.gate();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(pacer.status().paused, true);
  assert.equal(pacer.status().pauseRequests, 2, '触发时已连续请求 2 次');
  pacer.skip();
  await pending;
});

await test('enabled=false 时完全不介入', async () => {
  const pacer = fastPacer({ enabled: false });
  for (let i = 0; i < 10; i += 1) await pacer.gate();
  assert.equal(pacer.status().paused, false);
  assert.equal(pacer.status().pauses, 0);
});

await test('限速器把休息挡在串行链里，bypass 的那次能穿过去', async () => {
  const pacer = new RequestPacer({
    pauseChance: 1,
    perRequestMs: 0,
    minPauseMs: 150,
    maxPauseMs: 150,
    shape: 1,
  });
  const limiter = new RateLimiter(0, 0, pacer);

  const started = Date.now();
  await limiter.run(async () => {}); // 第一次就命中，休息 150ms
  assert.ok(Date.now() - started >= 120, `应该被休息挡住，实际 ${Date.now() - started}ms`);

  // 手动请求不等：pauseChance=1 本该休息，但 bypassPacer 直接放行
  const manual = Date.now();
  await limiter.run(async () => {}, { bypassPacer: true });
  assert.ok(Date.now() - manual < 100, '手动请求不该被挡住');
});

/* ── 编辑收藏：解析编辑页 + 本地写入 ────────────────────── */

await test('解析旧版编辑页：token、可见性、标签', () => {
  const html =
    '<form method="post" action="bookmark_add.php?id=1">' +
    '<input type="hidden" name="mode" value="add">' +
    '<input type="hidden" name="tt" value="6fb2caff5ce6566c8f5f2afc0660a161">' +
    '<input type="radio" name="restrict" value="0" checked>' +
    '<input type="radio" name="restrict" value="1">' +
    '<input type="text" name="tag" value="Zwei!! 百合" data-limit="10"></form>';

  const page = parseEditorPage(html);
  assert.equal(page.token, '6fb2caff5ce6566c8f5f2afc0660a161');
  assert.equal(page.restrict, 0);
  assert.equal(page.isPrivate, false);
  assert.deepEqual(page.tags, ['Zwei!!', '百合']);

  // 不是编辑页（比如被重定向到登录页）必须返回 null，不能当成「没有标签」
  assert.equal(parseEditorPage('<div>登录</div>'), null);
});

await test('收藏标签整理：去重、过滤默认分类、超限报错', () => {
  const result = normalizeTags([' 原神 ', '风景,原神', '未分類']);
  assert.deepEqual(result.tags, ['原神', '风景']);
  assert.equal(result.error, '');

  const many = normalizeTags(Array.from({ length: 12 }, (_, i) => `t${i}`));
  assert.ok(many.error.includes('10'), '超过 10 个应当报错，而不是静默截断');
});

await test('编辑落盘：同文件改标签不动 id，跨文件按目标 max+1 编号', async () => {
  const docs = createTestDocs({
    illustPublic: {
      records: [
        { id: 3, pid: '111', type: 'illust', title: 'A', bookmark_tags: ['旧'], private_bookmark: 'no' },
        { id: 7, pid: '222', type: 'illust', title: 'B', private_bookmark: 'no' },
      ],
      meta: { kind: '插画/漫画（公开）', lastSync: '2026-11-01 00:00:00', sourceTotal: 42 },
    },
    illustPrivate: {
      records: [
        { id: 9, pid: '111', type: 'illust', title: 'A', removed: 'yes', private_bookmark: 'yes' },
      ],
    },
    novelPublic: {},
    novelPrivate: {},
  });

  // 同文件：只改标签，id 与 _meta 都不该动
  await writeLocalBookmark({
    docs,
    kind: 'illust',
    pid: '111',
    tags: ['新', '标签'],
    isPrivate: false,
    source: 'illustPublic',
  });

  let pub = docs.recordsOf('illustPublic');
  assert.equal(pub.find((r) => r.pid === '111').id, 3);
  assert.deepEqual(pub.find((r) => r.pid === '111').bookmark_tags, ['新', '标签']);
  assert.equal(docs.metaOf('illustPublic').sourceTotal, 42, '改字段不该动文件头');

  // 跨文件：私密侧还留着这条作品的「已取消」旧记录，应当复活它并沿用 id
  const moved = await writeLocalBookmark({
    docs,
    kind: 'illust',
    pid: '111',
    tags: ['新'],
    isPrivate: true,
    source: 'illustPublic',
  });

  pub = docs.recordsOf('illustPublic');
  const priv = docs.recordsOf('illustPrivate');
  const revived = priv.filter((r) => r.pid === '111');

  assert.equal(moved.moved, true);
  assert.equal(moved.source, 'illustPrivate');
  assert.equal(pub.some((r) => r.pid === '111'), false, '来源文件里应当已删除');
  assert.equal(revived.length, 1, '目标文件里不能出现两条同 pid');
  assert.equal(revived[0].id, 9, '应当沿用旧记录的 id');
  assert.equal(revived[0].removed, undefined, '重新收藏后要清掉 removed');
  assert.equal(revived[0].source, 'illustPrivate', '搬移后来源标记要跟着改');

  // 再搬回公开：目标里没有记录，编号接在末尾
  const back = await writeLocalBookmark({
    docs,
    kind: 'illust',
    pid: '111',
    tags: [],
    isPrivate: false,
    source: 'illustPrivate',
  });
  pub = docs.recordsOf('illustPublic');
  const record = pub.find((r) => r.pid === '111');

  assert.equal(back.moved, true);
  assert.equal(record.id, 8, '新 id 应该是目标文件的 max+1');
  assert.equal('bookmark_tags' in record, false, '空标签要把字段删掉');

  const ids = pub.map((r) => Number(r.id));
  assert.equal(new Set(ids).size, ids.length, '同一文件内 id 必须唯一');
});

await test('未收藏的作品第一次收藏：作品层那条当底子，id 接在末尾（不留空位）', async () => {
  const docs = createTestDocs({
    illustPublic: { records: [{ id: 4, pid: '1' }, { id: 9, pid: '2' }] },
    illustPrivate: { records: [] },
    novelPublic: {},
    novelPrivate: {},
  });

  // 中间被取消过几条（5~8 是空洞），新记录应当接在 max+1
  const result = await writeLocalBookmark({
    docs,
    kind: 'illust',
    pid: '300',
    tags: ['新'],
    isPrivate: false,
    source: '',
    seed: { pid: '300', type: 'illust', title: '作品层里的标题', author: '某人', tags: ['作品标签'] },
  });

  assert.equal(result.created, true);
  const record = docs.recordsOf('illustPublic').find((r) => r.pid === '300');
  assert.equal(record.id, 10, '新记录接在 max+1，空洞不补');
  assert.equal(record.title, '作品层里的标题', '作品层字段照抄');
  assert.deepEqual(record.bookmark_tags, ['新']);
  assert.equal(record.source, 'illustPublic');

  // 没给 seed 就还是报错：不能凭空造一条记录出来
  await assert.rejects(() =>
    writeLocalBookmark({ docs, kind: 'illust', pid: '999', tags: [], isPrivate: false, source: '' }),
  );
});

/* ── 评分标签 ───────────────────────────────────────────── */

await test('识别评分标签：只认 1/10 ~ 10/10', () => {
  assert.equal(parseRatingTag('9/10'), 9);
  assert.equal(parseRatingTag(' 10/10 '), 10);
  assert.equal(parseRatingTag('3 / 10'), 3);

  for (const bad of ['0/10', '11/10', '9/10分', '/10', '10/10/', '風景', '']) {
    assert.equal(parseRatingTag(bad), null, `${bad} 不该被当成评分`);
  }

  assert.deepEqual(findRating(['風景', '7/10']), { value: 7, tag: '7/10', index: 1 });
  assert.equal(findRating(['風景']), null);
});

await test('改评分是「顶替原来那一格」，不是追加到末尾', () => {
  // 位置不变，git diff 里只是同一行的数字变化
  assert.deepEqual(applyRating(['a', 'b', '7/10', 'c'], 9), ['a', 'b', '9/10', 'c']);
  // 原来没有就追加
  assert.deepEqual(applyRating(['a', 'b'], 4), ['a', 'b', '4/10']);
  // 0 表示清除
  assert.deepEqual(applyRating(['a', '7/10'], 0), ['a']);
  // 历史脏数据里的多个评分一起收掉
  assert.deepEqual(applyRating(['5/10', 'a', '6/10'], 8), ['8/10', 'a']);
  assert.deepEqual(stripRating(['5/10', 'a', '6/10']), ['a']);
  // 非法值不能顺手把已有评分抹掉
  assert.deepEqual(applyRating(['a', '7/10'], 11), ['a', '7/10']);
});

await test('标签已满且没有评分时，applyRating 会超到 11 个（由调用方拦下）', () => {
  const full = Array.from({ length: 10 }, (_, i) => `t${i}`);
  assert.equal(applyRating(full, 8).length, 11);

  // 已经有评分时不额外占位：替换后仍是 10 个
  const withRating = [...full.slice(0, 9), '6/10'];
  assert.equal(applyRating(withRating, 9).length, 10);
});

await test('快速通道默认完全不排队，但串行仍然成立', async () => {
  const limiter = new RateLimiter(2000, 0);
  await limiter.run(async () => {});

  let concurrent = 0;
  let maxConcurrent = 0;
  const task = async () => {
    concurrent += 1;
    maxConcurrent = Math.max(maxConcurrent, concurrent);
    await new Promise((resolve) => setTimeout(resolve, 5));
    concurrent -= 1;
  };

  const started = Date.now();
  await Promise.all([limiter.run(task, { fast: true }), limiter.run(task, { fast: true })]);
  const elapsed = Date.now() - started;

  assert.ok(elapsed < 300, `两次快速请求应该立刻发出去，实际 ${elapsed}ms`);
  assert.equal(maxConcurrent, 1, '快速通道也不能并发，必须一个接一个');
});

await test('快速通道不等后台的长休息', async () => {
  // 后台任务一进去就命中休息（400ms），快速请求不该跟着等
  const pacer = new RequestPacer({ pauseChance: 1, perRequestMs: 0, minPauseMs: 400, maxPauseMs: 400, shape: 1 });
  const limiter = new RateLimiter(0, 0, pacer);

  const background = limiter.run(async () => 'bg');
  await new Promise((resolve) => setTimeout(resolve, 20)); // 让后台真的进到 gate 里

  const started = Date.now();
  const result = await limiter.run(async () => 'fast', { fast: true });
  const elapsed = Date.now() - started;

  assert.equal(result, 'fast');
  assert.ok(elapsed < 150, `快速请求不该等后台的长休息，实际 ${elapsed}ms`);

  // 后台那条还在休息里，等它自己走完
  assert.equal(await background, 'bg');
});

await test('快速通道：手动写操作不用等满普通间隔', async () => {
  const limiter = new RateLimiter(400, 0, null, 60);

  await limiter.run(async () => {}); // 第一个普通请求

  const fastStart = Date.now();
  await limiter.run(async () => {}, { fast: true });
  const fastElapsed = Date.now() - fastStart;
  assert.ok(fastElapsed >= 40 && fastElapsed < 300, `快速通道等了 ${fastElapsed}ms，应该只有几十毫秒`);

  // 快速请求之后，普通请求仍然按完整间隔排队
  const normalStart = Date.now();
  await limiter.run(async () => {});
  const normalElapsed = Date.now() - normalStart;
  assert.ok(normalElapsed >= 380, `普通请求应该等满 400ms，实际 ${normalElapsed}ms`);
});

/* ── 标签组：归一化、搜索展开、批量迁移计划 ─────────────── */

await test('标签组归一化：去重、短组丢弃、跨组冲突', () => {
  const result = normalizeGroups([
    { id: 'g1', tags: ['A', ' a ', 'B'] },
    { id: 'g2', tags: ['b', 'C'] },
    { id: 'g3', tags: ['D'] },
  ]);

  assert.deepEqual(
    result.groups.map((group) => group.tags),
    [['A', 'B']],
  );
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.dropped, 2);
});

await test('标签组 id 自动分配不与已有 id 冲突', () => {
  const result = normalizeGroups([{ tags: ['a', 'b'] }, { id: 'g1', tags: ['c', 'd'] }]);
  assert.deepEqual(
    result.groups.map((group) => group.id),
    ['g2', 'g1'],
  );
});

await test('搜索：命中组员展开成 OR，排除词连整组一起排除', () => {
  const groups = [{ id: 'g1', tags: ['原神', 'Genshin Impact'] }];
  const record = { title: '', author: '', pid: '1', tags: [], bookmark_tags: ['Genshin Impact'] };

  assert.equal(matchQuery(compileQuery('原神', { groups }), record), true);
  assert.equal(matchQuery(compileQuery('genshin impact', { groups }), record), true, '大小写不敏感');
  assert.equal(matchQuery(compileQuery('-原神', { groups }), record), false);
  assert.equal(matchQuery(compileQuery('原神', { groups: [] }), record), false);
});

await test('搜索：不完全相等不展开，字段词不受组影响', () => {
  const groups = [{ id: 'g1', tags: ['原神', 'Genshin Impact'] }];

  // 「原神启动」不是组员本身，不能因为含子串就把整组牵进来
  const titled = { title: '原神启动', author: '', pid: '2', tags: [], bookmark_tags: [] };
  assert.equal(matchQuery(compileQuery('原神启动', { groups }), titled), true);

  const onlyGroup = { title: '', author: '', pid: '3', tags: [], bookmark_tags: ['原神'] };
  // 「Genshin」只是成员「Genshin Impact」的前缀，不该因此把整组牵进来
  assert.equal(matchQuery(compileQuery('Genshin', { groups }), onlyGroup), false);

  assert.equal(matchQuery(compileQuery('type:illust', { groups }), { type: 'illust' }), true);
});

await test('搜索：tag: 只查标签，不碰标题与作者', () => {
  const record = {
    title: '原神启动',
    author: '原神画师',
    pid: '4',
    tags: ['風景', '原神'],
    bookmark_tags: ['我的收藏'],
  };

  assert.equal(matchQuery(compileQuery('tag:原神'), record), true, '命中作品标签');
  assert.equal(matchQuery(compileQuery('tag:我的收藏'), record), true, '命中收藏标签');
  assert.equal(matchQuery(compileQuery('tag:風景'), record), true);
  assert.equal(matchQuery(compileQuery('tag:原神启动'), record), false, '标题里有也不算');
  assert.equal(matchQuery(compileQuery('tag:画师'), record), false, '作者里有也不算');
  assert.equal(matchQuery(compileQuery('tag:原'), record), true, '子串包含');
  assert.equal(matchQuery(compileQuery('-tag:原神'), record), false, '排除');
  assert.equal(matchQuery(compileQuery('tag:原神 AND tag:風景'), record), true);
  assert.equal(matchQuery(compileQuery('tag:原神 AND tag:白'), record), false);
  assert.equal(matchQuery(compileQuery('原神'), record), true, '默认语法仍然搜标题');
});

await test('搜索：tag: 带空格用引号，且能展开标签组', () => {
  const groups = [{ id: 'g1', tags: ['白 タイツ', 'White Tights'] }];
  const record = { title: '', author: '', pid: '5', tags: ['White Tights'], bookmark_tags: [] };

  assert.equal(matchQuery(compileQuery('tag:"白 タイツ"', { groups }), record), true, '组员展开');
  assert.equal(matchQuery(compileQuery('tag:"白 タイツ"'), record), false, '不展开时只认这个标签本身');
  assert.equal(matchQuery(compileQuery('tag:"白 タイツ"', { groups }), { ...record, tags: [] }), false);
  assert.equal(matchQuery(compileQuery('"白 タイツ"', { groups }), record), true, '裸引号短语仍然全文匹配');
});

await test('搜索：haystack 与逐字段匹配等价，且不跨字段误命中', () => {
  const record = {
    title: '原神启动',
    author: '画师A',
    pid: '100',
    tags: ['風景', '原神'],
    bookmark_tags: ['收藏标签'],
  };

  assert.equal(
    haystackOf(record),
    '原神启动\u0000画师a\u0000100\u0000風景\u0000原神\u0000收藏标签',
    '拼接顺序：标题 / 作者 / pid / 作品标签 / 收藏标签，整体小写',
  );
  // 标题末尾「启动」+ 作者开头「画师」拼起来不能命中
  assert.equal(matchQuery(compileQuery('启动画师'), record), false, '不跨字段误匹配');
  assert.equal(matchQuery(compileQuery('原神'), record), true);
  assert.equal(matchQuery(compileQuery('100'), record), true, 'pid 也参与全文');
  assert.equal(matchQuery(compileQuery('画师a'), record), true, '大小写不敏感');

  // 字段改了但对象没换：必须能失效重算
  record.title = '新标题';
  invalidateHaystack(record);
  assert.equal(matchQuery(compileQuery('新标题'), record), true);
  assert.equal(matchQuery(compileQuery('原神启动'), record), false, '旧标题不该还命中');
});

await test('标签倒排：增删改查与子串召回', () => {
  const index = createTagIndex();
  const a = { pid: '1', tags: ['原神', '風景'], bookmark_tags: ['我的收藏'] };
  const b = { pid: '2', tags: ['原神'] };
  index.rebuild([a, b]);

  assert.equal(index.size, 3, '原神 / 風景 / 我的收藏');
  assert.deepEqual([...index.search('原神')].sort(), [1, 2]);
  assert.deepEqual([...index.search('風')].sort(), [1], '子串');
  assert.deepEqual([...index.search('收藏')], [1], '收藏标签也进索引');

  // 改收藏标签：旧的摘掉、新的加上
  index.update('1', ['我的收藏'], ['新标签']);
  assert.deepEqual([...index.search('我的收藏')], []);
  assert.deepEqual([...index.search('新标签')], [1]);
  assert.deepEqual([...index.search('原神')].sort(), [1, 2], '作品标签不受影响');

  // 取消收藏 = 摘掉收藏标签，作品标签留着
  index.update('1', ['新标签'], []);
  assert.deepEqual([...index.search('新标签')], []);
  assert.deepEqual([...index.search('風景')], [1]);

  index.remove(b);
  assert.deepEqual([...index.search('原神')], [1]);
});

await test('搜索：tag: 走倒排与逐条匹配结果一致', () => {
  const index = createTagIndex();
  const records = [
    { pid: '1', title: '', author: '', tags: ['原神'], bookmark_tags: [] },
    { pid: '2', title: '原神', author: '', tags: [], bookmark_tags: [] },
    { pid: '3', title: '', author: '', tags: ['原神启动'], bookmark_tags: [] },
  ];
  index.rebuild(records);
  const ctx = { tagSet: (text) => index.search(text) };

  assert.equal(matchQuery(compileQuery('tag:原神'), records[0], ctx), true);
  assert.equal(matchQuery(compileQuery('tag:原神'), records[1], ctx), false, '标题里有也不算');
  assert.equal(matchQuery(compileQuery('tag:原神'), records[2], ctx), true, '子串');
  assert.equal(matchQuery(compileQuery('-tag:原神'), records[1], ctx), true);
  assert.equal(matchQuery(compileQuery('tag:原神 AND tag:启动'), records[2], ctx), true);
  assert.equal(matchQuery(compileQuery('tag:原神 AND tag:启动'), records[0], ctx), false);
});

await test('搜索：follow: 只按当前账号的关注关系过滤', () => {
  const pub = { pid: '1', title: '', author: '', author_id: '101' };
  const priv = { pid: '2', title: '', author: '', author_id: '202' };
  const stranger = { pid: '3', title: '', author: '', author_id: '303' };
  const ctx = {
    isFollowed: (record) => ['101', '202'].includes(record.author_id),
    isPrivateFollow: (record) => record.author_id === '202',
  };

  assert.equal(matchQuery(compileQuery('follow:yes'), pub, ctx), true);
  assert.equal(matchQuery(compileQuery('follow:yes'), priv, ctx), true, '悄悄关注也算关注');
  assert.equal(matchQuery(compileQuery('follow:yes'), stranger, ctx), false, '没关注的人不算');
  assert.equal(matchQuery(compileQuery('follow:public'), pub, ctx), true);
  assert.equal(matchQuery(compileQuery('follow:public'), priv, ctx), false, '悄悄关注不算公开关注');
  assert.equal(matchQuery(compileQuery('follow:private'), priv, ctx), true);
  assert.equal(matchQuery(compileQuery('follow:private'), pub, ctx), false);
  assert.equal(matchQuery(compileQuery('-follow:yes'), stranger, ctx), true, '排除条件照常组合');
  assert.equal(matchQuery(compileQuery('follow:yes'), pub), false, '没有 ctx 时不能当成恒真');
});

await test('搜索：标签组走整组并集，不再展开成多个词', () => {
  const groups = [{ id: 'g7', tags: ['拘束', '拘束具', '束縛'] }];
  const ast = compileQuery('tag:拘束', { groups });

  assert.equal(ast.op, 'word', '命中组时应保留成单个节点');
  assert.equal(ast.groupId, 'g7');
  assert.deepEqual(ast.groupTags, ['拘束', '拘束具', '束縛']);

  // 没有组索引时退回逐个成员匹配（自测 / 迁移工具走这条路）
  assert.equal(matchQuery(ast, { pid: '1', tags: ['束縛'] }), true);
  assert.equal(matchQuery(ast, { pid: '2', tags: ['風景'] }), false);

  // 有组索引时直接用并集：即使记录身上有「拘束」，不在并集里也不算
  const ctx = { tagGroup: (id) => (id === 'g7' ? new Set([1, 2]) : new Set()) };
  assert.equal(matchQuery(ast, { pid: '1', tags: [] }, ctx), true);
  assert.equal(matchQuery(ast, { pid: '3', tags: ['拘束'] }, ctx), false);
});

await test('评分筛选：前端拼出来的 (7/10 OR 9/10) 能编译并命中', () => {
  const seven = { title: '', author: '', pid: '1', tags: [], bookmark_tags: ['7/10', 'x'] };
  const nine = { title: '', author: '', pid: '2', tags: [], bookmark_tags: ['9/10'] };
  const eight = { title: '', author: '', pid: '3', tags: [], bookmark_tags: ['8/10'] };

  const multi = compileQuery('(7/10 OR 9/10)');
  assert.equal(matchQuery(multi, seven), true);
  assert.equal(matchQuery(multi, nine), true);
  assert.equal(matchQuery(multi, eight), false, '没选的分不该命中');

  // 单选时前端只发 `7/10`，不带括号
  const single = compileQuery('7/10');
  assert.equal(matchQuery(single, seven), true);
  assert.equal(matchQuery(single, nine), false);
});

await test('特殊筛选：未评分 / 未打标签的口径', () => {
  const rated = { pid: '1', tags: [], bookmark_tags: ['7/10', '风景'] };
  const ratedOnly = { pid: '2', tags: [], bookmark_tags: ['9/10'] };
  const tagged = { pid: '3', tags: [], bookmark_tags: ['风景'] };
  const empty = { pid: '4', tags: [], bookmark_tags: [] };
  const blank = { pid: '5', tags: [], bookmark_tags: ['  '] };
  const workTagged = { pid: '6', tags: ['オリジナル'], bookmark_tags: [] };

  assert.equal(matchQuery(compileQuery('is:unrated'), rated), false);
  assert.equal(matchQuery(compileQuery('is:unrated'), ratedOnly), false, '有条目就算评过分');
  assert.equal(matchQuery(compileQuery('is:unrated'), tagged), true);
  assert.equal(matchQuery(compileQuery('is:unrated'), empty), true);

  // 只挂着一个评分标签也算未打标签 —— 那一条是分数，不是内容
  assert.equal(matchQuery(compileQuery('is:untagged'), ratedOnly), true);
  assert.equal(matchQuery(compileQuery('is:untagged'), empty), true);
  assert.equal(matchQuery(compileQuery('is:untagged'), blank), true, '空白标签不算标签');
  assert.equal(matchQuery(compileQuery('is:untagged'), rated), false);
  assert.equal(matchQuery(compileQuery('is:untagged'), tagged), false);
  assert.equal(matchQuery(compileQuery('is:untagged'), workTagged), true, '只看收藏标签，作品标签不算');

  // 两个开关同时开 = 什么收藏标签都没有
  const both = compileQuery('(is:unrated AND is:untagged)');
  assert.equal(matchQuery(both, empty), true);
  assert.equal(matchQuery(both, ratedOnly), false, '有分数就不算未评分');
  assert.equal(matchQuery(both, tagged), false, '有标签就不算未打标签');

  // 手写排除写法同样成立（隐式 AND 里带 NOT 不能把后半截丢掉）
  const notTagged = compileQuery('is:unrated -is:untagged');
  assert.equal(matchQuery(notTagged, empty), false);
  assert.equal(matchQuery(notTagged, tagged), true);
});

await test('占位元数据：一排横杠不算内容', () => {
  assert.equal(isPlaceholderText('-----'), true);
  assert.equal(isPlaceholderText(''), true);
  assert.equal(isPlaceholderText('   '), true);
  assert.equal(isPlaceholderText('——'), true);
  assert.equal(isPlaceholderText('标题'), false);

  // 失效作品真实形态：三处文本都是横杠，只剩自己打的收藏标签有价值
  assert.equal(hasUsableMeta({ title: '-----', description: '-----', author: '-----', bookmark_tags: [] }), false);
  assert.equal(hasUsableMeta({ title: '-----', bookmark_tags: ['R-18'] }), true);
  assert.equal(hasUsableMeta({ title: '-----', tags: ['オリジナル'] }), true);
});

await test('失效分档：占位标题归到「只剩记录」', () => {
  const dash = { pid: '1', status: 'unavailable', title: '-----', description: '-----', author: '-----' };
  const withTags = { pid: '2', status: 'unavailable', title: '-----', bookmark_tags: ['R-18'] };
  const ctx = { hasMedia: () => false, hasMeta: hasUsableMeta };

  assert.equal(matchQuery(compileQuery('is:dead-bare'), dash, ctx), true);
  assert.equal(matchQuery(compileQuery('is:dead-bare'), withTags, ctx), false);
  assert.equal(matchQuery(compileQuery('is:dead-meta'), withTags, ctx), true);
  assert.equal(matchQuery(compileQuery('is:dead-meta'), dash, ctx), false);
});

await test('失效分档：is:dead-* 按「有没有图 / 有没有元数据」区分', () => {
  const withImage = { pid: '1', title: '标题', status: 'unavailable', tags: [], bookmark_tags: [] };
  const withMetaOnly = { pid: '2', title: '标题', status: 'unavailable', tags: [], bookmark_tags: [] };
  const bare = { pid: '3', status: 'unavailable', tags: [], bookmark_tags: [] };
  const ctx = { hasMedia: (record) => record.pid === '1' };

  assert.equal(matchQuery(compileQuery('is:dead-image'), withImage, ctx), true);
  assert.equal(matchQuery(compileQuery('is:dead-image'), withMetaOnly, ctx), false, '没有图不算有图档');

  assert.equal(matchQuery(compileQuery('is:dead-meta'), withMetaOnly, ctx), true);
  assert.equal(matchQuery(compileQuery('is:dead-meta'), bare, ctx), false, '没元数据不算这一档');

  assert.equal(matchQuery(compileQuery('is:dead-bare'), bare, ctx), true);
  assert.equal(matchQuery(compileQuery('is:dead-bare'), withMetaOnly, ctx), false);

  // 默认过滤器靠这两个：有数据的失效作品要留下，没图的才藏
  assert.equal(matchQuery(compileQuery('is:lost'), withMetaOnly, ctx), true);
  assert.equal(matchQuery(compileQuery('is:lost'), withImage, ctx), false);
  assert.equal(matchQuery(compileQuery('-is:lost'), withImage, ctx), true);

  // 没有 ctx 时不能崩，退化成「没有图」
  assert.equal(matchQuery(compileQuery('is:lost'), { pid: '9', status: 'unavailable' }), true);
});

await test('同步：失效作品的占位值不覆盖本地真实元数据', () => {
  const previous = {
    pid: '1',
    title: '真实标题',
    description: '真实简介',
    author: '某作者',
    author_id: '12345',
    published: '2020-05-01T00:00:00+09:00',
    width: 1200,
    height: 1600,
    pages: 3,
    tags: ['オリジナル'],
    bookmark_tags: ['R-18', '好き'],
    status: '',
  };
  const incoming = {
    pid: '1',
    title: '-----',
    description: '-----',
    author: '-----',
    author_id: '0',
    published: '1970-01-01T00:00:00+09:00',
    width: 100,
    height: 100,
    pages: 1,
    tags: [],
    bookmark_tags: [],
    status: 'unavailable',
  };

  const merged = keepPreviousMeta(incoming, previous);
  assert.equal(merged.title, '真实标题');
  assert.equal(merged.description, '真实简介');
  assert.equal(merged.author, '某作者');
  assert.equal(merged.author_id, '12345');
  assert.equal(merged.published, '2020-05-01T00:00:00+09:00');
  assert.equal(merged.width, 1200);
  assert.equal(merged.pages, 3);
  assert.deepEqual(merged.bookmark_tags, ['R-18', '好き']);
  assert.equal(merged.status, 'unavailable', '失效状态本身要保留');

  // 正常作品不受影响：仍然以服务端为准
  const alive = { ...incoming, status: '', title: '新标题' };
  assert.equal(keepPreviousMeta(alive, previous).title, '新标题');
});

await test('同步：列表接口的空简介不覆盖本地已抓到的简介', () => {
  const previous = { pid: '1', status: '', title: '标题', description: '本地抓到的简介' };

  // 全量同步的列表接口基本不给简介，不能拿空值把本地已落盘的抹掉
  const listed = keepPreviousMeta({ pid: '1', status: '', title: '标题', description: '' }, previous);
  assert.equal(listed.description, '本地抓到的简介');

  // 接口真的给了简介时以它为准
  const filled = keepPreviousMeta({ pid: '1', status: '', title: '标题', description: '接口新给的' }, previous);
  assert.equal(filled.description, '接口新给的');

  // 两边都没有就保持空，别凭空造值
  const empty = keepPreviousMeta({ pid: '2', status: '', description: '' }, { pid: '2', status: '' });
  assert.equal(empty.description, '');
});

await test('迁移计划：只换组内成员，保留其它标签', () => {
  const items = planTagConversion({
    records: [
      { pid: 1, source: 'illustPublic', bookmark_tags: ['B', 'x'] },
      { pid: 2, source: 'illustPublic', bookmark_tags: ['A', 'B', 'x'] },
      { pid: 3, source: 'illustPublic', bookmark_tags: ['A', 'x'] },
      { pid: 4, source: 'illustPrivate', bookmark_tags: ['B'] },
      { pid: 5, source: 'illustPublic', bookmark_tags: [], tags: ['B'] },
      { pid: 6, source: 'illustPublic', bookmark_tags: ['B'], removed: 'yes' },
    ],
    source: 'illustPublic',
    members: ['A', 'B'],
    target: 'A',
  });

  assert.deepEqual(
    items.map((item) => item.pid),
    ['1', '2'],
  );
  assert.deepEqual(items[0].after, ['A', 'x']);
  assert.deepEqual(items[1].after, ['A', 'x']);
  assert.equal(items[0].isPrivate, false);
});

await test('简介清洗：数字实体、标签、换行都按预期转换', () => {
  // 用户实际遇到的那条：小说简介里的 &#44; 被 escape 成 &amp;#44; 原样显示了
  assert.equal(htmlToText('宅男與Kigurumi扮演者&#44; 外加一位'), '宅男與Kigurumi扮演者, 外加一位');
  assert.equal(htmlToText('a&#x2C;b'), 'a,b');
  assert.equal(htmlToText('第一行<br />第二行'), '第一行\n第二行');
  assert.equal(htmlToText('<a href="https://example.com">链接</a> 与 <b>粗体</b>'), '链接 与 粗体');
  assert.equal(htmlToText('他说&#039;好&#039;'), "他说'好'");
  assert.equal(htmlToText('&#128512;'), '\u{1F600}');
  assert.equal(htmlToText('C++ &amp; Rust'), 'C++ & Rust');
});

await test('简介清洗：只解一层，字面实体不被连着解掉', () => {
  assert.equal(htmlToText('&amp;lt;'), '&lt;');
  assert.equal(htmlToText('&lt;b&gt;'), '<b>');
});

await test('简介清洗：不像标签的尖括号与未知实体都原样保留', () => {
  assert.equal(htmlToText('I <3 you'), 'I <3 you');
  assert.equal(htmlToText('&foo; 保持'), '&foo; 保持');
  assert.equal(htmlToText('AT&T 与 &#xZZ;'), 'AT&T 与 &#xZZ;');
  // 日式颜文字：尖括号里不是合法标签名，不能当标签剥掉
  assert.equal(htmlToText('ありがとう<m(__)m>'), 'ありがとう<m(__)m>');
  assert.equal(htmlToText('<(_ _)>'), '<(_ _)>');
});

await test('简介清洗：越界与代理区码点不转，别让 fromCodePoint 抛错', () => {
  assert.equal(htmlToText('&#0;'), '&#0;');
  assert.equal(htmlToText('&#xD800;'), '&#xD800;');
  assert.equal(htmlToText('&#1114112;'), '&#1114112;');
});

await test('简介清洗：幂等，重复洗不会越洗越短', () => {
  const once = htmlToText('第一行<br />宅男&#44; 第二行 &amp; 结束');
  assert.equal(htmlToText(once), once);
});

await test('实体解码：无 & 的文本原样返回，不额外动空格', () => {
  assert.equal(decodeHtmlEntities('  纯文本  '), '  纯文本  ');
  assert.equal(decodeHtmlEntities('&nbsp;'), '\u00a0');
});

await test('翻译：结构化输出按段解析，条数一致算对齐', () => {
  const out = parseTranslation('{"title":"夏日的少女","paragraphs":["画了一位少女。","谢谢观看。"]}', 2);
  assert.equal(out.title, '夏日的少女');
  assert.deepEqual(out.paragraphs, ['画了一位少女。', '谢谢观看。']);
  assert.equal(out.aligned, true);
});

await test('翻译：条数对不上要如实标出来，别假装对齐', () => {
  const out = parseTranslation('{"title":"标题","paragraphs":["合并成一段了"]}', 3);
  assert.deepEqual(out.paragraphs, ['合并成一段了']);
  assert.equal(out.aligned, false);
});

await test('翻译：模型裹了 ```json 或前后加话也能解析', () => {
  assert.deepEqual(parseTranslation('```json\n{"title":"标题"}\n```'), { title: '标题', paragraphs: [], aligned: null });
  assert.deepEqual(
    parseTranslation('好的，结果如下：\n{"title":"标题","paragraphs":["简介"]}\n希望有帮助', 1),
    { title: '标题', paragraphs: ['简介'], aligned: true },
  );
});

await test('翻译：旧版整段 description 也认，按同样规则切段', () => {
  const out = parseTranslation(JSON.stringify({ title: '标题', description: '第一段\n\n第二段' }), 2);
  assert.deepEqual(out.paragraphs, ['第一段', '第二段']);
  assert.equal(out.aligned, true);
});

await test('翻译：拿不到 JSON 或全空时抛错，不要静默存空译文', () => {
  assert.throws(() => parseTranslation('抱歉，我无法翻译。'), /没有返回可解析的 JSON/);
  assert.throws(() => parseTranslation(''), /空内容/);
  assert.throws(() => parseTranslation('{"title":"","paragraphs":[]}'), /没有返回可解析的 JSON/);
});

await test('翻译：提示词交代段数与输出结构，输入也是结构化 JSON', () => {
  const prompt = buildTranslatePrompt({ title: 'テスト', paragraphs: ['説明', 'つづき'], targetLang: '繁體中文' });
  assert.match(prompt, /繁體中文/);
  assert.match(prompt, /"paragraphs"/);
  assert.match(prompt, /必须有 2 条/);
  assert.match(prompt, /テスト/);
  assert.match(prompt, /つづき/);
});

await test('翻译：追加的提示词进提示词并标明优先级，没给就不出现这一段', () => {
  const withHint = buildTranslatePrompt({
    title: 'テスト',
    paragraphs: ['説明'],
    targetLang: '简体中文',
    extra: '人名保留英文',
  });
  assert.match(withHint, /额外要求/);
  assert.match(withHint, /人名保留英文/);
  assert.match(withHint, /以本条为准/);

  const plain = buildTranslatePrompt({ title: 'テスト', paragraphs: ['説明'] });
  assert.equal(plain.includes('额外要求'), false);
});

await test('简介切段：空行分段，整篇没空行时按单换行切', () => {
  assert.deepEqual(splitParagraphs('第一段\n\n第二段'), ['第一段', '第二段']);
  assert.deepEqual(splitParagraphs('第一行\n第二行'), ['第一行', '第二行']);
  assert.deepEqual(splitParagraphs('只有一段'), ['只有一段']);
  assert.deepEqual(splitParagraphs('   '), []);
  assert.deepEqual(splitParagraphs('甲\r\n\r\n乙'), ['甲', '乙']);
});

await test('简介切段：段数超过上限时并进最后一段，不丢内容', () => {
  const many = Array.from({ length: 70 }, (_, i) => `p${i}`).join('\n');
  const parts = splitParagraphs(many);
  assert.equal(parts.length, 60);
  assert.equal(parts[59].startsWith('p59'), true);
  assert.equal(parts[59].includes('p69'), true);
});

await test('翻译与排版：同一段原文切出来的段数与发给模型的一致', () => {
  const text = '开头一句话\n\n中间这段有点长\n换行但不是新段\n\n结尾';
  assert.equal(splitParagraphs(text).length, 3);
});

await test('动图：帧时长按文件名对齐，缺帧按 100ms 兜底', () => {
  const frames = [{ file: '000000.jpg', delay: 60 }, { file: '000001.jpg', delay: 120 }];
  const exact = normalizeDelays(frames, ['000000.jpg', '000001.jpg']);
  assert.deepEqual(exact.delays, [60, 120]);
  assert.equal(exact.coverage, 1);
  assert.equal(exact.uniform, false);

  const partial = normalizeDelays([{ file: '000000.jpg', delay: 60 }], ['000000.jpg', '000001.jpg']);
  assert.deepEqual(partial.delays, [60, 100]);
  assert.equal(partial.uniform, true);
});

await test('动图：元数据与 zip 对不上时整条退成统一 100ms', () => {
  const meta = [
    { file: 'a.jpg', delay: 50 },
    { file: 'b.jpg', delay: 50 },
  ];
  const out = normalizeDelays(meta, ['x1.jpg', 'x2.jpg', 'x3.jpg']);
  assert.deepEqual(out.delays, [100, 100, 100]);
  assert.equal(out.uniform, true);
});

await test('动图：越界帧时长被夹到 10ms–2000ms', () => {
  const out = normalizeDelays(
    [
      { file: 'a.jpg', delay: 0 },
      { file: 'b.jpg', delay: 99999 },
    ],
    ['a.jpg', 'b.jpg'],
  );
  assert.deepEqual(out.delays, [10, 2000]);
});

await test('配置：动图与 AI 的默认值', () => {
  const config = withDefaults({});
  assert.equal(config.video.crf, 45);
  assert.equal(config.video.preset, 6);
  assert.equal(config.video.keepZip, true);
  assert.equal(config.ai.provider, 'google');
  assert.equal(config.ai.model, 'gemma-4-31b-it');
});

await test('存储：译文与原文指纹能写进文件并读回来', () => {
  const record = {
    id: 1,
    pid: '79988573',
    type: 'ugoira',
    title: '試作です',
    description: '説明',
    title_trans: '试作',
    desc_trans: '说明',
    trans_hash: 'abc123',
    trans_at: 1795892503058,
    trans_model: 'gemma-4-31b-it',
  };
  const text = serialize([record], {});
  assert.match(text, /"title_trans": "试作"/);
  assert.match(text, /"trans_hash": "abc123"/);
  const back = parse(text).records[0];
  assert.equal(back.title_trans, '试作');
  assert.equal(back.desc_trans, '说明');
  assert.equal(back.trans_hash, 'abc123');
  assert.equal(back.trans_model, 'gemma-4-31b-it');
});

await test('账号：数据与缓存目录按 uid 分开，images 不在其中', () => {
  const root = path.join(tempRoot, 'acct-paths');
  const paths = userPaths(root, '12345');

  assert.equal(paths.dataDir, path.join(root, 'data', '12345'));
  assert.equal(paths.cacheDir, path.join(root, '.cache', '12345'));
  assert.equal(paths.tagGroups, path.join(root, 'data', '12345', 'tag-groups.json'));
  assert.equal(
    paths.output.illustPrivate,
    path.join(root, 'data', '12345', 'bookmarks-illust-private.json'),
  );
  // 图片目录是全局的，userPaths 不应该把它也按账号分
  assert.ok(!paths.dataDir.includes(path.join('images', '12345')));
});

await test('账号：applyUserDataDir 只改输出与缓存目录', () => {
  const root = path.join(tempRoot, 'acct-apply');
  const config = withDefaults({});
  config.proxy = 'http://127.0.0.1:7897';

  applyUserDataDir(config, root, '777');

  assert.equal(
    config.output.novelPublic,
    path.join(root, 'data', '777', 'bookmarks-novel.json'),
  );
  assert.equal(config.bookmarkTags.cacheDir, path.join(root, '.cache', '777'));
  assert.equal(config.proxy, 'http://127.0.0.1:7897', '其它配置不能被顺手改掉');

  // 没有 uid 时保持原样（旧版单账号布局）
  const legacy = withDefaults({});
  applyUserDataDir(legacy, root, '');
  assert.equal(legacy.output.illustPublic, 'data/bookmarks-illust.json');
});

await test('账号：账号库读写往返，坏条目被丢掉', async () => {
  const root = path.join(tempRoot, 'acct-store');

  await writeAccounts(root, {
    current: '111',
    legacyMigrated: true,
    accounts: [
      { uid: '111', name: '甲', cookie: 'PHPSESSID=a' },
      { uid: '222', name: '', cookie: 'PHPSESSID=b', invalid: true, invalidAt: 1700000000000 },
    ],
  });

  const doc = await readAccounts(root);
  assert.equal(doc.current, '111');
  assert.equal(doc.accounts.length, 2);
  assert.equal(doc.accounts[1].uid, '222');
  assert.equal(doc.accounts[1].name, '222', '空名字回退成 uid');
  assert.equal(doc.accounts[1].invalid, true, 'Cookie 失效标记要能存下来');
  assert.equal(doc.accounts[1].invalidAt, 1700000000000);
  assert.equal(doc.accounts[0].invalid, false);
  assert.equal(doc.legacyMigrated, true);

  // 手改坏了就当空库处理，不能带着一条 uid 乱码的账号去切目录
  await fs.writeFile(path.join(root, '.secrets', 'accounts.json'), '{ 坏掉的 json');
  const broken = await readAccounts(root);
  assert.deepEqual(broken.accounts, []);
  assert.equal(broken.current, '');
});

await test('账号：旧版平铺数据迁移到 data/<uid>/，共用文件不动', async () => {
  const root = path.join(tempRoot, 'acct-migrate');
  const dataRoot = path.join(root, 'data');
  const cacheRoot = path.join(root, '.cache');
  await fs.mkdir(dataRoot, { recursive: true });
  await fs.mkdir(cacheRoot, { recursive: true });

  await fs.writeFile(path.join(dataRoot, 'bookmarks-illust.json'), '{}');
  await fs.writeFile(path.join(dataRoot, 'bookmarks-novel-private.json.bak'), '{}');
  await fs.writeFile(path.join(dataRoot, 'tag-groups.json'), '{"groups":[]}');
  // 这两个是共用的，必须留在原地
  await fs.writeFile(path.join(dataRoot, 'viewer-settings.json'), '{}');
  await fs.writeFile(path.join(dataRoot, '.gitkeep'), '');
  await fs.writeFile(path.join(cacheRoot, 'tags-illust-public.json'), '{}');

  const result = await migrateLegacyData(root, '999');
  assert.equal(result.moved.length, 4);
  assert.equal(result.remaining, 0);

  await fs.access(path.join(dataRoot, '999', 'bookmarks-illust.json'));
  await fs.access(path.join(dataRoot, '999', 'bookmarks-novel-private.json.bak'));
  await fs.access(path.join(dataRoot, '999', 'tag-groups.json'));
  await fs.access(path.join(cacheRoot, '999', 'tags-illust-public.json'));
  await fs.access(path.join(dataRoot, 'viewer-settings.json'));
  await fs.access(path.join(dataRoot, '.gitkeep'));

  // 再跑一次应该是空操作，不会把已经归位的数据再搬一遍
  const again = await migrateLegacyData(root, '999');
  assert.equal(again.moved.length, 0);
  assert.equal(again.remaining, 0);
});

console.log('\n数据文件写入 —— 原子写\n');

await test('并发写同一路径不会把 JSON 写坏，且不留临时文件', async () => {
  const file = path.join(tempRoot, 'raw-concurrent.json');
  const many = Array.from({ length: 400 }, (_, i) => ({
    id: i + 1,
    pid: String(i + 1),
    type: 'illust',
    title: `作品 ${i}`,
  }));
  const fewer = many.slice(0, 399);

  // 两份内容长度差一整条记录。旧实现固定用 `${path}.tmp`：两路以 `w` 打开同一个
  // 文件从头写，短的那份写完后长的那份的尾巴留在后面，rename 一发布文件末尾就多一截。
  await Promise.all([writeRecords(file, many, {}), writeRecords(file, fewer, {})]);

  const text = await fs.readFile(file, 'utf8');
  const doc = parse(text); // 结构坏了这里会抛「多余的字符」
  assert.ok(doc.records.length === 400 || doc.records.length === 399, '应当是完整的两份之一');

  // 只看这个文件自己的临时文件：同一个临时目录里别的用例也在写，扫全目录会误报
  const prefix = path.basename(file);
  const leftovers = (await fs.readdir(tempRoot)).filter(
    (name) => name.startsWith(prefix) && name.endsWith('.tmp'),
  );
  assert.deepEqual(leftovers, [], `不该留下临时文件：${leftovers.join(', ')}`);
});

await test('遗留临时文件只清旧的，不碰新写的', async () => {
  const dir = path.join(tempRoot, 'sweep');
  await fs.mkdir(dir, { recursive: true });
  const oldFile = path.join(dir, 'bookmarks-illust.json.1234.0f8fad5b-d9cb-469f-a165-70867728950e.tmp');
  const newFile = path.join(dir, 'bookmarks-novel.json.4321.0f8fad5b-d9cb-469f-a165-70867728950e.tmp');
  const legacy = path.join(dir, 'bookmarks-illust-private.json.tmp');
  await fs.writeFile(oldFile, '{}');
  await fs.writeFile(newFile, '{}');
  await fs.writeFile(legacy, '{}');

  const twoHoursAgo = new Date(Date.now() - 2 * 3600_000);
  await fs.utimes(oldFile, twoHoursAgo, twoHoursAgo);
  await fs.utimes(legacy, twoHoursAgo, twoHoursAgo);

  const removed = await sweepTempFiles(dir);
  const left = (await fs.readdir(dir)).sort();

  assert.equal(removed.length, 2, '一小时以前的两份应当被清掉');
  assert.deepEqual(left, [path.basename(newFile)], '刚写的这份必须留着，可能是别的进程正在写');
});

console.log('\n内存文档层 —— 落盘时机\n');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

await test('改完立刻写，只写改动的那一条', async () => {
  const calls = [];
  const docs = createLiveDocs({ save: (key, payload) => calls.push({ key, ...payload }) });
  docs.register('illustPublic', { records: [{ id: 1, pid: '1', title: '甲' }] });

  const record = docs.recordsOf('illustPublic')[0];
  record.title = '乙';
  await docs.touch('illustPublic', { record });

  assert.equal(calls.length, 1, '数据库单行写是微秒级，没有攒批的理由');
  assert.deepEqual([...calls[0].pids], ['1'], '只写改动的那一条，不是整份');
  assert.equal(calls[0].records[0].title, '乙', '写下去的应当是此刻内存里的值');
  assert.equal(docs.status().dirtyCount, 0, '写完就不该还脏着');
  docs.stop();
});

await test('不说改哪条就是整份重写', async () => {
  const calls = [];
  const docs = createLiveDocs({ save: (key, payload) => calls.push(payload) });
  docs.register('illustPublic', { records: [{ id: 1, pid: '1' }] });

  await docs.touch('illustPublic');
  assert.equal(calls[0].pids, null, 'pids 为 null 表示整份写');
  docs.stop();
});

await test('删一条只记删除，不重写整份', async () => {
  const calls = [];
  const docs = createLiveDocs({ save: (key, payload) => calls.push(payload) });
  docs.register('illustPublic', { records: [{ id: 1, pid: '1' }] });

  await docs.remove('illustPublic', '1');
  assert.deepEqual([...calls[0].deleted], ['1']);
  assert.equal(calls[0].pids.size, 0, '搬走一条不该顺手重写一遍全部');
  docs.stop();
});

await test('同一份数据的两次写不会交叉', async () => {
  const seen = [];
  let active = 0;
  const docs = createLiveDocs({
    save: async (key, payload) => {
      active += 1;
      assert.equal(active, 1, '同一份数据不能两路同时写，否则后发的会被先发的盖掉');
      seen.push(payload.pids === null ? 'full' : [...payload.pids].sort().join(','));
      await wait(5);
      active -= 1;
    },
  });
  docs.register('illustPublic', { records: [{ pid: '1' }, { pid: '2' }] });

  const a = docs.touch('illustPublic', { pid: '1' });
  const b = docs.touch('illustPublic', { pid: '2' });
  await Promise.all([a, b]);

  assert.ok(seen.length >= 1, '总得写出去');
  assert.equal(docs.status().dirtyCount, 0);
  docs.stop();
});

await test('写失败时保留脏标记，并靠定时器重试', async () => {
  let attempts = 0;
  const errors = [];
  const docs = createLiveDocs({
    save: () => {
      attempts += 1;
      if (attempts === 1) throw new Error('库被别的进程锁着');
    },
    retryIntervalMs: 15,
    onError: (event) => errors.push(event),
  });
  docs.register('illustPublic', { records: [{ pid: '1' }] });

  await docs.touch('illustPublic', { record: { pid: '1' } });
  assert.equal(docs.status().dirtyCount, 1, '写失败了不能把脏标记清掉，否则这份改动永远丢了');
  assert.match(docs.status().lastError.message, /锁着/);
  assert.equal(errors.length, 1, 'onError 应当被调用一次');

  await wait(80);
  assert.ok(attempts >= 2, '定时器应当再试一次');
  assert.equal(docs.status().dirtyCount, 0, '重试成功后就不脏了');
  docs.stop();
});

console.log('\nSQLite 数据层 —— 两层拆分与合并口径\n');

const dbFile = path.join(tempRoot, 'test.db');

function freshDb() {
  for (const suffix of ['', '-wal', '-shm']) rmSync(`${dbFile}${suffix}`, { force: true });
  return openDb(dbFile, { create: true });
}

await test('标签组进库：写入、读回、按账号隔离', async () => {
  const db = freshDb();
  const store = createTagGroupStore({ db, account: 'A' });
  const result = await store.replace([
    { id: 'g1', tags: ['甲', 'A'] },
    { id: 'g2', tags: ['乙', 'B'] },
  ]);

  assert.equal(result.groups.length, 2);
  assert.deepEqual(store.list().map((group) => group.tags), [['甲', 'A'], ['乙', 'B']]);
  assert.equal(store.groupOf('a').id, 'g1', '归一化比较：大小写不敏感');
  assert.equal(store.groupOf('乙').id, 'g2');
  assert.equal(store.groupOf('没有这个标签'), null);

  // 换一个账号看同一张表：组的隔离靠 account 列，不是各存一个文件
  const other = createTagGroupStore({ db, account: 'B' });
  assert.equal(other.list().length, 0);
  db.close();
});

await test('标签组整体替换：删掉的组不残留', async () => {
  const db = freshDb();
  const store = createTagGroupStore({ db, account: 'A' });
  await store.replace([
    { id: 'g1', tags: ['甲', 'A'] },
    { id: 'g2', tags: ['乙', 'B'] },
  ]);
  await store.replace([{ id: 'g1', tags: ['甲', 'A'] }]);

  assert.deepEqual(store.list().map((group) => group.id), ['g1']);
  assert.equal(loadTagGroups(db, 'A').length, 1, '库里的行也要跟着消失');
  db.close();
});


await test('记录写进两层再拼回来，字段一致（含 0 值与数组）', () => {
  const db = freshDb();
  const writer = createWriter(db);
  const source = {
    pid: '123',
    type: 'illust',
    title: '标题',
    tags: ['a', 'b'],
    x_restrict: 0,
    pages: 2,
    status: 'unavailable',
    id: 7,
    bookmark_tags: ['R-18'],
    private_bookmark: 'yes',
  };
  inTransaction(db, () => writer.record(source, { account: '42', source: 'illustPrivate' }));

  const record = loadRecords(db, '42', ['illustPrivate']).get('illustPrivate')[0];
  assert.equal(record.pid, '123');
  assert.deepEqual(record.tags, ['a', 'b'], '数组要原样解析回来，不能变成字符串');
  assert.equal(record.x_restrict, 0, '数字 0 是有效值，不能当空值丢掉');
  assert.equal(record.pages, 2);
  assert.equal(record.status, 'unavailable');
  assert.equal(record.id, 7, 'seq 回内存要叫回 id');
  assert.deepEqual(record.bookmark_tags, ['R-18']);
  assert.equal(record.private_bookmark, 'yes');
  assert.equal(record.source, 'illustPrivate', 'source 是内存字段，由收藏层带出来');
  db.close();
});

await test('小说封面地址：跨作品层读写，插画为空', () => {
  const db = freshDb();
  const writer = createWriter(db);
  inTransaction(db, () => {
    writer.record(
      { pid: 'n1', type: 'novel', title: '小说', cover_url: 'https://i.pximg.net/novel-cover-master/img/x.jpg' },
      { account: 'A', source: 'novelPublic' },
    );
    writer.record({ pid: 'i1', type: 'illust', title: '插画' }, { account: 'A', source: 'illustPublic' });
  });

  const novel = loadRecords(db, 'A', ['novelPublic']).get('novelPublic')[0];
  assert.match(novel.cover_url, /novel-cover-master/, '封面地址要能读写回来');
  const illust = loadRecords(db, 'A', ['illustPublic']).get('illustPublic')[0];
  assert.equal(illust.cover_url, undefined, '插画没有封面地址，空值不占字段');
  db.close();
});

await test('最后查看时间：按账号隔离，收藏与未收藏的作品都能带上', () => {
  const db = freshDb();
  const writer = createWriter(db);
  inTransaction(db, () => {
    writer.record({ pid: '1', title: '收藏的', author_id: '9' }, { account: 'A', source: 'illustPublic' });
    writer.artworksOnly([{ pid: '2', title: '没收藏的', author_id: '9' }]);
  });
  recordView(db, 'A', '1', 111);
  recordView(db, 'A', '2', 222);
  recordView(db, 'B', '1', 333);

  const a = loadRecords(db, 'A', ['illustPublic']).get('illustPublic')[0];
  assert.equal(a.last_viewed, 111, '收藏记录带上本账号的查看时间');
  const looseA = loadLooseArtworks(db, 'A');
  assert.equal(looseA.find((r) => r.pid === '2')?.last_viewed, 222, '未收藏的作品同样有查看时间');
  assert.equal(looseA.find((r) => r.pid === '1'), undefined, 'A 收藏了 1，不算未收藏');
  const byArtist = loadLooseByArtist(db, 'A', '9').find((r) => r.pid === '2');
  assert.equal(byArtist?.last_viewed, 222, '按作者增量加载也带出来');
  const b = loadLooseArtworks(db, 'B').find((r) => r.pid === '1');
  assert.equal(b?.last_viewed, 333, '查看时间按账号分开');
  assert.equal(b?.source, undefined, '未收藏的作品仍然没有来源');
  db.close();
});

await test('作品层合并：后来的记录缺字段时不覆盖已有的简介', () => {
  const db = freshDb();
  const writer = createWriter(db);
  inTransaction(db, () => {
    writer.record({ pid: '1', title: '标题', description: '抓到的简介' }, { account: 'A', source: 'illustPublic' });
    // 另一个账号只拿到标题，没有简介
    writer.record({ pid: '1', title: '标题' }, { account: 'B', source: 'illustPublic' });
  });
  const artwork = db.prepare('SELECT description FROM artworks WHERE pid = ?').get('1');
  assert.equal(artwork.description, '抓到的简介', '跨账号共用作品层，不能被空字段抹掉');
  db.close();
});

await test('作品层合并：status 是例外，允许被清掉（作品可能被作者恢复）', () => {
  const db = freshDb();
  const writer = createWriter(db);
  inTransaction(db, () => {
    writer.record({ pid: '1', status: 'unavailable' }, { account: 'A', source: 'illustPublic' });
    writer.record({ pid: '1', status: '' }, { account: 'A', source: 'illustPublic' });
  });
  const artwork = db.prepare('SELECT status FROM artworks WHERE pid = ?').get('1');
  assert.equal(artwork.status, null, '失效标记必须能被撤销，否则会一直挡住下载');
  db.close();
});

await test('用户层整行覆盖：标签删空就是真的删空', () => {
  const db = freshDb();
  const writer = createWriter(db);
  inTransaction(db, () => {
    writer.record({ pid: '1', bookmark_tags: ['x'] }, { account: 'A', source: 'illustPublic' });
    writer.record({ pid: '1' }, { account: 'A', source: 'illustPublic' });
  });
  const row = db.prepare('SELECT bookmark_tags FROM bookmarks WHERE pid = ?').get('1');
  assert.equal(row.bookmark_tags, null);
  db.close();
});

await test('同一作品在两个账号里各占一行，互不影响', () => {
  const db = freshDb();
  const writer = createWriter(db);
  inTransaction(db, () => {
    writer.record({ pid: '1', title: 'T', id: 1, bookmark_tags: ['甲'] }, { account: 'A', source: 'illustPublic' });
    writer.record({ pid: '1', title: 'T', id: 9, bookmark_tags: ['乙'] }, { account: 'B', source: 'illustPrivate' });
  });
  assert.equal(counts(db).artworks, 1, '作品层跨账号共用，只有一行');
  assert.equal(counts(db).bookmarks, 2, '用户层按账号分开');
  const a = loadRecords(db, 'A', ['illustPublic']).get('illustPublic')[0];
  const b = loadRecords(db, 'B', ['illustPrivate']).get('illustPrivate')[0];
  assert.deepEqual(a.bookmark_tags, ['甲']);
  assert.deepEqual(b.bookmark_tags, ['乙']);
  assert.equal(b.id, 9);
  db.close();
});

await test('事务中途出错会整体回滚', () => {
  const db = freshDb();
  const writer = createWriter(db);
  assert.throws(() => {
    inTransaction(db, () => {
      writer.record({ pid: '1' }, { account: 'A', source: 'illustPublic' });
      throw new Error('中途炸了');
    });
  }, /中途炸了/);
  assert.equal(counts(db).artworks, 0, '一条都不该留下');
  db.close();
});

await test('作者索引与作者评分分开存，评分不会写进共用索引', () => {
  const db = freshDb();
  const writer = createWriter(db);
  inTransaction(db, () => {
    writer.artist({ artist_id: '9', name: '画师' });
    writer.rating('A', '9', 8, '2026-12-01T00:00:00.000Z');
  });
  const artists = loadArtists(db);
  assert.equal(artists.length, 1);
  assert.equal(artists[0].name, '画师');
  assert.equal('score' in artists[0], false, '评分是用户数据，不能进作者索引');
  assert.equal(loadRatings(db, 'A').get('9').score, 8);
  assert.equal(loadRatings(db, 'B').size, 0, '别的账号看不到这份评分');
  db.close();
});

await test('作者排期取数：最高分跨账号，作品发布时间升序', () => {
  const db = freshDb();
  const writer = createWriter(db);
  inTransaction(db, () => {
    writer.rating('A', '9', 3, '2026-12-01T00:00:00.000Z');
    writer.rating('B', '9', 7, '2026-12-01T00:00:00.000Z');
    writer.record({ pid: '2', author_id: '9', published: '2024-03-01T00:00:00+09:00' }, { account: 'A', source: 'illustPublic' });
    writer.record({ pid: '1', author_id: '9', published: '2024-01-01T00:00:00+09:00' }, { account: 'A', source: 'illustPublic' });
    writer.record({ pid: '3', author_id: '8', published: '2024-02-01T00:00:00+09:00' }, { account: 'A', source: 'illustPublic' });
  });
  assert.equal(bestArtistRating(db, '9'), 7, '跨账号取最高分');
  assert.equal(bestArtistRating(db, '404'), null, '没有评分是 null，不是 0');
  assert.deepEqual(
    publishedTimesOfArtist(db, '9'),
    // 2024-01-01 / 2024-03-01 的 +09:00 零点，换成 UTC 毫秒
    [1704034800000, 1709218800000],
    '只取这位作者的，且升序',
  );
  db.close();
});

await test('作者名下的作品 pid 直接从作品层反查', () => {
  const db = freshDb();
  const writer = createWriter(db);
  inTransaction(db, () => {
    writer.record({ pid: '2', author_id: '9' }, { account: 'A', source: 'illustPublic' });
    writer.record({ pid: '1', author_id: '9' }, { account: 'A', source: 'illustPrivate' });
    writer.record({ pid: '3', author_id: '10' }, { account: 'A', source: 'illustPublic' });
  });
  assert.deepEqual(pidsOfArtist(db, '9'), ['1', '2']);
  db.close();
});

await test('增量落盘：只写点名的那几条，别的行不动', () => {
  const db = freshDb();
  const writer = createWriter(db);
  inTransaction(db, () => {
    writer.record({ pid: '1', title: '甲' }, { account: 'A', source: 'illustPublic' });
    writer.record({ pid: '2', title: '乙' }, { account: 'A', source: 'illustPublic' });
  });

  const records = [
    { pid: '1', title: '甲改' },
    { pid: '2', title: '乙' },
  ];
  applyDelta(db, {
    account: 'A',
    source: 'illustPublic',
    records,
    pids: new Set(['1']),
    deleted: new Set(),
    writer,
  });

  assert.equal(db.prepare('SELECT title FROM artworks WHERE pid = ?').get('1').title, '甲改');
  assert.equal(db.prepare('SELECT title FROM artworks WHERE pid = ?').get('2').title, '乙', '没点名的行不该被碰');
  db.close();
});

await test('整份重写：数组里消失的记录跟着从库里消失', () => {
  const db = freshDb();
  const writer = createWriter(db);
  inTransaction(db, () => {
    writer.record({ pid: '1', title: '甲' }, { account: 'A', source: 'illustPublic' });
    writer.record({ pid: '2', title: '乙' }, { account: 'A', source: 'illustPublic' });
  });

  // 同步之后只剩一条
  applyDelta(db, {
    account: 'A',
    source: 'illustPublic',
    records: [{ pid: '2', title: '乙' }],
    pids: null,
    deleted: new Set(),
    writer,
  });

  const remaining = db.prepare('SELECT pid FROM bookmarks WHERE account = ?').all('A').map((row) => row.pid);
  assert.deepEqual(remaining, ['2'], '整份重写要把不再存在的记录删掉');
  assert.equal(counts(db).artworks, 2, '作品层是共用的，删收藏不该把作品信息一起带走');
  db.close();
});

await test('公开↔私密搬移：目标写入 + 原来源删除，最后只剩目标那一行', () => {
  const db = freshDb();
  const writer = createWriter(db);
  inTransaction(db, () => writer.record({ pid: '1', title: '甲' }, { account: 'A', source: 'illustPublic' }));
  db.prepare('SELECT 1').get();

  // writeLocalBookmark 跨来源时的两步：目标写一条、原来源删一条（顺序就是这两步）
  applyDelta(db, {
    account: 'A',
    source: 'illustPrivate',
    records: [{ pid: '1', title: '甲', source: 'illustPrivate' }],
    pids: new Set(['1']),
    deleted: new Set(),
    writer,
  });
  applyDelta(db, {
    account: 'A',
    source: 'illustPublic',
    records: [],
    pids: new Set(),
    deleted: new Set(['1']),
    writer,
  });

  const row = db.prepare('SELECT source FROM bookmarks WHERE account = ? AND pid = ?').get('A', '1');
  assert.ok(row, '搬过去的那条不能被删掉 —— 删除要按来源限定');
  assert.equal(row.source, 'illustPrivate');
  db.close();
});

console.log('\n作者调度 —— 按作品更新节奏排期，低分再罚\n');

await test('评分映射到兜底周期：9~10 三天、未评分两周、1~2 三个月', () => {
  assert.equal(periodDays(10), 3);
  assert.equal(periodDays(9), 3);
  assert.equal(periodDays(8), 7);
  assert.equal(periodDays(7), 7);
  assert.equal(periodDays(6), 14);
  assert.equal(periodDays(5), 14);
  assert.equal(periodDays(4), 30);
  assert.equal(periodDays(3), 30);
  assert.equal(periodDays(2), 90);
  assert.equal(periodDays(1), 90);
  assert.equal(periodDays(0), 14, '未评分按 14 天');
  assert.equal(periodDays(undefined), 14);
  assert.equal(periodDays('乱写'), 14, '非法值也按未评分');
});

await test('低分惩罚是指数式 1.5^(8−score)：≤7 分都罚，8 分及以上不罚', () => {
  assert.equal(scorePenalty(10), 1);
  assert.equal(scorePenalty(8), 1);
  assert.equal(scorePenalty(null), 1, '未评分不按低分处理');
  assert.equal(scorePenalty(0), 1, '0 分不会入库，按未评分处理');
  assert.ok(Math.abs(scorePenalty(7) - 1.5) < 1e-9, '7 分 1.5 倍');
  assert.ok(Math.abs(scorePenalty(6) - 2.25) < 1e-9);
  assert.ok(Math.abs(scorePenalty(4) - Math.pow(1.5, 4)) < 1e-9);
  assert.ok(Math.abs(scorePenalty(1) - Math.pow(1.5, 7)) < 1e-9);
  assert.ok(scorePenalty(5) > scorePenalty(6));
  assert.ok(scorePenalty(1) > scorePenalty(2));
  // 每降一分固定乘 1.5
  assert.ok(Math.abs(scorePenalty(2) / scorePenalty(3) - 1.5) < 1e-9);
});

const scheduleSample = [
  '1970-01-01T00:00:00+09:00', // 失效作品的占位，不能当发布时间
  '2026-01-01T00:00:00+09:00',
  '2026-01-03T00:00:00+09:00',
  '2026-01-05T00:00:00+09:00',
  '2026-01-07T00:00:00+09:00',
  '2026-01-09T00:00:00+09:00',
];
const scheduleNow = Date.parse('2026-01-10T00:00:00+09:00');
const latestWork = Date.parse('2026-01-09T00:00:00+09:00');

await test('按间隔中位数的 95% 分位排期，起点是最新作品发布时间', () => {
  const day = 86400000;
  const plan = nextCheckSchedule({ published: scheduleSample, score: 9, now: scheduleNow, random: () => 0.5 });
  assert.equal(plan.fallback, false);
  assert.equal(plan.samples, 4, '1970 占位被丢掉');
  assert.equal(plan.penalty, 1, '9 分不罚');
  assert.equal(Date.parse(plan.anchor), latestWork, '起点不是抓取时间');
  const expected = 2 * day * (Math.log(20) / Math.LN2);
  assert.ok(Math.abs(Date.parse(plan.next) - (latestWork + expected)) < 1000, 'q95 ≈ 4.32 × 中位间隔');
});

await test('评分 ≤ 7 按亚指数惩罚延长间隔，8 分及以上不受影响', () => {
  const high = nextCheckSchedule({ published: scheduleSample, score: 9, now: scheduleNow, random: () => 0.5 });
  const low = nextCheckSchedule({ published: scheduleSample, score: 4, now: scheduleNow, random: () => 0.5 });
  assert.ok(low.intervalDays > high.intervalDays);
  assert.ok(Math.abs(low.penalty - Math.pow(1.5, 4)) < 1e-9);
  assert.ok(Math.abs(low.intervalDays - high.intervalDays * low.penalty) < 1e-9);
});

await test('未评分按 5 分档算：与 5 分同间隔，惩罚 1.5³', () => {
  const unrated = nextCheckSchedule({ published: scheduleSample, now: scheduleNow, random: () => 0.5 });
  const five = nextCheckSchedule({ published: scheduleSample, score: 5, now: scheduleNow, random: () => 0.5 });
  assert.equal(unrated.scoreUsed, 5, '未评分归一成 5');
  assert.equal(five.scoreUsed, 5);
  assert.equal(unrated.penalty, Math.pow(1.5, 3));
  assert.equal(unrated.intervalDays, five.intervalDays);
  assert.equal(unrated.next, five.next);
  // 与「不罚」的老口径要拉开距离：相对 8 分档 ×3.375
  const eight = nextCheckSchedule({ published: scheduleSample, score: 8, now: scheduleNow, random: () => 0.5 });
  assert.ok(Math.abs(unrated.intervalDays / eight.intervalDays - 3.375) < 1e-9);
  // 兜底表那条路也一致：作品不足时未评分与 5 分都是 14 天
  const thin = ['2026-01-07T00:00:00+09:00', '2026-01-09T00:00:00+09:00'];
  const thinNow = latestWork + 12 * 60 * 60 * 1000;
  const a = nextCheckSchedule({ published: thin, now: thinNow, random: () => 0.5 });
  const b = nextCheckSchedule({ published: thin, score: 5, now: thinNow, random: () => 0.5 });
  assert.equal(a.intervalDays, 14);
  assert.equal(a.next, b.next);
});

await test('作品太少时退回分档表，起算点仍是最新作品', () => {
  const published = ['2026-01-07T00:00:00+09:00', '2026-01-09T00:00:00+09:00'];
  const now = latestWork + 12 * 60 * 60 * 1000;
  const plan = nextCheckSchedule({ published, score: 9, now, random: () => 0.5 });
  assert.equal(plan.fallback, true);
  assert.equal(plan.intervalDays, 3, '9 分兜底 3 天');
  assert.equal(Date.parse(plan.anchor), latestWork);
  assert.equal(Date.parse(plan.next), latestWork + 3 * 86400000);
});

await test('比一天还频繁的作者：周期夹到 1 天，并在 1～1.5 天之间随机', () => {
  const day = 86400000;
  const published = [
    '2026-01-09T00:00:00+09:00',
    '2026-01-09T01:00:00+09:00',
    '2026-01-09T02:00:00+09:00',
    '2026-01-09T03:00:00+09:00',
  ];
  const latest = Date.parse('2026-01-09T03:00:00+09:00');
  const now = latest + 30 * 60 * 1000;
  const plan = nextCheckSchedule({ published, score: 9, now, random: () => 0.2 });
  assert.ok(plan.intervalDays >= 1 && plan.intervalDays <= 1.5, '周期被夹进 1～1.5 天');
  assert.equal(plan.intervalDays, 1.1, '随机值 0.2 → 1 + 0.2×0.5 天');
  const wait = Date.parse(plan.next) - latest;
  assert.ok(wait >= day, '实际等待也不低于一天');
  assert.ok(Math.abs(wait - 1.1 * day * 0.97) < 1000, '再叠 ±5% 抖动');

  const a = nextCheckSchedule({ published, score: 9, now, random: () => 0 });
  const b = nextCheckSchedule({ published, score: 9, now, random: () => 0.5 });
  assert.notEqual(a.next, b.next, '同一批高频作者要错开');
});

await test('95% 分位已过：从现在起重排一个完整周期，不会下一轮又到期', () => {
  const now = Date.parse('2026-03-01T00:00:00+09:00');
  const plan = nextCheckSchedule({ published: scheduleSample, score: 9, now, random: () => 0.5 });
  const period = plan.intervalDays * 86400000;
  assert.ok(Math.abs(Date.parse(plan.next) - (now + period)) < 1000, '下次 = 现在 + 一个周期');
  assert.ok(Date.parse(plan.next) - now >= 86400000, '至少隔一天');
});

await test('抖动把同一批作者错开', () => {
  const a = nextCheckSchedule({ published: scheduleSample, score: 9, now: scheduleNow, random: () => 0.2 });
  const b = nextCheckSchedule({ published: scheduleSample, score: 9, now: scheduleNow, random: () => 0.8 });
  assert.notEqual(a.next, b.next);
});

console.log('\n作者抓取 —— 模式判定、跳过窗口、原子提交\n');

await test('没抓过的作者，增量也按全量走', () => {
  assert.equal(resolveMode('incremental', ''), 'full', '没有 last_sync 就没有「增量」可言');
  assert.equal(resolveMode('incremental', '2026-12-01T00:00:00.000Z'), 'incremental');
  assert.equal(resolveMode('full', '2026-12-01T00:00:00.000Z'), 'full', '显式全量不该被 last_sync 改掉');
});

await test('跳过窗口：只看时间，没抓过的永不跳过', () => {
  const now = Date.parse('2026-12-01T12:00:00.000Z');
  assert.equal(shouldSkipArtist('', 24, now), false, '从没抓过的人被跳过，就永远抓不到了');
  assert.equal(shouldSkipArtist('2026-12-01T11:00:00.000Z', 24, now), true, '1 小时前抓过，在 24 小时窗口内');
  assert.equal(shouldSkipArtist('2026-11-30T11:00:00.000Z', 24, now), false, '25 小时前，窗口外');
  assert.equal(shouldSkipArtist('2026-12-01T11:00:00.000Z', 0, now), false, '0 表示不跳过');
  assert.equal(shouldSkipArtist('不是时间', 24, now), false, '认不出来的时间当没抓过');
});

await test('增量只挑库里还没有的作品号', () => {
  const pending = pickPendingIds(
    { illust: ['1', '2'], manga: ['3'], novel: ['4'] },
    new Set(['2', '4']),
  );
  assert.deepEqual(pending, { illust: ['1'], manga: ['3'], novel: [] });
});

await test('抓完才返回，中途停止一条都不给', async () => {
  const calls = [];
  const client = {
    async fetchUserWorkIds() {
      return { illust: ['1', '2', '3'], manga: [], novel: [] };
    },
    async fetchUserWorkDetails(artistId, kind, ids) {
      calls.push([kind, ids]);
      return ids.map((id) => ({ id, illustType: 0 }));
    },
  };
  const normalize = (raw, kind) => ({ pid: String(raw.id), type: kind });

  const result = await fetchArtistWorks(client, { artistId: '9', mode: 'full', normalize });
  assert.equal(result.records.length, 3);
  assert.equal(result.total, 3);
  assert.deepEqual(calls[0], ['illust', ['1', '2', '3']], '一批就够时不该拆成多次');

  // 停止：抓了第一批之后收到停止，抛出去而不是返回半份（100 个一批，150 个 ID = 两批）
  const many = Array.from({ length: 150 }, (_, i) => String(i + 1));
  const bigClient = {
    async fetchUserWorkIds() {
      return { illust: many, manga: [], novel: [] };
    },
    async fetchUserWorkDetails(artistId, kind, ids) {
      return ids.map((id) => ({ id, illustType: 0 }));
    },
  };
  let checks = 0;
  await assert.rejects(
    () =>
      fetchArtistWorks(bigClient, {
        artistId: '9',
        mode: 'full',
        normalize,
        shouldStop: () => {
          checks += 1;
          return checks >= 2; // 第一批照抓，第二批开始前停
        },
      }),
    (err) => err instanceof ArtistFetchStop,
  );
});

await test('详情一条都没回来时算失败，不写成「已抓完」', async () => {
  const client = {
    async fetchUserWorkIds() {
      return { illust: ['1', '2'], manga: [], novel: [] };
    },
    async fetchUserWorkDetails() {
      return [];
    },
  };
  await assert.rejects(
    () => fetchArtistWorks(client, { artistId: '9', mode: 'full', normalize: () => null }),
    /一条都没拿到/,
  );
});

await test('关注列表：整份替换，取关的人会消失', () => {
  const db = freshDb();
  inTransaction(db, () => replaceFollows(db, 'A', ['1', '2', '3']));
  assert.deepEqual(loadFollows(db, 'A').sort(), ['1', '2', '3']);

  inTransaction(db, () => replaceFollows(db, 'A', ['2', '3', '4']));
  assert.deepEqual(loadFollows(db, 'A').sort(), ['2', '3', '4'], '取关的 1 必须消失');

  assert.deepEqual(loadFollows(db, 'B'), [], '关注是按账号分开的');
  db.close();
});

await test('关注最后同步时间记在 meta 里', () => {
  const db = freshDb();
  assert.equal(readMetaValue(db, 'follows:A'), '');
  writeMetaValue(db, 'follows:A', '2026-12-01T12:00:00.000Z');
  assert.equal(readMetaValue(db, 'follows:A'), '2026-12-01T12:00:00.000Z');
  writeMetaValue(db, 'follows:A', '2026-12-02T12:00:00.000Z');
  assert.equal(readMetaValue(db, 'follows:A'), '2026-12-02T12:00:00.000Z', '同一个键要覆盖而不是插两条');
  db.close();
});

await test('未收藏的作品：loadLooseArtworks 只挑没有收藏行的那批', () => {
  const db = freshDb();
  const writer = createWriter(db);
  inTransaction(db, () => {
    writer.record({ pid: '1', title: '收藏了的' }, { account: 'A', source: 'illustPublic' });
    writer.artwork({ pid: '2', title: '只抓了作品' });
    writer.record({ pid: '3', title: '别人收藏的' }, { account: 'B', source: 'illustPrivate' });
  });

  // 2 谁都没收藏，3 只有 B 收藏 —— 对 A 来说这两条都算「没收藏」
  const loose = loadLooseArtworks(db, 'A');
  assert.deepEqual(loose.map((r) => r.pid), ['2', '3'], '只算这个账号没收藏的');
  assert.equal(loose[0].source, undefined, '没有来源，界面据此画空心红心');
  assert.equal(loose[0].title, '只抓了作品');

  assert.deepEqual(loadLooseArtworks(db, 'B').map((r) => r.pid), ['1', '2'], '各账号各算各的');
  db.close();
});

await test('书架上的 pid：bookmarkedPids 认 removed 标记，取消收藏的不算', () => {
  const db = freshDb();
  const writer = createWriter(db);
  inTransaction(db, () => {
    writer.record({ pid: '1', title: '还收藏着' }, { account: 'A', source: 'illustPublic' });
    writer.record({ pid: '2', title: '取消收藏了', removed: 'yes' }, { account: 'A', source: 'illustPublic' });
    writer.record({ pid: '3', title: 'B 收藏的' }, { account: 'B', source: 'illustPublic' });
    writer.artwork({ pid: '4', title: '只抓了作品' });
  });

  const pids = bookmarkedPids(db, 'A');
  assert.deepEqual([...pids].sort(), ['1'], 'removed: yes 那行还在表里，但已经不算收藏');
  assert.deepEqual([...bookmarkedPids(db, 'B')], ['3'], '各账号各算各的');
  assert.equal(bookmarkedPids(db, '没人').size, 0, '没这个账号就是空集，不是报错');
  db.close();
});

await test('原图尺寸：按页记一份账，重下覆盖而不累加，0 字节不记', () => {
  const db = freshDb();
  recordPageOrigSize(db, '1', 0, 1000);
  recordPageOrigSize(db, '1', 0, 1200); // 同一页重新下载：覆盖，不是相加
  recordPageOrigSize(db, '1', 1, 500);
  recordPageOrigSize(db, '2', 0, 0); // 半截文件不给分母
  recordPageOrigSize(db, '3', 0, -5);
  // 动图：一包 zip 一行，用 UGOIRA_ORIG_PAGE 占位
  recordPageOrigSize(db, '9', UGOIRA_ORIG_PAGE, 5000);

  const sizes = loadPageOrigSizes(db);
  assert.equal(sizes.get('1_p0'), 1200, '后写的那个数才算数');
  assert.equal(sizes.get('1_p1'), 500);
  assert.equal(sizes.get('9_ugoira'), 5000, '动图那行的键是 pid_ugoira，和媒体索引一致');
  assert.equal(sizes.has('2_p0'), false, '0 字节不算量过');
  assert.equal(sizes.has('3_p0'), false, '负数也不记');
  assert.equal(sizes.size, 3);

  // 键的形状必须和磁盘扫描出来的 `pid_pN` 一致，否则压缩率那两本账对不上
  assert.deepEqual([...sizes.keys()].sort(), ['1_p0', '1_p1', '9_ugoira']);
  // 单页查询：详情面板在原图删掉之后靠它继续报大小
  assert.equal(loadPageOrigSize(db, '1', 0), 1200);
  assert.equal(loadPageOrigSize(db, '9', UGOIRA_ORIG_PAGE), 5000);
  assert.equal(loadPageOrigSize(db, '2', 0), null, '没记过的页是 null，不是 0');
  db.close();
});

await test('抓完作者增量进池：loadLooseByArtist 只给这一位、这个账号没收藏的作品', () => {
  const db = freshDb();
  const writer = createWriter(db);
  inTransaction(db, () => {
    writer.artwork({ pid: '1', title: '作者 X 没收藏', author_id: 'X' });
    writer.artwork({ pid: '2', title: '作者 X 被 A 收藏', author_id: 'X' });
    writer.artwork({ pid: '3', title: '作者 Y 没收藏', author_id: 'Y' });
    writer.record({ pid: '2', title: '作者 X 被 A 收藏' }, { account: 'A', source: 'illustPublic' });
  });

  // 形状要和 loadLooseArtworks 一致，才能直接灌进 state.looseRecords
  const byArtist = loadLooseByArtist(db, 'A', 'X');
  const full = loadLooseArtworks(db, 'A');
  assert.deepEqual(byArtist.map((r) => r.pid), ['1'], '只算这位作者、且只算 A 没收藏的');
  assert.deepEqual(Object.keys(byArtist[0]).sort(), Object.keys(full.find((r) => r.pid === '1')).sort(), '字段形状与全量加载一致');
  assert.equal(byArtist[0].source, undefined, '未收藏的作品没有来源');
  assert.deepEqual(loadLooseByArtist(db, 'B', 'X').map((r) => r.pid), ['1', '2'], '别的账号看到的未收藏集合不同');
  db.close();
});

await test('搜索 date:：按 +09:00 的区间比较（published 是毫秒）', () => {
  const at = (iso) => Date.parse(iso);
  const hit = (published, expr) => matchQuery(compileQuery(expr), { pid: '1', published });

  assert.equal(hit(at('2023-05-11T00:00:00+09:00'), 'date:2023-05-11'), true, '当天零点算在内');
  assert.equal(hit(at('2023-05-11T23:59:59+09:00'), 'date:2023-05-11'), true, '当天最后一秒也算');
  assert.equal(hit(at('2023-05-12T00:00:00+09:00'), 'date:2023-05-11'), false, '次日零点不算');

  assert.equal(hit(at('2023-01-01T00:00:00+09:00'), 'date:2023'), true, '年初算在内');
  assert.equal(hit(at('2024-01-01T00:00:00+09:00'), 'date:2023'), false, '次年零点出界');
  assert.equal(hit(at('2023-06-01T00:00:00+09:00'), 'date:2023-05'), false, '次月零点出界');

  assert.equal(hit(at('2023-01-01T12:00:00+09:00'), 'date:>2023-01-01'), false, '> 不含当天');
  assert.equal(hit(at('2023-01-02T00:00:00+09:00'), 'date:>2023-01-01'), true, '> 从次日零点起');
  assert.equal(hit(at('2023-01-01T00:00:00+09:00'), 'date:>=2023-01-01'), true, '>= 含当天');
  assert.equal(hit(at('2022-12-31T23:59:59+09:00'), 'date:<2023-01-01'), true);
  assert.equal(hit(at('2023-01-01T00:00:00+09:00'), 'date:<2023-01-01'), false, '< 不含当天');
  assert.equal(hit(at('2023-01-01T23:59:59+09:00'), 'date:<=2023-01-01'), true, '<= 含当天');

  assert.equal(hit(at('2022-12-31T00:00:00+09:00'), 'date:2020..2022'), true, '闭区间含右端');
  assert.equal(hit(at('2023-01-01T00:00:00+09:00'), 'date:2020..2022'), false, '右端之外');
  assert.equal(hit(at('2019-12-31T00:00:00+09:00'), 'date:2020..2022'), false, '左端之外');

  assert.equal(hit(undefined, 'date:2023'), false, '没有日期不匹配');
  assert.equal(hit(at('1970-01-01T00:00:00+09:00'), 'date:1970'), true, '1970 占位仍能按年命中');
});
await test('排序：发布日期正倒序、缺日期沉底、收藏序号两档不变', () => {
  const list = [
    { pid: '3', id: 30, published: Date.parse('2024-05-01T10:00:00+09:00') },
    { pid: '1', id: 10, published: Date.parse('2022-01-01T00:00:00+09:00') },
    { pid: '4', id: 40, published: '' },
    { pid: '2', id: 20, published: Date.parse('2023-03-02T09:00:00+09:00') },
  ];
  assert.deepEqual(orderRecords(list, 'asc').map((r) => r.pid), ['1', '2', '3', '4'], 'asc 按收藏序号升序');
  assert.deepEqual(orderRecords(list, 'desc').map((r) => r.pid), ['4', '3', '2', '1'], 'desc 按收藏序号降序');
  assert.deepEqual(orderRecords(list, 'pubAsc').map((r) => r.pid), ['1', '2', '3', '4'], '发布日期旧→新，缺日期排末尾');
  assert.deepEqual(orderRecords(list, 'pubDesc').map((r) => r.pid), ['3', '2', '1', '4'], '发布日期新→旧，缺日期仍排末尾');

  // 同一时刻的作品按 pid 兜底，避免分页之间顺序漂移
  const tie = [
    { pid: '9', published: Date.parse('2024-01-01T00:00:00+09:00') },
    { pid: '5', published: Date.parse('2024-01-01T00:00:00+09:00') },
  ];
  assert.deepEqual(orderRecords(tie, 'pubDesc').map((r) => r.pid), ['5', '9'], '同日作品按 pid 升序兜底，顺序稳定');
  assert.deepEqual(orderRecords(list, 'unknown').map((r) => r.pid), ['1', '2', '3', '4'], '未知档位回落到收藏序号升序');
});

await test('最近浏览：按最后查看时间倒序，没看过的一律剔除', () => {
  const list = [
    { pid: '1', last_viewed: 1000 },
    { pid: '2' },
    { pid: '3', last_viewed: 3000 },
    { pid: '4', last_viewed: 2000 },
    { pid: '5', last_viewed: 3000 },
  ];
  assert.deepEqual(orderRecords(list, 'recent').map((r) => r.pid), ['5', '3', '4', '1'],
    '时间新的在前；同一时刻按 pid 降序兜底');
  assert.deepEqual(orderRecords(list, 'recent').map((r) => r.pid).includes('2'), false,
    '从没打开过的作品不进这一档');
});

await test('随机排序：同种子同顺序，异种子不同', () => {
  const list = Array.from({ length: 20 }, (_, i) => ({ pid: String(i) }));
  const a = seededShuffle(list, 42).map((r) => r.pid);
  const b = seededShuffle(list, 42).map((r) => r.pid);
  const c = seededShuffle(list, 43).map((r) => r.pid);
  assert.deepEqual(a, b, '同种子必须洗出同一顺序，否则翻页会重复/漏项');
  assert.notDeepEqual(a, c, '不同种子应当不同');
  assert.deepEqual(new Set(a), new Set(list.map((r) => r.pid)), '洗牌不丢不重');
  assert.notEqual(list.map((r) => r.pid).join(','), a.join(','), '确实打乱了');
});

await test('待办重排：老队列页提到队头后页码仍是升序（第 19 条）', () => {
  const task = (pid, page) => ({ key: `${pid}#${page}`, pid, page, lane: 'normal' });

  const pending = [task('A', 0), task('A', 1), task('B', 0), task('A', 2), task('A', 3), task('B', 1)];
  // enqueuePages 在按键页升序的循环里收集，天然也是升序
  const promoted = [pending[0], pending[1], pending[3], pending[4]];

  const moving = new Set(promoted);
  assert.equal(spliceOut(pending, moving), 4, '四条都从普通车道摘掉');
  assert.deepEqual(pending.map((t) => t.key), ['B#0', 'B#1'], '别的作品留在原地、顺序不变');

  const fast = [];
  insertBatch(fast, mergeHeadPages([], promoted, ['A']), true);
  assert.deepEqual(fast.map((t) => t.page), [0, 1, 2, 3], '快速车道里 A 的页码必须是 0→3，不能倒过来');
});

await test('待办重排：新缺页与提升上来的老页合成一批', () => {
  const task = (pid, page) => ({ key: `${pid}#${page}`, pid, page });
  const promoted = [task('A', 1), task('A', 3)];
  const batch = [task('A', 0), task('A', 2)]; // 这次新排进来的缺页

  const merged = mergeHeadPages(batch, promoted, ['A']);
  assert.deepEqual(merged.map((t) => t.page), [0, 1, 2, 3], '两段拼成一段升序');
  assert.equal(new Set(merged).size, 4, '同一个任务只出现一次');

  // 多个作品一起排队时，按调用参数里的先后分组，组内页码升序
  const twoWorks = mergeHeadPages([task('B', 0)], [task('A', 1), task('A', 0)], ['A', 'B']);
  assert.deepEqual(twoWorks.map((t) => t.key), ['A#0', 'A#1', 'B#0'], '作品先后按入参，组内按页码');
});

await test('待办重排：insertBatch 插到队头时保持批内顺序', () => {
  const list = ['x', 'y'];
  insertBatch(list, ['a', 'b', 'c'], true);
  assert.deepEqual(list, ['a', 'b', 'c', 'x', 'y'], '整批插到最前面且不反过来');
  insertBatch(list, ['d'], false);
  assert.deepEqual(list, ['a', 'b', 'c', 'x', 'y', 'd'], '不进队头就追加到末尾');
});

await test('到期作者：排除没抓过 / 没排期的，按到期时间升序', () => {
  const now = Date.parse('2026-12-03T00:00:00.000Z');
  const rows = [
    { artist_id: '1', last_sync: '2026-11-01T00:00:00.000Z', next_check_at: '2026-12-02T00:00:00.000Z' },
    { artist_id: '2', last_sync: '2026-12-02T00:00:00.000Z', next_check_at: '2026-12-03T12:00:00.000Z' },
    { artist_id: '3', last_sync: '', next_check_at: '2020-01-01T00:00:00.000Z' },
    { artist_id: '4', last_sync: '2026-11-01T00:00:00.000Z', next_check_at: '' },
    { artist_id: '5', last_sync: '2026-11-01T00:00:00.000Z', next_check_at: '2026-12-01T00:00:00.000Z' },
    { artist_id: '0', last_sync: '2026-11-01T00:00:00.000Z', next_check_at: '2026-12-01T00:00:00.000Z' },
  ];

  assert.deepEqual(
    dueArtists(rows, { now }).map((item) => item.id),
    ['5', '1'],
    '未到期的、没抓过的、没排期的、占位 0 都不进队列；早到期的排前面',
  );
  assert.deepEqual(dueArtists([], { now }), [], '空表返回空');
});

await test('单实例锁：同一个名字只能被一个进程抢到', async () => {
  const name = `PERView-selftest-${process.pid}`;
  const first = await acquireInstanceLock({ name });
  assert.equal(first.ok, true, '第一次应该抢到');
  first.setPort(7799);

  const second = await acquireInstanceLock({ name });
  assert.equal(second.ok, false, '第二次应该抢不到');
  assert.equal(second.info?.pid, process.pid, '能问出占用者是谁');
  assert.equal(second.info?.port, 7799, '占用者的端口也带回来');

  first.close();
  await new Promise((resolve) => setTimeout(resolve, 80));
  const third = await acquireInstanceLock({ name });
  assert.equal(third.ok, true, '释放之后可以再抢');
  third.close();
});

await test('单实例锁：提示语说清楚谁在跑、怎么办', () => {
  const text = formatBusyMessage({ pid: 4321, port: 7788, startedAt: '2026-12-03T01:00:00.000Z' });
  assert.match(text, /4321/, '带上 PID');
  assert.match(text, /7788/, '带上端口');
  assert.match(text, /退出/, '告诉用户去托盘退出');
  assert.match(formatBusyMessage(null), /另一个进程/, '拿不到信息时也有话说');
});

await test('单实例锁：Windows 走命名管道，别的平台走 socket 文件', () => {
  assert.equal(lockTarget('x', { platform: 'win32' }), '\\\\.\\pipe\\x');
  assert.ok(lockTarget('x', { platform: 'linux' }).endsWith('x.sock'), 'unix 平台用 .sock');
});

console.log('\n小说封面 —— 列表里的 url 是封面，取 master 档\n');

await test('封面地址：去掉 CDN 缩放档，留下 master', () => {
  assert.equal(
    novelCoverUrl('https://i.pximg.net/c/600x600/novel-cover-master/img/2025/05/12/17/36/50/ci1_ab_master1200.jpg'),
    'https://i.pximg.net/novel-cover-master/img/2025/05/12/17/36/50/ci1_ab_master1200.jpg',
    '600x600 只是缩放档，下载要原图',
  );
  assert.equal(
    novelCoverUrl('https://i.pximg.net/c/240x240/novel-cover-master/img/x.jpg'),
    'https://i.pximg.net/novel-cover-master/img/x.jpg',
    '别的档位同样剥掉',
  );
  assert.equal(
    novelCoverUrl('https://i.pximg.net/novel-cover-master/img/x.jpg'),
    'https://i.pximg.net/novel-cover-master/img/x.jpg',
    '本来就是 master 时原样返回',
  );
});

await test('封面地址：不是 novel-cover 的一律当没有', () => {
  assert.equal(novelCoverUrl(''), '', '空值');
  assert.equal(novelCoverUrl(null), '', 'null');
  assert.equal(novelCoverUrl('https://i.pximg.net/c/600x600/img-master/img/x.jpg'), '', '插画图不是封面');
  assert.equal(novelCoverUrl('https://example.com/x.jpg'), '', '站外地址');
  assert.equal(novelCoverUrl('https://www.pixiv.net/novel/show.php?id=1'), '', '作品页地址');
});

console.log('\n分享到 Telegram —— 页码、文案与分享记录\n');

await test('页码：不传就是前 10 页，传了按 1 基转 0 基', () => {
  const quick25 = Array.from({ length: 10 }, (_, i) => i);
  assert.deepEqual(normalizePages(undefined, 25), quick25, '25 页默认发前 10 页');
  assert.deepEqual(normalizePages(undefined, 3), [0, 1, 2], '不足 10 页就全发');
  assert.deepEqual(normalizePages([2, 3], 10), [1, 2], '1 基页码转成 0 基索引');
  assert.deepEqual(normalizePages([10, 9, 8], 10), [7, 8, 9], '去重并升序');
  assert.deepEqual(normalizePages([], 10), quick25, '空数组按「没指定」处理');
  // 传了页码但一个都不合法 = 调用方算错了，必须报错，不能悄悄退回「前 10 页」
  assert.throws(() => normalizePages([0, 11], 10), /没有可分享的页码/, '全是非法页码要报错');
});

await test('文案：没发出去的页数写进折叠块', () => {
  const record = { pid: '1', type: 'illust', title: '标题', author: '作者', author_id: '2' };
  const partial = buildCaption(record, { omitted: 88 });
  assert.ok(partial.includes('<blockquote expandable>'), '有折叠块');
  assert.ok(partial.includes('另有 88 页未分享'), '带「另有 N 页未分享」');

  const full = buildCaption(record);
  assert.ok(!full.includes('未分享'), '发全了不提这句');
  assert.ok(full.includes('https://www.pixiv.net/artworks/1'), '标题指向作品页');
});

await test('频道地址：三种写法与本地换算', () => {
  assert.equal(parseChannel('@some_channel'), '@some_channel', '公开频道原样');
  assert.equal(parseChannel('-1001234567890'), '-1001234567890', '负号 id 原样');
  assert.equal(parseChannel('https://t.me/c/1234567890/17'), '-1001234567890', '私有链接补 -100');
  assert.equal(parseChannel('https://t.me/some_channel'), '@some_channel', '公开链接取用户名');
  assert.equal(parseChannel('随便写的'), null, '看不懂就 null');
  assert.equal(parseChannel(''), null, '空串 null');
});

await test('分享记录：追加不覆盖、取最近一次、按账号隔离', () => {
  const db = freshDb();
  assert.equal(lastShare(db, 'A', '1'), null, '没分享过返回 null');

  logShare(db, { account: 'A', pid: '1', at: 1000, target: '@chan_x', pages: [1, 2], sent: 2, omitted: 0 });
  logShare(db, { account: 'A', pid: '1', at: 2000, target: '@chan_y', pages: [3], sent: 1, omitted: 1 });

  const last = lastShare(db, 'A', '1');
  assert.equal(last.at, 2000, '取时间最近的一条');
  assert.equal(last.target, '@chan_y', '记下了分享目标');
  assert.deepEqual(last.pages, [3], '记下了页码');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM share_log').get().c, 2, '两次都在，不是覆盖');
  assert.equal(lastShare(db, 'B', '1'), null, '别的账号看不到');
  db.close();
});

await test('字符串池：只复用实例，不改变任何值', () => {
  const pool = createStringPool();
  const a = pool('初音ミク');
  const b = pool('初音ミク');
  assert.equal(a, b, '同一个标签拿到等值的字符串');
  assert.equal(a, '初音ミク', '值没变');
  assert.equal(typeof a, 'string', '仍然是字符串');

  // 关键保证：字符串是原始值，池化不影响任何按值比较的语义
  assert.equal(new Set([a, '初音ミク']).size, 1, 'Set 仍然按值去重');
  assert.equal(new Map([[a, 1]]).get('初音ミク'), 1, 'Map 键仍然按值命中');
  assert.deepEqual([a, 'p'].sort(), ['p', '初音ミク'].sort(), '排序结果不变');

  // 空串和非字符串原样返回，不做任何转换
  assert.equal(pool(''), '', '空串原样');
  assert.equal(pool(null), null, 'null 原样');
  assert.equal(pool(undefined), undefined, 'undefined 原样');
  assert.equal(pool(42), 42, '数字原样');
});

await test('读库：标签解析后仍与原文等值（池化不影响 toRecord）', () => {
  const row = {
    pid: '1', type: 'illust', author: '某某', author_id: '9',
    tags: '["初音ミク","オリジナル","初音ミク"]',
    bookmark_tags: '["收藏用"]',
  };
  const record = toRecord(row, row);
  assert.deepEqual(record.tags, ['初音ミク', 'オリジナル', '初音ミク'], '标签逐项等值');
  assert.deepEqual(record.bookmark_tags, ['收藏用'], '收藏标签逐项等值');
  assert.equal(record.author, '某某', '作者名等值');
  assert.equal(record.type, 'illust', '类型等值');
  assert.equal(record.pid, '1', 'pid 等值');
});

console.log('\n数据库整理 —— VACUUM 能回收多少（纯算术）\n');

await test('预估：重建后体积 = 内容 × 1.132，向上取整到整页', () => {
  // 100 MB 内容 → 113.2 MB → 按 4096 取整
  const payload = 100 * 1024 * 1024;
  const est = estimateVacuumSize({ payloadBytes: payload, pageCount: 30000, pageSize: 4096 });
  const expectedPages = Math.ceil((payload * VACUUM_FILL_RATIO) / 4096);
  assert.equal(est.afterBytes, expectedPages * 4096, '重建后按整页取整');
  assert.ok(est.afterBytes % 4096 === 0, '一定是整数页');
});

await test('预估：回收量 = 当前页数 × 页大小 − 重建后体积', () => {
  const payload = 100 * 1024 * 1024;
  const pageCount = 30000;
  const est = estimateVacuumSize({ payloadBytes: payload, pageCount, pageSize: 4096 });
  assert.equal(est.reclaimBytes, pageCount * 4096 - est.afterBytes, '两者之差');
  assert.ok(est.reclaimBytes > 0, '空了一半的库应该算得出可回收');
});

await test('预估：库已经很紧时回收量夹到 0，不报负数', () => {
  // 内容占满、页数正好等于内容所需 —— 估出来的重建体积可能比现在还大
  const payload = 100 * 1024 * 1024;
  const tightPages = Math.ceil((payload * VACUUM_FILL_RATIO) / 4096);
  const est = estimateVacuumSize({ payloadBytes: payload, pageCount: tightPages, pageSize: 4096 });
  assert.equal(est.reclaimBytes, 0, '不报负数');
});

await test('预估：空库 / 量不到内容时返回 null，交给调用方退回空闲页口径', () => {
  assert.equal(estimateVacuumSize({ payloadBytes: 0, pageCount: 100, pageSize: 4096 }), null, '内容为 0');
  assert.equal(estimateVacuumSize({ payloadBytes: -1, pageCount: 100, pageSize: 4096 }), null, '内容为负');
  assert.equal(estimateVacuumSize({ payloadBytes: 1024, pageCount: 0, pageSize: 4096 }), null, '页数为 0');
  assert.equal(estimateVacuumSize({ payloadBytes: NaN, pageCount: 100, pageSize: 4096 }), null, '内容不是数字');
  assert.equal(estimateVacuumSize(), null, '什么都不传');
});

await test('预估：系数确实大于 1（B 树不可能 100% 填满）', () => {
  assert.ok(VACUUM_FILL_RATIO > 1, '重建后一定比纯内容大');
  assert.ok(VACUUM_FILL_RATIO < 1.5, '也不该离谱到大一半');
});

await test('预估：实测过的三个删除档位都对得上（用真实 payload 反推）', () => {
  // 这几个数是 190.7 MB 的库删掉 2% / 10% / 30% 行之后 VACUUM 的真实结果，
  // 单位 MB。误差超过 1 MB 说明系数被改坏了。
  const cases = [
    { payloadMB: 165.2, actualAfterMB: 187.1 },
    { payloadMB: 152.0, actualAfterMB: 172.0 },
    { payloadMB: 118.9, actualAfterMB: 134.6 },
  ];
  for (const item of cases) {
    const est = estimateVacuumSize({
      payloadBytes: Math.round(item.payloadMB * 1024 * 1024),
      pageCount: 48831,
      pageSize: 4096,
    });
    const diffMB = Math.abs(est.afterBytes / 1024 / 1024 - item.actualAfterMB);
    assert.ok(diffMB < 1, `payload ${item.payloadMB}MB：预估 ${(est.afterBytes/1048576).toFixed(1)}MB vs 实测 ${item.actualAfterMB}MB，差 ${diffMB.toFixed(2)}MB`);
  }
});

await fs.rm(tempRoot, { recursive: true, force: true });

console.log(`\n${passed} 项通过${failures.length ? `，${failures.length} 项失败` : ''}`);