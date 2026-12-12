/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// 2026-12-12 评审用例。只调用库模块，用模拟分页和独立的临时库。
// 结果对照建议的不变量，未满足项不代表脚本本身出错。--strict 供逐项修复后使用。
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { syncKind } from '../src/sync.mjs';
import { writeLocalBookmark } from '../src/bookmark-edit.mjs';
import { applyBookmarkTags } from '../src/bookmark-tags.mjs';
import { createLiveDocs } from '../src/live-docs.mjs';
import { createTagIndex } from '../src/tag-index.mjs';
import { haystackOf } from '../src/query.mjs';
import { applyDelta, clearTranslation, createWriter, loadRecords, openDb } from '../src/db.mjs';
import { createGuard } from '../src/guard.mjs';
import { createMediaStore } from '../server/media.mjs';

let count = 0;
let differences = 0;
function compare(label, actual, expected) {
  count++;
  const ok = isDeepStrictEqual(actual, expected);
  if (!ok) differences++;
  console.log(ok ? '符合' : '差异', label, '实际', actual, '期望', expected);
}

const source = 'illustPublic';
const account = '100';
const record = (pid) => ({ pid, id: 1000 + Number(pid), bid: 1000 + Number(pid), type: 'illust' });
function sync(records, ids, options = {}) {
  const client = {
    async fetchBookmarkPage(kind, offset, { limit }) {
      const items = ids.slice(offset, offset + limit).map((pid) => ({
        item: { id: pid, userId: '99', title: 'fixture' },
        bookmark: { id: String(record(pid).bid), private: false },
      }));
      return { total: ids.length, items };
    },
  };
  return syncKind(client, { records, kind: 'illust', limit: 10, label: 'fixture', ...options });
}

async function checkSync() {
  const old = { ...record('1'), id: 7, bid: 7 };
  await sync([old], ['1'], { dryRun: true });
  compare('S1 预演保留原 id 和 bid', [old.id, old.bid], [7, 7]);

  const history = { ...record('2'), removed: 'yes' };
  const result = await sync([record('1'), history], ['1'], { full: true });
  compare('S2 已取消的作品不重复计入新增移除', result.removed.length, 0);

  let marked = [];
  try {
    await sync(['1', '2', '3'].map(record), ['3', '2', '1'], {
      full: true, maxPages: 1, limit: 2,
      commit: (rows) => { marked = rows.filter((r) => r.removed).map((r) => r.pid); },
    });
  } catch (err) {
    if (err.name !== 'SyncAbort') throw err;
  }
  compare('S3 截断的全量不标记未访问页', marked, []);

  let after;
  await sync([{ ...record('3'), last_viewed: 123, bookmark_tags: ['8/10'] }], ['3'], {
    full: true, commit: (rows) => { after = rows[0]; },
  });
  compare('S4 列表刷新保留最近浏览时间', after.last_viewed, 123);
  compare('S5 独立的标签同步尚未成功时保留原评分', after.bookmark_tags, ['8/10']);

  const docs = createLiveDocs({ save() {} });
  try {
    docs.register(source, { records: [record('4')] });
    docs.register('illustPrivate', { records: [] });
    const moved = await writeLocalBookmark({
      docs, kind: 'illust', pid: '4', source, isPrivate: true, tags: [],
    });
    compare('S6 改可见性保留已知的远端 bid', moved.record.bid, 1004);
  } finally {
    docs.stop();
  }
}

async function checkTags() {
  const index = createTagIndex();
  const item = { pid: '5', tags: ['Cat'], bookmark_tags: ['cat'] };
  index.rebuild([item]);
  index.update(item.pid, item.bookmark_tags, []);
  const incremental = index.search('cat').has(5);
  index.rebuild([{ ...item, bookmark_tags: [] }]);
  compare('T1 去掉同名收藏标签后，增量索引与重建一致', incremental, index.search('cat').has(5));

  const cached = { pid: '6', bookmark_tags: ['old'] };
  haystackOf(cached);
  await applyBookmarkTags([cached], new Map([['6', ['new']]]));
  index.rebuild([cached]);
  compare('T2 批量换标签并重建倒排后，普通搜索命中新词', haystackOf(cached).includes('new'), true);
}

async function checkPersistence(dir) {
  const db = openDb(path.join(dir, 'fixture.db'), { create: true });
  try {
    const writer = createWriter(db);
    const translated = { ...record('7'), title_trans: 'translation', trans_hash: 'old' };
    writer.record(translated, { account, source });
    delete translated.title_trans;
    delete translated.trans_hash;
    applyDelta(db, { account, source, records: [translated], pids: new Set(['7']), writer });
    const read = () => loadRecords(db, account, [source]).get(source);
    compare('D1a 普通同步缺值保留译文', read()[0].title_trans, 'translation');
    clearTranslation(db, translated.pid);
    compare('D1 显式删除译文后重读', read()[0].title_trans, undefined);

    const media = createMediaStore(dir, { db });
    media.setCompressed('8', 0, { quality: 50, bytes: 100 });
    let error = '';
    try {
      media.setCompressed('8', 0, { quality: 50, bytes: 200 });
    } catch (err) {
      if (!err.message.includes('UNIQUE')) throw err;
      error = err.message;
    }
    const reloaded = createMediaStore(dir, { db });
    reloaded.load();
    compare('M1 同一质量再登记并重读字节数', error || reloaded.list()[0].avifVersions['50'].bytes, 200);

    // 模拟先删后重新收藏，首次删除写盘失败，下一次 touch 触发重试。
    const row = record('9');
    writer.record(row, { account, source });
    let failOnce = true;
    const docs = createLiveDocs({
      save(key, payload) {
        if (failOnce) {
          failOnce = false;
          throw new Error('模拟第一次写盘失败');
        }
        applyDelta(db, { ...payload, account, source: key, writer });
      },
    });
    try {
      const rows = read().filter((r) => r.pid !== row.pid);
      docs.register(source, { records: rows });
      await docs.remove(source, row.pid);
      rows.push(row);
      await docs.touch(source, { record: row });
      await docs.flushAll();
      compare('D2 删除失败后重加，同来源以最后意图为准', read().some((r) => r.pid === row.pid), true);
    } finally {
      docs.stop();
    }
  } finally {
    db.close();
  }
}

async function checkGuard(dir) {
  const statePath = path.join(dir, 'ledger.json');
  const prior = createGuard({ statePath });
  await prior.bump({ files: 1 });
  await prior.flush();
  const current = createGuard({ statePath });
  await current.load();
  await current.bump({ files: 1 });
  await current.refresh();
  compare('G1 重启后刷新状态不回退本次计数', current.status().daily.files, 2);
}

const dir = await mkdtemp(path.join(os.tmpdir(), 'PERView-review-'));
try {
  await checkSync();
  await checkTags();
  await checkPersistence(dir);
  await checkGuard(dir);
  console.log('共', count, '项，差异', differences, '项。详见 docs/REVIEW.md');
  if (process.argv.includes('--strict') && differences) process.exitCode = 1;
} finally {
  await rm(dir, { recursive: true, force: true });
}
