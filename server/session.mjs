/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// 账号切换和凭据更换必须在请求开始、第一次 await 之前占用独占入口。
// 文件流在写头后只读本地文件，不再持有账号。
export function createSessionGate(blocked, currentUid) {
  let active = 0;
  let exclusive = false;
  let saving = Promise.resolve();

  async function run({ change, config, expectedUid }, task, refuse) {
    if (exclusive) return refuse('正在切换账号或更新凭据');
    // 互斥只保护在途请求。换号结束后，旧标签页仍可能提交同一个 PID。
    // 无请求头的老客户端保持原语义，'-' 明确表示启动时没有账号。
    if (expectedUid !== undefined && expectedUid !== String(currentUid() || '-')) {
      return refuse('当前账号已变更，请刷新页面后再操作', 'ACCOUNT_CHANGED');
    }
    if (change) {
      const reason = active ? '还有操作未完成，请稍后再试' : blocked();
      if (reason) return refuse(reason);
      exclusive = true;
    }
    active++;
    try {
      if (!config) return await task();
      const request = saving.then(task);
      saving = request.catch(() => {});
      return await request;
    } finally {
      active--;
      if (change) exclusive = false;
    }
  }

  return { run, get changing() { return exclusive; }, get active() { return active; } };
}

// 进入远端编辑队列时即登记占用，清理预览和执行都要避开等待中的 PID。
export function createBookmarkQueue() {
  let tail = Promise.resolve();
  const pending = new Map();
  function run(pid, task) {
    const key = String(pid);
    pending.set(key, (pending.get(key) ?? 0) + 1);
    const result = tail.then(task, task);
    const release = () => {
      const left = pending.get(key) - 1;
      if (left) pending.set(key, left);
      else pending.delete(key);
    };
    tail = result.then(release, release);
    return result;
  }
  return { run, has: (pid) => pending.has(String(pid)) };
}

// 网络同步期间的人工改动优先。切换来源时只保留一个有效归属，旧墓碑不能抢回作品。
export function reconcileSource(docs, key, incoming, edited, looseRecords) {
  const current = docs.recordsOf(key);
  const rows = incoming.filter((r) => !edited.has(String(r.pid)));
  for (const row of current) if (edited.has(String(row.pid))) rows.push(row);

  const active = new Set(rows.filter((r) => r.removed !== 'yes').map((r) => String(r.pid)));
  const other = new Set();
  for (const doc of docs.entries()) {
    if (doc.key === key) continue;
    let pos = 0;
    for (const row of doc.records) {
      const pid = String(row.pid);
      if (active.has(pid)) continue;
      other.add(pid);
      doc.records[pos++] = row;
    }
    doc.records.length = pos;
  }
  const records = rows.filter((r) => !other.has(String(r.pid)));
  for (const row of records) other.add(String(row.pid));
  return { records, loose: looseRecords.filter((r) => !other.has(String(r.pid))) };
}

// 散作没有可 touch 的来源。失败时按 PID 保留重试项，重试读取最新对象，不能复活旧译文。
export function createArtworkRetry(write, current) {
  const failed = new Map();
  let timer;
  function save(row) {
    const pid = String(row.pid);
    try {
      write(row);
      failed.delete(pid);
      return true;
    } catch (err) {
      failed.set(pid, { row, message: err.message, at: Date.now() });
      timer ??= setTimeout(retry, 5000).unref();
      return false;
    }
  }

  function retry() {
    clearTimeout(timer);
    timer = undefined;
    for (const [pid, item] of failed) if (!save(current(pid) ?? item.row)) break;
  }

  function status(base) {
    if (!failed.size) return base;
    const { message, at } = failed.values().next().value;
    return {
      ...base, dirty: [...base.dirty, 'artworks'], dirtyCount: base.dirtyCount + 1,
      lastError: { message, at, key: 'artworks', where: 'artworks' },
    };
  }

  return { save, retry, status };
}

export async function drainDocuments(docs, artworks) {
  await docs.flushAll();
  artworks?.retry();
  const base = docs.status();
  const { dirtyCount, inFlight, lastError } = artworks ? artworks.status(base) : base;
  if (dirtyCount || inFlight) {
    throw new Error(`仍有 ${dirtyCount} 份文档未保存、${inFlight} 项写入中。${lastError?.message ?? ''}`);
  }
}
