/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * 待办队列的重排（纯函数，不碰 queue 对象本身）。
 *
 * 抽出来是为了自测够得着：队列本体和 worker 在 server.mjs 里，
 * 一旦 import 就会真起一个服务，没法在 selftest 里断言顺序。
 *
 * 约定（PLAN 第 19 条）：
 *   · `queue.queued` 是唯一的去重账，重排只在 `pending` / `pendingFast` 两个数组上做；
 *   · 同一页只留一份任务，挪动时不要摘 `queue.queued`，否则会丢失败账和进行中状态。
 */

/**
 * 把一批任务插进待办。head 时插到最前面且**保持顺序**。
 * 分块插入是因为「全部下载」一次可能排上万条，一口气展开成参数会爆栈。
 */
export function insertBatch(list, batch, atHead) {
  const CHUNK = 500;

  if (!atHead) {
    for (let i = 0; i < batch.length; i += CHUNK) list.push(...batch.slice(i, i + CHUNK));
    return;
  }

  // 从后往前插到第 0 位，最后顺序就是 batch 自己的顺序
  for (let end = batch.length; end > 0; end -= CHUNK) {
    const start = Math.max(0, end - CHUNK);
    list.splice(0, 0, ...batch.slice(start, end));
  }
}

/**
 * 原地摘掉 `moving` 里包含的任务，其余保持相对顺序。
 *
 * 用读写指针就地压缩，不走 `filter` + `push(...arr)` —— 两万条待办时
 * 展开成参数会爆栈，而且 `filter` 会换一个新数组，外面的引用就断了。
 */
export function spliceOut(list, moving) {
  let write = 0;
  for (let read = 0; read < list.length; read += 1) {
    const task = list[read];
    if (moving.has(task)) continue;
    list[write] = task;
    write += 1;
  }
  const removed = list.length - write;
  list.length = write;
  return removed;
}

/**
 * 合成「新排进来的页 + 从老队列提升上来的页」一批，供一次性插到队头。
 *
 * 顺序按「pid 在本次调用里的先后 → 页码升序」。逐条 `unshift` 会把页码整个翻过来，
 * 这正是第 19 条要修的：同一个作品的老队列页原来是从最后一页往前下。
 *
 * `sort` 在现代 V8 里是稳定排序，键相同的保持原有先后，所以页码相同（不同版本）不会乱跳。
 */
export function mergeHeadPages(batch, promoted, pids) {
  const order = new Map();
  for (const raw of pids) {
    const pid = String(raw ?? '');
    if (!order.has(pid)) order.set(pid, order.size);
  }

  // 同一个任务被收集两次也不算两遍（pages 参数里重复给了同一页时会这样）
  const seen = new Set();
  const merged = [];
  for (const task of [...batch, ...promoted]) {
    if (!task || seen.has(task)) continue;
    seen.add(task);
    merged.push(task);
  }

  merged.sort((a, b) => {
    const oa = order.get(String(a.pid)) ?? order.size;
    const ob = order.get(String(b.pid)) ?? order.size;
    if (oa !== ob) return oa - ob;
    return (Number(a.page) || 0) - (Number(b.page) || 0);
  });

  return merged;
}
