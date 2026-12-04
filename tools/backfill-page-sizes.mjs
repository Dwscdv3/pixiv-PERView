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
 * 把磁盘上现存的原图大小回填进 page_sizes —— 只补库里没有的行，已有的一律不覆盖。
 *
 * 两个来源：
 *   images/orig/<pid>_pN.<ext>   静态图的每一页
 *   images/<pid>_ugoira.zip      动图的原图（整包一档，库里用 page = -1）
 *
 * 为什么只补缺的：下载那一刻已经记过一次，重下一张会覆盖那次记录，
 * 两边正常是一致的；而原图删掉之后磁盘上根本量不到，这时候覆盖只会把
 * 有用的数抹成空。想强制刷新某一行就删掉那一行再跑这个脚本。
 *
 * 用法：
 *   node tools/backfill-page-sizes.mjs                 回填（建议先退出程序）
 *   node tools/backfill-page-sizes.mjs --dry-run       只报告缺口，不写库
 *   node tools/backfill-page-sizes.mjs --while-running 程序开着也写
 *
 * --while-running 只开一个普通读写连接、只做 INSERT，不建表、不迁移结构，
 * 所以和正在运行的后端并发是安全的（WAL 下读写不互相堵）。默认仍然抢单实例锁，
 * 因为 openDb 会顺带跑结构迁移 —— 以后版本号变了，别在程序开着的时候升级它的库。
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { dbPath, inTransaction, loadPageOrigSizes, openDb, recordPageOrigSize, UGOIRA_ORIG_PAGE } from '../src/db.mjs';
import { acquireInstanceLock, formatBusyMessage } from '../viewer/instance-lock.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const IMAGES_DIR = path.join(ROOT, 'images');
const ORIG_DIR = path.join(IMAGES_DIR, 'orig');

const argv = process.argv.slice(2);
const DRY = argv.includes('--dry-run');
const WHILE_RUNNING = argv.includes('--while-running');

const stamp = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });

/** 收集磁盘上的原图：key 与 loadPageOrigSizes 完全一致（pid_pN / pid_ugoira）。 */
function scanDisk() {
  const entries = [];
  let names = [];
  try {
    names = fs.readdirSync(ORIG_DIR);
  } catch {
    names = [];
  }
  for (const name of names) {
    const match = name.match(/^(\d+)_p(\d+)\.([a-z0-9]+)$/i);
    if (!match) continue;
    const key = `${match[1]}_p${Number(match[2])}`;
    const size = fs.statSync(path.join(ORIG_DIR, name)).size;
    entries.push({ key, pid: match[1], page: Number(match[2]), size, label: '静态图' });
  }

  names = [];
  try {
    names = fs.readdirSync(IMAGES_DIR);
  } catch {
    names = [];
  }
  for (const name of names) {
    const match = name.match(/^(\d+)_ugoira\.zip$/);
    if (!match) continue;
    const size = fs.statSync(path.join(IMAGES_DIR, name)).size;
    entries.push({ key: `${match[1]}_ugoira`, pid: match[1], page: UGOIRA_ORIG_PAGE, size, label: '动图' });
  }

  return entries;
}

let lock = null;
if (!WHILE_RUNNING) {
  lock = await acquireInstanceLock({ startedAt: new Date().toISOString() }).catch((err) => {
    console.log(`单实例锁拿不到（${err.message}），先确认程序是不是开着（开着就加 --while-running）。`);
    return null;
  });
  if (!lock || !lock.ok) {
    if (lock && !lock.ok) console.log(formatBusyMessage(lock.info));
    process.exit(1);
  }
} else {
  console.log('[提醒] --while-running：只写 page_sizes、不改结构，和运行中的后端并发是安全的');
}

const file = dbPath(ROOT);
const db = WHILE_RUNNING ? new DatabaseSync(file) : openDb(file);
if (WHILE_RUNNING) db.exec('PRAGMA busy_timeout = 5000');

const known = loadPageOrigSizes(db);
const disk = scanDisk();

const pending = [];
let same = 0;
let mismatch = 0;
for (const entry of disk) {
  if (!(entry.size > 0)) continue;
  const recorded = known.get(entry.key);
  if (recorded === undefined) {
    pending.push(entry);
  } else if (recorded === entry.size) {
    same += 1;
  } else {
    mismatch += 1;
    console.log(
      `  [不一致] ${entry.key}：库里 ${recorded} 字节，磁盘 ${entry.size} 字节（保留库里的，不覆盖）`,
    );
  }
}

const pendingPages = pending.filter((entry) => entry.page !== UGOIRA_ORIG_PAGE);
const pendingZips = pending.filter((entry) => entry.page === UGOIRA_ORIG_PAGE);
const addedBytes = pending.reduce((total, entry) => total + entry.size, 0);

console.log(
  `[扫描] 磁盘共 ${disk.length} 个原图文件：已有 ${same}，缺 ${pending.length}` +
    `（静态图 ${pendingPages.length} / 动图 ${pendingZips.length}）` +
    `${DRY ? '（演练，不写库）' : ''}`,
);

if (!DRY && pending.length > 0) {
  inTransaction(db, () => {
    for (const entry of pending) recordPageOrigSize(db, entry.pid, entry.page, entry.size);
  });
  console.log(`[写入] ${pending.length} 行，合计 ${(addedBytes / 1048576).toFixed(1)} MB`);
} else if (DRY && pending.length > 0) {
  console.log(`[演练] 可写 ${pending.length} 行，合计 ${(addedBytes / 1048576).toFixed(1)} MB`);
}

const total = db.prepare('SELECT COUNT(*) AS c FROM page_sizes').get().c;
console.log(`[完成] page_sizes 现有 ${total} 行${mismatch ? `，${mismatch} 行与磁盘不一致（未改）` : ''}`);

db.close();
lock?.close();
