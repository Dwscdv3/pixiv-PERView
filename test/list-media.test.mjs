/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import vm from 'node:vm';
import { createAvatarRequests } from '../server/avatar-requests.mjs';
import { createSessionGate } from '../server/session.mjs';

test('慢头像立即返回快照，按 UID 去重，探测不发起下载，队满与异常后都能恢复', async () => {
  const files = new Map([['9', 'cached.jpg']]);
  const jobs = new Map();
  const request = createAvatarRequests({
    lookup: (uid) => files.get(uid),
    missing: (uid) => uid === '0',
    load: (uid) => new Promise((resolve, reject) => {
      assert.ok(!jobs.has(uid));
      jobs.set(uid, { resolve, reject });
    }),
    maxWaiting: 1,
  });
  const head = (id) => request(id, { probe: true });
  assert.deepEqual(head('1'), { job: 'idle' });
  assert.equal(request('x').job, 'missing');
  assert.equal(request('0').job, 'missing');
  await flush();
  assert.equal(jobs.size, 0);
  for (const id of ['1', '1', '2', '3', '3']) assert.deepEqual(request(id), { job: 'busy' });
  assert.equal(head('1').job, 'busy');
  assert.equal(request('4').job, 'deferred');
  assert.deepEqual(head('9'), { file: 'cached.jpg' });
  assert.deepEqual(request('9'), { file: 'cached.jpg' });
  await flush();
  assert.deepEqual([...jobs.keys()], ['1', '2']);
  jobs.get('1').reject(new Error('上游超时'));
  await flush();
  assert.deepEqual([...jobs.keys()], ['1', '2', '3']);
  assert.equal(head('1').job, 'idle');
  assert.equal(request('4').job, 'busy');
  files.set('2', 'downloaded.jpg');
  jobs.get('2').resolve();
  await flush();
  assert.deepEqual(head('2'), { file: 'downloaded.jpg' });
  assert.ok(jobs.has('4'));
  jobs.get('3').resolve();
  jobs.get('4').resolve();
  await flush();
  assert.equal(head('4').job, 'idle');
});

test('凭据换代清空旧等待项，屏蔽迟到的作者资料，仍遵守并发限制', async () => {
  const calls = [];
  const saved = [];
  let release;
  const request = createAvatarRequests({
    lookup: () => null, missing: () => false, concurrency: 1,
    async load(uid, current) {
      calls.push(uid);
      if (uid === '1') await new Promise((resolve) => { release = resolve; });
      if (current()) saved.push(uid);
    },
  });
  request('1');
  request('2');
  await flush();
  request.reset();
  assert.equal(request('2', { probe: true }).job, 'idle');
  request('3');
  await flush();
  assert.deepEqual(calls, ['1']);
  release();
  await flush();
  assert.deepEqual(calls, ['1', '3']);
  assert.deepEqual(saved, ['3']);
});

function browser() {
  const read = (name) => readFileSync(new URL('../web/' + name, import.meta.url), 'utf8');
  const html = read('index.html');
  assert.match(html, /list-media\.js\?v=\d+[\s\S]*app\.js\?v=\d+/);
  let now = 0;
  let timer;
  const context = vm.createContext({
    queueMicrotask,
    Date: { now: () => now },
    setTimeout(fn, delay) {
      assert.equal(timer, undefined);
      timer = { fn, delay };
      return 1;
    },
    clearTimeout() { timer = undefined; },
  });
  vm.runInContext(read('list-media.js'), context);
  return {
    ...context,
    scheduled: () => Boolean(timer),
    tick() {
      const { fn, delay } = timer;
      timer = undefined;
      now += delay;
      return fn();
    },
  };
}

class FakeImage extends EventTarget {
  constructor(src = '') {
    super();
    this.src = src;
    this.isConnected = true;
  }
  getAttribute() { return this.src; }
  removeAttribute() { this.src = ''; }
}

test('头像的作者与页面所属账号分开，未登录也显式标记', () => {
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  const start = app.indexOf('function authorStarsHtml(');
  const end = app.indexOf('const probePendingAvatar', start);
  assert.ok(start > 0 && end > start);
  const page = vm.createContext({ state: {}, glassUI: null, pageAccount: '101', escapeHtml: String, starsHtml: () => '' });
  vm.runInContext(app.slice(start, end), page);
  const source = () => page.authorRowHtml({ author_id: '42' }).match(/<img[^>]* src="([^"]+)"/)[1];
  assert.equal(source(), '/api/avatar/42?uid=101');
  page.pageAccount = '-';
  assert.equal(source(), '/api/avatar/42?uid=');
});

test('旧页的头像 GET 和 HEAD 不会启动新账号的补图任务，旧客户端仍可访问', async () => {
  // 只取路由分发片段，真实入口一经导入就会启动服务。
  const source = readFileSync(new URL('../server/server.mjs', import.meta.url), 'utf8');
  const start = source.indexOf("const route = url.split('?')[0]", source.indexOf('const session = createSessionGate('));
  const end = source.indexOf('\n    }', start);
  assert.ok(start > 0 && end > start);
  let current = '202';
  const calls = [];
  const dispatch = vm.runInNewContext('(async (req, url) => {' + source.slice(start, end) + '})', {
    session: createSessionGate(() => '', () => current), res: {},
    searchParams: url => new URL(url, 'http://gallery.test').searchParams,
    handleApi(req) { calls.push(req.method); return 200; },
    sendJson: (_, status, body) => [status, body.code],
  });
  const visit = (query, method = 'GET', headers = {}) => dispatch({ method, headers }, '/api/avatar/42' + query);
  for (const method of ['GET', 'HEAD']) {
    assert.deepEqual(await visit('?uid=101&r=0-1', method), [409, 'ACCOUNT_CHANGED']);
    assert.deepEqual(await visit('?uid=', method), [409, 'ACCOUNT_CHANGED']);
  }
  assert.deepEqual(calls, []);
  assert.equal(await visit('?uid=202'), 200);
  assert.equal(await visit('?r=old'), 200);
  assert.deepEqual(await visit('', 'HEAD', { 'x-perview-account': '101' }), [409, 'ACCOUNT_CHANGED']);
  current = '';
  assert.equal(await visit('?uid=', 'HEAD'), 200);
});

test('头像探测与重试保留账号，同作者换账号后迟到的探测不覆盖新图', async () => {
  const page = browser();
  const calls = [];
  const wait = Promise.withResolvers();
  const watch = page.createAvatarMonitor(src => {
    calls.push(src);
    return calls.length === 1 ? 'idle' : calls.length === 2 ? wait.promise : 'ready';
  });
  const old = '/api/avatar/42?uid=101', next = '/api/avatar/42?uid=202';
  const img = new FakeImage(old);
  watch(img);
  await page.tick();
  assert.equal(calls[0], old);
  assert.ok(img.src.startsWith(old + '&r='));
  watch(img);
  const pending = page.tick();
  img.src = next;
  watch(img);
  wait.resolve('ready');
  await pending;
  assert.equal(img.src, next);
  await page.tick();
  assert.ok(img.src.startsWith(next + '&r='));
  assert.deepEqual(calls, [old, old, next]);
});

test('网格只发四个图片请求，回收、错误和重画释放名额，跳过已脱离 DOM 的图片', async () => {
  const loader = browser().createGridImageLoader();
  const imgs = Array.from({ length: 12 }, () => new FakeImage());
  imgs[4].isConnected = false;
  imgs.forEach((img, i) => loader.enqueue(i, img, '/api/thumb/' + i));
  const started = () => imgs.flatMap((img, i) => img.src ? [i] : []);
  await flush();
  assert.deepEqual(started(), [0, 1, 2, 3]);
  loader.cancel(5);
  loader.cancel(0);
  imgs[1].dispatchEvent(new Event('error'));
  imgs[2].dispatchEvent(new Event('load'));
  await flush();
  assert.deepEqual(started(), [1, 2, 3, 6, 7, 8]);
  loader.enqueue(3, new FakeImage(), '/replacement');
  imgs[3].dispatchEvent(new Event('load'));
  await flush();
  assert.deepEqual(started(), [1, 2, 6, 7, 8, 9]);
  imgs[4].isConnected = true;
  loader.resume();
  imgs[6].dispatchEvent(new Event('load'));
  await flush();
  assert.equal(imgs[4].src, '/api/thumb/4');
  loader.clear();
  await flush();
  assert.deepEqual(started(), [1, 2, 6]);
  loader.enqueue(11, imgs[11], '/poster');
  await flush();
  assert.equal(imgs[11].src, '/poster');
});

// 直接取页面使用的布局函数，避免运行应用入口和虚拟列表的 DOM 绑定。
function layoutFunctions() {
  const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  const code = ['createGridHeights', 'createSidebarLayout', 'findSlot'].map((name) => {
    const start = source.indexOf(`function ${name}(`);
    const end = source.indexOf('\n}', start);
    assert.ok(start >= 0 && end > start, name);
    return source.slice(start, end + 2);
  });
  const page = vm.createContext({});
  vm.runInContext(code.join('\n'), page, { filename: 'web/app.js' });
  return page;
}

const { createGridHeights, createSidebarLayout, findSlot } = layoutFunctions();

function checkOffsets(offset, rows) {
  let top = 0;
  for (const [i, height] of rows.entries()) {
    assert.equal(offset(i), top);
    assert.equal(findSlot(rows.length, offset, top), i);
    top += height;
    assert.equal(findSlot(rows.length, offset, top - 0.125), i);
  }
  assert.equal(offset(rows.length), top);
  assert.equal(findSlot(rows.length, offset, top + 1), rows.length - 1);
  assert.equal(findSlot(rows.length, offset, -1), 0);
}

test('网格只替换未知行的估高，扩容保留实测行，缩容后不复活越界旧值', () => {
  let grid = createGridHeights(5);
  const check = (estimate, rows) => checkOffsets((i) => grid.offset(i, estimate, 12), rows.map((h) => h + 12));
  check(80, [80, 80, 80, 80, 80]);
  grid.measure(3, 94);
  grid.measure(0, 60);
  grid.measure(3, 90.5);
  check(80, [60, 80, 80, 90.5, 80]);
  check(58, [60, 58, 58, 90.5, 58]);
  grid = createGridHeights(9, grid);
  check(58, [60, 58, 58, 90.5, 58, 58, 58, 58, 58]);
  grid = createGridHeights(3, grid);
  check(58, [60, 58, 58]);
  grid = createGridHeights(5, grid);
  check(70, [60, 70, 70, 70, 70]);
});

test('侧栏混合估高与缓存，重复校正按新旧差值更新，回到估高时抵消偏移', () => {
  const items = [28, 46, 34, 95, 31].map((estimate, key) => ({ key, estimate }));
  const heights = new Map([[1, 52]]);
  const { offset, measure } = createSidebarLayout(items, heights);
  const rows = [28, 52, 34, 95, 31];
  checkOffsets(offset, rows);
  for (const [i, height] of [[2, 21], [1, 48.25], [2, 42.5], [4, 32], [2, 34], [1, 52]]) {
    assert.equal(measure(i, height), true);
    rows[i] = height;
    checkOffsets(offset, rows);
  }
  assert.equal(measure(3, 0), false);
  assert.equal(measure(0, 28), false);
  assert.equal(measure(1, 52.5), false);
  assert.equal(heights.get(0), 28);
  assert.equal(heights.get(1), 52);
  checkOffsets(offset, rows);
  checkOffsets(createSidebarLayout(items.toReversed(), heights).offset, rows.toReversed());
});

test('长侧栏二分定位只查询偏移，滚动不重新扫描条目', () => {
  const count = 4097;
  let reads = 0, probes = 0;
  const items = Array.from({ length: count }, (_, key) => ({ key, estimate: 32 }));
  const { measure, offset } = createSidebarLayout(new Proxy(items, {
    get(target, key) {
      if (key !== 'length') reads++;
      return target[key];
    },
  }), new Map());
  measure(7, 24);
  reads = 0;
  const row = findSlot(count, (i) => { probes++; return offset(i); }, 4000 * 32 - 8);
  assert.equal(row, 4000);
  assert.ok(probes <= Math.ceil(Math.log2(count)));
  assert.equal(reads, 0);
});

test('多个头像共用探测，慢任务不重复下载，虚拟列表重建和切账号后只更新当前图片', async () => {
  const page = browser();
  const src = '/api/avatar/1';
  const first = new FakeImage(src);
  const other = new FakeImage(src);
  const next = new FakeImage(src);
  let finish;
  const calls = [];
  const watch = page.createAvatarMonitor((key) => {
    calls.push(key);
    return calls.length === 1 ? 'busy' : new Promise((resolve) => { finish = resolve; });
  });
  watch(first);
  watch(other);
  await page.tick();
  assert.equal(first.src, src);
  const pending = page.tick();
  first.isConnected = false;
  other.src = '/api/avatar/2';
  watch(next);
  finish('ready');
  await pending;
  assert.deepEqual(calls, [src, src]);
  assert.equal(first.src, src);
  assert.equal(other.src, '/api/avatar/2');
  assert.ok(next.src.startsWith(src + '?r='));
  watch(next);
  assert.ok(!page.scheduled());
});

test('探测串行，过载稍后重排，失败有上限，明确缺失和离屏后停止', async () => {
  const page = browser();
  const ids = ['1', '2', '3', '4'];
  const imgs = ids.map((id) => new FakeImage('/api/avatar/' + id));
  const calls = [];
  let active = 0;
  let peak = 0;
  const watch = page.createAvatarMonitor(async (src) => {
    active++;
    peak = Math.max(peak, active);
    await Promise.resolve();
    active--;
    const id = src.at(-1);
    calls.push(id);
    if (id === '3') throw new Error('连接中断');
    return id === '1' ? (calls.length === 1 ? 'deferred' : 'idle') : 'missing';
  });
  imgs.forEach(watch);
  imgs[3].isConnected = false;
  await page.tick();
  assert.equal(peak, 1);
  assert.equal(imgs[0].src, '/api/avatar/1');
  assert.deepEqual(calls, ['1', '2', '3']);
  await page.tick();
  assert.ok(imgs[0].src.includes('?r='));
  imgs[0].isConnected = false;
  await page.tick();
  assert.deepEqual(calls, ['1', '2', '3', '1', '3', '3']);
  assert.ok(!page.scheduled());
});
