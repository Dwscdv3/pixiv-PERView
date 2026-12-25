/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

// 只运行页面的收藏编辑器和它的事件绑定。请求由测试逐个放行，避免启动应用或访问网络。
const read = (file) => readFileSync(new URL('../web/' + file, import.meta.url), 'utf8');
const app = read('app.js');
const start = app.indexOf('// ---------- 编辑收藏 ----------');
const end = app.indexOf('// 阅读器里的入口', start);
assert.ok(start >= 0 && end > start);
const editor = new vm.Script(app.slice(start, end), { filename: 'web/app.js' });
const noop = () => {};

class Element extends EventTarget {
  classList = { add: noop, remove: noop, toggle: noop };
  value = '';
  focusCount = 0;
  focus() { this.focusCount++; }
  querySelectorAll() { return []; }
  querySelector() { return new Element(); }
  appendChild() {}
  insertBefore() {}
  setAttribute() {}
}

function setup() {
  const requests = [], frames = [];
  const els = Object.fromEntries([...read('index.html').matchAll(/id="(bm\w+)"/g)].map(
    ([, id]) => [id, new Element()],
  ));
  const choices = [{ value: '0' }, { value: '1' }];
  els.bmRestrict.querySelectorAll = () => choices;
  const page = vm.createContext({
    els, window: { confirm: () => true }, thumbUrlVersion: 1,
    document: { body: new Element(), createElement: () => new Element(), createDocumentFragment: () => new Element() },
    requestAnimationFrame: (fn) => frames.push(fn), setTimeout: noop, clearTimeout: noop,
    escapeHtml: String, displayTitle: (record) => record.title, toast: noop,
    bindStars: noop, starsHtml: noop, paintStars: noop, ratingTagInline: noop,
    isRatingTag: (tag) => /^\d+\/10$/.test(tag), ratingValueOfTag: () => 0,
    applyBookmarkResult: (record, data) => { record.bookmark_tags = data.tags; },
    applyUnbookmarkResult: (record) => { delete record.source; },
    api(path, options) {
      const pending = Promise.withResolvers();
      requests.push({ path, body: options?.body && JSON.parse(options.body), ...pending });
      return pending.promise;
    },
  });
  editor.runInContext(page);
  const refresh = page.afterBookmarkSaved;
  page.afterBookmarkSaved = noop;
  const bm = vm.runInContext('bm', page);
  const take = (path) => {
    const request = requests.shift();
    assert.equal(request?.path.split('?')[0], '/api/bookmark' + path);
    return request;
  };
  async function open(record) {
    const opened = page.openBookmarkEditor(record);
    take('/meta').resolve({ pid: record.pid });
    await opened;
  }
  return { page, bm, els, choices, frames, take, open, requests, refresh };
}

const work = (pid = '42') => ({ pid, source: 'illustPrivate', bookmark_tags: ['私藏'] });
const remote = (pid = '42') => ({ pid, private: false, tags: ['公开标签'] });

test('关闭 A 后迟到的远端标签和公开范围不能进入 B 的保存请求', async () => {
  const { page, open, take, choices } = setup();
  await open(work());
  const reading = page.fetchBmFromPixiv();
  const old = take('/state');
  page.closeBookmarkEditor();
  await open(work('77'));
  old.resolve(remote());
  await reading;
  const saving = page.saveBookmarkEdit();
  const write = take('');
  assert.deepEqual(write.body, { pid: '77', source: 'illustPrivate', tags: ['私藏'], private: true });
  assert.equal(choices[1].checked, true);
  write.resolve(write.body);
  await saving;
});

test('同一对象重开后，旧标签、错误和焦点回调失效，新读取不会被重画或旧请求解锁', async () => {
  const { page, bm, els, frames, take, requests } = setup();
  const record = work();
  const first = page.openBookmarkEditor(record);
  const oldMeta = take('/meta');
  const oldRead = page.fetchBmFromPixiv();
  const oldState = take('/state');
  page.closeBookmarkEditor();
  const second = page.openBookmarkEditor(record);
  const meta = take('/meta');
  const reading = page.fetchBmFromPixiv();
  const state = take('/state');
  meta.resolve({ pid: '42', workTags: ['新标签'] });
  await second;
  oldMeta.resolve({ pid: '42', workTags: ['旧标签'] });
  oldState.reject(Error('旧错误'));
  await Promise.all([first, oldRead]);
  frames.forEach((fn) => fn());
  assert.deepEqual([...bm.workTags], ['新标签']);
  assert.equal(els.bmTagEntry.focusCount, 1);
  assert.equal(els.bmFetch.disabled, true);
  assert.doesNotMatch(els.bmStatus.textContent, /旧错误/);
  void page.fetchBmFromPixiv();
  assert.equal(requests.length, 0);
  state.resolve(remote());
  await reading;
  assert.deepEqual([...bm.tags], ['公开标签']);
  assert.equal(bm.isPrivate, false);
  assert.equal(els.bmFetch.disabled, false);
});

test('远端请求期间的输入、标签、评分与可见性编辑优先，重新读取仍可覆盖草稿', async () => {
  for (const edit of [
    ({ els }) => {
      els.bmTagEntry.value = '未确认';
      els.bmTagEntry.dispatchEvent(new Event('input'));
    },
    ({ els }) => els.bmTagEntry.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Backspace' })),
    ({ page }) => page.toggleBmTag('私藏'),
    ({ page }) => page.addBmTag('新增'),
    ({ page }) => page.setBmRating(8),
    ({ els, choices }) => {
      els.bmRestrict.closest = () => choices[0];
      els.bmRestrict.dispatchEvent(new Event('change'));
    },
  ]) {
    const ui = setup();
    const { page, open, take, bm, els } = ui;
    await open(work());
    const reading = page.fetchBmFromPixiv();
    const old = take('/state');
    edit(ui);
    const draft = () => [[...bm.tags], bm.isPrivate, els.bmTagEntry.value];
    const before = draft();
    assert.equal(els.bmFetch.disabled, false);
    const retry = page.fetchBmFromPixiv();
    const next = take('/state');
    old.resolve(remote());
    await reading;
    assert.deepEqual(draft(), before);
    assert.equal(els.bmFetch.disabled, true);
    els.bmTagSearch.value = '筛选';
    els.bmTagSearch.dispatchEvent(new Event('input'));
    next.resolve(remote());
    await retry;
    assert.equal(els.bmFetch.disabled, false);
    assert.equal(bm.isPrivate, false);
    assert.deepEqual([...bm.tags], ['公开标签']);
  }
});

test('错误、作品不匹配或返回缺字段时保留原草稿并可重试', async () => {
  const { page, open, take, bm, els } = setup();
  await open(work());
  for (const result of [Error('离线'), remote('77'), { pid: '42', tags: [] }]) {
    const reading = page.fetchBmFromPixiv();
    const state = take('/state');
    if (result instanceof Error) state.reject(result);
    else state.resolve(result);
    await reading;
    assert.equal(bm.isPrivate, true);
    assert.deepEqual([...bm.tags], ['私藏']);
    assert.match(els.bmStatus.textContent, /读取失败/);
    assert.equal(els.bmFetch.disabled, false);
    assert.equal(els.bmSave.disabled, false);
  }
});

test('保存和取消收藏期间不能切换编辑对象，失败后旧读取不能覆盖错误和草稿', async () => {
  for (const remove of [false, true]) {
    const { page, open, take, bm, els, requests } = setup();
    const record = work();
    await open(record);
    const reading = page.fetchBmFromPixiv();
    const old = take('/state');
    const saving = remove ? page.removeCurrentBookmark() : page.saveBookmarkEdit();
    const write = take(remove ? '/remove' : '');
    page.closeBookmarkEditor();
    void page.openBookmarkEditor(work('77'));
    assert.equal(requests.length, 0);
    assert.equal(bm.record, record);
    assert.equal(els.bmSave.disabled, true);
    assert.equal(els.bmRemove.disabled, true);
    assert.equal(els.bmTagInput.inert, true);
    assert.equal(els.bmRestrict.inert, true);
    write.reject(Error('写入失败'));
    await saving;
    old.resolve(remote());
    await reading;
    assert.match(els.bmStatus.textContent, /写入失败/);
    assert.equal(bm.isPrivate, true);
    assert.deepEqual([...bm.tags], ['私藏']);
    for (const button of [els.bmSave, els.bmFetch, els.bmRemove]) assert.equal(button.disabled, false);
    assert.equal(els.bmTagInput.inert, false);
    assert.equal(els.bmRestrict.inert, false);
  }
});

test('前次保存成功后的刷新失败不会解锁新一轮保存或显示为写入失败', async () => {
  const { page, open, take, bm, els } = setup();
  const refresh = Promise.withResolvers();
  const started = Promise.withResolvers();
  page.afterBookmarkSaved = () => {
    started.resolve();
    return refresh.promise;
  };
  await open(work());
  const first = page.saveBookmarkEdit();
  const write = take('');
  write.resolve(write.body);
  await started.promise;
  await open(work('77'));
  const second = page.saveBookmarkEdit();
  const next = take('');
  refresh.reject(Error('刷新失败'));
  await first;
  assert.equal(bm.saving, true);
  assert.equal(els.bmSave.disabled, true);
  assert.doesNotMatch(els.bmStatus.textContent, /失败/);
  next.reject(Error('离线'));
  await second;
});

test('保存后的统计请求迟到时，只更新原作品的卡片、查看器或阅读器', async () => {
  for (const moved of [true, false]) {
    for (const switched of [true, false]) {
      const { page, els, refresh } = setup();
      const record = work();
      const card = { _record: record };
      const actions = [];
      const counts = Promise.withResolvers();
      const started = Promise.withResolvers();
      els.reader = { hidden: false };
      Object.assign(page, {
        sideOpen: () => false, state: { cardMap: new Map([[record.pid, card]]) },
        lb: { record }, readerRecord: record,
        loadTagUsage: noop, refreshSpecialCounts: () => actions.push('单独读标签计数'), renderFilters: noop,
        api: () => { started.resolve(); return counts.promise; },
        closeLightbox: () => actions.push('关查看器'), closeReader: () => actions.push('关阅读器'),
        reloadAll: () => actions.push('重载列表'), refreshCard: () => actions.push('刷卡片'),
        renderInfoPanel: () => actions.push('刷查看器'), renderReaderTags: () => actions.push('刷阅读器'),
      });
      const refreshing = refresh(record, moved);
      await started.promise;
      if (switched) {
        page.lb.record = page.readerRecord = work('77');
        card._record = work(); // 相同 pid，新一轮列表记录
      }
      counts.resolve({});
      await refreshing;
      const original = moved ? ['关查看器', '关阅读器'] : ['刷卡片', '刷查看器', '刷阅读器'];
      assert.deepEqual(actions, [...(switched ? [] : original), ...(moved ? ['重载列表'] : [])]);
    }
  }
});

test('收藏保存后标签面板只读一次列表和统计，避免两个请求乱序', async () => {
  for (const moved of [false, true]) {
    const { page, els, refresh } = setup();
    const requests = [];
    els.reader = { hidden: true };
    Object.assign(page, {
      sideOpen: () => true, state: { cardMap: new Map(), sidePanel: 'tags' }, lb: {}, readerRecord: null,
      loadTagUsage: noop, renderFilters: noop, reloadAll: noop, api: async () => ({}),
      refreshSpecialCounts: () => requests.push('独立计数'),
      loadSidePanel: (options) => requests.push(options?.silent ? '补刷' : '重载'),
    });
    await refresh(work(), moved);
    assert.deepEqual(requests, [moved ? '重载' : '补刷']);
  }
});
