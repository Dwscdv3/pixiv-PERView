/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/**
 * 缩略图、封面和动图海报共用上限。限制设置 src 的数量，给列表、进度等请求留出连接。
 * 卡片创建时还没插入 DOM，等当前轮渲染结束再判断是否仍需要它。
 */
function createGridImageLoader(limit = 4) {
  const waiting = new Map();
  const active = new Map();
  let scheduled = false;

  function schedule() {
    if (scheduled || !waiting.size) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      for (const [card, { img, src }] of waiting) {
        if (active.size >= limit) break;
        // 离屏的邻行暂存在 gridView.rows，回滚会直接挂回同一 DOM。彻底回收才 cancel。
        if (!img.isConnected) continue;
        waiting.delete(card);
        const finish = () => {
          img.removeEventListener('load', finish);
          img.removeEventListener('error', finish);
          active.delete(card);
          schedule();
        };
        active.set(card, { img, finish });
        img.addEventListener('load', finish);
        img.addEventListener('error', finish);
        img.src = src;
      }
    });
  }

  function cancel(card) {
    waiting.delete(card);
    const item = active.get(card);
    if (!item) return;
    item.finish();
    item.img.removeAttribute('src');
  }

  return {
    enqueue(card, img, src) {
      cancel(card);
      waiting.set(card, { img, src });
      schedule();
    },
    cancel,
    resume: schedule,
    clear() {
      waiting.clear();
      for (const card of active.keys()) cancel(card);
    },
  };
}

/**
 * 同一 URL 下多处头像共用探测。HEAD 只看本地状态，串行发送。
 * 等待中的任务无需重发 GET，过载时稍后再排，已确认缺失的头像停止重试。
 */
function createAvatarMonitor(probe) {
  const watching = new Map();
  const ready = new Set();
  const delays = [750, 1500, 3000, 6000];
  let running = false;
  let timer = null;
  let serial = 0;

  function schedule() {
    if (running || timer !== null || !watching.size) return;
    let due = Infinity;
    for (const row of watching.values()) due = Math.min(due, row.due);
    timer = setTimeout(tick, Math.max(0, due - Date.now()));
  }

  // 仅去掉本模块追加的重试序号。uid 是发起页账号，探测与重试都不能丢掉。
  function sourceOf(img) {
    return img.getAttribute('src')?.replace(/[?&]r=[^&#]*$/, '');
  }

  function prune(src, row) {
    for (const img of row.images) {
      if (!img.isConnected || sourceOf(img) !== src) row.images.delete(img);
    }
    if (row.images.size) return false;
    watching.delete(src);
    return true;
  }

  async function tick() {
    timer = null;
    running = true;
    try {
      for (const [src, row] of watching) {
        if (prune(src, row) || row.due > Date.now()) continue;
        let status;
        try {
          status = await probe(src);
        } catch {
          status = 'error';
        }
        if (prune(src, row)) continue;
        if (status === 'ready') {
          if (ready.size >= 512) ready.delete(ready.values().next().value);
          ready.add(src);
          watching.delete(src);
          refresh(src, row);
          continue;
        }
        if (status === 'missing' || row.attempts >= 24) {
          watching.delete(src);
          continue;
        }
        if (status === 'idle' || status === 'error') {
          if (++row.failures > 2) {
            watching.delete(src);
            continue;
          }
        }
        // deferred 表示队列仍满，继续 HEAD；有位置时返回 idle，再发 GET。
        if (status === 'idle') refresh(src, row);
        row.attempts += 1;
        row.due = Date.now() + delays[Math.min(row.attempts, delays.length - 1)];
      }
    } finally {
      running = false;
      schedule();
    }
  }

  function refresh(src, row) {
    const url = src + (src.includes('?') ? '&' : '?') + 'r=' + Date.now().toString(36) + '-' + ++serial;
    for (const img of row.images) img.src = url;
  }

  return function watch(img) {
    const src = sourceOf(img);
    if (!/^\/api\/avatar\/\d+(?:\?uid=\d*)?$/.test(src) || ready.has(src)) return;
    let row = watching.get(src);
    if (!row) {
      row = { images: new Set(), attempts: 0, failures: 0, due: Date.now() + delays[0] };
      watching.set(src, row);
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    }
    row.images.add(img);
    schedule();
  };
}
