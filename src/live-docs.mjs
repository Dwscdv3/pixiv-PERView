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
 * 内存文档层 —— data/ 里的收藏文件在内存里各有一份，界面和后台任务只改内存，
 * 落盘交给这里的定时器。
 *
 * 为什么不是「改一次写一次」：
 *   · 每次落盘都要把十几 MB 重新序列化，点一次评分就写一遍太贵；
 *   · 「读文件 → 改 → 写回」这一段不是原子的——两路并发时后写的会把先写的整份盖掉。
 *     2026-12-01 那次数据文件末尾多出一截就是它。内存成为唯一真相之后，
 *     落盘只是一次幂等快照：谁在什么时候改的都无所谓，写出去的永远是此刻内存的样子。
 *
 * 落盘分两档，区别只在于崩溃窗口有多大：
 *   · 手动操作（评分、标签、可见性）—— 1 秒后写，顺手把连点合并成一次；
 *   · 批量任务（同步、抓取、简介缓存）—— 攒到每分钟左右跟着定时器走。
 * 手动改的那几条丢了会心疼，批量抓来的重新跑一遍就行，所以前者不用等那么久。
 *
 * 并发上只需要守住一件事：**取快照和清脏标记必须在同一个同步段里完成**。
 * serialize 是同步的，一旦字符串生成完毕，后续 await 写盘期间内存随便改都不影响
 * 那份快照；下一次改动会重新标脏，下一轮再写一遍。反过来说，如果先取快照、
 * await 之后才清标记，这期间进来的改动就会被误清掉——那才是真正丢数据的地方。
 */
import { serialize, sortRecords, writeText } from './store.mjs';

const DEFAULT_FLUSH_INTERVAL_MS = 60_000;
const DEFAULT_URGENT_DELAY_MS = 1_000;

/** doc.meta 是文件里 _meta 的原样结构，序列化只认这三项，其余留在文件里不动。 */
function metaFields(meta) {
  return {
    kindLabel: meta?.kind,
    lastSync: meta?.lastSync,
    sourceTotal: meta?.sourceTotal,
  };
}

/**
 * @param {object} [options]
 * @param {(text: string) => void} [options.log] 落盘日志
 * @param {(event: { key: string, filePath: string, message: string }) => void} [options.onError] 写盘失败回调
 * @param {number} [options.flushIntervalMs] 批量任务的落盘周期
 * @param {number} [options.urgentDelayMs] 手动操作的防抖延迟
 */
export function createLiveDocs({
  log = () => {},
  onError = () => {},
  flushIntervalMs,
  urgentDelayMs,
} = {}) {
  /** key → { key, filePath, records, meta }。records 是内存里的唯一真相。 */
  const docs = new Map();
  /** 有改动还没写下去的文件 */
  const dirty = new Set();
  /** 属于「手动操作」的那部分脏文件，会在防抖之后再写一次 */
  const urgent = new Set();
  /** key → 正在进行的写盘 promise，避免同一个文件两路同时写 */
  const writing = new Map();

  let urgentTimer = null;
  let tickTimer = null;
  let lastFlushAt = 0;
  let lastError = null;
  let stopped = false;

  const flushEvery = Number(flushIntervalMs) > 0 ? Number(flushIntervalMs) : DEFAULT_FLUSH_INTERVAL_MS;
  const urgentAfter = Number(urgentDelayMs) >= 0 ? Number(urgentDelayMs) : DEFAULT_URGENT_DELAY_MS;

  function scheduleTick() {
    if (stopped || tickTimer) return;
    tickTimer = setInterval(() => {
      void flushAll();
    }, flushEvery);
    tickTimer.unref?.();
  }

  function scheduleUrgent() {
    if (stopped || urgentTimer) return;
    urgentTimer = setTimeout(() => {
      urgentTimer = null;
      const batch = [...urgent];
      urgent.clear();
      void (async () => {
        for (const key of batch) {
          try {
            await flush(key);
          } catch {
            /* flush 自己会把错误记进 lastError */
          }
        }
      })();
    }, urgentAfter);
    urgentTimer.unref?.();
  }

  /**
   * 注册（或替换）一份内存文档。账号切换重载时整批换掉。
   * records 必须是**这一份**文件的记录数组，之后所有改动都在这上面原地进行。
   */
  function register(key, { filePath, records, meta }) {
    docs.set(key, {
      key,
      filePath,
      records: Array.isArray(records) ? records : [],
      meta: meta ?? {},
    });
    scheduleTick();
    return docs.get(key);
  }

  /** 账号切换：先把脏数据写掉（由调用方负责），再清空重新注册。 */
  function clear() {
    docs.clear();
    dirty.clear();
    urgent.clear();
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

  /**
   * 标脏。urgent=true 是「用户刚动过手」，1 秒后写；
   * false 是批量任务攒的，等下一次定时器。
   *
   * 默认 urgent —— 宁可多写几次，也不该让手动改的东西等到一分钟之后。
   */
  function touch(key, { urgent: isUrgent = true } = {}) {
    if (!docs.has(key)) return;
    dirty.add(key);
    if (isUrgent) {
      urgent.add(key);
      scheduleUrgent();
    }
  }

  /**
   * 整份替换某个文件的记录（同步合并出来的新数组走这里）。
   * 对象引用会换掉，所以调用方替换后不能再拿旧数组改。
   */
  function replace(key, records, meta, options) {
    const doc = docs.get(key);
    if (!doc) throw new Error(`内存里没有 ${key} 这份文档`);
    doc.records = Array.isArray(records) ? records : [];
    if (meta) doc.meta = meta;
    touch(key, options);
    return doc;
  }

  /**
   * 把一个文件写下去。返回是否真的写了。
   *
   * 同一文件上一次还没写完时先等它 —— 不等的话两次写会在磁盘上赛跑，
   * 虽然唯一临时文件名保证了不会写坏，但可能写入较旧的那份快照。
   */
  async function flush(key) {
    const doc = docs.get(key);
    if (!doc) return false;

    const inFlight = writing.get(key);
    if (inFlight) await inFlight.catch(() => {});

    if (!dirty.has(key)) return false;

    // 同步段：取快照 + 清脏标记，中间不能有 await。
    const text = serialize(sortRecords(doc.records), metaFields(doc.meta));
    dirty.delete(key);
    urgent.delete(key);

    const run = writeText(doc.filePath, text)
      .then(() => {
        lastFlushAt = Date.now();
        // 成功了就把上一次的失败记录清掉，界面上的提示会跟着消失
        if (lastError && lastError.key === key) lastError = null;
      })
      .catch((err) => {
        // 写失败：把脏标记放回去，下一轮再试。数据还在内存里，不会因为这一次失败就丢。
        dirty.add(key);
        lastError = { key, filePath: doc.filePath, message: err.message, at: Date.now() };
        log(`落盘失败 ${doc.filePath}：${err.message}`);
        onError({ key, filePath: doc.filePath, message: err.message });
      })
      .finally(() => {
        writing.delete(key);
      });

    writing.set(key, run);
    await run;
    return true;
  }

  /** 把所有脏的写掉。写的过程中又有新改动的话，最多再补两轮。 */
  async function flushAll({ rounds = 3 } = {}) {
    let written = 0;
    for (let round = 0; round < rounds && dirty.size > 0; round += 1) {
      for (const key of [...dirty]) {
        if (await flush(key)) written += 1;
      }
    }
    return written;
  }

  /** 给 /api/state 用的快照。 */
  function status() {
    return {
      documents: docs.size,
      dirty: [...dirty],
      dirtyCount: dirty.size,
      writing: [...writing.keys()],
      lastFlushAt,
      lastError,
      flushIntervalMs: flushEvery,
    };
  }

  function stop() {
    stopped = true;
    if (tickTimer) clearInterval(tickTimer);
    if (urgentTimer) clearTimeout(urgentTimer);
    tickTimer = null;
    urgentTimer = null;
  }

  return {
    register,
    clear,
    has,
    recordsOf,
    metaOf,
    entries,
    touch,
    replace,
    flush,
    flushAll,
    status,
    stop,
  };
}
