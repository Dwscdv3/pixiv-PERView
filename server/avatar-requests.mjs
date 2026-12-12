/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/**
 * 头像只允许在后台等远端。按 uid 去重，队列满时不积压滚出视口的旧请求。
 * 返回值是当前快照，HTTP 响应不依赖任务完成。任务结束后以落盘文件为准。
 */
export function createAvatarRequests({ lookup, missing, load, concurrency = 2, maxWaiting = 32 }) {
  const pending = new Set();
  const waiting = [];
  let active = 0;
  let generation = 0;

  function pump() {
    while (active < concurrency && waiting.length) {
      const uid = waiting.shift();
      const started = generation;
      const current = () => started === generation;
      active += 1;
      void Promise.resolve()
        .then(() => current() && load(uid, current))
        .catch(() => {}) // 装饰性图片失败仍显示占位。网络错误不能标记为永久缺失。
        .finally(() => {
          pending.delete(uid);
          active -= 1;
          pump();
        });
    }
  }

  function requestAvatar(uid, { probe = false } = {}) {
    if (!/^\d+$/.test(uid)) return { job: 'missing' };
    const file = lookup(uid);
    if (file) return { file };
    if (missing(uid)) return { job: 'missing' };
    if (pending.has(uid)) return { job: 'busy' };
    if (active >= concurrency && waiting.length >= maxWaiting) return { job: 'deferred' };
    if (probe) return { job: 'idle' };

    pending.add(uid);
    waiting.push(uid);
    pump();
    return { job: 'busy' };
  }

  // 同账号更换凭据也要换代。执行中的旧任务仍计入并发数，结束后正常释放。
  requestAvatar.reset = () => {
    generation += 1;
    for (const uid of waiting) pending.delete(uid);
    waiting.length = 0;
  };
  return requestAvatar;
}
