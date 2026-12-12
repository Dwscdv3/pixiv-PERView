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
 * 把 data/ 里的收藏 JSON 导入 `data/PERView.db`。
 *
 * 用法（**手动跑，不接在启动流程里**）：
 *
 *   node tools/migrate-sqlite.mjs            首次导入（库里有数据时会拒绝）
 *   node tools/migrate-sqlite.mjs --init      仅新建空库，拒绝已有路径
 *   node tools/migrate-sqlite.mjs --force     明知会覆盖也照做
 *   node tools/migrate-sqlite.mjs --rebuild   清空库后从头导入
 *   node tools/migrate-sqlite.mjs --verify    只校验，不写库
 *   node tools/migrate-sqlite.mjs --no-backup 跳过整份快照
 *
 * **只在「还没有库」的时候跑**。运行时已经切到数据库之后，库才是真相、
 * 这几份 JSON 只是迁移当时的历史快照 —— 再导一次等于把快照盖回去。
 *
 * 三条硬规矩：
 *   1. **原 JSON 一个字节都不改**。库里存一份，JSON 留在原地当历史快照；
 *      真要回滚，把库删了就行，没有「迁移完就不可逆」这回事。
 *   2. 可重复执行。作品层用 COALESCE 合并（新值缺字段时保留旧值，不会把
 *      别的账号抓到的简介抹成空），用户层整行覆盖（一个账号的就是一份完整数据）。
 *   3. 跑之前先整份复制 data/ 到 data.bak-<时间戳>/。--verify 不写任何东西。
 *
 * 迁移出来的 `artists` 行只带 artist_id 与名字：抓取游标、下次检查时间都留空，
 * 由调度器之后按评分铺开 —— 一次性给 2726 个作者填上同一个时间点，等于开一场
 * 全量爬取风暴。
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { acquireInstanceLock } from '../server/instance-lock.mjs';

import { readAccounts, userPaths } from '../src/accounts.mjs';
import {
  ARTWORK_FIELDS,
  BOOKMARK_FIELDS,
  PLACEHOLDER_TEXT,
  UNKNOWN_AUTHOR_ID,
  counts,
  createWriter,
  DB_FORMAT,
  dbPath,
  loadRecords,
  openDb,
  openReadOnly,
} from '../src/db.mjs';
import { publishedMsOf } from '../src/time.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

/** 与 server/server.mjs 的 SOURCES 一致：文件名 → 来源键。 */
const SOURCES = [
  { key: 'illustPublic', file: 'bookmarks-illust.json' },
  { key: 'illustPrivate', file: 'bookmarks-illust-private.json' },
  { key: 'novelPublic', file: 'bookmarks-novel.json' },
  { key: 'novelPrivate', file: 'bookmarks-novel-private.json' },
];

function stamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** 整份快照 data/。已经存在同名目录时加后缀，不覆盖上一份。 */
async function snapshotDataDir(log) {
  const source = path.join(ROOT, 'data');
  const base = path.join(ROOT, `data.bak-${stamp()}`);
  let target = base;
  let index = 1;
  // 同一秒内跑两次时不能覆盖上一份快照 —— 那份可能正是唯一的好数据
  while (await fsp.access(target).then(() => true, () => false)) {
    index += 1;
    target = `${base}-${index}`;
  }

  const t0 = Date.now();
  await fsp.cp(source, target, { recursive: true, force: false, errorOnExist: true });
  log(`[备份] ${path.relative(ROOT, source)} → ${path.relative(ROOT, target)}（${Date.now() - t0}ms）`);
  return target;
}

/**
 * 找出「账号 → 四份收藏文件」。没有账号库时退回旧的平铺布局，
 * 用一个 `legacy` 账号名装进去，免得脚本直接空转。
 */
async function collectAccounts(log) {
  const doc = await readAccounts(ROOT);
  const found = [];

  for (const account of doc.accounts) {
    const paths = userPaths(ROOT, account.uid);
    found.push({
      uid: account.uid,
      name: account.name,
      files: SOURCES.map((source) => ({ ...source, filePath: path.join(paths.dataDir, source.file) })),
    });
  }

  if (found.length === 0) {
    const flat = SOURCES.map((source) => ({ ...source, filePath: path.join(ROOT, 'data', source.file) }));
    const exists = await Promise.all(flat.map((item) => fsp.access(item.filePath).then(() => true, () => false)));
    if (exists.some(Boolean)) {
      log('[警告] 没有账号库，按旧的平铺布局导入到 account=legacy');
      found.push({ uid: 'legacy', name: 'legacy', files: flat });
    }
  }

  return found;
}

async function readSource(filePath) {
  try {
    const text = await fsp.readFile(filePath, 'utf8');
    // 通用读取器允许跳过坏行。覆盖导入必须让损坏的输入在打开可写库前失败。
    const doc = JSON.parse(text);
    const records = Array.isArray(doc) ? doc : doc?.records;
    if (!Array.isArray(records) || records.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) {
      throw new Error('备份结构损坏，取消导入');
    }
    if (doc._meta?.count != null && Number(doc._meta.count) !== records.length) {
      throw new Error('来源记录数与文件头不一致');
    }
    for (const row of records) {
      if (row.published != null && row.published !== '' && publishedMsOf(row.published) == null) {
        throw new Error('来源包含无效发布日期');
      }
    }
    return { records, meta: doc._meta ?? {} };
  } catch (err) {
    if (err.code === 'ENOENT') return { meta: {}, records: [], missing: true };
    throw err;
  }
}

/** 作者名：同一 author_id 下取出现次数最多的非空名字，并列时取最后出现的。 */
function buildArtistNames(records) {
  const tally = new Map();
  for (const record of records) {
    const id = String(record.author_id ?? '').trim();
    if (!id || id === UNKNOWN_AUTHOR_ID) continue;
    const name = String(record.author ?? '').trim();
    // '-----' 是 pixiv 给的占位，不能当成名字存下来
    if (!name || name === PLACEHOLDER_TEXT) continue;
    if (!tally.has(id)) tally.set(id, new Map());
    const names = tally.get(id);
    names.set(name, (names.get(name) ?? 0) + 1);
  }

  const result = new Map();
  for (const [id, names] of tally) {
    let best = '';
    let bestCount = -1;
    for (const [name, count] of names) {
      if (count >= bestCount) {
        best = name;
        bestCount = count;
      }
    }
    result.set(id, best);
  }
  return result;
}

async function migrate({ rebuild, backup, force, log = console.log }) {
  const accounts = await collectAccounts(log);
  if (accounts.length === 0) {
    log('[中止] 找不到任何收藏文件（既没有账号库，data/ 根下也没有 bookmarks-*.json）。');
    return 1;
  }

  const target = dbPath(ROOT);
  // 先完整解析所有输入并校验身份。此阶段不能开可写连接，连自动升级也不能触发。
  const exists = await fsp.stat(target).then(() => true, (err) => {
    if (err.code === 'ENOENT') return false;
    throw err;
  });
  if (exists && !rebuild && !force) {
    const reader = openReadOnly(target);
    try {
      if (reader.prepare('SELECT 1 FROM bookmarks LIMIT 1').get() ||
          reader.prepare('SELECT 1 FROM artworks LIMIT 1').get()) {
        log('[中止] 库内已有数据。请先备份并确认是否确实要从历史 JSON 导入。');
        return 2;
      }
    } finally {
      reader.close();
    }
  }
  let imported = 0;
  for (const account of accounts) {
    const seen = new Set();
    for (const source of account.files) {
      const document = await readSource(source.filePath);
      if (document.missing && (rebuild || force)) throw new Error(`缺少来源 ${source.key}，取消覆盖`);
      for (const row of document.records) {
        const pid = String(row?.pid ?? '');
        if (!/^\d+$/.test(pid) || seen.has(pid)) throw new Error(`${source.key} 中作品编号缺失或重复`);
        seen.add(pid);
        imported++;
      }
      source.document = document;
    }
  }
  if (!imported) throw new Error('没有可导入的记录。新建空库请使用 --init');
  if (backup) await snapshotDataDir(log);

  const startedAt = Date.now();
  const db = openDb(target, {
    create: true,
    onUpgrade(db) {
      if (rebuild) db.exec(`
        DELETE FROM bookmarks;
        DELETE FROM artworks;
        DELETE FROM artists;
        DELETE FROM artist_ratings;
        DELETE FROM source_meta;
        DELETE FROM meta WHERE key GLOB 'pending-bid:*';
      `);
      const writer = createWriter(db);
      const perAccount = [];

      for (const account of accounts) {
        const summary = { uid: account.uid, name: account.name, sources: [] };

        for (const source of account.files) {
          const document = source.document;
          const records = document.records;

          if (document.missing) {
            summary.sources.push({ key: source.key, records: 0, missing: true });
            log(`  ${account.uid} / ${source.key}: 文件不存在，跳过`);
            continue;
          }

          const t0 = Date.now();
          // 重建、四个来源、作者与元信息在同一个事务中提交。
          for (const record of records) {
            writer.record(record, { account: account.uid, source: source.key });
          }

          summary.sources.push({ key: source.key, records: records.length, ms: Date.now() - t0, lastSync: document.meta?.lastSync });
          log(`  ${account.uid} / ${source.key}: ${records.length} 条（${Date.now() - t0}ms，最后同步 ${document.meta?.lastSync ?? '未知'}）`);
        }

        perAccount.push(summary);
      }

      /* 作者索引：按 author_id 汇总，游标与检查时间留空待调度器铺开 */
      // 从库里反查比从 JSON 再扫一遍更可靠 —— 顺便也验证了作品层的 author_id 没写错。
      // author_id = '0' 是 pixiv 抹掉作者后的占位值，不能变成一个假作者。
      const artistRows = db
        .prepare('SELECT author, author_id FROM artworks WHERE author_id IS NOT NULL AND author_id <> ?')
        .all(UNKNOWN_AUTHOR_ID);
      const artistsByName = buildArtistNames(artistRows);
      const artistIds = db
        .prepare('SELECT DISTINCT author_id FROM artworks WHERE author_id IS NOT NULL AND author_id <> ?')
        .all(UNKNOWN_AUTHOR_ID);

      const tArtist = Date.now();
      for (const row of artistIds) {
        const id = String(row.author_id);
        writer.artist({ artist_id: id, name: artistsByName.get(id) ?? null });
      }
      log(`  作者索引：${artistIds.length} 位（${Date.now() - tArtist}ms）`);

      const setMeta = db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)');
      setMeta.run('format', DB_FORMAT);
      setMeta.run('migrated_at', new Date().toISOString());
      setMeta.run('migrated_from', JSON.stringify(perAccount));

      const checks = db.prepare('PRAGMA quick_check').all();
      if (checks.length !== 1 || checks[0].quick_check !== 'ok') throw new Error('数据库完整性检查失败');
      if (rebuild && counts(db).bookmarks !== imported) throw new Error('导入数量不一致');
    },
  });
  try {
    const total = counts(db);
    log(`[完成] ${Date.now() - startedAt}ms`);
    log(`  artworks ${total.artworks} 条，bookmarks ${total.bookmarks} 条，artists ${total.artists} 位，ratings ${total.ratings} 条`);
    log(`  库文件 ${path.relative(ROOT, target)}`);
    return 0;
  } finally {
    db.close();
  }
}

/* ── 校验 ─────────────────────────────────────────────────────
 * 逐字段比对：把库里的记录重新拼成内存记录，再和原 JSON 一条条对齐。
 * 「行数对得上」说明不了什么 —— 字段串位、数组被序列化成字符串、
 * 数字 0 被当成空值丢掉，这几种错都不会改变行数。
 */

function normalize(value) {
  if (value === undefined || value === null || value === '') return null;
  if (Array.isArray(value)) return value.length === 0 ? null : value;
  return value;
}

function compareRecord(jsonRecord, dbRecord, sourceKey) {
  const problems = [];
  const fields = new Set([...ARTWORK_FIELDS, ...BOOKMARK_FIELDS, 'id']);
  for (const field of fields) {
    // bid 是 pixiv 的收藏记录 id —— 老 JSON 里根本没有，导入时按 record.id 兜底写入
    // （等价于当时那条迁移的 bid = seq），所以这里没有可比对的值。
    // cover_url 是 v11 才加的列，由「媒体维护 → 补齐封面」现填，老快照里也没有。
    if (field === 'bid' || field === 'cover_url') continue;
    const sourceValue = field === 'id' ? jsonRecord.id : jsonRecord[field];
    // 发布时间库里是毫秒整数、老快照里是 ISO 字符串，比之前先统一
    const norm = (value) => (field === 'published' ? (publishedMsOf(value) ?? null) : normalize(value));
    const a = JSON.stringify(norm(sourceValue));
    const b = JSON.stringify(norm(dbRecord?.[field]));
    if (a !== b) {
      problems.push({ source: sourceKey, pid: String(jsonRecord.pid), field, json: normalize(sourceValue), db: normalize(dbRecord?.[field]) });
    }
  }
  return problems;
}

async function verify({ log = console.log } = {}) {
  const target = dbPath(ROOT);
  const db = openReadOnly(target);
  const accounts = await collectAccounts(log);
  const problems = [];
  let compared = 0;

  for (const account of accounts) {
    const sources = account.files.map((source) => source.key);
    const bySource = loadRecords(db, account.uid, sources);

    for (const source of account.files) {
      const document = await readSource(source.filePath);
      if (document.missing) {
        problems.push({ source: source.key, field: '缺少来源文件' });
        continue;
      }
      const dbRecords = new Map((bySource.get(source.key) ?? []).map((record) => [String(record.pid), record]));

      for (const jsonRecord of document.records) {
        const pid = String(jsonRecord.pid);
        const dbRecord = dbRecords.get(pid);
        if (!dbRecord) {
          problems.push({ source: source.key, pid, field: '(整条)', json: '存在', db: '缺失' });
          continue;
        }
        dbRecords.delete(pid);
        compared += 1;
        problems.push(...compareRecord(jsonRecord, dbRecord, source.key));
      }

      for (const pid of dbRecords.keys()) {
        problems.push({ source: source.key, pid, field: '(整条)', json: '缺失', db: '存在' });
      }

      log(`  校验 ${account.uid} / ${source.key}: JSON ${document.records.length} 条，逐字段比对完成`);
    }
  }

  const total = counts(db);
  db.close();
  if (!compared || compared !== total.bookmarks) problems.push({ source: '全库', field: '覆盖不完整或无可比记录' });

  log('');
  log(`[校验] 比对 ${compared} 条记录，问题 ${problems.length} 处`);
  log(`  库内合计 artworks ${total.artworks} / bookmarks ${total.bookmarks} / artists ${total.artists}`);
  if (problems.length > 0) {
    for (const item of problems.slice(0, 20)) {
      log(`  ✗ ${item.source} pid=${item.pid} 字段 ${item.field}：JSON=${JSON.stringify(item.json)} 库=${JSON.stringify(item.db)}`);
    }
    if (problems.length > 20) log(`  …… 另有 ${problems.length - 20} 处`);
    return 1;
  }
  log('  ✓ 逐字段一致');
  return 0;
}

const argv = new Set(process.argv.slice(2));
const options = {
  rebuild: argv.has('--rebuild'),
  force: argv.has('--force'),
  verify: argv.has('--verify'),
  // --no-backup 只给「刚备份过、只是重跑一次」的场景用
  backup: !argv.has('--no-backup') && !argv.has('--verify'),
};

async function main() {
  if (options.verify) return verify();
  const lock = await acquireInstanceLock();
  if (!lock.ok) throw new Error('请在查看器退出后再迁移数据库');
  try {
    if (!argv.has('--init')) return await migrate(options);
    if (argv.size !== 1) throw new Error('--init 不能和其他选项组合');
    const file = dbPath(ROOT);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    for (const suffix of ['-wal', '-shm', '-journal']) {
      if (await fsp.stat(file + suffix).catch((err) => {
        if (err.code !== 'ENOENT') throw err;
      })) throw new Error('发现旧库辅助文件，取消初始化');
    }
    const handle = await fsp.open(file, 'wx');
    await handle.close();
    openDb(file, { create: true }).close();
    console.log('已初始化空数据库');
    return 0;
  } finally {
    lock.close();
  }
}

process.exitCode = await main();
