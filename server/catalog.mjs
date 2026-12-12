/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { compileQuery, matches as matchQuery } from '../src/query.mjs';
import { hasUsableMeta } from '../src/placeholder.mjs';
import { orderRecords } from '../src/record-order.mjs';
import { createTagIndex } from '../src/tag-index.mjs';
import { countSelection, inScope, pageStats, poolFor, scopeIsOpen, scopeOf } from '../src/catalog-scope.mjs';
import { summarizeTags, tagSteps } from '../src/tag-summary.mjs';

// 与数据库分批读取一起构造独立的标签索引。最后一次合并前查询仍使用完整的旧池。
export function createPoolStage(lookup) {
  const tagIndex = createTagIndex(lookup);

  function finish(loose, records, liveLoose) {
    // 读库期间的收藏、取消收藏和作者刷新优先于 SQL 快照。
    const owned = new Set(records.map((r) => String(r.pid)));
    const updates = new Map();
    for (const row of liveLoose) {
      const pid = String(row.pid);
      if (!owned.has(pid)) updates.set(pid, row);
    }
    let end = 0;
    for (const row of loose) {
      const pid = String(row.pid);
      if (owned.has(pid) || updates.has(pid)) tagIndex.remove(row);
      else loose[end++] = row;
    }
    loose.length = end;
    for (const row of records) tagIndex.add(row);
    for (const row of updates.values()) tagIndex.add(row);
    return { tagIndex, loose: updates.size ? [...updates.values()].concat(loose) : loose };
  }

  return { add: tagIndex.add, finish };
}

// 只解析一次。新条件加入这里后自动参与缓存键，分页和随机种子只影响排序与切片。
function selectionOf(params) {
  const text = (name) => (params.get(name) ?? '').trim();
  return {
    scope: scopeOf(params),
    conditions: [
      ['query', text('q')],
      ['filter', text('f')],
      ['follow', params.get('follow') === 'yes' ? 'follow:yes' : ''],
      ['rating', text('r')],
      ['special', text('special')],
    ],
    tag: text('tag'),
    authorId: text('author_id'),
    missingOnly: params.get('missing') === '1',
    showRemoved: params.get('removed') === '1',
    recent: params.get('sort') === 'recent',
  };
}

function selectParamsKey(uid, selection, trackMedia) {
  // missing 和失效查询依赖随下载更新的媒体索引，不能只按参数缓存。
  if (selection.missingOnly || selection.conditions.some(([, text]) =>
    !(trackMedia && text === '-is:lost') && /\bis:(dead|lost|unavailable)\b/i.test(text))) {
    return null;
  }
  return JSON.stringify([uid, selection]);
}

function followContext({ follows, privateFollows }) {
  return {
    isFollowed: (record) => follows.has(String(record.author_id ?? '')),
    isPrivateFollow: (record) => privateFollows.has(String(record.author_id ?? '')),
  };
}

/**
 * 按查询参数筛出一批记录。
 *
 * /api/records（网格）与 /api/pagescope（右栏那 4 个数字的口径）共用这一份 ——
 * 各写一遍迟早会出现「网格里 120 个作品，右栏却说 118」这种对不上的情况。
 * 排序不在这里做：统计用不上排序，别为它白排一万多条。
 */
export function createRecordSelector(getView, { trackMedia = false, pause = yieldTurn } = {}) {
  // 只缓存上次结果。切账号、更新记录、标签组或关注关系后由调用者显式失效。
  let cached = null;
  let revision = 0;

  function invalidateSelectCache() {
    cached = null;
    revision++;
  }

  function* selectSteps(params, timing = null) {
    // 每次读取当前引用，不能在启动时捕获某个账号的数组或索引。
    const view = getView();
    const { uid, imageIndex, tagIndex, tagGroups } = view;
    const selection = selectionOf(params);
    const { scope, conditions, tag, authorId, missingOnly, showRemoved, recent } = selection;
    const cacheKey = selectParamsKey(uid, selection, trackMedia);
    if (cacheKey !== null && cached?.key === cacheKey) {
      timing?.mark('cache', 'hit');
      return { list: cached.list, scope };
    }

    // 池子只取一次：后面还要用同一个长度做计时对照
    const pool = poolFor(view, scope);
    timing?.mark('pool', `${pool.length}`);
    let list = pool.filter((r) => inScope(r, scope));
    timing?.mark('scope', `${pool.length}->${list.length}`);
    if (!showRemoved) list = list.filter((r) => r.removed !== 'yes');
    timing?.mark('removed', `${list.length}`);

    // 标签组：搜索词命中组员时展开成同义词的 OR
    const groups = tagGroups ? tagGroups.list() : [];
    // 倒排召回结果按「标签词」缓存：`tag:a AND tag:b` 里每个词只搜一次，
    // 之后每条记录只是 Set.has。一次请求里同一个词被多个条件用到也不会重复扫。
    const tagSets = new Map();
    // 召回本身（扫标签字典）的累计耗时。标签组展开后会有十几个词，
    // 分开计才知道 query 段里有多少是召回、多少是逐条过滤。
    let recallMs = 0;
    let recallCount = 0;
    const recall = (task) => {
      const started = performance.now();
      const set = task();
      recallMs += performance.now() - started;
      recallCount += 1;
      return set;
    };
    // is:dead-* 需要知道「本地有没有可看的文件」「还有没有真的元数据」，查询层不猜，由这里给
    const matchCtx = {
      fullTextTags: list.length >= 50000 && Boolean(tagIndex),
      hasMedia: (record) => pageStats(record, imageIndex).have > 0,
      hasMeta: hasUsableMeta,
      tagSet: (text) => {
        let set = tagSets.get(text);
        if (set === undefined) {
          set = recall(() => tagIndex.search(text));
          tagSets.set(text, set);
        }
        return set;
      },
      tagGroup: (id, members) => recall(() => tagIndex.groupSet(id, members)),
      ...followContext(view),
    };

    // 几条条件各自编译后 AND。分开打点：搜索慢的时候要能看出是哪个词扫得久，
    // 以及每个词过滤之后还剩多少（命中率低 = 后面的词还要扫满整个池子）。
    for (const [label, text] of conditions) {
      if (!text) continue;
      const ast = compileQuery(text, { groups });
      if (!ast) continue;
      const before = list.length;
      if (label === 'query' && before > 4096) {
        const hits = [];
        for (let i = 0; i < before; i++) {
          if (i && i % 4096 === 0) yield;
          if (matchQuery(ast, list[i], matchCtx)) hits.push(list[i]);
        }
        list = hits;
      } else {
        list = list.filter((r) => matchQuery(ast, r, matchCtx));
      }
      timing?.mark(label, `${before}->${list.length}${recallCount ? ` recall=${recallMs.toFixed(0)}ms×${recallCount}` : ''}`);
    }

    if (tag) {
      const before = list.length;
      list = list.filter((r) => (r.bookmark_tags ?? []).includes(tag));
      timing?.mark('tag', `${before}->${list.length}`);
    }
    if (authorId) {
      const before = list.length;
      list = list.filter((r) => String(r.author_id ?? '') === authorId);
      timing?.mark('author', `${before}->${list.length}`);
    }

    // 按页判断：多页作品只下了首张也算「未下载完」
    if (missingOnly) {
      const before = list.length;
      list = list.filter((record) => {
        const { have, total } = pageStats(record, imageIndex);
        return have < total;
      });
      timing?.mark('missing', `${before}->${list.length}`);
    }

    // 最近浏览：没点开过的作品不属于这一档，直接剔除。右栏 / 批量下载用的也是
    // 同一份 selectRecords，所以「网格里看到多少」和「统计多少」照样对得上。
    if (recent) {
      const before = list.length;
      list = list.filter((r) => Number(r.last_viewed) > 0);
      timing?.mark('viewed', `${before}->${list.length}`);
    }

    if (cacheKey !== null) cached = { key: cacheKey, list, recent };
    return { list, scope };
  }

  function selectRecords(params, timing) {
    const steps = selectSteps(params, timing);
    let item = steps.next();
    while (!item.done) item = steps.next();
    return item.value;
  }

  // 批量操作需要同步取得快照。只读翻页和统计则允许查询中途让出事件循环。
  async function interactive(params, timing) {
    const uid = getView().uid;
    for (;;) {
      const expected = revision;
      const steps = selectSteps(params, timing);
      let start = performance.now();
      while (expected === revision) {
        const item = steps.next();
        if (item.done) return item.value;
        if (performance.now() - start >= 8) {
          await pause();
          if (getView().uid !== uid) throw new Error('账号已切换');
          start = performance.now();
        }
      }
    }
  }

  // 只保存一份排序引用。装饰、页长、正在下载状态和加载进度始终按本次请求计算。
  async function page(params, poolLoad, decorate, timing) {
    const { list } = await interactive(params, timing);
    return recordPage(list, params, poolLoad, decorate, timing, (rows, sort, seed) => {
      const key = sort === 'random' ? sort + ':' + seed : sort;
      if (cached?.list === rows && cached.orderKey === key) return cached.ordered;
      const ordered = orderRecords(rows, sort, seed);
      if (cached?.list === rows) Object.assign(cached, { ordered, orderKey: key });
      return ordered;
    });
  }

  async function counts(params, hasCover, timing) {
    const { list, scope } = await interactive(params, timing);
    const reusable = trackMedia && cached?.list === list;
    if (reusable && cached.counts) return cached.counts;
    const value = countSelection(list, scope, getView().imageIndex, hasCover);
    if (reusable) cached.counts = value;
    timing?.mark('stats', String(list.length));
    return value;
  }

  // 只有失效作品的可用性影响默认 -is:lost。其他页变化仍需要重算下载统计。
  function mediaChanged(affectsMembership = true) {
    if (affectsMembership) invalidateSelectCache();
    else if (cached) cached.counts = null;
  }

  function viewed() {
    revision++;
    if (cached?.recent) cached = null;
  }

  return { selectRecords, invalidateSelectCache, page, counts, mediaChanged, viewed };
}

export function recordPage(list, params, poolLoad, decorate, timing, order = orderRecords) {
  const sort = params.get('sort') ?? 'asc';
  const seed = Number(params.get('seed') ?? 1) || 1;
  const offset = Number(params.get('offset') ?? 0);
  const limit = Math.min(Number(params.get('limit') ?? 120), 500);

  const ordered = order(list, sort, seed);
  timing?.mark('sort', sort);
  const total = ordered.length;
  const page = ordered.slice(offset, offset + limit).map(decorate);
  timing?.mark('page', `${page.length}/${total} offset=${offset}`);
  // 池子还在后台灌的时候，这里的 total 只是「已载入的那部分」。
  // 前端必须知道自己看到的不是全集，否则会以为作品丢了。
  return {
    total,
    offset,
    limit,
    items: page,
    poolLoading: poolLoad.loading,
    poolLoaded: poolLoad.loaded,
    poolTotal: poolLoad.total,
  };
}

// 作者面板允许补零作品作者，独立于列表的默认过滤器和标签组展开。
export function listAuthors(view, params, scores, timing) {
  const { follows, privateFollows, imageIndex, artists, artistWorks } = view;
  const scope = scopeOf(params);
  timing?.mark('start');
  const queryText = (params.get('q') ?? '').trim();
  const ast = queryText ? compileQuery(queryText) : null;
  const followCtx = followContext(view);
  const followedOnly = params.get('followed') === '1';
  const map = new Map();

  function authorRow(id, name) {
    if (!map.has(id)) {
      map.set(id, { author_id: id, name, count: 0, done: 0, sources: new Set() });
    }
    return map.get(id);
  }

  for (const record of poolFor(view, scope)) {
    if (!inScope(record, scope)) continue;
    if (record.removed === 'yes') continue;
    if (ast && !matchQuery(ast, record, followCtx)) continue;
    if (record.status === 'unavailable') continue;
    if (followedOnly && !followCtx.isFollowed(record)) continue;

    const key = String(record.author_id || record.author || '未知');
    const entry = authorRow(key, record.author || '未知');
    entry.count += 1;
    entry.sources.add(record.source);
    if (imageIndex.has(String(record.pid))) entry.done += 1;
  }

  // 来源 / 类型都不限时，索引里有、库里还没有作品的作者也列出来（0 件 + 红点）。
  // 不列的话这些纯关注作者在左栏不出现，就没法逐个点进去抓 —— 也就永远没作品。
  // 带了搜索词（q）就不加：没有作品就无从匹配。
  const unfilteredScope = scopeIsOpen(scope);
  if (unfilteredScope && !ast) {
    for (const [artistId, artist] of artists) {
      if (artistId === '0' || map.has(artistId)) continue;
      if (followedOnly && !follows.has(artistId)) continue;
      authorRow(artistId, artist.name || `#${artistId}`);
    }
  }

  // 只看关注时，把「关注了但一件都没收藏」的作者也补进来。
  // 不补的话这些人在左栏根本没有一行，也就没法点进去抓作品 ——
  // 而他们恰恰是最该抓的那批（一件收藏都没有，库里什么都没有）。
  if (followedOnly) {
    for (const artistId of follows.keys()) {
      if (map.has(artistId)) continue;
      authorRow(artistId, artists.get(artistId)?.name || `#${artistId}`);
    }
  }

  // 作者评分（按账号）与「库里有几件作品」（跨账号）都挂到行上：
  // 评分用于左栏那排星星，works 用于作者页标题和「收藏了一部分」的对比
  const authors = [...map.values()]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .map((item) => ({
      ...item,
      sources: [...item.sources],
      works: artistWorks.get(item.author_id) ?? item.count,
      score: scores.get(item.author_id)?.score ?? 0,
      // 最后抓取时间：为空 = 从没完整抓过（界面显示红点，抓取时按全量）
      last_sync: artists.get(item.author_id)?.last_sync ?? '',
      // 下次计划：按作品更新节奏（低分再叠加惩罚）算出来的调度时间，悬停提示里要看
      next_check_at: artists.get(item.author_id)?.next_check_at ?? '',
      followed: follows.has(item.author_id),
      // 悄悄关注：只对当前账号成立，不写进作者索引
      followPrivate: privateFollows.has(item.author_id),
    }));

  timing?.mark('authors', `${authors.length} 位`);
  return { total: authors.length, authors };
}

function tagInput(view, params) {
  const scope = scopeOf(params);
  const includeWork = params.get('include') === '1';
  // 作品标签的显示门槛（前端「冷门作品标签」那一项）。默认 5，传 0 表示不过滤。
  // 注意它只挡「纯作品标签」：收藏标签（own > 0）和标签组成员永远保留 ——
  // 那两类是用户自己维护的，被次数门槛筛掉会莫名其妙少东西。
  const minWorkRaw = params.get('minWork');
  const minWork = minWorkRaw === null ? 5 : Math.max(0, Math.floor(Number(minWorkRaw)) || 0);
  const groups = view.tagGroups?.list() ?? [];
  return { scope, groups, includeWork, minWork };
}

function tagResponse({ tags, groups: summaries, special, distinct }, { includeWork, minWork }, timing) {
  timing?.mark('aggregate', `${tags.length}/${distinct} 个标签${includeWork ? ' +作品标签' : ''}${minWork > 0 ? ` · 门槛 ${minWork}` : ''}`);
  return { tags, includeWork, minWork, groups: summaries, special };
}

export function listTags(view, params, timing) {
  const input = tagInput(view, params);
  return tagResponse(summarizeTags(poolFor(view, input.scope), input.scope, input.groups, input), input, timing);
}

// 按当前账号、范围和标签设置保留最近一次响应。版本变更时丢弃整批，不发布混合结果。
function yieldTurn() {
  return new Promise((resolve) => setImmediate(resolve));
}

export function createTagPanel(getView, pause = yieldTurn, budgetMs = 8) {
  let version = 0;
  let latest;
  let running;

  function invalidate() {
    version++;
    latest = null;
  }

  async function build(view, input, expected, timing) {
    const records = poolFor(view, input.scope);
    const steps = tagSteps(records, input.scope, input.groups, input);
    let start = performance.now();
    for (;;) {
      if (version !== expected) return null;
      const step = steps.next();
      if (step.done) return JSON.stringify(tagResponse(step.value, input, timing));
      if (performance.now() - start >= budgetMs) {
        await pause();
        start = performance.now();
      }
    }
  }

  async function read(params, timing) {
    const owner = getView().uid;
    for (;;) {
      const view = getView();
      if (owner !== view.uid) throw new Error('账号已切换');
      const input = tagInput(view, params);
      const key = JSON.stringify([owner, input.scope, input.includeWork, input.minWork]);
      if (latest?.key === key) {
        timing?.mark('cache', 'hit');
        return latest.body;
      }
      if (running) {
        const task = running;
        const body = await task.promise;
        if (body && task.key === key && task.version === version) return body;
        continue;
      }
      const task = { key, version, promise: build(view, input, version, timing) };
      running = task;
      try {
        const body = await task.promise;
        if (!body || task.version !== version) continue;
        if (Buffer.byteLength(body) <= 8 * 1024 * 1024) latest = { key, body };
        return body;
      } finally {
        running = null;
      }
    }
  }

  return { read, invalidate };
}
