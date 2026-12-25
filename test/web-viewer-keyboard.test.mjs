/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

// 只运行查看器、分享弹窗和按键处理。分享请求只进入内存队列。
const read = (file) => readFileSync(new URL('../web/' + file, import.meta.url), 'utf8');
const source = read('app.js');
const html = read('index.html');
function part(from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert(start >= 0 && end > start);
  return source.slice(start, end);
}
const script = new vm.Script([
  part('const SHARE_PENDING_MS', 'async function copyLocalPath('),
  part('const lb = {', 'els.lbStage.addEventListener('),
  part("document.addEventListener('keydown', (event) => {\n  if (event.key !== 'Escape' || event.defaultPrevented)", '// 网格封面：'),
  part("window.addEventListener('keydown', (event) => {", '// 滚动 = 重画可见行'),
].join('\n'), { filename: 'web/app.js' });

const record = (pid) => ({ pid, type: 'illust', pages: 3, hasImage: true, localPages: [0, 1, 2] });

function setup() {
  const requests = [], notices = [];
  const document = { addEventListener(type, handle) { this[type] = handle; } };
  function node(tag = 'button') {
    const attrs = new Map();
    const el = {
      tagName: tag.toUpperCase(), isConnected: true, children: [], style: {}, dataset: {},
      tabIndex: tag === 'button' || tag === 'input' ? 0 : -1, className: '', hidden: false,
      classList: {
        contains: (name) => el.className.split(' ').includes(name),
        toggle(name, active) {
          const set = new Set(el.className.split(' '));
          if (active) set.add(name); else set.delete(name);
          el.className = [...set].join(' ');
        },
      },
      setAttribute(key, value) { attrs.set(key, String(value)); },
      getAttribute(key) { return attrs.get(key) ?? null; },
      removeAttribute(key) { attrs.delete(key); },
      addEventListener(type, handle) { this[type] = handle; },
      appendChild(child) { this.children.push(child); },
      replaceChildren(fragment) {
        if (this.contains(document.activeElement)) document.activeElement = document.body;
        this.children = fragment.children;
      },
      contains(child) { return this === child || this.children.some((item) => item.contains(child)); },
      querySelectorAll(selector) {
        const items = this.children.flatMap((child) => [child, ...child.querySelectorAll('*')]);
        if (selector === '*') return items;
        if (selector === '.share-cell') return [];
        if (selector.startsWith('.lb-page-thumb')) return items.filter((item) => item.classList.contains('lb-page-thumb'));
        return items.filter((item) => item.tabIndex >= 0 && !item.disabled);
      },
      querySelector(selector) {
        const items = this.querySelectorAll(selector);
        return selector.endsWith('.active') ? items.find((item) => item.classList.contains('active')) : items[0];
      },
      closest(selector) { return selector === '.lb-page-thumb' && el.classList.contains('lb-page-thumb') ? el : null; },
      getClientRects() { return this.hidden ? [] : [{}]; },
      focus() { document.activeElement = this; },
      select() {},
      scrollIntoView() {},
    };
    return el;
  }
  document.createElement = node;
  document.createDocumentFragment = () => node('fragment');
  document.body = node('body');
  const opener = node();
  opener.focus();
  const els = Object.fromEntries([...html.matchAll(/<(\w+)[^>]*\bid="((?:lb|share)\w+|lightbox|ctxMenu|bmModal|bmPick|reader|addAuthorDialog)"/g)]
    .map(([, tag, id]) => [id, node(tag)]));
  els.lightbox.children = [els.lbPages, els.lbPanel, els.lbShare, els.lbClose, els.lbPrev, els.lbNext];
  els.shareModal.children = [els.shareClose, els.shareInput, els.shareCancel, els.shareGo];
  for (const key of ['lightbox', 'shareModal', 'ctxMenu', 'bmModal', 'bmPick', 'reader']) els[key].hidden = true;
  const page = vm.createContext({
    document, els, window: { addEventListener: document.addEventListener }, thumbUrlVersion: 1, glassUI: null,
    accountUi: { open: false }, toast: (message) => notices.push(message),
    postJson(path, body) {
      assert.equal(path, '/api/telegram/share');
      const job = Promise.withResolvers();
      requests.push({ ...job, body: JSON.parse(JSON.stringify(body)) });
      return job.promise;
    },
  });
  script.runInContext(page);
  const lb = vm.runInContext('lb', page);
  for (const name of ['markViewed', 'ensureDownloaded', 'fetchDescription', 'enqueueMissingPages', 'stopStageVideo',
    'stopUgoiraPolling', 'endMediaWait']) page[name] = () => {};
  page.showLightboxPage = () => page.renderPageStrip(lb.record, lb.record.pages, lb.index);
  function key(value, shiftKey = false, repeat = false) {
    const event = { key: value, shiftKey, repeat, target: document.activeElement,
      preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() { this.stopped = true; } };
    document.keydown(event);
    if (!event.stopped) page.window.keydown(event);
    return event;
  }
  return { page, document, els, opener, requests, key, notices };
}

test('查看器声明对话框和两栏名称，Tab 在页条与最后一个可用按钮间循环', async () => {
  const { page, document, els, key } = setup();
  // 焦点循环从列表中段开始，随后模拟到达末尾。此夹具不加载网格分页。
  page.hasNextRecord = page.hasPrevRecord = () => true;
  await page.openLightbox(record('1001'));
  assert.equal(document.activeElement, els.lightbox);
  const thumb = els.lbPages.children[0];
  assert.equal(thumb.tagName, 'BUTTON');
  assert.equal(thumb.type, 'button');
  assert.equal(thumb.getAttribute('aria-label'), '第 1 页');
  assert.equal(thumb.getAttribute('aria-current'), 'page');
  assert.ok(key('Tab').defaultPrevented);
  assert.equal(document.activeElement, thumb);
  key('Tab', true);
  assert.equal(document.activeElement, els.lbNext);
  key('Tab');
  assert.equal(document.activeElement, thumb);
  els.lbNext.disabled = true;
  key('Tab', true);
  assert.equal(document.activeElement, els.lbPrev);
  const root = html.match(/<div id="lightbox"[^>]*>/)[0];
  for (const attr of ['role="dialog"', 'aria-modal="true"', 'tabindex="-1"']) assert.ok(root.includes(attr));
  for (const id of ['lbPages', 'lbPanel']) {
    assert.match(html.match(new RegExp('<aside[^>]*id="' + id + '"[^>]*>'))[0], /aria-label="[^"]*[\u4e00-\u9fff]/);
  }
  assert.match(html, /<aside[^>]*id="lbPanel"[^>]*>\s*<div[^>]*id="lbPanelBody"/);
});

test('分段选择器消费的方向键不会再被灯箱用来换作品', async () => {
  const { page, els } = setup();
  await page.openLightbox(record('1001'));
  const moves = [];
  page.stepRecord = delta => moves.push(delta);
  for (const key of ['ArrowLeft', 'ArrowRight']) {
    page.window.keydown({ key, target: els.lbPanel, defaultPrevented: true, preventDefault() {} });
  }
  assert.deepEqual(moves, []);
  page.window.keydown({ key: 'ArrowRight', target: els.lightbox, preventDefault() {} });
  assert.deepEqual(moves, [1]);
});

test('翻页和切作品时焦点跟着已聚焦的缩略图，不抢其他按钮焦点，退出回到原入口', async () => {
  const { page, document, els, key, opener } = setup();
  await page.openLightbox(record('1001'));
  els.lbPages.children[0].focus();
  key('PageDown');
  const selected = els.lbPages.children[1];
  assert.equal(document.activeElement, selected);
  assert.equal(selected.getAttribute('aria-current'), 'page');
  assert.equal(els.lbPages.children[0].getAttribute('aria-current'), null);
  assert.deepEqual(els.lbPages.children.map((n) => n.tabIndex), [-1, 0, -1]);
  await page.openLightbox(record('2002'));
  assert.equal(document.activeElement, els.lbPages.children[0]);
  els.lbNext.focus();
  await page.openLightbox(record('3003'));
  assert.equal(document.activeElement, els.lbNext);
  key('Escape');
  assert.equal(document.activeElement, opener);
});

test('分享页码弹窗自行循环焦点，Esc 返回触发按钮，不能顺带关闭查看器', async () => {
  const { page, els, document, key, requests } = setup();
  await page.openLightbox(record('1001'));
  els.lbShare.focus();
  key('t');
  assert.equal(document.activeElement, els.shareInput);
  els.shareClose.focus();
  key('Tab', true);
  assert.equal(document.activeElement, els.shareGo);
  key('Tab');
  assert.equal(document.activeElement, els.shareClose);
  key('Escape');
  assert.equal(els.shareModal.hidden, true);
  assert.equal(els.lightbox.hidden, false);
  assert.equal(document.activeElement, els.lbShare);
  assert.equal(requests.length, 0);
});

test('同一作品快速分享与挑页提交共用在途检查，旧成功回包不能关闭新弹窗', async () => {
  for (const same of [true, false]) {
    const { page, els, requests, key } = setup();
    const a = record('1001');
    page.openSharePicker(a);
    const first = page.submitShare();
    void page.submitShare();
    void page.shareToTelegram(a);
    assert.equal(requests.length, 1);
    assert.equal(els.shareGo.disabled, true);
    key('Escape');
    page.openSharePicker(same ? a : record('2002'));
    assert.equal(els.shareGo.disabled, same);
    els.shareInput.value = '2';
    els.shareInput.input();
    assert.equal(els.shareGo.disabled, same);
    requests[0].resolve({ ok: true });
    await first;
    assert.equal(els.shareModal.hidden, false);
    assert.equal(els.shareGo.disabled, false);
    assert.equal(els.shareInput.value, '2');
  }
});

test('重复分享确认仅属于原弹窗，旧冲突响应不能授权新弹窗强制发送', async () => {
  for (const mode of ['reopen', 'change', 'same']) {
    const { page, els, requests, key } = setup();
    const a = record('1001');
    page.openSharePicker(a);
    const first = page.submitShare();
    if (mode === 'reopen') { key('Escape'); page.openSharePicker(a); }
    requests[0].reject({ status: 409, data: { code: 'SHARED_BEFORE' } });
    await first;
    assert.equal(els.shareGo.disabled, false);
    if (mode === 'change') {
      els.shareInput.value = '2';
      els.shareInput.input();
    }
    const retry = page.submitShare();
    assert.equal(requests[1].body.force, mode === 'same' ? true : undefined);
    assert.deepEqual(requests[1].body.pages, mode === 'change' ? [2] : [1, 2, 3]);
    requests[1].reject(new Error('模拟失败'));
    await retry;
    assert.equal(els.shareModal.hidden, false);
    assert.equal(els.shareGo.disabled, false);
  }
});

test('单页快速分享被拦后，按住 Enter 或快捷键不能当作再次确认', async () => {
  const { page, els, key, requests } = setup();
  const a = { ...record('1001'), pages: 1 };
  await page.openLightbox(a);
  els.lbShare.focus();
  const first = page.shareToTelegram(a);
  requests[0].reject({ status: 409, data: { code: 'SHARED_BEFORE' } });
  await first;
  assert.ok(key('Enter', false, true).defaultPrevented);
  key('t', false, true);
  assert.equal(requests.length, 1);
  const retry = page.shareToTelegram(a);
  assert.equal(requests[1].body.force, true);
  requests[1].resolve({ ok: true });
  await retry;
});
