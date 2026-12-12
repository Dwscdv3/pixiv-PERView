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
 * 内存文档层 —— 四个收藏来源在内存里各有一份，界面和后台任务只改内存，
 * 落盘由这里安排。
 *
 * **改完就写，不攒**（2026-12-01 换 SQLite 后改的口径，用户当场定的）。
 * 以前是 JSON：整份重写 11MB，只能靠 1 秒防抖 / 1 分钟定时器把改动攒起来。
 * 现在单条改动就是 `UPDATE` 一行，微秒级 —— 没有任何理由让它先在内存里等着，
 * 攒着只会把崩溃窗口从 0 变成 1 秒。所以：
 *
 *   · `touch(key, { record })` —— 只写这一条，立刻写；
 *   · `touch(key)`（不带 record）——「说不清改了哪几条」，整份重写，也立刻写；
 *   · `replace()` —— 同步合并出的新数组，整份重写，立刻写。
 *
 * 唯一还需要排队的是**顺序**：同一份数据的两次写不能交叉（后发的写不能被先发的
 * 盖掉）。这里用「每份文档一条 promise 链」来串行，不靠节流。
 *
 * 定时器只剩一个用途：**重试**。写失败时脏标记留在原地，下一轮再试 ——
 * 数据始终在内存里，不会因为一次写失败就丢。
 *
 * 写什么由调用方说清楚：整份重写是 1 万多行的事务（几十到几百毫秒），
 * 单条写是几微秒，点一次星星只改了一条记录，别顺手把整份重写一遍。
 */

const DEFAULT_RETRY_INTERVAL_MS = 10_000;

/**
 * @param {object} options
 * @param {(key: string, payload: { records: object[], pids: Set<string> | null, deleted: Set<string>, meta: object, persist: any }) => void | Promise<void>} options.save
 *   真正落盘。`pids` 为 null 表示「整份都要写」；否则只写这些 pid（连带 `deleted` 里的删除）。
 *   同步抛错也算失败，脏标记会被放回去。
 * @param {(text: string) => void} [options.log]
 * @param {(event: { key: string, where: string, message: string }) => void} [options.onError]
 * @param {number} [options.retryIntervalMs] 写失败后多久再试
 */
export function createLiveDocs({
  save,
  log = () => {},
  onError = () => {},
  retryIntervalMs,
} = {}) {
  if (typeof save !== 'function') throw new Error('createLiveDocs 需要 save 回调');

  /** key → { key, records, meta, persist }。records 是内存里的唯一真相。 */
  const docs = new Map();
  /** key → { full: boolean, pids: Set<string>, deleted: Set<string> } */
  const dirty = new Map();
  /** key → 这条文档的写入队列，保证同一份数据的写按顺序执行 */
  const chains = new Map();

  let retryTimer = null;
  let lastFlushAt = 0;
  let lastError = null;
  let stopped = false;
  let writeCount = 0;

  const retryEvery = Number(retryIntervalMs) > 0 ? Number(retryIntervalMs) : DEFAULT_RETRY_INTERVAL_MS;

  function ensureRetryTimer() {
    if (stopped || retryTimer) return;
    retryTimer = setInterval(() => {
      if (dirty.size > 0) void flushAll();
    }, retryEvery);
    retryTimer.unref?.();
  }

  function dirtyEntry(key) {
    let entry = dirty.get(key);
    if (!entry) {
      entry = { full: false, pids: new Set(), deleted: new Set() };
      dirty.set(key, entry);
    }
    return entry;
  }

  function markDirty(key, options) {
    const { record, pid, deleted, full } = options;
    const entry = dirtyEntry(key);

    if (full || (!record && pid === undefined)) {
      // 没说改哪条，就当整份都要写 —— 保守但绝对不会漏
      entry.full = true;
      entry.pids.clear();
      entry.deleted.clear();
    } else {
      const value = record ? record.pid : pid;
      if (value !== undefined && value !== null) {
        entry.deleted.delete(String(value));
        entry.pids.add(String(value));
      }
    }
    if (deleted != null) {
      entry.pids.delete(String(deleted));
      entry.deleted.add(String(deleted));
    }
  }

  /**
   * 注册（或替换）一份内存文档。账号切换重载时整批换掉。
   * records 必须是**这一份**的记录数组，之后所有改动都在这上面原地进行。
   *
   * `persist` 是给 save 回调的不透明描述（哪个账号、哪个来源），这一层不解释它。
   */
  function register(key, { records, meta, persist } = {}) {
    docs.set(key, {
      key,
      records: Array.isArray(records) ? records : [],
      meta: meta ?? {},
      persist: persist ?? key,
    });
    ensureRetryTimer();
    return docs.get(key);
  }

  /** 账号切换：调用方负责先 flushAll，这里只清空。 */
  function clear() {
    if (dirty.size || chains.size) throw new Error('还有未落盘的文档');
    docs.clear();
    dirty.clear();
  }

  function has(key) {
    return docs.has(key);
  }

  /** 内存里的记录数组本身。原地改就生效，不需要再「写回」。 */
  function recordsOf(key) {
    return docs.get(key)?.records ?? null;
  }

  function metaOf(key) {
    return docs.get(key)?.meta ?? null;
  }

  /** 所有文档，按注册顺序。 */
  function entries() {
    return [...docs.values()];
  }

  function whereOf(doc) {
    return String(doc?.persist?.source ?? doc?.persist ?? doc?.key ?? '');
  }

  /**
   * 写一次。取快照与清脏标记在同一个同步段里完成，中间不能有 await。
   *
   * 一旦脏标记清掉、快照拿在手里，后续 await 期间内存随便改都不影响那份快照；
   * 下一次改动会重新标脏，再排一次写。反过来（先取快照、await 之后才清标记）
   * 这期间进来的改动就会被误清掉 —— 那才是真正丢数据的地方。
   */
  async function flushOnce(key) {
    const doc = docs.get(key);
    if (!doc) return false;

    const entry = dirty.get(key);
    if (!entry) return false;

    const snapshot = {
      records: doc.records,
      pids: entry.full ? null : new Set(entry.pids),
      deleted: new Set(entry.deleted),
      meta: doc.meta,
      persist: doc.persist,
    };
    dirty.delete(key);

    try {
      await save(key, snapshot);
      lastFlushAt = Date.now();
      writeCount += 1;
      // 成功了就把上一次的失败记录清掉，界面上的提示会跟着消失
      if (lastError && lastError.key === key) lastError = null;
      return true;
    } catch (err) {
      // 写失败：脏标记放回去，等重试。数据还在内存里，不会因为这一次失败就丢。
      const again = dirty.get(key) ?? { full: false, pids: new Set(), deleted: new Set() };
      if (snapshot.pids === null) again.full = true;
      if (!again.full) {
        for (const pid of snapshot.pids) if (!again.deleted.has(pid)) again.pids.add(pid);
        for (const pid of snapshot.deleted) if (!again.pids.has(pid)) again.deleted.add(pid);
      }
      dirty.set(key, again);
      lastError = { key, where: whereOf(doc), message: err.message, at: Date.now() };
      log(`落盘失败 ${whereOf(doc)}：${err.message}`);
      onError({ key, where: whereOf(doc), message: err.message });
      return false;
    }
  }

  /**
   * 把一份文档写下去，**按文档串行**。
   *
   * 同一份数据的两次写不能交叉：后发的那次带着更新的快照，先发的不该把它盖回去。
   * 排队靠 promise 链，不靠节流 —— 节流会让「刚点完评分就崩」这种场景丢东西。
   */
  function flush(key) {
    const doc = docs.get(key);
    if (!doc) return Promise.resolve(false);
    if (!dirty.has(key)) return Promise.resolve(false);

    const previous = chains.get(key) ?? Promise.resolve();
    const run = previous.then(
      () => flushOnce(key),
      () => flushOnce(key),
    );
    const settled = run.then(() => {}, () => {}).finally(() => {
      if (chains.get(key) === settled) chains.delete(key);
    });
    chains.set(key, settled);
    return run;
  }

  /**
   * 标脏并立刻写。
   *
   * 传 `record` 表示「只改了这一条」，只写那一行；
   * 不传表示「改了一片，说不清哪几条」，整份重写。
   */
  function touch(key, options = {}) {
    if (!docs.has(key)) return Promise.resolve(false);
    markDirty(key, options);
    return flush(key);
  }

  /** 删掉一条（记录从这份来源里移走时用，例如公开↔私密）。 */
  function remove(key, pid) {
    if (!docs.has(key)) return Promise.resolve(false);
    const entry = dirtyEntry(key);
    entry.pids.delete(String(pid));
    entry.deleted.add(String(pid));
    return flush(key);
  }

  /**
   * 整份替换某个来源的记录（同步合并出来的新数组走这里）。
   * 对象引用会换掉，所以调用方替换后不能再拿旧数组改。
   */
  function replace(key, records, meta, options = {}) {
    const doc = docs.get(key);
    if (!doc) throw new Error(`内存里没有 ${key} 这份文档`);
    doc.records = Array.isArray(records) ? records : [];
    if (meta) doc.meta = meta;
    markDirty(key, { ...options, full: true });
    return flush(key);
  }

  /** 把所有脏的写掉。写的过程中又有新改动的话，最多再补两轮。 */
  async function flushAll({ rounds = 3 } = {}) {
    let written = 0;
    for (let round = 0; round < rounds; round += 1) {
      await Promise.all(chains.values());
      if (!dirty.size && !chains.size) break;
      for (const key of [...dirty.keys()]) {
        if (await flush(key)) written += 1;
      }
    }
    await Promise.all(chains.values());
    return written;
  }

  /** 给 /api/state 用的快照。 */
  function status() {
    return {
      documents: docs.size,
      inFlight: chains.size,
      dirty: [...dirty.keys()],
      dirtyCount: dirty.size,
      lastFlushAt,
      lastError,
      writeCount,
    };
  }

  function stop() {
    stopped = true;
    if (retryTimer) clearInterval(retryTimer);
    retryTimer = null;
  }

  return {
    register,
    clear,
    has,
    recordsOf,
    metaOf,
    entries,
    touch,
    remove,
    replace,
    flush,
    flushAll,
    status,
    stop,
  };
}
