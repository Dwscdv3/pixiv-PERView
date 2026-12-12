/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { inScope } from './catalog-scope.mjs';
import { parseRatingTag } from './rating.mjs';

/**
 * 标签归一化的记忆表。
 *
 * `String(tag).trim().toLowerCase()` 是**纯函数**：同一个原串永远得到同一个结果。
 * 这是少数可以放心长期缓存的场合 —— 不存在失效问题，记录删了、标签改了都不影响
 * 已经算过的映射，最多多占一点内存。所以它不需要 invalidate，也不需要 TTL。
 *
 * 为什么值得：/api/tags 要遍历整个池子，35 万作品 × 平均 7 个标签 = 250 万次调用，
 * 而唯一标签只有 12 万个左右 —— 99% 都是在重复算同一个字符串。
 * 实测统计阶段 1.7 秒 → 0.7 秒。
 *
 * 上限纯粹是防极端情况：超过就整表丢掉重来，下一次统计会慢一点，结果不受影响。
 */
const TAG_NORM_CACHE_LIMIT = 400000;
const tagNormCache = new Map();

function normTag(tag) {
  const raw = String(tag ?? '');
  let value = tagNormCache.get(raw);
  if (value === undefined) {
    if (tagNormCache.size >= TAG_NORM_CACHE_LIMIT) tagNormCache.clear();
    value = raw.trim().toLowerCase();
    tagNormCache.set(raw, value);
  }
  return value;
}

/**
 * 左栏只按来源和类型收窄。收藏标签优先，同一作品内按归一化名称去重。
 * 组 total 是成员次数的和，union 才是去重后的作品数，显示和排序用后者。
 */
export function summarizeTags(...args) {
  const steps = tagSteps(...args);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

// 规则层给出可以安全暂停的位置，是否让出事件循环由服务端决定。
export function* tagSteps(records, scope, groupDocs, { includeWork, minWork }) {
  const counter = new Map(); // 原始标签 -> { count, own }
  const byNorm = new Map(); // 归一化标签 -> 次数（处理大小写不一致）
  const groupSets = new Map(); // 组 id -> Set(pid)
  // 评分按钮的 tooltip 和各分值筛选要用：分值 -> 作品数；以及未评分 / 未打标签两档的总数。
  // 口径和标签计数一致 —— 只按来源分，不跟搜索、默认过滤器走。
  const ratingCounts = new Map();
  let unrated = 0;
  let untagged = 0;
  const groupOfTag = new Map();
  for (const group of groupDocs) {
    groupSets.set(group.id, new Set());
    for (const tag of group.tags) groupOfTag.set(normTag(tag), group);
  }

  function countTags(tags, own, seen, pid) {
    for (const tag of tags) {
      const key = normTag(tag);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const item = counter.get(tag) ?? { count: 0, own: 0 };
      item.count += 1;
      if (own) item.own += 1;
      counter.set(tag, item);
      if (groupOfTag.has(key)) byNorm.set(key, (byNorm.get(key) ?? 0) + 1);
      const group = groupOfTag.get(key);
      if (group) groupSets.get(group.id).add(pid);
    }
  }

  let scanned = 0;
  for (const record of records) {
    if (++scanned % 512 === 0) yield;
    if (!inScope(record, scope)) continue;
    const own = record.bookmark_tags ?? [];
    const pid = String(record.pid ?? '');
    if (own.length || includeWork) {
      const seen = new Set();
      countTags(own, true, seen, pid);
      if (includeWork) countTags(record.tags ?? [], false, seen, pid);
    }

    // 多个评分只认第一个。只有空白和评分时仍算未打标签。
    let rating = null;
    let hasRealTag = false;
    for (const tag of own) {
      if (!normTag(tag)) continue;
      const value = parseRatingTag(tag);
      if (value === null) hasRealTag = true;
      else rating ??= value;
    }
    if (rating === null) unrated += 1;
    else ratingCounts.set(rating, (ratingCounts.get(rating) ?? 0) + 1);
    if (!hasRealTag) untagged += 1;
  }

  const groups = groupDocs
    .map((group) => {
      const members = group.tags.map((tag) => ({
        tag,
        count: byNorm.get(normTag(tag)) ?? 0,
      }));
      const total = members.reduce((sum, member) => sum + member.count, 0);
      // 代表名 = 计数最多的成员；并列时取组内靠前的那个（先加入的）
      const representative = members.reduce(
        (best, member) => (member.count > best.count ? member : best),
        members[0],
      );
      return {
        id: group.id,
        tags: [...group.tags],
        members,
        total,
        union: groupSets.get(group.id)?.size ?? 0,
        representative: representative?.tag ?? group.tags[0],
      };
    })
    .sort(
      (a, b) =>
        b.union - a.union || b.total - a.total || a.representative.localeCompare(b.representative, 'zh'),
    );

  const summaryOf = new Map(groups.map((group) => [group.id, group]));

  // 按门槛直接收集幸存项，避免给整个长尾字典建立中间数组。
  const list = [];
  for (const [tag, item] of counter) {
    if (++scanned % 1024 === 0) yield;
    const group = groupOfTag.get(normTag(tag));
    if (item.count < minWork && !item.own && !group) continue;
    const summary = group ? summaryOf.get(group.id) : null;
    list.push({
      tag,
      count: item.count,
      own: item.own,
      groupId: group?.id ?? null,
      group: summary
        ? {
            id: summary.id,
            representative: summary.representative,
            size: summary.tags.length,
            total: summary.total,
            union: summary.union,
          }
        : null,
      // 同组成员共用一个排序键（组的去重计数，和卡片上显示的数字一致），
      // 组内再按自身计数排
      sortKey: summary ? summary.union : item.count,
    });
  }
  list.sort((a, b) => {
    if (a.sortKey !== b.sortKey) return b.sortKey - a.sortKey;
    if (a.groupId !== b.groupId) {
      // 成员必须相邻：组间按 id 排，未分组的沉到同分值的后面
      if (!a.groupId) return 1;
      if (!b.groupId) return -1;
      return a.groupId.localeCompare(b.groupId);
    }
    return b.count - a.count || a.tag.localeCompare(b.tag, 'zh');
  });

  // 特殊筛选（未评分 / 未打标签）和评分按钮的 tooltip 就靠这几个数
  const special = {
    unrated,
    untagged,
    ratings: Object.fromEntries(ratingCounts),
  };

  return { tags: list, groups, special, distinct: counter.size };
}
