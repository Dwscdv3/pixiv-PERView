/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, stat, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { setImmediate as tick } from 'node:timers/promises';
import { createLiveDocs } from '../src/live-docs.mjs';
import { loadRecords, openDb, createWriter, clearTranslation, inTransaction, openReadOnly } from '../src/db.mjs';
import { createGuard } from '../src/guard.mjs';
import { createMediaStore } from '../server/media.mjs';
import { createCleanupPreview, protectedMedia, removePreviewed } from '../server/cleanup.mjs';
import { createArtworkRetry, createBookmarkQueue, createSessionGate, drainDocuments, reconcileSource } from '../server/session.mjs';
import { configFieldsForClient, publicConfig, readConfigFile } from '../server/config-editor.mjs';
import { missingFirst } from '../src/catalog-scope.mjs';
import { syncKind } from '../src/sync.mjs';
import { writeLocalBookmark } from '../src/bookmark-edit.mjs';

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'PERView-audit-'));
  const file = path.join(dir, 'fixture.db');
  const db = openDb(file, { create: true });
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, file, db, writer: createWriter(db) };
}

test('历史审计探针必须全部符合（只用临时库）', () => {
  execFileSync(process.execPath, ['docs/review-probes.mjs', '--strict'], {
    cwd: path.resolve(import.meta.dirname, '..'), windowsHide: true,
  });
});

test('共享文件清理保护其他账号、历史和失效项，预览只用一次，文件变更时拒绝', async (t) => {
  const { dir, db, writer } = await fixture(t);
  for (const account of ['A', 'B']) writer.record({ pid: '1' }, { account, source: 'public' });
  writer.record({ pid: '2' }, { account: 'B', source: 'private' });
  writer.record({ pid: '3', removed: 'yes' }, { account: 'A', source: 'public' });
  writer.artwork({ pid: '4', status: 'unavailable' });
  assert.deepEqual(protectedMedia(db), new Set(['1', '2', '3', '4']));
  const preview = createCleanupPreview();
  const file = path.join(dir, '5.txt');
  await writeFile(file, 'abc');
  const { size: bytes, mtimeMs, ino } = await stat(file);
  const token = preview.publish('A', new Map([['5', [{ path: file, bytes, mtimeMs, ino }]]]));
  assert.throws(() => preview.take('B', token));
  const [target] = preview.take('A', token);
  assert.throws(() => preview.take('A', token));
  writer.record({ pid: '5' }, { account: 'B', source: 'private' });
  assert.throws(() => removePreviewed(target, ({ pid }) => protectedMedia(db).has(pid), assert.fail));
  await writeFile(file, 'changed');
  assert.throws(() => removePreviewed(target, () => false, assert.fail));
  assert.equal(await readFile(file, 'utf8'), 'changed');
});

test('清理必须避开还在等待远端的编辑，同 PID 连续操作到最后一个结束才释放', async () => {
  const queue = createBookmarkQueue();
  let release;
  const first = queue.run('7', () => new Promise((resolve) => { release = resolve; }));
  const second = queue.run(7, async () => {
    assert.equal(queue.has('7'), true);
    throw new Error('remote');
  });
  await tick();
  assert.equal(queue.has(7), true);
  assert.equal(queue.has(8), false);
  release();
  await first;
  await assert.rejects(second, /remote/);
  assert.equal(queue.has('7'), false);
});

test('阻止跨账号交叉写入和并发切换，失败释放，配置补丁串行执行', async () => {
  const gate = createSessionGate(() => '');
  const wait = Promise.withResolvers();
  const refuse = () => 'busy';
  const editing = gate.run({}, () => wait.promise, refuse);
  assert.equal(await gate.run({ change: true }, assert.fail, refuse), 'busy');
  wait.resolve();
  await editing;
  await assert.rejects(gate.run({ change: true }, async () => {
    assert.equal(await gate.run({}, assert.fail, refuse), 'busy');
    assert.equal(await gate.run({ change: true }, assert.fail, refuse), 'busy');
    throw new Error('切号失败');
  }, refuse));
  const result = [];
  await Promise.all([1, 2].map((i) => gate.run({ config: true }, async () => {
    result.push(i);
    await tick();
    result.push(i);
  }, refuse)));
  assert.deepEqual(result, [1, 1, 2, 2]);
  assert.equal(gate.active, 0);
});

test('落盘排空等待在途，删除后重加和写失败不丢最后意图', async () => {
  const first = Promise.withResolvers();
  const saved = [];
  const docs = createLiveDocs({ save: async (_, payload) => {
    saved.push(payload);
    if (saved.length === 1) await first.promise;
  } });
  docs.register('s', { records: [] });
  void docs.remove('s', '1');
  await tick();
  const drain = drainDocuments(docs);
  assert.throws(() => docs.clear());
  void docs.touch('s', { pid: '1' });
  first.reject(new Error('故障'));
  await drain;
  assert.equal(saved.at(-1).deleted.size, 0);
  assert.ok(saved.at(-1).pids.has('1'));
  docs.clear();
  docs.stop();
  const bad = createLiveDocs({ save: () => { throw new Error('磁盘满'); } });
  bad.register('s');
  await bad.touch('s');
  await assert.rejects(drainDocuments(bad), /磁盘满/);
  assert.throws(() => bad.clear());
  bad.stop();
});

test('换源同步对齐四源和未收藏池，保留本地并发编辑', () => {
  const docs = createLiveDocs({ save() {} });
  docs.register('A', { records: [{ pid: '1' }, { pid: '2', bookmark_tags: ['edited'] }] });
  docs.register('B', { records: [{ pid: '3' }, { pid: '4' }] });
  const result = reconcileSource(docs, 'A', [{ pid: '2' }, { pid: '3' }, { pid: '4', removed: 'yes' },
    { pid: '5' }], new Set(['2', '5']), [{ pid: '3' }, { pid: '6' }]);
  assert.deepEqual(result.records, [{ pid: '3' }, { pid: '2', bookmark_tags: ['edited'] }]);
  assert.deepEqual(result.loose, [{ pid: '6' }]);
  assert.deepEqual(docs.recordsOf('B'), [{ pid: '4' }]);
  docs.stop();
});

test('作品层清空译文只改指定列，事务失败无部分写入', async (t) => {
  const { db, writer, file } = await fixture(t);
  writer.artwork({ pid: '1', title: 'title', title_trans: 'T', trans_model: 'test', desc_trans: 'D' });
  assert.throws(() => inTransaction(db, () => { clearTranslation(db, '1'); clearTranslation(db, '2'); }));
  assert.equal(db.prepare('SELECT title_trans FROM artworks').get().title_trans, 'T');
  clearTranslation(db, '1');
  const reader = openReadOnly(file);
  try {
    const row = reader.prepare('SELECT * FROM artworks').get();
    assert.equal(row.title, 'title');
    for (const key of ['title_trans', 'desc_trans', 'trans_hash', 'trans_model', 'trans_at']) assert.equal(row[key], null);
  } finally { reader.close(); }
});

test('守卫拒绝损坏账本，持久化并发计数，冷启动恢复禁令', async (t) => {
  const { dir } = await fixture(t);
  const statePath = path.join(dir, 'guard.json');
  await writeFile(statePath, '{');
  await assert.rejects(createGuard({ statePath }).load());
  await rm(statePath);
  const guard = createGuard({ statePath });
  await Promise.all(Array.from({ length: 24 }, () => guard.bump({ files: 1 })));
  await guard.flush();
  const disk = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(disk.daily.files, 24);
  await writeFile(statePath, JSON.stringify({ ...disk, daily: { ...disk.daily, files: -1 } }));
  await assert.rejects(createGuard({ statePath }).load(), /计数/);
  await writeFile(statePath, JSON.stringify({ ...disk, warnedAt: new Date().toISOString() }));
  const restarted = createGuard({ statePath });
  await restarted.load();
  await assert.rejects(restarted.assertAllowed(), { name: 'GuardTripped' });
});

test('媒体登记回滚与扫描故障不清空旧索引，第一张必须是页 0', async (t) => {
  const { dir, db } = await fixture(t);
  const root = path.join(dir, 'images');
  const store = createMediaStore(root, { db });
  store.setCompressed('1', 0, { quality: 50, bytes: 99 });
  db.exec("CREATE TRIGGER fail BEFORE UPDATE ON media_versions BEGIN SELECT RAISE(ABORT, 'test'); END");
  assert.throws(() => store.setCompressed('1', 0, { quality: 50, bytes: 100 }));
  await assert.rejects(store.rebuild());
  assert.equal(store.list()[0].avifVersions['50'].bytes, 99);
  await mkdir(path.join(root, 'orig'), { recursive: true });
  const scan = store.rebuild();
  store.setOriginal('2', 0, { ext: 'jpg', bytes: 80 });
  await assert.rejects(scan, /变动/);
  assert.equal(store.list().length, 2);
  const images = new Map([['1', { pages: new Set([1]) }]]);
  assert.ok(missingFirst({ pid: '1' }, images));
  assert.ok(!missingFirst({ pid: '2', type: 'novel' }, images, () => true));
});

test('配置响应只出白名单，掩盖凭据且损坏的文件不可覆盖', async (t) => {
  const { dir } = await fixture(t);
  const synthetic = { cookie: 'fixture-secret', proxy: 'http://fixture-secret@example.org',
    ai: { apiKey: 'fixture-secret' }, telegram: { token: 'fixture-secret' }, launch: { port: 7788 } };
  assert.equal(publicConfig(synthetic).launch.port, 7788);
  assert.ok(!JSON.stringify([publicConfig(synthetic), configFieldsForClient(synthetic)]).includes('fixture-secret'));
  const config = path.join(dir, 'config.json');
  await writeFile(config, '{');
  await assert.rejects(readConfigFile(config));
});

test('散作写入失败保留重试，退出前读取最新内容，不复活已删除译文', async () => {
  const original = { pid: '3', title_trans: 'old' };
  let current = original;
  let failed = true;
  let saved;
  const pending = createArtworkRetry((row) => {
    if (failed) throw new Error('busy');
    saved = row;
  }, () => current);
  const docs = createLiveDocs({ save() {} });
  assert.equal(pending.save(original), false);
  await assert.rejects(drainDocuments(docs, pending), /busy/);
  current = { pid: '3' };
  failed = false;
  await drainDocuments(docs, pending);
  assert.equal(saved, current);
  docs.stop();
});

test('临时收藏号跨连接可识别，首次确认保留评分，之后真实重收仍能识别', async (t) => {
  const { writer, file } = await fixture(t);
  const docs = createLiveDocs({ save() {} });
  const source = 'illustPublic';
  const owner = { account: '17', source };
  docs.register(source, { records: [] });
  const { record } = await writeLocalBookmark({
    docs, kind: 'illust', pid: '7', tags: ['8/10'], isPrivate: false, source, seed: { type: 'illust' },
  });
  await drainDocuments(docs);
  docs.stop();
  writer.record(record, owner);
  function read() {
    const db = openReadOnly(file);
    try { return loadRecords(db, owner.account).get(source)[0]; }
    finally { db.close(); }
  }
  assert.equal(read().pending_bid, true);
  for (const bid of [700, 701]) {
    const result = await syncKind({
      async fetchBookmarkPage() {
        return { total: 1, items: [{ item: { id: '7', userId: '5', title: 'test' }, bookmark: { id: String(bid) } }] };
      },
    }, {
      records: [read()], kind: 'illust', priorMaxBid: 500, label: 'test',
      commit: ([row]) => writer.record(row, owner),
    });
    const row = read();
    assert.equal(row.bid, bid);
    assert.equal(row.pending_bid, undefined);
    assert.equal(result.recollected.length, bid === 700 ? 0 : 1);
    assert.deepEqual(row.bookmark_tags, bid === 700 ? ['8/10'] : undefined);
  }
});

test('迁移期间导入失败会回滚版本、索引和数据', async (t) => {
  const { db, file } = await fixture(t);
  db.exec('PRAGMA user_version=16; CREATE INDEX media_files_pid ON media_files(pid)');
  assert.throws(() => openDb(file, { onUpgrade(candidate) {
    createWriter(candidate).record({ pid: '3', type: 'illust' }, { account: '1', source: 'illustPublic' });
    throw new Error('failed');
  } }), /failed/);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 16);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name='media_files_pid'").get());
  assert.equal(db.prepare('SELECT count(*) AS n FROM bookmarks').get().n, 0);
  openDb(file).close();
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 19);
  db.exec('PRAGMA user_version=20');
  assert.throws(() => openDb(file), /匹配的新版/);
});

test('独立命令行初始化、导入、只读校验与末来源损坏保护', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'PERView-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const folder of ['src', 'server', 'tools']) await mkdir(path.join(root, folder));
  const files = ['accounts', 'time', 'intern', 'db'].map((name) => 'src/' + name + '.mjs');
  for (const name of [...files, 'server/instance-lock.mjs', 'tools/migrate-sqlite.mjs']) {
    const source = await readFile(new URL('../' + name, import.meta.url), 'utf8');
    await writeFile(path.join(root, name), source.replace("'PERView-backend'", JSON.stringify(path.basename(root))));
  }
  const run = (arg, ok) => {
    const p = spawnSync(process.execPath, ['tools/migrate-sqlite.mjs', arg], {
      cwd: root, encoding: 'utf8', windowsHide: true, timeout: 12000,
    });
    assert.equal(p.error, undefined);
    assert.equal(p.status === 0, ok, p.stderr || p.stdout);
  };
  run('--init', true);
  run('--init', false);
  run('--verify', false);
  let file;
  for (const [i, suffix] of ['illust', 'illust-private', 'novel', 'novel-private'].entries()) {
    file = path.join(root, 'data', 'bookmarks-' + suffix + '.json');
    await writeFile(file, JSON.stringify([{ pid: String(i + 1), id: i + 1, type: suffix.split('-')[0] }]));
  }
  run('--rebuild', true);
  run('--verify', true);
  const db = path.join(root, 'data', 'PERView.db');
  const before = await readFile(db);
  for (const invalid of ['{', '{}', '[null]', '[{"pid":"8","published":"bad-date"}]']) {
    await writeFile(file, invalid);
    run('--rebuild', false);
    assert.ok((await readFile(db)).equals(before));
  }
});
