/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { createSessionGate } from '../server/session.mjs';

// 只装入页面的请求封装。真实入口会启动服务，测试用共享会话和内存响应代替。
const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
const start = source.indexOf('const TIMING_PATHS');
const end = source.indexOf('/**', source.indexOf('function postJson('));
assert.ok(start >= 0 && end > start);
const script = new vm.Script(source.slice(start, end), { filename: 'web/app.js' });

function tab(fetch) {
  const notices = [];
  const page = vm.createContext({
    fetch, performance, URLSearchParams, Headers, location: { search: '' },
    toast(message) { notices.push(message); }, notices,
  });
  script.runInContext(page);
  return page;
}

function service(uid) {
  const calls = [];
  const gate = createSessionGate(() => '', () => uid);
  async function fetch(path, options = {}) {
    const headers = new Headers(options.headers);
    const expectedUid = headers.get('X-PERView-Account') ?? undefined;
    const change = path === '/api/accounts/switch';
    return gate.run({ change, expectedUid }, () => {
      if (path === '/api/state') return Response.json({ account: { uid } });
      if (change) uid = JSON.parse(options.body).uid;
      calls.push({ uid, path, expectedUid, type: headers.get('Content-Type'), body: options.body });
      return Response.json({ ok: true });
    }, (error, code) => Response.json({ error, code }, { status: 409 }));
  }
  return { fetch, calls };
}

test('切号完成后，旧标签页的同 PID 评分、收藏、分享和列表请求不能进入新账号', async () => {
  const { fetch, calls } = service('101');
  const stale = Array.from({ length: 5 }, () => tab(fetch));
  const active = tab(fetch);
  await Promise.all([...stale, active].map((page) => page.api('/api/state')));
  await active.postJson('/api/accounts/switch', { uid: '202' });
  const payload = { pid: '42', source: 'illustPrivate', rating: 8 };
  const paths = ['/api/bookmark/rating', '/api/bookmark', '/api/telegram/share', '/api/records', '/api/state'];
  for (const [i, path] of paths.entries()) {
    const page = stale[i];
    await assert.rejects(i < 3 ? page.postJson(path, payload) : page.api(path),
      (err) => err.status === 409 && err.data.code === 'ACCOUNT_CHANGED');
    assert.match(page.notices[0], /刷新/);
  }
  assert.deepEqual(calls.map((call) => call.path), ['/api/accounts/switch']);
  const fresh = tab(fetch);
  await fresh.api('/api/state');
  await fresh.postJson('/api/bookmark/rating', payload);
  assert.deepEqual(calls.at(-1), {
    uid: '202', expectedUid: '202', path: '/api/bookmark/rating', type: 'application/json', body: JSON.stringify(payload),
  });
});

test('未绑定页面不能提前提交，空账号显式绑定，旧客户端省略校验头仍兼容', async () => {
  const { fetch, calls } = service('');
  const page = tab(fetch);
  await page.api('/api/settings');
  await assert.rejects(page.postJson('/api/settings', { patch: { rightOpen: true } }));
  await assert.rejects(page.postJson('/api/bookmark/rating', { pid: '42' }));
  await page.api('/api/state');
  await page.api('/api/records');
  assert.equal(calls.at(-1).expectedUid, '-');
  assert.equal((await fetch('/api/accounts/switch', { body: '{"uid":"101"}' })).status, 200);
  await assert.rejects(page.postJson('/api/telegram/share', { pid: '42' }), { status: 409 });
  assert.equal((await fetch('/api/records')).status, 200);
  assert.deepEqual(calls.map((call) => call.path), ['/api/settings', '/api/records', '/api/accounts/switch', '/api/records']);
});

test('并发首屏不能让迟到的状态改绑页面，普通 409 仍保留业务错误码', async () => {
  const late = Promise.withResolvers();
  let first = true;
  const page = tab(async (path, options) => {
    if (first) {
      first = false;
      return late.promise;
    }
    if (path === '/api/state') return Response.json({ account: { uid: '202' } });
    assert.equal(new Headers(options.headers).get('X-PERView-Account'), '202');
    return Response.json({ code: 'TAGS_FULL', error: '标签已满' }, { status: 409 });
  });
  const pending = page.api('/api/state');
  await page.api('/api/state');
  await assert.rejects(page.postJson('/api/bookmark/rating', {}), (err) => err.data.code === 'TAGS_FULL');
  assert.deepEqual(page.notices, []);
  late.resolve(Response.json({ account: { uid: '101' } }));
  await assert.rejects(pending, (err) => err.data.code === 'ACCOUNT_CHANGED');
});

test('本页切号的成功响应晚于轮询冲突时仍能接续重载，旧页面不改绑', async () => {
  const switching = Promise.withResolvers();
  const page = tab(async (path) => {
    if (path === '/api/state') return Response.json({ account: { uid: '101' } });
    if (path === '/api/accounts/switch') return switching.promise;
    return Response.json({ code: 'ACCOUNT_CHANGED' }, { status: 409 });
  });
  await page.api('/api/state');
  const request = page.postJson('/api/accounts/switch', { uid: '202' });
  await assert.rejects(page.api('/api/stats'), { status: 409 });
  switching.resolve(Response.json({ ok: true }));
  assert.equal((await request).ok, true);
  await assert.rejects(page.api('/api/state'), { status: 409 });
  assert.equal(page.notices.length, 1);
});

test('服务端已确认的写入不能因迟到误报失败，旧读取和后续请求仍全部拦截', async () => {
  const responses = new Map();
  const page = tab(async (path) => {
    if (path === '/api/state') return Response.json({ account: { uid: '101' } });
    if (path === '/api/stats') return Response.json({ code: 'ACCOUNT_CHANGED' }, { status: 409 });
    const reply = Promise.withResolvers();
    responses.set(path, reply);
    return reply.promise;
  });
  await page.api('/api/state');
  const writes = ['/api/telegram/share', '/api/bookmark/rating', '/api/bookmark']
    .map((path) => page.postJson(path, { pid: '42' }));
  const read = page.api('/api/records');
  const failed = page.postJson('/api/download', { pid: '42' });
  await assert.rejects(page.api('/api/stats'), { status: 409 });
  const settled = Promise.allSettled([...writes, read, failed]);
  for (const [path, reply] of responses) {
    reply.resolve(Response.json({ path }, { status: path === '/api/download' ? 400 : 200 }));
  }
  const results = await settled;
  assert.deepEqual(results.slice(0, 3).map((r) => r.value?.path),
    ['/api/telegram/share', '/api/bookmark/rating', '/api/bookmark']);
  assert.deepEqual(results.slice(3).map((r) => r.reason?.data?.code), ['ACCOUNT_CHANGED', 'ACCOUNT_CHANGED']);
  await assert.rejects(page.postJson('/api/view/42', {}), { status: 409 });
  assert.equal(responses.size, 5);
  assert.equal(page.notices.length, 1);
});
