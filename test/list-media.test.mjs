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
