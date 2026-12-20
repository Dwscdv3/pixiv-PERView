/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const idOf = value => /^[1-9]\d{0,19}$/.test(String(value)) ? String(value) : '';
const titleOf = value => typeof value === 'string' ? value.trim() : '';
const numberOf = value => Number.isSafeInteger(+value) && +value > 0 ? +value : null;

// 列表条目经常省略系列信息。只用明确的归属补充作品层，不能把缺字段写成脱离系列。
export function seriesFields(raw) {
  if (!raw) return {};
  const nav = raw.seriesNavData || raw.illust_series || raw.illustSeries || raw.series || {};
  const id = idOf(nav.seriesId ?? nav.illustSeriesId ?? nav.id ?? raw.seriesId ?? raw.series_id);
  if (!id) return {};
  return { series: {
    id,
    title: titleOf(nav.title ?? nav.seriesTitle ?? nav.illustSeriesTitle ?? raw.seriesTitle ?? raw.series_title),
    order: numberOf(nav.order ?? nav.seriesOrder ?? raw.seriesOrder),
  } };
}

export function seriesPage(kind, series, page, body) {
  const novel = kind === 'novel';
  const info = body?.illustSeries?.find?.(row => String(row.id) === series.id) ?? body?.page?.seriesInfo;
  const thumbs = body?.thumbnails?.illust ?? [];
  const byPid = new Map(thumbs.map(row => [String(row.id), row]));
  // thumbnails 还可能含推荐作品。只有系列列表里的 ID 才能进入目录。
  const rows = novel ? body : body?.page?.series ?? body?.page?.seriesContents ?? body?.seriesContents ?? body?.series;
  if (!Array.isArray(rows) || !rows.length) throw new Error('系列目录为空或响应不完整');
  const entries = [];
  const seen = new Set();
  for (const row of rows) {
    const pid = idOf(row?.workId ?? row?.illustId ?? row?.id);
    if (!pid) throw new Error('系列作品编号缺失');
    if (seen.has(pid)) continue;
    seen.add(pid);
    const thumb = byPid.get(pid);
    entries.push({
      pid, order: numberOf(row.order) ?? (novel ? entries.length + 1 : null),
      title: titleOf(row.title ?? thumb?.title), available: row.available !== false && !thumb?.isMasked,
    });
  }
  // 漫画按站点的新到旧分页。只在单页内反转会让上下两页的顺序断开。
  if (novel) entries.sort((a, b) => a.order - b.order);
  const total = novel ? entries.length : numberOf(info?.total ?? body?.page?.total);
  const last = numberOf(body?.page?.lastPage);
  const size = numberOf(body?.page?.perPage) ?? rows.length;
  let more = false;
  if (!novel) {
    if (last) more = page < last;
    else if (entries.at(-1).order && entries[0].order >= entries.at(-1).order) more = entries.at(-1).order > 1;
    else more = total ? page * size < total : rows.length >= 30;
  }
  return { id: series.id, title: titleOf(info?.title) || series.title, page, total, more, entries };
}
