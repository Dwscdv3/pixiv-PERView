/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import vm from 'node:vm';

// 只运行大图这一段普通脚本。保留真实的翻页、关闭、版本操作、媒体条与进度轮询，
// 不启动应用，不请求文件。用可控的返回顺序模拟用户连续操作。
const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
const start = source.indexOf('const lb = {');
const end = source.indexOf('els.lbStage.addEventListener(', start);
assert(start >= 0 && end > start);
const queueStart = source.indexOf('function applyQueueState(');
const queueEnd = source.indexOf('// ---------- 右栏：下载管理', queueStart);
assert(queueStart >= 0 && queueEnd > queueStart);
const emptyStart = source.indexOf("els.lbEmpty.addEventListener('click'");
const emptyEnd = source.indexOf('/**', emptyStart);
const waitStart = source.indexOf('async function ensureDownloaded(');
const waitEnd = source.indexOf('// ---------- 防封号横幅', waitStart);
assert(emptyStart >= 0 && emptyEnd > emptyStart && waitStart >= 0 && waitEnd > waitStart);
const viewer = new vm.Script(source.slice(queueStart, queueEnd) + source.slice(start, end) +
  source.slice(emptyStart, emptyEnd) + source.slice(waitStart, waitEnd), { filename: 'app.js' });
const record = (pid) => ({ pid, type: 'illust', pages: 2, hasImage: true, localPages: [0, 1] });
const available = { hasOriginal: true, hasCompressed: true };

function browser({ player = false } = {}) {
  const pending = [];
  const messages = [];
  const timers = new Set();
  const polls = new Set();
  let progress;
  const box = {
    isConnected: true,
    innerHTML: '',
    querySelector: () => null,
    insertAdjacentHTML(_position, text) {
      progress = {
        textContent: text,
        querySelector: (selector) => selector === '.media-progress-text' ? progress : null,
        remove() { progress = null; },
      };
    },
  };
  const sources = [];
  const image = {
    style: {},
    get src() { return this.url; },
    set src(url) { sources.push(url); this.url = url; },
    removeAttribute(key) { if (key === 'src') delete this.url; },
  };
  const records = new Map();
  const api = (path, opts) => {
    const deferred = Promise.withResolvers();
    pending.push({ path, body: opts?.body && JSON.parse(opts.body), ...deferred });
    return deferred.promise;
  };
  const ctx = vm.createContext({
    api, postJson: (path, data) => api(path, { body: JSON.stringify(data) }),
    window: { confirm: () => true, prompt: () => '75' },
    document: { body: { style: {} } },
    els: {
      lightbox: { hidden: true, focus() {} }, lbImage: image, lbVideo: {}, lbNext: {}, lbPrev: {},
      lbEmpty: { querySelector: () => null, addEventListener(name, fn) { this[name] = fn; } },
      lbStage: { classList: { toggle() {} } },
      lbPanel: {
        addEventListener(name, fn) { this[name] = fn; },
        querySelector: (selector) => selector === '[data-media-box]' ? box : progress,
      },
    },
    glassUI: null, pageAccount: '101', TRASH_ICON: '', escapeHtml: String,
    toast: (message) => messages.push(message),
    setInterval(fn) { timers.add(fn); return fn; },
    clearInterval: (id) => timers.delete(id),
    setTimeout(fn) { polls.add(fn); return fn; },
    clearTimeout: (id) => polls.delete(id),
    state: { cardMap: new Map() }, recordByPid: (pid) => records.get(pid),
    loadedRecords: () => records.values(), startPolling() {},
    renderEmptyStage(_record, kind) { Object.assign(ctx.els.lbEmpty, { hidden: false, kind }); },
  });
  viewer.runInContext(ctx);
  const ensureDownloaded = ctx.ensureDownloaded;
  ctx.ensureDownloaded = async () => true;
  for (const name of ['markViewed', 'renderPageStrip', 'renderInfoPanel', 'fetchDescription',
    'enqueueMissingPages', 'playStageVideo', 'stopStageVideo', 'resetTransform', 'hasPrevRecord', 'hasNextRecord']) {
    if (player && (name === 'playStageVideo' || name === 'stopStageVideo')) continue;
    ctx[name] = () => {};
  }
  const lb = vm.runInContext('lb', ctx);
  return {
    ctx, lb, pending, messages, timers, polls, image, box, records, sources, ensureDownloaded,
    progress: () => progress?.textContent,
    take(path) {
      const request = pending.shift();
      assert.equal(request?.path, path);
      return request;
    },
  };
}

test('单页竖图与有页条时同心，宽图借用空位，窄屏与基础外观仍按真实边界适应', () => {
  const { ctx, image } = browser();
  Object.assign(ctx.els.lbStage, { clientWidth: 1376, clientHeight: 850 });
  ctx.els.lbPanel.offsetLeft = 1024;
  ctx.els.lbPanelBody = { childElementCount: 1 };
  ctx.els.lbPages = { childElementCount: 0, offsetLeft: 0, offsetWidth: 0 };
  ctx.getComputedStyle = (node) => {
    assert.equal(node, ctx.els.lbPages);
    return { left: '12px', width: '200px' };
  };
  const fit = () => {
    const { left, width } = ctx.availRect();
    return [left + width / 2, width];
  };
  image.clientWidth = 638;
  assert.deepEqual(fit(), [512, 1024]);
  ctx.glassUI = { compactViewer: { matches: false } };
  assert.deepEqual(fit(), [618, 812]);
  image.clientWidth = 900;
  assert.deepEqual(fit(), [574, 900]);
  image.clientWidth = 1376;
  assert.deepEqual(fit(), [512, 1024]);
  Object.assign(ctx.els.lbPages, { childElementCount: 4, offsetLeft: 12, offsetWidth: 200 });
  assert.deepEqual(fit(), [618, 812]);
  ctx.glassUI.compactViewer.matches = true;
  ctx.els.lbStage.clientWidth = 390;
  assert.deepEqual(fit(), [195, 390]);
});

test('当前作品变更立即更新边界箭头，点击折返不等上一件的首图', async () => {
  const { ctx, lb } = browser();
  const a = record('1001'), b = record('1002');
  ctx.hasPrevRecord = () => lb.record === b;
  ctx.hasNextRecord = () => lb.record === a;
  await ctx.openLightbox(a);
  assert.equal(ctx.els.lbPrev.disabled, true);
  const wait = Promise.withResolvers();
  ctx.ensureDownloaded = (item) => item === b ? wait.promise : true;
  const pending = ctx.openLightbox(b);
  assert.equal(ctx.els.lbPrev.disabled, false);
  assert.equal(ctx.els.lbNext.disabled, true);
  await ctx.openLightbox(a);
  wait.resolve(true);
  await pending;
  assert.equal(lb.record, a);
  assert.equal(ctx.els.lbPrev.disabled, true);
  assert.equal(ctx.els.lbNext.disabled, false);
});

test('版本选择器滑回原段不会重载，反选只撤下等待，迟到的压缩结果不能接管舞台', async () => {
  const { ctx, lb, take, pending, image, sources, messages, timers } = browser();
  await ctx.openLightbox(record('1001'));
  image.naturalWidth = 720;
  const select = (version) => {
    const button = {
      dataset: { mediaVersion: version },
      classList: { contains: (name) => name === 'on' && version === 'orig' },
      closest: (selector) => selector === '[data-media-version]' ? button : null,
    };
    ctx.els.lbPanel.click({ target: button });
  };
  select('orig');
  assert.equal(pending.length, 0);
  select('compressed');
  select('compressed');
  take('/api/media/1001/0').resolve({ hasOriginal: true, hasCompressed: false });
  await flush();
  const compress = take('/api/media/compress');
  assert.equal(timers.size, 1);
  select('compressed');
  select('orig');
  assert.equal(timers.size, 0);
  assert.equal(pending.length, 0);
  compress.resolve({});
  await flush();
  assert.equal(lb.version, 'auto');
  assert.equal(sources.length, 1);
  assert.deepEqual(messages, []);
  assert.equal(pending.length, 0);
  // 载入失败后原段可以重试，不能被去重逻辑拦住。
  image.hidden = true;
  select('orig');
  take('/api/media/1001/0').resolve(available);
  await flush();
  assert.equal(image.hidden, false);
  assert.match(image.src, /&v=orig$/);
});

test('原图查询迟到不替换下一件的图片，也不为已离开的页补发下载', async () => {
  for (const hasOriginal of [true, false]) {
    const { ctx, lb, take, pending, image } = browser();
    await ctx.openLightbox(record('1001'));
    const change = ctx.switchMediaVersion('orig');
    const info = take('/api/media/1001/0');
    await ctx.openLightbox(record('2002'));
    ctx.stepPage(1);
    info.resolve({ hasOriginal });
    await flush();
    assert.match(image.src, /^\/api\/full\/2002\/1\?/);
    assert.equal(lb.version, 'auto');
    assert.equal(pending.length, 0);
    await change;
  }
});

test('同页反向切换、翻页再返回、重新打开同一对象，只有最后的操作能换图', async () => {
  for (const mode of ['same', 'pages', 'reopen']) {
    const { ctx, lb, image, take, pending } = browser();
    const a = record('1001');
    await ctx.openLightbox(a);
    const first = ctx.switchMediaVersion('orig');
    const late = take('/api/media/1001/0');
    if (mode === 'pages') {
      ctx.stepPage(1);
      ctx.stepPage(-1);
    } else if (mode === 'reopen') {
      ctx.closeLightbox();
      await ctx.openLightbox(a);
    }
    const last = ctx.switchMediaVersion('compressed');
    take('/api/media/1001/0').resolve(available);
    await last;
    take('/api/media/1001/0').resolve(available);
    late.resolve(available);
    await first;
    assert.equal(lb.version, 'compressed', mode);
    assert.match(image.src, /&v=compressed$/);
    assert.equal(pending.length, 0);
  }
});

test('打开 A→B→A 后首个下载完成不能重置新页，关闭后压缩响应不能再载入图片', async () => {
  const { ctx, image, lb, take, timers, messages, pending } = browser();
  const a = record('1001');
  const delayed = Promise.withResolvers();
  ctx.ensureDownloaded = () => delayed.promise;
  const first = ctx.openLightbox(a);
  ctx.ensureDownloaded = async () => true;
  await ctx.openLightbox(record('2002'));
  await ctx.openLightbox(a);
  const change = ctx.switchMediaVersion('compressed');
  take('/api/media/1001/0').resolve(available);
  await change;
  take('/api/media/1001/0').resolve(available);
  delayed.resolve(true);
  await first;
  assert.equal(lb.version, 'compressed');
  const compress = ctx.compressWithQuality();
  const job = take('/api/media/compress');
  assert.deepEqual(job.body, { pid: '1001', page: 0, quality: 75 });
  ctx.closeLightbox();
  job.resolve({});
  await compress;
  assert.equal(image.src, undefined);
  assert.equal(timers.size, 0);
  assert.equal(pending.length, 0);
  assert.deepEqual(messages, []);
});

test('删除响应只扣除发起操作时的页，不重置当前页或另一件的版本', async () => {
  for (const other of [false, true]) {
    const { ctx, take, lb, image, messages } = browser();
    const a = record('1001');
    await ctx.openLightbox(a);
    const deletion = ctx.handleMediaDelete('delete-orig');
    const request = take('/api/media/delete');
    assert.deepEqual(request.body, { pid: '1001', page: 0, what: 'orig' });
    if (other) await ctx.openLightbox(record('2002'));
    ctx.stepPage(1);
    const change = ctx.switchMediaVersion('compressed');
    const path = '/api/media/' + lb.record.pid + '/1';
    take(path).resolve(available);
    await change;
    take(path).resolve(available);
    const current = image.src;
    request.resolve({ bytes: 4096, hasOriginal: false, hasCompressed: false });
    await deletion;
    assert.deepEqual([...a.localPages], [1]);
    assert.equal(a.hasImage, true);
    assert.equal(image.src, current);
    assert.equal(lb.version, 'compressed');
    assert.deepEqual(messages, []);
  }
});

test('迟到的轮询和下载错误不能污染同页后一次压缩的进度或错误提示', async () => {
  const { ctx, take, timers, progress, messages, image } = browser();
  await ctx.openLightbox(record('1001'));
  const first = ctx.switchMediaVersion('orig');
  take('/api/media/1001/0').resolve({ hasOriginal: false });
  await flush();
  const download = take('/api/media/original');
  const stale = ctx.pollMediaWait();
  const status = take('/api/media/1001/0');
  const last = ctx.compressWithQuality();
  const compress = take('/api/media/compress');
  status.resolve({ task: { download: { ratio: 0.4 } } });
  await stale;
  assert.match(progress(), /正在压缩/);
  download.reject(new Error('旧下载失败'));
  await first;
  assert.equal(timers.size, 1);
  assert.deepEqual(messages, []);
  compress.resolve({});
  await last;
  assert.equal(timers.size, 0);
  assert.equal(progress(), undefined);
  assert.match(image.src, /&v=compressed$/);
  assert.match(image.src, /[?&]uid=101&/);
  take('/api/media/1001/0').resolve(available);
});

test('媒体条在翻页后复用节点，旧页的失败不能覆盖已到达的新数据', async () => {
  const { ctx, take, box } = browser();
  const a = record('1001');
  await ctx.openLightbox(a);
  const old = ctx.renderMediaBox(a, 0);
  const late = take('/api/media/1001/0');
  ctx.stepPage(1);
  const current = ctx.renderMediaBox(a, 1);
  take('/api/media/1001/1').resolve(available);
  await current;
  late.reject(new Error('旧页错误'));
  await old;
  assert.match(box.innerHTML, /data-media-version="orig"/);
});

test('空态下载失败不能把同页仍在读取的媒体条永久作废', async () => {
  for (const downloadFirst of [true, false]) {
    const { ctx, box, take, messages, pending } = browser();
    const a = { ...record('1001'), hasImage: false, localPages: [] };
    await ctx.openLightbox(a);
    const loading = ctx.renderMediaBox(a, 0);
    const read = take('/api/media/1001/0');
    const button = { dataset: { downloadRecord: a.pid } };
    const download = ctx.downloadEmptyPage(button);
    const job = take('/api/download');
    async function fail() {
      job.reject(new Error('无法入队'));
      await download;
    }
    if (downloadFirst) await fail();
    read.resolve({ hasOriginal: false, hasCompressed: false });
    await loading;
    if (!downloadFirst) await fail();
    assert.match(box.innerHTML, /data-media-action="original"/);
    assert.equal(button.disabled, false);
    assert.deepEqual(messages, ['无法入队']);
    assert.equal(pending.length, 0);
  }
});

test('当前页最后一版删除后不立即向会触发下载的大图接口索要同一页', async () => {
  const { ctx, take, image, messages } = browser();
  const a = record('1001');
  await ctx.openLightbox(a);
  const deletion = ctx.handleMediaDelete('delete-compressed');
  take('/api/media/delete').resolve({ bytes: 512, hasOriginal: false, hasCompressed: false });
  await deletion;
  assert.equal(image.src, undefined);
  assert.equal(ctx.els.lbEmpty.hidden, false);
  assert.match(messages[0], /已删除压缩版/);
  ctx.stepPage(1);
  assert.match(image.src, /^\/api\/full\/1001\/1\?/);
});

async function deletePage(viewer, pages, page) {
  const { ctx, take, records } = viewer;
  const a = { ...record('1001'), pages, localPages: Array.from({ length: pages }, (_, i) => i) };
  records.set(a.pid, a);
  await ctx.openLightbox(a);
  if (page) ctx.stepPage(page);
  const queue = { doneList: [a.pid], donePages: [{ pid: a.pid, page }] };
  ctx.applyQueueState(queue);
  const deletion = ctx.handleMediaDelete('delete-orig');
  take('/api/media/delete').resolve({ bytes: 512, hasOriginal: false, hasCompressed: false });
  await deletion;
  return { a, queue };
}

test('删空页重新下载原图能退出空态，不依赖队列重复播报或重复取图', async () => {
  for (const [pages, page] of [[1, 0], [2, 0], [2, 1]]) {
    const viewer = browser();
    const { ctx, lb, image, sources, take, pending } = viewer;
    const { a, queue } = await deletePage(viewer, pages, page);
    ctx.applyQueueState(queue); // recentDone 和 donePages 里还留着删除之前的完成消息
    assert.equal(a.hasImage, pages > 1);
    assert.equal(a.localPages.includes(page), false);
    assert.equal(image.src, undefined);
    const before = sources.length;
    const path = '/api/media/1001/' + page;
    ctx.renderInfoPanel = () => void ctx.renderMediaBox(a, page);
    const change = ctx.switchMediaVersion('orig');
    take(path).resolve({ hasOriginal: false, hasCompressed: false });
    await flush();
    const job = take('/api/media/original');
    assert.deepEqual(job.body, { pid: a.pid, page });
    job.resolve({ ok: true, hasOriginal: true });
    await change;
    ctx.applyQueueState(queue);
    assert.equal(image.hidden, false);
    assert.equal(image.style.visibility, '');
    assert.equal(ctx.els.lbEmpty.hidden, true);
    assert.equal(typeof image.onerror, 'function');
    assert.equal(lb.version, 'orig');
    assert.match(image.src, /&v=orig$/);
    assert.equal(a.hasImage, true);
    assert.deepEqual([...a.localPages], pages === 1 ? [0] : [0, 1]);
    image.onload();
    take(path).resolve({ hasOriginal: true });
    assert.equal(sources.length, before + 1);
    assert.equal(pending.length, 0);
  }
});

test('补原图期间翻页再切压缩版，迟到的下载仅恢复原页的本地标记', async () => {
  const viewer = browser();
  const { ctx, lb, take, image, sources, pending } = viewer;
  const { a, queue } = await deletePage(viewer, 2, 0);
  const change = ctx.switchMediaVersion('orig');
  take('/api/media/1001/0').resolve({ hasOriginal: false });
  await flush();
  const job = take('/api/media/original');
  ctx.stepPage(1);
  const other = ctx.switchMediaVersion('compressed');
  take('/api/media/1001/1').resolve(available);
  await other;
  take('/api/media/1001/1').resolve(available);
  const before = sources.length;
  job.resolve({ ok: true, hasOriginal: true });
  await change;
  ctx.applyQueueState(queue);
  assert.equal(lb.index, 1);
  assert.equal(lb.version, 'compressed');
  assert.match(image.src, /^\/api\/full\/1001\/1\?.*&v=compressed$/);
  assert.equal(sources.length, before);
  assert.equal(pending.length, 0);
  assert.deepEqual([...a.localPages], [0, 1]);
});

test('已显示的图片切版本只换一次图，载入后保留缩放和位移，不重复刷新媒体条', async () => {
  const { ctx, lb, take, image, sources, pending } = browser();
  await ctx.openLightbox(record('1001'));
  Object.assign(lb, { fitted: false, scale: 2.5, tx: 8, ty: -5 });
  ctx.resetTransform = () => assert.fail('不应重置变换');
  ctx.applyTransform = () => {};
  const change = ctx.switchMediaVersion('compressed');
  take('/api/media/1001/0').resolve(available);
  await change;
  image.onload();
  take('/api/media/1001/0').resolve(available);
  assert.deepEqual([lb.fitted, lb.scale, lb.tx, lb.ty], [false, 2.5, 8, -5]);
  assert.equal(sources.length, 2);
  assert.equal(pending.length, 0);
});

test('首帧就绪后才能推入动图，损坏视频显示编码入口，迟到的回调不接管后续页', async () => {
  const { ctx, image } = browser({ player: true });
  const video = Object.assign(ctx.els.lbVideo, {
    hidden: true, dataset: {}, readyState: 0,
    play() { this.playing = true; return Promise.resolve(); },
    pause() { this.playing = false; },
    load() {},
    removeAttribute(key) { delete this[key]; },
    getAttribute(key) { return this[key]; },
  });
  const events = [];
  ctx.glassUI = {
    compactViewer: { matches: false },
    viewer: {
      turn(horizontal, direction) { events.push([horizontal, direction]); },
      loaded() { events.push('ready'); },
    },
  };
  const item = { ...record('101'), type: 'ugoira', localUgoiraVideo: true };
  await ctx.openLightbox(item, null, false, 1);
  assert.deepEqual(events, [[true, 1]]);
  const lateError = video.onerror;
  const lateReady = video.onloadeddata;
  lateReady();
  assert.equal(events.pop(), 'ready');
  await ctx.openLightbox(record('102'), null, false, -1);
  lateReady();
  lateError();
  assert.deepEqual(events, [[true, 1], [true, -1]]);
  assert.equal(video.playing, false);
  assert.equal(video.src, undefined);
  assert.equal(video.poster, undefined);
  assert.ok(!image.hidden && ctx.els.lbEmpty.hidden);
  image.onerror();
  assert.equal(events.pop(), 'ready');
  assert.match(ctx.els.lbEmpty.textContent, /载入失败/);
  await ctx.openLightbox(item, null, false, 1);
  video.onerror();
  assert.equal(events.pop(), 'ready');
  assert.equal(ctx.els.lbEmpty.kind, 'ugoira');
  assert.equal(video.src, undefined);
  assert.equal(video.playing, false);
});

test('首图等待中可上下翻漫画页，到图时显示当前页且不覆盖主动选择的版本', async () => {
  for (const mode of ['return', 'next', 'version', 'pending-version']) {
    const { ctx, lb, take, image, records, sources } = browser();
    const a = { ...record('1001'), type: 'manga', hasImage: false, localPages: [] };
    records.set(a.pid, a);
    const first = Promise.withResolvers();
    ctx.ensureDownloaded = async () => {
      a.downloading = true;
      await first.promise;
      a.localPages = [...new Set([0, ...a.localPages])];
      a.hasImage = true;
      a.downloading = false;
    };
    const opening = ctx.openLightbox(a, null, false, 1);
    assert.equal(ctx.els.lbEmpty.kind, 'loading');
    ctx.stepPage(1);
    if (mode === 'return') ctx.stepPage(-1);
    assert.equal(ctx.els.lbEmpty.kind, 'loading');
    const version = mode.endsWith('version');
    const change = version && ctx.switchMediaVersion('compressed');
    const info = version && take('/api/media/1001/1');
    if (mode === 'version') {
      info.resolve(available);
      await change;
    }
    first.resolve();
    await opening;
    ctx.applyDonePages([{ pid: a.pid, page: 0 }]);
    if (mode === 'pending-version') {
      info.resolve(available);
      await change;
    }
    assert.equal(lb.index, mode === 'return' ? 0 : 1);
    assert.equal(lb.version, version ? 'compressed' : 'auto');
    assert.equal(image.hidden, false);
    assert.equal(ctx.els.lbEmpty.hidden, true);
    assert.ok(image.src.startsWith('/api/full/1001/' + lb.index + '?'));
    if (mode !== 'pending-version') assert.equal(sources.length, 1);
  }
});

test('已部分下载的多页作品只打开一次，不重复刷新舞台', async () => {
  const { ctx, sources } = browser();
  await ctx.openLightbox({ ...record('1001'), downloading: true, localPages: [1] }, null, false, 1);
  assert.equal(sources.length, 1);
});

test('大图接口按需补齐缺页后重新核对媒体，队列先到与空响应晚到都不漏刷', async () => {
  for (const queueFirst of [false, true]) {
    for (const staleFirst of [false, true]) {
      const { ctx, lb, take, image, records, box, pending, sources } = browser();
      const a = { ...record('1001'), localPages: [0] };
      records.set(a.pid, a);
      await ctx.openLightbox(a);
      ctx.renderInfoPanel = () => void ctx.renderMediaBox(a, lb.index);
      ctx.stepPage(1);
      const empty = take('/api/media/1001/1');
      if (staleFirst) {
        empty.resolve({ hasOriginal: false, hasCompressed: false });
        await flush();
        assert.match(box.innerHTML, /data-media-action="original"/);
      }
      if (queueFirst) ctx.applyQueueState({ donePages: [{ pid: a.pid, page: 1 }] });
      image.onload();
      take('/api/media/1001/1').resolve({ hasOriginal: true, ext: 'JPEG' });
      await flush();
      if (!staleFirst) {
        empty.resolve({ hasOriginal: false, hasCompressed: false });
        await flush();
      }
      assert.match(box.innerHTML, /data-media-action="compress"/);
      assert.match(box.innerHTML, /data-media-action="delete-orig"/);
      assert.deepEqual([...a.localPages], [0, 1]);
      assert.equal(sources.length, 2);
      ctx.stepPage(-1);
      take('/api/media/1001/0').resolve(available);
      image.onload();
      assert.equal(pending.length, 0);
    }
  }
});

test('补图成功时已主动选版本，不插入另一笔旧版媒体请求', async () => {
  const { ctx, take, image, pending } = browser();
  const a = { ...record('1001'), localPages: [0] };
  await ctx.openLightbox(a);
  ctx.stepPage(1);
  const version = ctx.switchMediaVersion('compressed');
  const info = take('/api/media/1001/1');
  image.onload();
  assert.equal(pending.length, 0);
  info.resolve(available);
  await version;
  image.onload();
  take('/api/media/1001/1').resolve(available);
  assert.equal(pending.length, 0);
});

test('空态“下载这张图”核对实际页，离开后不再轮询或切换图片', async () => {
  for (const mode of ['stay', 'turn', 'close']) {
    const viewer = browser();
    const { ctx, take, image, pending, timers, polls, sources } = viewer;
    const { a } = await deletePage(viewer, 2, 1);
    const button = { dataset: { downloadRecord: a.pid } };
    ctx.els.lbEmpty.click({ target: { closest: () => button } });
    const job = take('/api/download');
    assert.deepEqual(job.body, { pid: a.pid, mode: 'full' });
    job.resolve({ added: 1 });
    await flush();
    for (const tick of timers) void tick();
    const info = take('/api/media/1001/1');
    if (mode === 'turn') ctx.stepPage(-1);
    if (mode === 'close') ctx.closeLightbox();
    const before = sources.length;
    info.resolve({ hasCompressed: mode === 'stay' });
    await flush();
    if (mode === 'stay') {
      assert.equal(image.hidden, false);
      assert.match(image.src, /^\/api\/full\/1001\/1\?/);
      assert.deepEqual([...a.localPages], [0, 1]);
      assert.equal(sources.length, before + 1);
    } else assert.equal(sources.length, before);
    assert.equal(timers.size + polls.size + pending.length, 0);
  }
});

test('漫画首图轮询与队列快照先后互换，切页返回也只请求一张图', async () => {
  for (const mode of ['poll', 'queue', 'queue-and-turn']) {
    const { ctx, take, ensureDownloaded, image, records, sources } = browser();
    const a = { ...record('1001'), type: 'manga', hasImage: false, localPages: [] };
    records.set(a.pid, a);
    ctx.ensureDownloaded = ensureDownloaded;
    const opening = ctx.openLightbox(a, null, false, 1);
    await flush();
    const info = take('/api/media/1001/0');
    if (mode !== 'queue') {
      ctx.stepPage(1);
      ctx.stepPage(-1);
    }
    const done = [{ pid: a.pid, page: 0 }];
    if (mode !== 'poll') ctx.applyDonePages(done);
    info.resolve({ hasCompressed: true });
    await opening;
    ctx.applyDonePages(done);
    assert.equal(image.hidden, false);
    assert.match(image.src, /^\/api\/full\/1001\/0\?/);
    assert.deepEqual([...a.localPages], [0]);
    assert.equal(sources.length, 1, mode);
  }
});

test('首图未到就关闭，迟到的查询不再启动轮询', async () => {
  const { ctx, take, ensureDownloaded, polls, sources } = browser();
  const a = { ...record('1001'), type: 'manga', hasImage: false, localPages: [] };
  ctx.ensureDownloaded = ensureDownloaded;
  const opening = ctx.openLightbox(a, null, false, 1);
  await flush();
  const info = take('/api/media/1001/0');
  ctx.closeLightbox();
  info.resolve({ hasCompressed: false, hasOriginal: false });
  await flush();
  assert.equal(polls.size, 0);
  await opening;
  assert.equal(sources.length, 0);
});

test('仅翻页后返回或仅关闭重开，上一轮的版本响应也必须失效', async () => {
  for (const mode of ['pages', 'reopen', 'close']) {
    const { ctx, take, lb, image, pending } = browser();
    const a = record('1001');
    await ctx.openLightbox(a);
    const job = ctx.switchMediaVersion('compressed');
    const late = take('/api/media/1001/0');
    if (mode === 'pages') {
      ctx.stepPage(1);
      ctx.stepPage(-1);
    } else {
      ctx.closeLightbox();
      if (mode === 'reopen') await ctx.openLightbox(a);
    }
    const before = image.src;
    late.resolve(available);
    await job;
    assert.equal(lb.version, 'auto', mode);
    assert.equal(image.src, before);
    assert.equal(pending.length, 0);
  }
});

test('动图删除返回时不能重绘下一件，编码前的旧查询也不能再弹输入框', async () => {
  for (const action of ['delete-video', 'reencode']) {
    const { ctx, take, image, lb, messages } = browser();
    const a = { pid: '1001', type: 'ugoira', hasImage: true, localUgoira: true, localUgoiraVideo: true };
    await ctx.openLightbox(a);
    let prompted = false;
    ctx.window.prompt = () => { prompted = true; return null; };
    const job = ctx.handleUgoiraAction(action);
    const late = take(action === 'delete-video' ? '/api/media/delete' : '/api/ugoira/info/1001');
    await ctx.openLightbox(record('2002'));
    const change = ctx.switchMediaVersion('compressed');
    take('/api/media/2002/0').resolve(available);
    await change;
    take('/api/media/2002/0').resolve(available);
    late.resolve({ bytes: 512 });
    await job;
    if (action === 'delete-video') assert.equal(a.localUgoiraVideo, false);
    assert.equal(prompted, false);
    assert.equal(lb.version, 'compressed');
    assert.match(image.src, /&v=compressed$/);
    assert.deepEqual(messages, []);
  }
});

test('关闭动图时已有请求在途，旧响应不能再启动轮询', async () => {
  const { ctx, take, polls } = browser();
  await ctx.openLightbox({ pid: '1001', type: 'ugoira', localUgoira: true });
  const [tick] = polls;
  polls.delete(tick);
  const job = tick();
  ctx.closeLightbox();
  take('/api/ugoira/info/1001').resolve({ hasZip: true });
  await job;
  assert.equal(polls.size, 0);
});

test('当前页补下载和压缩的参数、进度、换图与报错保持有效', async () => {
  for (const version of ['orig', 'compressed']) {
    const original = version === 'orig';
    const { ctx, take, image, progress, timers, messages } = browser();
    await ctx.openLightbox(record('1001'));
    ctx.stepPage(1);
    const change = ctx.switchMediaVersion(version);
    take('/api/media/1001/1').resolve({ hasOriginal: !original, hasCompressed: original });
    await flush();
    const job = take(original ? '/api/media/original' : '/api/media/compress');
    assert.deepEqual(job.body, { pid: '1001', page: 1 });
    assert.equal(timers.size, 1);
    const poll = ctx.pollMediaWait();
    take('/api/media/1001/1').resolve({ task: { [original ? 'download' : 'encode']: { ratio: 0.48 } } });
    await poll;
    assert.match(progress(), /48%/);
    job.resolve({});
    await change;
    assert.ok(image.src.endsWith('&v=' + version));
    assert.equal(timers.size, 0);
    take('/api/media/1001/1').resolve(available);
    const retry = ctx.compressWithQuality();
    take('/api/media/compress').reject(new Error('模拟错误'));
    await retry;
    assert.equal(timers.size, 0);
    assert.equal(progress(), undefined);
    assert.deepEqual(messages, ['压缩失败：模拟错误']);
    assert.ok(image.src.endsWith('&v=' + version));
  }
});

test('删除后还有另一版时刷新本页，保留已下载标记', async () => {
  const { ctx, take, image, messages } = browser();
  const a = record('1001');
  await ctx.openLightbox(a);
  const deletion = ctx.handleMediaDelete('delete-orig');
  take('/api/media/delete').resolve({ bytes: 1024, hasOriginal: false, hasCompressed: true });
  await deletion;
  assert.equal(image.hidden, false);
  assert.match(image.src, /^\/api\/full\/1001\/0\?t=\d+&uid=101$/);
  assert.deepEqual(a.localPages, [0, 1]);
  assert.deepEqual(messages, ['已删除原图 · 释放 1 KB']);
});
