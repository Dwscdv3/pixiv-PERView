/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// 两个查看器各自拥有一份目录。保持同一作品的标签选择，切作品时丢弃旧请求。
function createSeriesPanel({ record, owner, current, container, directory, listButton, seriesButton, api, open, openExternal, toast }) {
  let sequence = 0;
  let started = false;
  let disposed = false;
  const alive = () => !disposed && current();
  const query = '?uid=' + encodeURIComponent(owner);
  const novel = record.type === 'novel';
  const make = (tag, text) => {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  };
  function button(text, action) {
    const el = make('button', text);
    el.type = 'button';
    el.onclick = action;
    return el;
  }

  async function visit(item) {
    if (!alive()) return;
    try {
      if (!item.local) {
        const path = novel ? 'novel/show.php?id=' : 'artworks/';
        await openExternal('https://www.pixiv.net/' + path + item.pid);
        return;
      }
      const next = await api('/api/series-work/' + item.pid + query);
      if (alive() && String(next.pid) === item.pid && (next.type === 'novel') === novel) await open(next);
    } catch (err) {
      if (alive()) toast(err.message, 'warn');
    }
  }

  async function load(page = 1, refresh = false) {
    started = true;
    const seq = ++sequence;
    container.replaceChildren(make('p', '正在读取系列…'));
    try {
      const data = await api('/api/series/' + record.pid + query + '&p=' + page + (refresh ? '&refresh=1' : ''));
      if (!alive() || seq !== sequence) return;
      const header = make('div', '');
      header.className = 'series-head';
      const title = make('strong', data.title || (data.id ? '系列作品' : '未加入系列'));
      title.title = title.textContent;
      header.append(title, button('刷新', () => load(1, true)));
      container.replaceChildren(header);
      if (data.warning) container.append(make('p', data.warning));
      if (!data.entries.length) return;
      if (data.locate > 1) container.append(button('定位当前作品', () => load(data.locate)));
      if (page > 1 || data.more) {
        const nav = make('div', '');
        nav.className = 'series-pages';
        const prev = button('上一页', () => load(page - 1));
        const next = button('下一页', () => load(page + 1));
        prev.disabled = page === 1;
        next.disabled = !data.more;
        nav.append(prev, make('span', String(page)), next);
        container.append(nav);
      }
      for (const item of data.entries) {
        const here = item.pid === String(record.pid);
        const row = button('', () => visit(item));
        row.className = 'series-entry';
        const label = here ? '当前作品' : item.local ? '库内' : item.available === false ? '不可用' : 'Pixiv ↗';
        row.append(make('small', (item.order ? '#' + item.order + '　' : '') + label),
          make('span', item.title || '作品 ' + item.pid));
        if (here) row.setAttribute('aria-current', 'true');
        row.disabled = here || (!item.local && item.available === false);
        container.append(row);
      }
      if (!container.hidden) container.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
    } catch (err) {
      if (alive() && seq === sequence) container.replaceChildren(make('p', err.message),
        button('重试', () => load(page, refresh)), ...(page > 1 ? [button('返回首页', () => load())] : []));
    }
  }

  function select(series) {
    seriesButton.setAttribute('aria-pressed', String(series));
    listButton.setAttribute('aria-pressed', String(!series));
    directory.hidden = series;
    container.hidden = !series;
    if (series && !started) load();
    if (!series) directory.querySelector('.lb-page-thumb.active')?.scrollIntoView({ block: 'nearest' });
  }
  listButton.onclick = () => select(false);
  seriesButton.onclick = () => select(true);
  container.replaceChildren();
  select(false);
  return {
    destroy() {
      disposed = true;
      listButton.onclick = seriesButton.onclick = null;
      container.replaceChildren();
    },
  };
}
