/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { inTransaction } from '../src/db.mjs';
import { seriesFields, seriesPage } from '../src/series.mjs';

export function rememberSeries(writer, kind, pid, raw) {
  const { series } = seriesFields(raw);
  if (series) writer.series(kind, pid, series);
}

export function createSeriesService({ state, request }) {
  const pending = new Map();

  function read(uid, pid, page, refresh) {
    const key = JSON.stringify([uid, pid, page, refresh]);
    if (!pending.has(key)) pending.set(key, load(uid, pid, page, refresh).finally(() => pending.delete(key)));
    return pending.get(key);
  }

  async function load(uid, pid, page, refresh) {
    const { db, dbWriter } = state;
    const record = state.byPid.get(pid);
    const type = record?.type;
    const kind = type === 'novel' ? 'novel' : 'manga';
    if (!['novel', 'manga', 'illust'].includes(type)) throw new Error('作品不存在');
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000 || (kind === 'novel' && page !== 1)) {
      throw new Error('系列页码无效');
    }
    function check() {
      if (!uid || uid !== state.uid || db !== state.db || state.byPid.get(pid) !== record || record.type !== type) {
        throw new Error('当前账号或作品已变更');
      }
    }
    check();
    const known = db.prepare('SELECT series_id AS id,title,ordinal AS "order" FROM series_works WHERE kind=? AND pid=?').get(kind, pid);
    const cached = known && db.prepare('SELECT content FROM series_pages WHERE account=? AND kind=? AND series_id=? AND page=?')
      .get(uid, kind, known.id, page);
    let series = known;
    function result(data, warning = '') {
      check();
      const entries = data.entries.map(entry => {
        const local = state.byPid.get(entry.pid);
        const present = kind === 'novel' ? local?.type === 'novel' : ['manga', 'illust'].includes(local?.type);
        return { ...entry, local: present, title: entry.title || (present && local.title) || '' };
      });
      // 漫画的首个目录页从最新一话开始。定位是可选操作，避免预取其余页面。
      const locate = kind === 'manga' && data.page === 1 && data.more && series?.order &&
        data.total >= series.order && !entries.some(entry => entry.pid === pid)
        ? 1 + Math.floor((data.total - series.order) / entries.length) : null;
      return { ...data, warning, entries, locate };
    }
    if (cached && !refresh) return result(JSON.parse(cached.content));
    try {
      if (!series || refresh) {
        const detail = await request('/ajax/' + (kind === 'novel' ? 'novel' : 'illust') + '/' + pid);
        check();
        const id = detail?.id ?? detail?.illustId;
        if (id != null && String(id) !== pid) throw new Error('详情与当前作品不匹配');
        series = seriesFields(detail).series;
        if (!series) {
          const absent = detail?.seriesNavData === null || detail?.seriesId === null;
          const full = typeof detail?.title === 'string' && (kind === 'novel'
            ? typeof detail.content === 'string' : Number.isInteger(detail.illustType));
          if (String(id) !== pid || (!absent && (known || !full))) {
            throw new Error('未能确认作品的系列归属');
          }
          if (absent && known) db.prepare('DELETE FROM series_works WHERE kind=? AND pid=?').run(kind, pid);
          return { entries: [], page: 1 };
        }
        if (known?.id === series.id) {
          if (!series.title) series.title = known.title;
          series.order ??= known.order;
        }
      }
      const raw = kind === 'novel'
        ? await request('/ajax/novel/series/' + series.id + '/content_titles')
        : await request('/ajax/series/' + series.id, { p: page });
      check();
      const data = seriesPage(kind, series, page, raw);
      inTransaction(db, () => {
        dbWriter.series(kind, pid, series);
        for (const entry of data.entries) {
          const local = state.byPid.get(entry.pid);
          if (local && (local.type === 'novel') === (kind === 'novel')) {
            dbWriter.series(kind, entry.pid, { id: data.id, title: data.title, order: entry.order });
          }
        }
        if (refresh) db.prepare('DELETE FROM series_pages WHERE account=? AND kind=? AND series_id=?').run(uid, kind, data.id);
        db.prepare('INSERT OR REPLACE INTO series_pages VALUES (?,?,?,?,?)').run(uid, kind, data.id, page, JSON.stringify(data));
      });
      return result(data);
    } catch (error) {
      check();
      if (cached) return result(JSON.parse(cached.content), '刷新失败，显示上次保存的目录');
      if (known && page === 1) {
        const entries = db.prepare('SELECT pid,ordinal AS "order" FROM series_works WHERE kind=? AND series_id=? ORDER BY ordinal IS NULL,ordinal,pid')
          .all(kind, known.id).filter(row => state.byPid.has(row.pid));
        if (entries.length) return result({ ...known, entries, page }, '系列目录获取失败，仅显示库内已知作品');
      }
      throw error;
    }
  }
  return { read };
}
