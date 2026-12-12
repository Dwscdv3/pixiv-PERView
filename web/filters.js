/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/**
 * 筛选的两个维度（2026-12-01 第 21 条）。
 *
 * 原来顶栏那 4 个分类（插画·公开 / 插画·私密 / 小说·公开 / 小说·私密）拆成两组多选：
 *   · 来源：公开 / 私密
 *   · 类型：插画·漫画 / 小说 / 动图
 * 维度内 OR、维度间 AND（用户定稿口径）。一组里一个都不选 = 这一维不限，
 * 免得「把最后一个按钮点掉就变成 0 条」这种死角。
 *
 * 拆开之后才能表达原来表达不了的组合：「公开的动图」「私密的小说 + 插画」。
 */
const FILTER_SOURCES = [
  { v: 'public', label: '公开收藏', keys: ['illustPublic', 'novelPublic'] },
  { v: 'private', label: '私密收藏', keys: ['illustPrivate', 'novelPrivate'] },
];

/** 类型按钮和原始 type 值的对应：动图是独立的 type，但和插画同一批来源。
 *  顺序跟着存储空间那几段走（插画·漫画 → 动图 → 小说），两处看着是同一套分类。 */
const FILTER_TYPES = [
  { v: 'illust', label: '插画·漫画', types: ['illust', 'manga'] },
  { v: 'ugoira', label: '动图', types: ['ugoira'] },
  { v: 'novel', label: '小说', types: ['novel'] },
];

/** 收藏顺序的两档（按收藏序号 id 排），在含未收藏作品的无筛选视图里没有意义。 */
const BOOKMARK_SORTS = new Set(['asc', 'desc']);

/**
 * 评分就是收藏标签里的 `n/10`（n = 1~10），不是独立字段。
 * 服务端的同一套规则在 src/rating.mjs；这里只做显示和快捷修改，格式必须一致。
 */
const RATING_TAG_RE = /^(\d{1,2})\s*\/\s*10$/;

function ratingValueOfTag(tag) {
  const matched = RATING_TAG_RE.exec(String(tag ?? '').trim());
  if (!matched) return 0;
  const value = Number(matched[1]);
  return Number.isInteger(value) && value >= 1 && value <= 10 ? value : 0;
}

// 只依赖当前筛选状态和偏好，不读 DOM，也不发请求。
function createListFilters(state, settings) {
  /**
   * 当前选中的具体来源键。
   *
   * 空数组 = **不筛收藏**：网格显示全部作品，包括作品层里还没收藏的那些（空心红心）。
   * 两个都选 = 只显示收藏（公开 OR 私密）。只选一个 = 只看那一档收藏。
   * 这个三态是用户 2026-12-01 定的口径 —— 空的含义从「等于全部收藏」改成了「不限」。
   */
  function activeSources() {
    const keys = [];
    for (const item of FILTER_SOURCES) {
      if (state.filters.sources.has(item.v)) keys.push(...item.keys);
    }
    return [...new Set(keys)];
  }

  /** 当前选中的原始 type 值。全不选 = 不限（返回空数组）。 */
  function activeTypes() {
    const types = [];
    for (const item of FILTER_TYPES) {
      if (state.filters.types.has(item.v)) types.push(...item.types);
    }
    return [...new Set(types)];
  }

  /**
   * 当前筛选恰好只落在一个来源上时返回它，否则返回 ''。
   *
   * 批量写收藏标签这类操作一次只能针对一个来源（要逐条往 pixiv 写），
   * 用这个判断能不能点亮按钮 —— 多选时说清楚为什么不能点，别替用户猜。
   */
  function singleSource() {
    const types = activeTypes();
    const hit = activeSources().filter((key) => {
      // 小说来源里只有小说；插画来源里是插画 / 漫画 / 动图
      const kinds = key.startsWith('novel') ? ['novel'] : ['illust', 'manga', 'ugoira'];
      return types.length === 0 || kinds.some((kind) => types.includes(kind));
    });
    return hit.length === 1 ? hit[0] : '';
  }

  /** 筛选范围拼成查询串。所有走筛选的接口都用这一份，口径只有一处。 */
  function scopeParams(target = new URLSearchParams()) {
    target.set('sources', activeSources().join(','));
    target.set('types', activeTypes().join(','));
    // 「只看关注」也是一条范围：服务端把它当作 follow:yes 并进 selectRecords 的过滤链，
    // 和搜索框里手打 follow:yes 完全同一条路径 —— 别在服务端另写一套关注判定。
    if (settings.followedOnly) target.set('follow', 'yes');
    return target;
  }

  /** 当前是不是「收窄过」的状态 —— 右栏那个标题要靠它决定写「当前筛选」还是「全部收藏」。 */
  function isFiltered() {
    // 来源：一个都没选 = 不限；类型：全选和全不选都等于不限
    const sourcesAll = state.filters.sources.size === 0;
    const typesAll = state.filters.types.size === 0 || state.filters.types.size === FILTER_TYPES.length;
    const all = sourcesAll && typesAll;
    // 「只看关注」也算收窄：它一开，池子就只剩关注作者的作品了
    return !all || Boolean(settings.followedOnly) || Boolean(state.tag) || Boolean(state.authorId) ||
      Boolean(state.query) ||
      Boolean(settings.filterEnabled && String(settings.defaultFilter ?? '').trim());
  }

  /**
   * 当前是不是「无筛选视图」—— 来源一个都不选，网格连作品层里没收藏的一起列。
   * 判据只看 sources，和 poolFor()/scope.sources 完全一致：types 默认全选，不参与判断。
   */
  function isAllWorksView() {
    return state.filters.sources.size === 0;
  }

  /**
   * 实际发给后端的排序档位。
   *
   * 无筛选视图里有未收藏作品，它们没有收藏序号，按收藏顺序排会乱；此时把收藏顺序
   * 临时替换成发布日期倒序，但 **settings.sort 记忆值不动** ——
   * 用户切回「只看收藏」时自动恢复原来的收藏顺序。用户主动改过排序则记忆值变了，
   * 不再回退，也不再恢复。
   */
  function effectiveSort() {
    if (isAllWorksView() && BOOKMARK_SORTS.has(settings.sort)) return 'pubDesc';
    return settings.sort;
  }

  /** 搜索框里以评分词结尾/开头的条件：数字按钮启用时，这些词要被忽略（按钮优先）。 */
  function stripRatingTerms(text) {
    const parts = String(text ?? '')
      .split(/\s+/)
      .filter(Boolean);
    if (parts.length === 0) return '';
    return parts.filter((part) => ratingValueOfTag(part.replace(/^-/, '')) === 0).join(' ');
  }

  /** 数字按钮拼出来的评分条件；没选中就是空串。 */
  function ratingQueryText() {
    const values = (Array.isArray(settings.ratingFilter) ? settings.ratingFilter : [])
      .map(Number)
      .filter((value) => Number.isInteger(value) && value >= 1 && value <= 10)
      .sort((a, b) => a - b);

    if (values.length === 0) return '';
    return values.length === 1 ? `${values[0]}/10` : `(${values.map((value) => `${value}/10`).join(' OR ')})`;
  }

  /**
   * 特殊筛选拼出来的条件：未评分 → `is:unrated`，未打标签 → `is:untagged`。
   * 两个都开时用 AND 连起来（搜索框里手打也是这套写法）。
   */
  function specialQueryText() {
    const keys = (Array.isArray(settings.specialFilter) ? settings.specialFilter : []).filter(
      (key) => key === 'unrated' || key === 'untagged',
    );

    if (keys.length === 0) return '';
    const terms = keys.map((key) => `is:${key}`);
    return terms.length === 1 ? terms[0] : `(${terms.join(' AND ')})`;
  }

  /**
   * 当前网格的筛选条件 —— 不含分页与排序。
   *
   * 网格列表和右栏那 4 个数字必须吃同一套参数：这里出一次，buildQuery 与
   * /api/pagescope 都用它，否则「看到的作品数」和「统计的页数」迟早对不上。
   */
  function filterParams() {
    const params = scopeParams();
    // 评分按钮和搜索框里的评分词是同一个筛选维度：按钮有选中时以按钮为准，
    // 否则「7 + 搜索框里写着 9/10」会直接筛成空集。
    const rating = ratingQueryText();
    const queryText = rating ? stripRatingTerms(state.query) : state.query;
    if (queryText) params.set('q', queryText);
    // 默认过滤器和搜索分开传，服务端用 AND 组合 —— 拼成一个字符串的话
    // 用户写的 `a OR b` 会被外层 AND 抢走优先级。评分条件同理，单独走 r。
    const defaultFilter = settings.filterEnabled ? String(settings.defaultFilter ?? '').trim() : '';
    if (defaultFilter) params.set('f', defaultFilter);
    if (rating) params.set('r', rating);
    // 特殊筛选（未评分 / 未打标签）也单独走一个参数：和 q / f / r 一样各自编译后 AND，
    // 拼进 q 的话用户写的 `a OR b` 会被外层 AND 抢走优先级
    const special = specialQueryText();
    if (special) params.set('special', special);
    if (state.tag) params.set('tag', state.tag);
    if (state.authorId) params.set('author_id', state.authorId);
    return params;
  }

  /**
   * 当前列表的完整参数 = 筛选 + 排序。
   *
   * 「最近浏览」会剔除没看过的作品，所以排序档位也是口径的一部分：网格、右栏统计、
   * 全部下载、批量抓简介都走这一套，才不会出现「网格 30 件、统计 500 件」。
   */
  function listParams() {
    const params = filterParams();
    const sort = effectiveSort();
    params.set('sort', sort);
    if (sort === 'random') params.set('seed', String(state.seed));
    return params;
  }

  return {
    activeSources, activeTypes, singleSource, scopeParams, isFiltered,
    isAllWorksView, effectiveSort, listParams,
  };
}
