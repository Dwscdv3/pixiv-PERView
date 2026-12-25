/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import vm from 'node:vm';

// 只运行评分、挑标签和键盘绑定。按指定顺序交付合成响应，绝不调用服务入口。
const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
const rating = source.indexOf('function bindStars(');
const ratingEnd = source.indexOf('const tagUsage =', rating);
const events = source.indexOf("els.bmPickList.addEventListener('click'");
const eventsEnd = source.indexOf('// ---------- 单张下载', events);
assert(rating >= 0 && ratingEnd > rating && events >= 0 && eventsEnd > events);
const script = new vm.Script(source.slice(rating, ratingEnd) + source.slice(events, eventsEnd), { filename: 'web/app.js' });
const work = (pid) => ({ pid, title: '作品' + pid, source: 'illustPrivate' });
const full = (tag = '风') => ({ data: { code: 'TAGS_FULL', tags: [tag, '云', '雨', '雪', '山', '海', '春', '夏', '秋', '冬'] } });

function setup(viewer = false) {
  const a = work('1001'), b = work('2002');
  const requests = [], notices = [], frames = [];
  const classes = new Set();
  const document = {
    activeElement: null, querySelectorAll: () => [],
    body: { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) } },
  };
  function node() {
    return {
      hidden: false, isConnected: true, dataset: {},
      focus() { document.activeElement = this; },
      addEventListener(type, fn) { this[type] = fn; },
      querySelectorAll() { return []; },
    };
  }
  const els = {
    bmPick: node(), bmPickClose: node(), bmPickLead: node(), bmPickList: node(), bmPickStatus: node(),
    bmModal: { hidden: true }, shareModal: { hidden: true }, addAuthorDialog: { open: false },
    lightbox: { hidden: !viewer }, reader: { hidden: true },
  };
  els.bmPick.hidden = true;
  const button = node();
  const cardMap = new Map([a, b].map((item) => [item.pid, { _record: item, isConnected: true }]));
  const lb = { record: viewer ? a : null, mediaSeq: 1 };
  const page = vm.createContext({
    document, els, lb, state: { cardMap }, gridLoadSeq: 0, accountConflict: null,
    CSS: { escape: String }, escapeHtml: String, displayTitle: (item) => item.title,
    ratingValueOf: () => 0, ratingValueOfTag: () => 0, ratingTagInline: () => '', starValueAt: () => 8,
    afterBookmarkSaved() {}, toast(message) { notices.push(message); },
    requestAnimationFrame(fn) { frames.push(fn); },
    api(path, options) {
      assert.equal(path, '/api/bookmark/rating');
      const job = Promise.withResolvers();
      requests.push({ ...job, body: JSON.parse(options.body) });
      return job.promise;
    },
  });
  script.runInContext(page);
  const flush = () => frames.splice(0).forEach((fn) => fn());
  const take = () => {
    const job = requests.shift();
    assert.ok(job, '应有评分请求');
    return job;
  };
  async function open() {
    const job = page.setRating(a, 8, button);
    take().reject(full());
    await job;
  }
  function escape() {
    const event = {
      key: 'Escape', stopPropagation() { this.stopped = true; }, preventDefault() { this.prevented = true; },
    };
    els.bmPick.keydown(event);
    assert.ok(event.stopped && event.prevented);
  }
  return { page, a, b, lb, document, els, button, cardMap, requests, notices, flush, take, open, escape, node };
}

test('评分迟到时切作品、原对象重开、切到阅读器或网格卡片复用，都不能再弹删除提示', async () => {
  for (const mode of ['other', 'reopen', 'reader', 'card', 'editor', 'changed']) {
    const { page, a, b, lb, els, button, cardMap, take, flush, requests, notices } = setup(mode !== 'card');
    const job = page.setRating(a, 8, button);
    if (mode === 'other') lb.record = b;
    if (mode === 'reopen') lb.mediaSeq++;
    if (mode === 'reader') els.reader.hidden = false;
    if (mode === 'card') cardMap.get(a.pid)._record = b;
    if (mode === 'editor') els.bmModal.hidden = false;
    if (mode === 'changed') a.source = 'illustPublic';
    take().reject(full());
    await job;
    flush();
    assert.equal(els.bmPick.hidden, true, mode);
    assert.match(notices.at(-1), /1001/);
    await page.pickDropTag('风');
    assert.equal(requests.length, 0);
  }
});

test('网格和大图的提示都写明标题与 PID，焦点先到取消，Esc 后回到仍在原位的评分按钮', async () => {
  for (const viewer of [false, true]) {
    const { page, a, document, els, button, node, take, flush, escape, requests } = setup(viewer);
    const row = node();
    let job;
    page.bindStars(row, () => 0, (value, trigger) => { job = page.setRating(a, value, trigger); });
    row.click({ target: { closest: (selector) => selector === '.star' ? button : null }, stopPropagation() {} });
    take().reject(full());
    await job;
    flush();
    assert.equal(els.bmPick.hidden, false);
    assert.match(els.bmPickLead.textContent, /作品1001/);
    assert.match(els.bmPickLead.textContent, /PID\s*1001/i);
    assert.equal(document.activeElement, els.bmPickClose);
    escape();
    flush();
    assert.equal(els.bmPick.hidden, true);
    assert.equal(document.activeElement, button);
    assert.equal(requests.length, 0);
  }
});

test('先取消再交付焦点回调，不能抢回焦点或回到已回收的按钮', async () => {
  const { open, escape, flush, document, button, node } = setup();
  await open();
  button.isConnected = false;
  escape();
  assert.notEqual(document.activeElement, button);
  const other = node();
  other.focus();
  flush();
  assert.equal(document.activeElement, other);
});

test('两个评分请求乱序到达，旧响应不能覆盖正在挑选或正在提交的作品', async () => {
  for (const mode of ['first', 'open', 'busy']) {
    const { page, a, b, button, els, take, requests, escape } = setup();
    const old = page.setRating(a, 8, button);
    const late = take();
    const newer = page.setRating(b, 6, button);
    const current = take();
    if (mode === 'first') {
      late.reject(full('旧'));
      await old;
      assert.equal(els.bmPick.hidden, true);
    }
    current.reject(full('新'));
    await newer;
    const drop = mode === 'busy' && page.pickDropTag('新');
    if (mode !== 'first') {
      late.reject(full('旧'));
      await old;
    }
    assert.match(els.bmPickList.innerHTML, /data-tag="新"/);
    const writing = drop || page.pickDropTag('新');
    const save = take();
    assert.deepEqual(save.body, { pid: b.pid, source: b.source, rating: 6, drop: '新' });
    escape();
    assert.equal(els.bmPick.hidden, false);
    await page.pickDropTag('新');
    assert.equal(requests.length, 0);
    save.resolve({ rating: 6, tags: ['6/10'] });
    await writing;
    assert.equal(els.bmPick.hidden, true);
    assert.deepEqual(b.bookmark_tags, ['6/10']);
    assert.equal(a.bookmark_tags, undefined);
  }
});

test('选择删除前再次核对作用域，作品变化后不再发起写入', async () => {
  const { page, open, a, requests, els, button, document } = setup(true);
  await open();
  a.source = 'illustPublic';
  void page.pickDropTag('风');
  assert.equal(els.bmPick.hidden, true);
  assert.equal(requests.length, 0);
  assert.notEqual(document.activeElement, button);
});

test('标签已变化只允许从新列表中选择，提交失败后仍能取消', async () => {
  const { page, open, take, requests, escape, els, document } = setup();
  await open();
  const first = page.pickDropTag('风');
  take().reject(full('雾'));
  await first;
  assert.match(els.bmPickList.innerHTML, /data-tag="雾"/);
  assert.equal(document.activeElement, els.bmPickClose);
  void page.pickDropTag('风');
  assert.equal(requests.length, 0);
  const retry = page.pickDropTag('雾');
  take().reject(new Error('模拟失败'));
  await retry;
  assert.match(els.bmPickStatus.textContent, /模拟失败/);
  escape();
  assert.equal(els.bmPick.hidden, true);
});

test('Tab 和反向 Tab 不离开选择器，提交时只停在取消按钮', async () => {
  const { page, open, take, document, node, els } = setup();
  const choices = [node(), node()];
  els.bmPickList.querySelectorAll = (selector) => selector === 'button' ? choices : choices.filter((c) => !c.disabled);
  const tab = (shiftKey) => {
    const event = { key: 'Tab', shiftKey, preventDefault() { this.prevented = true; } };
    els.bmPick.keydown(event);
    assert.ok(event.prevented);
  };
  await open();
  tab(true);
  assert.equal(document.activeElement, choices[1]);
  tab(false);
  assert.equal(document.activeElement, els.bmPickClose);
  const submit = page.pickDropTag('风');
  tab(false);
  assert.equal(document.activeElement, els.bmPickClose);
  take().resolve({ rating: 8, tags: ['8/10'] });
  await submit;
});

test('旧评分已写入，统计刷新失败不能解锁或改写另一件作品的删除提示', async () => {
  const { page, open, take, els, b, button, notices, escape } = setup();
  const delayed = Promise.withResolvers();
  page.afterBookmarkSaved = () => delayed.promise;
  await open();
  const old = page.pickDropTag('风');
  take().resolve({ rating: 8, tags: ['8/10'] });
  await tick();
  assert.equal(els.bmPick.hidden, true);
  const other = page.setRating(b, 6, button);
  take().reject(full('新'));
  await other;
  const next = page.pickDropTag('新');
  const writing = take();
  delayed.reject(new Error('统计不可用'));
  await old;
  assert.match(notices.at(-1), /评分已更新.*统计不可用/);
  assert.match(els.bmPickStatus.textContent, /正在写入.*新/);
  escape();
  assert.equal(els.bmPick.hidden, false);
  writing.reject(new Error('模拟失败'));
  await next;
  escape();
  assert.equal(els.bmPick.hidden, true);
});
