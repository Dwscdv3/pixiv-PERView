/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/** 作品类型全集。类型全选和不选一样是「不限」（每条记录都有类型，isFiltered 也这么算）。 */
const TYPE_KINDS = ['illust', 'manga', 'ugoira', 'novel'];

/**
 * 逗号分隔的参数拆成数组，去空去重。
 *
 * 前端的「来源」用的是 `public` / `private` 这种**组名**，服务端只认四个具体来源键，
 * 所以要在这里展开成 ['illustPublic','novelPublic'] 这种。不展开的话
 * `sources=public` 谁都匹配不上，界面上就是「选了一个来源 → 0 条」。
 */
const SOURCE_GROUPS = {
  public: ['illustPublic', 'novelPublic'],
  private: ['illustPrivate', 'novelPrivate'],
};

function parseList(value) {
  if (!value) return [];
  const out = [];
  for (const raw of String(value).split(',')) {
    const item = raw.trim();
    if (!item) continue;
    if (SOURCE_GROUPS[item]) out.push(...SOURCE_GROUPS[item]);
    else out.push(item);
  }
  return [...new Set(out)];
}

/**
 * 筛选范围：来源 × 类型。
 *
 *   sources  具体的四个来源键（illustPublic / illustPrivate / novelPublic / novelPrivate）
 *   types    原始的 type 值（illust / manga / novel / ugoira）
 *
 * 两个维度都要：光看来源分不出「动图」，它和插画在同一个来源里；
 * 光看类型分不出公开私密。空数组表示这一维不限。
 *
 * `source`（单数）仍用于分来源的批量按钮和旧书签。显式 sources 优先。
 */
export function scopeOf(params) {
  const sources = parseList(params.get('sources'));
  const legacy = String(params.get('source') ?? '').trim();
  if (sources.length === 0 && legacy) sources.push(legacy);
  return { sources, types: parseList(params.get('types')) };
}

/** 一条记录是否落在筛选范围里。维度内是 OR（列表包含即命中），维度间是 AND。 */
export function inScope(record, scope) {
  if (scope.sources.length > 0 && !scope.sources.includes(record.source)) return false;
  if (scope.types.length > 0 && !scope.types.includes(record.type)) return false;
  return true;
}

/**
 * 这次筛选该扫哪一份。
 *
 * 来源一个都不选 = 「不限」= 连作品层里没收藏的那些一起；选了来源就是「只看收藏」，
 * 那种场合未收藏的作品没有来源可言，本来也落不进任何一档。
 */
export function poolFor({ records, pool }, scope) {
  return scope.sources.length > 0 ? records : (pool ?? records);
}

/**
 * 来源 / 类型两个维度是否等于「不限」。
 *
 * 类型：不选和全选都是不限 —— 每条记录都有类型，inScope 全选时谁都能过。
 * 来源：只有不选才算不限。选了（哪怕四个都选）就是「只看收藏」，未收藏的作品不进池子，
 * 见 poolFor()；所以这里不能把「来源全选」当不限。
 */
export function scopeIsOpen(scope) {
  if (scope.sources.length > 0) return false;
  return scope.types.length === 0 || TYPE_KINDS.every((kind) => scope.types.includes(kind));
}

/**
 * 一个作品的页数账本。
 *
 * 判断「下没下完」必须按页算而不是按作品算：多页作品只下了首张时，
 * 按作品算会说它已完成，实际上大图翻到第二页还是要现取。
 * 小说和动图各自只有一份产物，按 1 页记。
 */
export function pageStats(record, imageIndex) {
  const pid = String(record.pid);
  const entry = imageIndex.get(pid);

  if (record.type === 'novel') {
    return { total: 1, have: entry?.novel ? 1 : 0 };
  }
  if (record.type === 'ugoira' || entry?.ugoira) {
    return { total: 1, have: entry?.ugoira ? 1 : 0 };
  }

  const total = Math.max(1, Number(record.pages) || 1);
  const have = entry ? Math.min(entry.pages.size, total) : 0;
  return { total, have };
}

// pagescope 和 stats 共享记账规则。前者只统计筛选结果，后者按来源统计全部收藏。
function emptyCounts() {
  return { total: 0, done: 0, removed: 0, unavailable: 0, firstMissing: 0, pages: { total: 0, done: 0 } };
}

export function missingFirst(record, imageIndex, hasCover) {
  const pid = String(record.pid);
  if (record.type === 'novel') return hasCover ? !hasCover(pid) : false;
  const entry = imageIndex.get(pid);
  return record.type === 'ugoira' || entry?.ugoira ? !entry?.ugoira : !entry?.pages?.has(0);
}

function countWork(counts, record, imageIndex, hasCover) {
  counts.total += 1;
  if (record.removed === 'yes') {
    counts.removed += 1;
    return;
  }
  if (record.status === 'unavailable') {
    counts.unavailable += 1;
    return;
  }
  const { total, have } = pageStats(record, imageIndex);
  counts.pages.total += total;
  counts.pages.done += have;
  if (have >= total) counts.done += 1;
  if (missingFirst(record, imageIndex, hasCover)) counts.firstMissing += 1;
}

function pageTotals({ total, done }) {
  return { total, done, missing: total - done };
}

export function countSelection(list, scope, imageIndex, hasCover) {
  const counts = emptyCounts();
  for (const record of list) countWork(counts, record, imageIndex, hasCover);
  return {
    sources: scope.sources,
    types: scope.types,
    works: counts.total,
    dead: counts.removed + counts.unavailable,
    firstMissing: counts.firstMissing,
    pages: pageTotals(counts.pages),
  };
}

export function countSources(records, definitions, imageIndex, hasCover) {
  const counts = new Map(definitions.map(({ key }) => [key, emptyCounts()]));
  for (const record of records) {
    const row = counts.get(record.source);
    if (row) countWork(row, record, imageIndex, hasCover);
  }

  const all = { total: 0, done: 0 };
  const sources = definitions.map(({ key, label }) => {
    const { total, done, removed, unavailable, firstMissing, pages } = counts.get(key);
    all.total += pages.total;
    all.done += pages.done;
    const missing = total - done - removed - unavailable;
    return { key, label, total, done, removed, unavailable, missing, firstMissing, pages: pageTotals(pages) };
  });
  return { sources, pages: pageTotals(all) };
}
