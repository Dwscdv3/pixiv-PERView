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
 * 把 `data/<uid>/tag-groups.json` 导入 `data/dollery.db` 的 `tag_groups` 表。
 *
 * 用法（手动跑一次）：
 *
 *   node tools/migrate-tag-groups.mjs             库里有组时拒绝，先告诉你数量
 *   node tools/migrate-tag-groups.mjs --force     覆盖库里已有的组
 *   node tools/migrate-tag-groups.mjs --dry-run   只统计，不写库
 *   node tools/migrate-tag-groups.mjs --uid=123   指定账号（默认取 accounts.json 的 current）
 *
 * 规矩和 migrate-sqlite.mjs 一样：**原 JSON 一个字节都不改**，留在原地当快照。
 * 导入时会过一遍 normalizeGroups，所以单成员组、重复标签、占位标签都会被丢掉/
 * 合并，数字对不上属正常，脚本会把丢了多少打出来。
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readAccounts, userPaths } from '../src/accounts.mjs';
import { dbPath, inTransaction, loadTagGroups, openDb, replaceTagGroups } from '../src/db.mjs';
import { normalizeGroups } from '../viewer/tag-groups.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = new Set(process.argv.slice(2));
const argOf = (name) => {
  const hit = process.argv.slice(2).find((item) => item.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : '';
};

async function resolveUid() {
  const explicit = argOf('uid');
  if (explicit) return String(explicit);
  try {
    const doc = await readAccounts(ROOT);
    if (doc.current) return String(doc.current);
  } catch {
    /* 没有账号库就往下走，让报错指向文件 */
  }
  throw new Error('不知道要迁哪个账号：请在命令行加 --uid=<uid>');
}

async function main() {
  const uid = await resolveUid();
  const paths = userPaths(ROOT, uid);
  const candidates = [paths.tagGroups, path.join(ROOT, 'data', 'tag-groups.json')];

  let file = '';
  let doc = null;
  for (const candidate of candidates) {
    try {
      doc = JSON.parse(await readFile(candidate, 'utf8'));
      file = candidate;
      break;
    } catch (err) {
      if (err.code !== 'ENOENT') throw new Error(`${candidate} 读不动：${err.message}`);
    }
  }
  if (!doc) {
    console.log(`[中止] 找不到标签组文件（试过 ${candidates.map((p) => path.relative(ROOT, p)).join('、')}）。`);
    return 1;
  }

  const result = normalizeGroups(doc.groups ?? []);
  const members = result.groups.reduce((sum, group) => sum + group.tags.length, 0);
  console.log(`[读取] ${path.relative(ROOT, file)}`);
  console.log(`  ${result.groups.length} 组 / ${members} 个标签（丢弃 ${result.dropped} 组，冲突 ${result.conflicts.length} 处）`);
  for (const conflict of result.conflicts.slice(0, 5)) {
    console.log(`  · 标签「${conflict.tag}」同时出现在 ${conflict.keptIn} 与 ${conflict.droppedFrom}，保留前者`);
  }

  if (argv.has('--dry-run')) {
    console.log('[dry-run] 没有写库。');
    return 0;
  }

  const db = openDb(dbPath(ROOT), { create: true });
  try {
    const existing = loadTagGroups(db, uid);
    if (existing.length > 0 && !argv.has('--force')) {
      console.log('');
      console.log(`[中止] 账号 ${uid} 库里已经有 ${existing.length} 组。`);
      console.log('  这份 JSON 是迁移当时的快照，再导一次会把它盖回库里。');
      console.log('  真要覆盖：加 --force。');
      return 2;
    }

    inTransaction(db, () => replaceTagGroups(db, uid, result.groups));
    console.log(`[写入] 账号 ${uid}：${loadTagGroups(db, uid).length} 组已进库。JSON 原样留着。`);
    return 0;
  } finally {
    db.close();
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(`[失败] ${err.message}`);
    process.exit(1);
  },
);
