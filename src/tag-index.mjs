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
 * 标签倒排：小写标签 → 作品 pid 列表。
 *
 * 只服务 `tag:` 语法。默认全文（标题 / 作者 / pid / 标签）仍走 query.mjs 的
 * haystack —— 点左侧标签生成的就是 `tag:`，那是最常走的一条路。
 *
 * 为什么不存记录引用：记录会在 records / looseRecords 之间搬动，也会被
 * `{ ...record }` 复制（取消收藏就是这样）。存引用会指到旧对象上，而且没法回收。
 * pid 是稳定身份，查询时再经 state.byPid 映射回记录。
 *
 * 为什么用普通数组而不是 Set：22 万条时每个标签平均约 19 个作品，数组更省内存；
 * 100 万条时平均约 90 个，indexOf / splice 仍然可控。Set 的每条 entry 开销太大，
 * 十万级标签 × 百万级实例会吃掉几百 MB。
 *
 * 与「标签组」的关系：组在解析阶段就展开成多个 `tag:` 词（见 query.mjs 的
 * wordNode），这里不需要知道组的存在。
 */

/** 记录上的全部标签（作品标签 + 收藏标签），小写、去重、去空。 */
function tagsOf(record) {
  const out = new Set();
  for (const list of [record.tags, record.bookmark_tags]) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const tag = String(raw ?? '').trim().toLowerCase();
      if (tag) out.add(tag);
    }
  }
  return out;
}

function normalize(list) {
  const out = new Set();
  if (!Array.isArray(list)) return out;
  for (const raw of list) {
    const tag = String(raw ?? '').trim().toLowerCase();
    if (tag) out.add(tag);
  }
  return out;
}

export function createTagIndex(lookup = null) {
  // 服务端复用 byPid。独立使用时保存引用，增量变更也要计算两类标签的并集。
  const rows = lookup ? null : new Map();
  /** @type {Map<string, number[]>} 小写标签 -> pid 列表 */
  const byTag = new Map();

  /**
   * 标签组的并集缓存：groupId -> Set<pid>。
   *
   * 组展开成十几个 `tag:` 词的话，每个词都要扫一遍标签字典；这里改成
   * 「第一次查这个组时算一次并集」，之后 O(1)。组的成员是稳定的，
   * 只有标签数据或组本身变化时才需要清掉。
   */
  const groupCache = new Map();

  function clearGroupCache() {
    groupCache.clear();
  }

  function addToTag(tag, pid) {
    let list = byTag.get(tag);
    if (!list) {
      list = [];
      byTag.set(tag, list);
    }
    // 这里不做去重：热门标签下有四万多个 pid，每次 includes 就是 O(n²)，
    // 实测会把 22 万条的构建从 0.7 秒拖到 7 秒。
    // 调用方保证同一个 pid 不会被 add 两次：rebuild 先 clear 再全量，
    // 增量只对「刚进池、pool 里还没有」的记录调用。
    list.push(pid);
  }

  function removeFromTag(tag, pid) {
    const list = byTag.get(tag);
    if (!list) return;
    const index = list.indexOf(pid);
    if (index >= 0) list.splice(index, 1);
    if (list.length === 0) byTag.delete(tag);
  }

  /** 新进池的作品（抓作者带回来的、或首次载入）。 */
  function add(record) {
    const pid = Number(record.pid);
    if (!Number.isFinite(pid)) return;
    rows?.set(pid, record);
    for (const tag of tagsOf(record)) addToTag(tag, pid);
    clearGroupCache();
  }

  /**
   * 从池里彻底移除一件作品。
   *
   * 注意「取消收藏」不该调这个：那条记录只是变成未收藏，作品标签还在池子里，
   * 只需要用 update 把收藏标签摘掉。
   */
  function remove(record) {
    const pid = Number(record.pid);
    if (!Number.isFinite(pid)) return;
    rows?.delete(pid);
    for (const tag of tagsOf(record)) removeFromTag(tag, pid);
    clearGroupCache();
  }

  /**
   * 收藏标签变了（评分、打标签、取消收藏之后的清空）。
   *
   * 必须传修改前后的两份 bookmark_tags：记录对象通常已经被就地改过，
   * 这时候再读 record 只能拿到新值，旧标签就找不回来了。
   * 作品标签（record.tags）不参与，它在同步 / 抓作者时才会变，那时走重建。
   */
  function update(pid, oldBookmarkTags, newBookmarkTags) {
    const key = Number(pid);
    if (!Number.isFinite(key)) return;

    const work = (lookup ? lookup(String(pid)) : rows.get(key))?.tags ?? [];
    const before = normalize([...work, ...(oldBookmarkTags ?? [])]);
    const after = normalize([...work, ...(newBookmarkTags ?? [])]);

    let changed = false;
    for (const tag of before) {
      if (after.has(tag)) continue;
      removeFromTag(tag, key);
      changed = true;
    }
    for (const tag of after) {
      if (before.has(tag)) continue;
      addToTag(tag, key);
      changed = true;
    }
    if (changed) clearGroupCache();
  }

  /** 全量重建。启动、同步结束、以及任何「说不清改了哪几条」的场合用它。 */
  function rebuild(records) {
    byTag.clear();
    rows?.clear();
    clearGroupCache();
    // 不走 add()：它会每次清一遍组缓存，28 万条白清 28 万次
    for (const record of records) {
      const pid = Number(record.pid);
      if (!Number.isFinite(pid)) continue;
      rows?.set(pid, record);
      for (const tag of tagsOf(record)) addToTag(tag, pid);
    }
  }

  /**
   * 一个标签组对应的 pid 并集。
   *
   * 组员按子串各自命中后合并 —— 和「组展开成多个 tag: 词再 OR」是同一个语义，
   * 但只扫一遍标签字典、只建一个 Set。组的成员稳定，算一次就能反复用。
   */
  function groupSet(id, members) {
    const key = String(id);
    const cached = groupCache.get(key);
    if (cached) return cached;

    const hit = new Set();
    for (const member of Array.isArray(members) ? members : []) {
      const needle = String(member ?? '').trim().toLowerCase();
      if (!needle) continue;
      for (const [tag, pids] of byTag) {
        if (!tag.includes(needle)) continue;
        for (const pid of pids) hit.add(pid);
      }
    }
    groupCache.set(key, hit);
    return hit;
  }

  /**
   * 子串召回：返回包含这段文字的标签下的所有 pid。
   *
   * 只遍历唯一标签（22 万条时 8.6 万个），不是遍历 169 万个标签实例，
   * 所以即使子串匹配也能控制在 10ms 级。
   */
  function search(text) {
    const needle = String(text ?? '').trim().toLowerCase();
    const hit = new Set();
    if (!needle) return hit;

    for (const [tag, pids] of byTag) {
      if (!tag.includes(needle)) continue;
      for (const pid of pids) hit.add(pid);
    }
    return hit;
  }

  /** 某个词是否命中过至少一个标签（界面提示 / 调试用）。 */
  function hasTag(text) {
    const needle = String(text ?? '').trim().toLowerCase();
    if (!needle) return false;
    for (const tag of byTag.keys()) if (tag.includes(needle)) return true;
    return false;
  }

  return {
    add,
    remove,
    update,
    rebuild,
    search,
    hasTag,
    groupSet,
    /** 标签组本身被编辑过（增删成员）时调它，组 id 不变但成员变了。 */
    clearGroups: clearGroupCache,
    get size() {
      return byTag.size;
    },
  };
}
