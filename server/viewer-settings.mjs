/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import fsp from 'node:fs/promises';
import path from 'node:path';

/* ── 界面设置：跨浏览器 ────────────────────────────────────
 * 和 config.json 分开放，两者的分界不能混：
 *   config.json        后端行为（代理、cookie、节奏、守卫）—— 敏感、跟机器走
 *   viewer-settings.json 纯界面偏好（排序、列数、折叠状态）—— 换浏览器该跟着走
 *
 * 后端不解释键名。设置项随前端演进，在后端维护一份白名单只会两边打架，
 * 所以这里只保证三件事：是个普通对象、挡住原型污染、别写太大。
 */
const SETTINGS_MAX_BYTES = 64 * 1024;
const SETTINGS_BANNED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// 下划线开头的文件元数据不下发。
export function publicSettings(data) {
  return Object.fromEntries(Object.entries(data).filter(([key]) => !key.startsWith('_')));
}

function rejectPatch(message) {
  throw Object.assign(new Error(message), { statusCode: 400 });
}

function validatePatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) rejectPatch('缺少 patch 对象');
  const entries = Object.entries(patch);
  if (entries.length > 200) rejectPatch('一次提交的项太多');
  for (const [key, value] of entries) {
    if (SETTINGS_BANNED_KEYS.has(key)) rejectPatch(`非法键名：${key}`);
    if (typeof value === 'string' && value.length > 8192) rejectPatch(`${key} 的值过长`);
  }
  return Object.fromEntries(entries);
}

// 每个文件一个实例。界面和后台调度共用串行的读、合并、写入过程。
export function createViewerSettings(file) {
  let cache;
  let tail = Promise.resolve();

  async function read() {
    try {
      const stat = await fsp.stat(file);
      if (cache && stat.mtimeMs === cache.mtimeMs && stat.size === cache.size) {
        return { exists: true, data: cache.data };
      }
      const parsed = JSON.parse(await fsp.readFile(file, 'utf8'));
      const entries = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.entries(parsed) : [];
      const data = Object.fromEntries(entries.filter(([key]) => !SETTINGS_BANNED_KEYS.has(key)));
      cache = { mtimeMs: stat.mtimeMs, size: stat.size, data };
      return { exists: true, data };
    } catch (err) {
      if (err.code === 'ENOENT') return { exists: false, data: {} };
      throw err;
    }
  }

  function queueSettingsWrite(merge) {
    const run = tail.then(async () => {
      const { data } = await read();
      const next = merge(data);
      await fsp.mkdir(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      await fsp.writeFile(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
      await fsp.rename(tmp, file);
      cache = undefined;
      return next;
    });
    // 调用者收到原始失败，后续保存仍可继续。
    tail = run.catch(() => {});
    return run;
  }

  async function patch(raw) {
    const changes = validatePatch(raw);
    return queueSettingsWrite((data) => {
      const next = { ...data, ...changes };
      if (Buffer.byteLength(JSON.stringify(next)) > SETTINGS_MAX_BYTES) rejectPatch('设置文件超过 64KB，拒绝写入');
      return next;
    });
  }

  function savePaused(getPaused) {
    // 轮到这次写入时再读暂停标记，保持快速切换时的原有语义。
    return queueSettingsWrite((data) => ({ ...data, autoFetchPaused: getPaused() }));
  }

  return { read, patch, savePaused };
}
