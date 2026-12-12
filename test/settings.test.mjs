/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { planConfigPatch, readConfigFile, writeConfigFile } from '../server/config-editor.mjs';
import { createViewerSettings, publicSettings } from '../server/viewer-settings.mjs';

async function tempFile(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'PERView-settings-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return path.join(dir, 'fixture.json');
}

test('配置只修改指定字段，保留文件说明，分享字段不写入主配置', async (t) => {
  const file = await tempFile(t);
  const current = { _note: 'keep', launch: { browser: 'default' }, other: { id: 12 } };
  const plan = planConfigPatch(current, {
    'launch.port': '9999', 'pacer.pauseChance': '0.5', 'guard.enabled': false, 'telegram.channel': 'fixture',
  });
  assert.deepEqual(current.launch, { browser: 'default' });
  assert.deepEqual(plan.livePacer, { pauseChance: 0.5 });
  assert.deepEqual(plan.liveGuard, { enabled: false });
  assert.deepEqual(plan.telegramPatch, { channel: 'fixture' });
  assert.deepEqual(plan.touched.filter((f) => f.effect === 'restart').map((f) => f.path), ['launch.port']);
  await writeConfigFile(file, plan.next);
  assert.deepEqual(await readConfigFile(file), {
    ...current, launch: { browser: 'default', port: 9999 }, guard: plan.liveGuard, pacer: plan.livePacer,
  });
  assert.throws(() => planConfigPatch(current, { 'launch.port': 1 }), /不能小于/);
  assert.throws(() => planConfigPatch(current, { 'launch.browser': 'unknown' }), /只能是/);
  assert.throws(() => planConfigPatch(current, { 'launch.port': 9988, unknown: 1 }), /未知配置项/);
  assert.equal(current.launch.port, undefined);
});

test('两个标签页和调度器同时保存，重读和重新实例化得到相同设置', async (t) => {
  const file = await tempFile(t);
  const store = createViewerSettings(file);
  assert.deepEqual(await store.read(), { exists: false, data: {} });
  await Promise.all([
    store.patch({ leftOpen: false, _note: 'keep', sort: 'asc' }),
    store.savePaused(() => true),
    store.patch({ rightOpen: false, sort: 'recent' }),
  ]);
  const saved = await store.read();
  assert.deepEqual(saved, await createViewerSettings(file).read());
  assert.deepEqual(publicSettings(saved.data), {
    leftOpen: false, sort: 'recent', rightOpen: false, autoFetchPaused: true,
  });
  assert.equal(saved.data._note, 'keep');
  assert.equal(JSON.parse(await readFile(file, 'utf8'))._note, 'keep');
});

test('非法或超大偏好不改原文件，失败不阻塞下一次写入', async (t) => {
  const file = await tempFile(t);
  const store = createViewerSettings(file);
  await writeFile(file, '{"sort":"recent","constructor":true,"__proto__":true}');
  assert.deepEqual((await store.read()).data, { sort: 'recent' });
  for (const change of [null, [], { constructor: 1 }, JSON.parse('{"__proto__":1}'), { x: 'a'.repeat(8193) },
    Object.fromEntries(Array.from({ length: 201 }, (_, i) => [i, 0])),
    Object.fromEntries(Array.from({ length: 9 }, (_, i) => [i, 'a'.repeat(8192)]))]) {
    await assert.rejects(store.patch(change), { statusCode: 400 });
  }
  assert.deepEqual((await store.read()).data, { sort: 'recent' });
  await store.patch({ ratio: '1:1' });
  assert.deepEqual((await store.read()).data, { sort: 'recent', ratio: '1:1' });
});
