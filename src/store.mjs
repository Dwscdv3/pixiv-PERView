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
 * 本地元数据的读写层。
 *
 * 格式是 JSON，但序列化是手写的而不是 JSON.stringify(obj, null, 2) —— 目的是让
 * git diff 说人话：
 *   · 每条记录独立成块，一个字段一行，改标题就只变那一行
 *   · 标签数组内联成 `["a", "b"]`，不会因为数组元素多就把文件撑成几百行
 *
 * 三个必须守住的约束：
 *   1. 序列化是幂等的 —— 读进来再写出去必须逐字节相同，否则每次同步都会产生
 *      无意义的 diff。
 *   2. 排序稳定 —— 按 id 升序（收藏顺序），取消收藏不会重排。
 *   3. 字段顺序固定 —— FIELD_ORDER 决定书写顺序，不随对象键序漂移。
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * 字段顺序即文件中的书写顺序。改动这里等于改变整个文件的形状，慎动。
 *
 * 两个「标签」字段来源完全不同，别混：
 *   tags          —— 作者给作品打的标签，所有访客都能看到
 *   bookmark_tags —— 你自己收藏时打的私有分类标签，只有本人可见
 *
 * 只收「稳定字段」：作品固有属性或收藏关系本身。点赞数、收藏数、浏览数这类
 * 每天都变的数字刻意不记 —— 它们会让每次同步产生几千行噪声 diff，把真正
 * 有价值的变更（新收藏、标题改动）淹掉。何况插画侧的收藏接口根本不返回这些数。
 */
export const FIELD_ORDER = [
  'id',
  'pid',
  'type',
  'title',
  'description',
  // 译文：与原文一起存，翻一次留一辈子。trans_hash 是翻译时原文的指纹，
  // 原文后来改过就能靠它提示「译文可能过期」，而不是悄悄展示旧译文。
  'title_trans',
  'desc_trans',
  'trans_hash',
  'trans_at',
  'trans_model',
  'author',
  'author_id',
  'published',
  'pages',
  'width',
  'height',
  'text_length',
  'language',
  'tags',
  'bookmark_tags',
  'x_restrict',
  'ai_type',
  'private_bookmark',
  'status',
  'removed',
  'first_seen',
  'url',
];

const FORMAT_ID = 'pixiv-export/2';

/** 判断一个值是否值得写进文件。数字 0 是有效值（比如 x_restrict: 0）。 */
function hasValue(value) {
  if (value === undefined || value === null || value === '') return false;
  if (Array.isArray(value) && value.length === 0) return false;
  return true;
}

/** 数组内联成一行，其余交给 JSON.stringify。 */
function serializeValue(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => JSON.stringify(item)).join(', ')}]`;
  }
  return JSON.stringify(value);
}

/**
 * 把记录数组渲染成 JSON 文本。meta 写进 `_meta`，不参与记录解析。
 */
export function serialize(records, meta = {}) {
  const metaFields = {
    format: FORMAT_ID,
    kind: meta.kindLabel,
    count: records.length,
    lastSync: meta.lastSync,
    sourceTotal: meta.sourceTotal,
  };

  const metaLines = Object.entries(metaFields).filter(([, value]) => hasValue(value));
  const lines = [];

  lines.push('{');
  lines.push('  "_meta": {');
  metaLines.forEach(([key, value], index) => {
    const comma = index < metaLines.length - 1 ? ',' : '';
    lines.push(`    ${JSON.stringify(key)}: ${serializeValue(value)}${comma}`);
  });
  lines.push('  },');
  lines.push('  "records": [');

  records.forEach((record, recordIndex) => {
    const keys = FIELD_ORDER.filter((key) => hasValue(record[key]));
    lines.push('    {');
    keys.forEach((key, index) => {
      const comma = index < keys.length - 1 ? ',' : '';
      lines.push(`      ${JSON.stringify(key)}: ${serializeValue(record[key])}${comma}`);
    });
    lines.push(`    }${recordIndex < records.length - 1 ? ',' : ''}`);
  });

  lines.push('  ]');
  lines.push('}');

  return `${lines.join('\n')}\n`;
}

/**
 * 解析 JSON 文本。结构不对时给出能定位问题的报错，而不是让 JSON.parse 甩一句
 * "Unexpected token" 了事。
 */
export function parse(text) {
  const trimmed = String(text).trim();
  if (trimmed === '') return { meta: {}, records: [] };

  let document;
  try {
    document = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(`备份文件不是合法的 JSON：${err.message}`);
  }

  const records = Array.isArray(document) ? document : (document.records ?? []);
  if (!Array.isArray(records)) {
    throw new Error('备份文件结构不对：应当有 records 数组。');
  }

  return {
    meta: document._meta ?? {},
    records: records.filter((record) => record && typeof record === 'object'),
  };
}

/**
 * 按收藏顺序排列：id 升序，最早收藏的排在最前面。
 *
 * id 是「收藏顺序号」，不是作品 id（那是 pid）。它一经分配就不再重排 —— 哪怕中间
 * 取消了收藏也不会让后面的记录往前挪，否则取消一条就会导致几千行一起位移，
 * diff 彻底失效。取消只留空洞，靠 removed 字段标记。
 *
 * 没有 id 的记录（首次迁移前的旧数据）排在最后；两者都没有时退化为 pid 降序，
 * 保证输出结果稳定可复现。
 */
export function sortRecords(records) {
  return [...records].sort((a, b) => {
    const seqA = Number(a.id);
    const seqB = Number(b.id);
    const hasA = Number.isFinite(seqA) && seqA > 0;
    const hasB = Number.isFinite(seqB) && seqB > 0;

    if (hasA && hasB && seqA !== seqB) return seqA - seqB;
    if (hasA !== hasB) return hasA ? -1 : 1;
    return String(b.pid).localeCompare(String(a.pid));
  });
}

/**
 * 差分比较前先把「等价于空」的值归一化。
 *
 * undefined / null / '' / [] 在文件里都不会出现，也就是完全一样。比较时不归一化的话，
 * `undefined → ''` 这种看不见的变化会被报成「字段变更」，一次就刷出几千条假 diff。
 */
function normalizeForCompare(value) {
  if (value === undefined || value === null || value === '') return null;
  if (Array.isArray(value) && value.length === 0) return null;
  return value;
}

/**
 * 字段级差分。返回新增 / 消失 / 变更三类，变更里带上具体字段，
 * 这样同步结束后能直接告诉用户「改了什么」，而不只是「变了 N 条」。
 *
 * 匹配键用 pid（作品 id）而不是 id（收藏序号）—— id 会随取消收藏产生空洞，
 * 但作品身份是稳定的。用 pid 匹配，收藏序号变化才会被当成一次「字段变更」。
 */
export function diffRecords(before, after) {
  const keyOf = (record) => String(record.pid ?? record.id);
  const beforeMap = new Map(before.map((r) => [keyOf(r), r]));
  const afterMap = new Map(after.map((r) => [keyOf(r), r]));

  const added = [];
  const removed = [];
  const changed = [];

  for (const [key, record] of afterMap) {
    const old = beforeMap.get(key);
    if (!old) {
      added.push(record);
      continue;
    }
    const fields = [];
    for (const field of FIELD_ORDER) {
      const a = JSON.stringify(normalizeForCompare(old[field]));
      const b = JSON.stringify(normalizeForCompare(record[field]));
      if (a !== b) fields.push({ key: field, from: old[field], to: record[field] });
    }
    if (fields.length > 0) changed.push({ pid: key, id: record.id, record, fields });
  }

  for (const [key, record] of beforeMap) {
    if (!afterMap.has(key)) removed.push(record);
  }

  return { added, removed, changed };
}

export async function readDocument(filePath) {
  try {
    const text = await fs.readFile(filePath, 'utf8');
    return parse(text);
  } catch (err) {
    if (err.code === 'ENOENT') return { meta: {}, records: [] };
    throw err;
  }
}

export async function readRecords(filePath) {
  const { records } = await readDocument(filePath);
  return records;
}

/**
 * 数据文件写入的串行闸门。
 *
 * 「读文件 → 改 → 写回」不是原子操作。两路同时进来时，后写的那份会把先写的改动
 * 整份盖掉 —— 简介/译文批量写回冲掉刚加的评分就是这么发生的（2026-12-01 那次
 * 数据文件末尾多出重复片段，另外半边也是它）。这把锁把整段读改写串起来，
 * 后进来的那次会读到前一次的结果再动手。
 *
 * 用法：所有「读了再写」的地方都包一层 `await withDataWriteLock(async () => { ... })`。
 * 只写不读（比如同步已经拿着合并结果）也该过一遍，至少保证不会两路同时落盘。
 *
 * 边界：只在本进程内有效。命令行和查看器同时跑是两个进程，靠的是下面唯一化之后的
 * 临时文件名 —— 那种情况下不会把文件写坏，但仍可能出现「谁最后写谁赢」。
 */
let dataWriteTail = Promise.resolve();

export function withDataWriteLock(task) {
  const run = dataWriteTail.then(task, task);
  dataWriteTail = run.then(
    () => {},
    () => {},
  );
  return run;
}

/**
 * 原子写：先写临时文件再 rename。中途崩溃不会留下半截文件，
 * 这对一个用 git 追踪的备份文件很重要 —— 半个文件会让后续所有 diff 失效。
 */
export async function writeRecords(filePath, records, meta = {}) {
  const absolute = path.resolve(filePath);
  await fs.mkdir(path.dirname(absolute), { recursive: true });

  const text = serialize(sortRecords(records), meta);
  // 临时文件名必须唯一。以前固定用 `${absolute}.tmp`：两路并发时各自以 `w` 打开
  // 同一个 inode 从头写，短的那份写完后，长的那份的尾巴留在后面，rename 一发布
  // 文件末尾就多出一截 —— 看起来像「把最后一条记录重复粘了一遍」。
  const tempPath = `${absolute}.${process.pid}.${randomUUID()}.tmp`;

  try {
    await fs.writeFile(tempPath, text, 'utf8');
    await fs.rename(tempPath, absolute);
  } catch (err) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw err;
  }

  return text;
}

/**
 * 清掉以前崩溃留下的临时文件。
 *
 * 只认两种名字：唯一化之后的 `<名字>.<pid>.<uuid>.tmp`，和旧版本固定用的 `<名字>.tmp`。
 * 默认只删一小时以前的 —— 别的进程可能正在写它自己那份，不能一看到 `.tmp` 就下手。
 */
export async function sweepTempFiles(dir, { olderThanMs = 3600_000 } = {}) {
  let names;
  try {
    names = await fs.readdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }

  const removed = [];
  const now = Date.now();
  for (const name of names) {
    if (!name.endsWith('.tmp')) continue;
    const full = path.join(dir, name);
    try {
      const info = await fs.stat(full);
      if (!info.isFile() || now - info.mtimeMs < olderThanMs) continue;
      await fs.rm(full, { force: true });
      removed.push(name);
    } catch {
      /* 清扫失败不影响启动 */
    }
  }

  return removed;
}
