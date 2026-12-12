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
 * 收藏列表的布尔搜索。
 *
 * 语法：
 *   expr    := andExpr (OR andExpr)*
 *   andExpr := notExpr ((AND)? notExpr)*      ← 空格视为隐式 AND
 *   notExpr := NOT notExpr | -notExpr | primary
 *   primary := '(' expr ')' | WORD | "PHRASE"
 *
 * 排除条件有两种写法，等价：
 *   NOT 原神      -原神      -type:novel      -"白 タイツ"      -(a OR b)
 *
 * 所有词项对「标题 / 作者 / pid / 作品标签 / 收藏标签」做统一的不区分大小写包含匹配。
 * 中文没有空格分词，所以一个 WORD 常常就是一整个中文短语，直接 includes 即可。
 *
 * `tag:xxx` 是例外：只在作品标签与收藏标签里找，不碰标题 / 作者 / pid。
 * 点左侧标签列表时生成的正是这种写法，避免标题里恰好有同名词就被带进来。
 *
 * 标签组：词项与某个组员完全相等时，自动展开成 (a OR b OR c)，
 * 组员内部仍按上面的全文口径匹配。
 *
 * 解析失败不抛错：宁可返回一个宽松的 AST，也不要让用户的半截输入把整个列表打成空白。
 */

import { parseRatingTag } from './rating.mjs';

const KEYWORDS = new Set(['AND', 'OR', 'NOT']);

/**
 * matchField 认识的字段名。展开标签组时要跳过这些词：
 * `type:novel` 不是标签，不该被同义词表影响。
 * `tag` 也在这里：它自带「只查标签」的语义，组展开走另一套（见 wordNode）。
 */
const FIELD_KEYS = new Set(['type', 'ai', 'r18', 'pages', 'ratio', 'date', 'is', 'tag', 'follow']);

/**
 * 归一化标签 → 该组全部成员。组只有 1 个成员时没有意义，直接忽略。
 *
 * 值为「成员原串」而不是小写串：matchWord 自己会做不区分大小写的比较，
 * 保留原样方便调试时一眼看出是哪个标签。
 */
function buildExpander(groups) {
  const map = new Map();

  for (const group of Array.isArray(groups) ? groups : []) {
    const members = [];
    const seen = new Set();

    for (const raw of Array.isArray(group?.tags) ? group.tags : []) {
      const tag = String(raw ?? '').trim();
      const key = tag.toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      members.push(tag);
    }

    if (members.length < 2) continue;
    for (const key of seen) map.set(key, { id: group.id, members });
  }

  return map;
}

/**
 * 建一个词叶子节点。
 *
 * 字段限定（`tag:xxx`）的 key 和值在这里就拆好存进节点。求值阶段每条记录
 * 都会跑一遍，如果在那里再 slice / toLowerCase，就是「28 万条 × 每个词」
 * 次无谓的字符串分配 —— 实测能把一次三词 tag 查询从几十毫秒拖到几百毫秒。
 */
function wordLeaf(value) {
  const colon = value.indexOf(':');
  if (colon > 0) {
    const field = value.slice(0, colon);
    if (FIELD_KEYS.has(field)) {
      // arg 已经是 tokenize 时统一过的小写、去空格形式，求值时直接用
      const arg = value.slice(colon + 1);
      // date: 在这里一次性翻译成毫秒区间（见 parseDateRange）——
      // 求值阶段每条记录只做两次数值比较，不再重复解析
      if (field === 'date') {
        return { op: 'word', value, field, arg, dateRange: parseDateRange(arg) };
      }
      return { op: 'word', value, field, arg };
    }
  }
  return { op: 'word', value, field: '', arg: '' };
}

/**
 * 把一个词项变成语法树。命中标签组时展开成 (a OR b OR c)。
 *
 * 只在词项与成员**完全相等**时展开 —— 用 includes 的话，搜「東方」会把
 * 「東方Project」那一组也牵进来，搜索范围会莫名其妙地变大。
 */
function wordNode(value, expand) {
  const leaf = wordLeaf(value);
  if (!expand || expand.size === 0) return leaf;

  // 字段限定的词默认不展开（`type:novel` 不是标签）。
  // 例外是 `tag:`：它的值本来就是标签，命中组员时应该展开成整组，
  // 否则点组标题生成 `tag:"代表标签"` 时只能命中代表那一个。
  const field = leaf.field;
  let term = value;
  if (field) {
    if (field !== 'tag') return leaf;
    term = leaf.arg;
  }

  if (!term.trim()) return leaf;
  const hit = expand.get(term.trim().toLowerCase());
  if (!hit) return leaf;

  // 标签组的 `tag:` 词不展开成十几个词 —— 那会让每个组员各扫一遍标签字典
  // （实测三词查询从 3 个词暴涨到 18 个词，耗时翻四倍）。保留组 id，
  // 查询时由 tag-index 给整组的 pid 并集，只算一次。
  if (field === 'tag') {
    return { op: 'word', value, field, arg: term, groupId: hit.id, groupTags: hit.members };
  }

  const members = hit.members;

  // tag: 展开后每个成员仍要带 tag: 前缀，否则会退化成全文匹配
  const prefix = field === 'tag' ? 'tag:' : '';

  let node = null;
  for (const member of members) {
    const child = wordLeaf(`${prefix}${member.toLowerCase()}`);
    node = node ? { op: 'or', left: node, right: child } : child;
  }
  return node;
}

function tokenize(text) {
  const tokens = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    if (ch === '(' || ch === ')') {
      tokens.push({ type: ch });
      i += 1;
      continue;
    }

    // 引号短语：内部空格原样保留
    if (ch === '"') {
      let j = i + 1;
      let buffer = '';
      while (j < text.length && text[j] !== '"') {
        buffer += text[j];
        j += 1;
      }
      tokens.push({ type: 'word', value: buffer.trim().toLowerCase() });
      i = j + 1;
      continue;
    }

    let j = i;
    while (j < text.length && !/[\s()"]/.test(text[j])) j += 1;
    let raw = text.slice(i, j);

    // 字段限定后面紧跟引号短语：`tag:"白 タイツ"` 必须当成**一个**词项，
    // 否则会被拆成 `tag:` 和 `白 タイツ`，前者的值是空的，永远不匹配。
    if (raw.endsWith(':') && text[j] === '"') {
      let k = j + 1;
      let buffer = '';
      while (k < text.length && text[k] !== '"') {
        buffer += text[k];
        k += 1;
      }
      raw += buffer.trim();
      j = k + 1;
    }

    const upper = raw.toUpperCase();

    // 前缀减号 = 排除。注意只认词首：R-18 这种标签里的连字符不受影响。
    // 单独的 "-" 后面可能跟着引号短语或括号，也要当成否定。
    if (raw === '-') {
      tokens.push({ type: 'NOT' });
      i = j;
      continue;
    }
    if (raw.startsWith('-') && raw.length > 1) {
      tokens.push({ type: 'NOT' });
      tokens.push({ type: 'word', value: raw.slice(1).toLowerCase() });
      i = j;
      continue;
    }

    if (KEYWORDS.has(upper)) tokens.push({ type: upper });
    else tokens.push({ type: 'word', value: raw.toLowerCase() });

    i = j;
  }

  return tokens;
}

function parse(tokens, expand = null) {
  let pos = 0;

  const peek = () => tokens[pos];
  const eat = (type) => {
    if (tokens[pos]?.type === type) {
      pos += 1;
      return true;
    }
    return false;
  };

  function parseExpr() {
    let node = parseAnd();
    while (peek()?.type === 'OR') {
      pos += 1;
      node = { op: 'or', left: node, right: parseAnd() };
    }
    return node;
  }

  function parseAnd() {
    let node = parseNot();

    for (;;) {
      const token = peek();
      if (!token) break;

      if (token.type === 'AND') {
        pos += 1;
        node = { op: 'and', left: node, right: parseNot() };
        continue;
      }

      // 隐式 AND：紧跟着的 word / 左括号 / 否定词说明还有个子表达式。
      // NOT 必须算进来，否则 `原神 -風景` 会在 NOT 处断掉，只剩「原神」生效。
      if (token.type === 'word' || token.type === '(' || token.type === 'NOT') {
        node = { op: 'and', left: node, right: parseNot() };
        continue;
      }

      // OR / 右括号 / 其他，交回上层
      break;
    }

    return node;
  }

  function parseNot() {
    if (eat('NOT')) return { op: 'not', expr: parseNot() };
    return parsePrimary();
  }

  function parsePrimary() {
    if (eat('(')) {
      const node = parseExpr();
      eat(')');
      return node;
    }

    const token = peek();
    if (token?.type === 'word') {
      pos += 1;
      return wordNode(token.value, expand);
    }

    // 容错：跳过一个没法识别的 token，返回「恒真」
    pos += 1;
    return { op: 'all' };
  }

  if (tokens.length === 0) return null;

  // 括号不匹配时剩余 token 直接丢弃 —— 宁可少匹配几个词，也不要抛错
  return parseExpr();
}

function truthy(value) {
  return ['yes', '1', 'true', 'y', 'on'].includes(String(value).toLowerCase());
}

function matchNumber(actual, expr) {
  const m = /^(>=|<=|>|<|=)?(\d+)$/.exec(String(expr));
  if (!m) return false;
  const n = Number(m[2]);
  switch (m[1] ?? '=') {
    case '>':
      return actual > n;
    case '>=':
      return actual >= n;
    case '<':
      return actual < n;
    case '<=':
      return actual <= n;
    default:
      return actual === n;
  }
}

/**
 * `date:` 的后端翻译。
 *
 * 用户写的语法一个字都不变（`date:2023`、`date:>2023-01-01`、`date:2020..2022`），
 * 但**在编译阶段**就把表达式翻译成一段毫秒区间 `[low, high)`；求值时每条记录只剩
 * 两次数值比较。放在求值阶段做的话，62 万条 × 每次搜索都要重新正则一遍，纯浪费。
 *
 * 四种写法最终都归约成同一个区间：
 *   date:2023          → [2023-01-01 00:00, 2024-01-01 00:00)   JST
 *   date:>=2023-01-01  → [下界, +∞)        date:>2023-01-01  → [次日零点, +∞)
 *   date:<2023-01-01   → (-∞, 下界)        date:<=2023-01-01 → (-∞, 次日零点)
 *   date:2020..2022    → [2020 年初, 2023 年初)（闭区间，两端都可省略）
 *
 * 时区固定 **+09:00**：pixiv 的发布时间就是日本时间，`date:2023` 指日本时间的 2023 年，
 * 和界面上显示的日期一致。用 UTC 会让年初/月末那几小时算错地方。
 */
const JST_OFFSET_MS = 9 * 3600_000;

/** +09:00 下「某个日历日的零点」对应的 UTC 毫秒。 */
function jstStart(year, month = 1, day = 1) {
  return Date.UTC(year, month - 1, day) - JST_OFFSET_MS;
}

/**
 * `2023` / `2023-05` / `2023-05-11` → `{ start, end }`（end 是**开区间**边界）。
 * 格式不对返回 null —— 调用方据此判定「这个表达式匹配不到任何东西」。
 */
function dateBoundOf(text) {
  const match = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(text);
  if (!match) return null;
  const year = Number(match[1]);
  const month = match[2] === undefined ? null : Number(match[2]);
  const day = match[3] === undefined ? null : Number(match[3]);

  if (month === null) return { start: jstStart(year), end: jstStart(year + 1) };
  if (month < 1 || month > 12) return null;
  if (day === null) {
    return {
      start: jstStart(year, month),
      end: month === 12 ? jstStart(year + 1) : jstStart(year, month + 1),
    };
  }
  if (day < 1 || day > 31) return null;
  const start = jstStart(year, month, day);
  return { start, end: start + 86400_000 };
}

/** `date:` 的表达式 → `{ low, high }`（毫秒，开区间）。看不懂返回 null。 */
function parseDateRange(expr) {
  const raw = String(expr ?? '').trim();
  if (!raw) return null;

  // 区间：a..b（任意一端可省略）
  if (raw.includes('..')) {
    const [from, to] = raw.split('..').map((part) => part.trim());
    if (!from && !to) return null;
    const low = from ? dateBoundOf(from) : null;
    const high = to ? dateBoundOf(to) : null;
    if (from && !low) return null;
    if (to && !high) return null;
    return { low: low ? low.start : -Infinity, high: high ? high.end : Infinity };
  }

  // 比较：>=2023-01-01 / <2020
  const cmp = /^(>=|<=|>|<)(.+)$/.exec(raw);
  if (cmp) {
    const bound = dateBoundOf(cmp[2].trim());
    if (!bound) return null;
    switch (cmp[1]) {
      case '>':
        return { low: bound.end, high: Infinity };
      case '>=':
        return { low: bound.start, high: Infinity };
      case '<':
        return { low: -Infinity, high: bound.start };
      case '<=':
        return { low: -Infinity, high: bound.end };
      default:
        return null;
    }
  }

  // 前缀：2023 / 2023-05 / 2023-05-11
  const bound = dateBoundOf(raw);
  return bound ? { low: bound.start, high: bound.end } : null;
}

/** 求值阶段只剩这一句：毫秒落没落在区间里。 */
function matchDate(published, range) {
  if (!range) return false;
  const ms = Number(published);
  if (!Number.isFinite(ms)) return false;
  return ms >= range.low && ms < range.high;
}

/**
 * 图片比例。用「宽 / 高」判定：
 *   ratio:landscape（横图） portrait（竖图） square（方图）
 *   ratio:>1.5    ratio:<0.7    ratio:1.0（±2% 内算相等）
 * 小说没有尺寸，一律不匹配（用 type:novel 找小说）。
 */
function matchRatio(record, expr) {
  const w = Number(record.width) || 0;
  const h = Number(record.height) || 0;
  if (!w || !h) return false;

  const value = String(expr).trim().toLowerCase();
  const ratio = w / h;

  if (value === 'landscape' || value === 'horizontal' || value === 'wide') return ratio > 1.02;
  if (value === 'portrait' || value === 'vertical' || value === 'tall') return ratio < 0.98;
  if (value === 'square') return ratio >= 0.98 && ratio <= 1.02;

  const m = /^(>=|<=|>|<|=)?(\d+(?:\.\d+)?)$/.exec(value);
  if (!m) return false;

  const n = Number(m[2]);
  const op = m[1] ?? '=';
  if (op === '=') return Math.abs(ratio - n) <= 0.02;
  if (op === '>') return ratio > n;
  if (op === '>=') return ratio >= n;
  if (op === '<') return ratio < n;
  return ratio <= n;
}

/**
 * 字段限定。支持作品自身的属性（不是标签）：
 *   type:illust|manga|ugoira|novel
 *   ai:yes / ai:no         是否 AI 生成
 *   r18:yes / r18:no       是否 R-18
 *   pages:>10 / pages:<5 / pages:2
 *   ratio:landscape|portrait|square|>1.5|<0.7
 *   date:2023 / date:2023-05 / date:>2023-01-01 / date:2020..2022
 *   tag:xxx        只查作品标签与收藏标签（子串包含，不区分大小写）
 *   follow:yes     只看关注了的作者的作品（公开关注 + 悄悄关注）
 *   follow:public  只看公开关注作者的作品
 *   follow:private 只看悄悄关注作者的作品
 *   is:ai|r18|ugoira|manga|illust|novel|removed|unavailable|bookmarked
 *   is:dead|dead-image|dead-meta|dead-bare|lost（失效作品的四个细分档）
 *   is:unrated|untagged（没评分 / 没打收藏标签，左栏那两个特殊筛选就是这两条）
 *
 * 返回 null 表示「不认识这个字段」，交给全文匹配兜底。
 */
/**
 * 有没有「能看」的元数据。
 *
 * 优先用调用方给的判定（服务端会用 src/placeholder.mjs，识别 `-----` 这类占位值）；
 * 没给就退回朴素的非空检查 —— 注意那只是兜底，对失效作品会把横杠算成标题。
 */
function hasMeta(record, ctx) {
  if (typeof ctx?.hasMeta === 'function') return ctx.hasMeta(record);

  return Boolean(
    String(record.title ?? '').trim() ||
      String(record.description ?? '').trim() ||
      (Array.isArray(record.tags) && record.tags.length > 0) ||
      (Array.isArray(record.bookmark_tags) && record.bookmark_tags.length > 0),
  );
}

/**
 * 作品自己的收藏标签（去掉空白项）。
 *
 * 评分也存在这里（`n/10`），所以判断「有没有打标签」时得把评分那一条区别对待，
 * 不能直接看数组长不长。
 */
function ownTags(record) {
  const list = Array.isArray(record.bookmark_tags) ? record.bookmark_tags : [];
  return list.filter((tag) => String(tag ?? '').trim() !== '');
}

function matchField(key, value, record, ctx) {
  switch (key) {
    case 'type':
      return String(record.type ?? '').toLowerCase() === value;

    case 'ai': {
      // pixiv 的 aiType 是三态：0 未标注 / 1 作者声明不是 AI / 2 是 AI。
      // 别用 > 0 —— 那会把「明确非 AI」的 1345 条也算成 AI。
      const type = Number(record.ai_type) || 0;
      if (/^[012]$/.test(String(value))) return type === Number(value);
      return truthy(value) === (type === 2);
    }

    case 'r18':
      return truthy(value) === (Number(record.x_restrict) > 0);

    case 'pages':
      return matchNumber(Number(record.pages) || 0, value);

    case 'ratio':
      return matchRatio(record, value);

    case 'tag': {
      // 只查标签：作品标签 + 收藏标签，子串包含、不区分大小写。
      // value 在 tokenize 时已经小写、去空格，这里不要再 String/trim/toLowerCase ——
      // 这个分支每条记录都会走，转换一次就是「条数 × 词数」次分配。
      const needle = value;
      if (!needle) return false;

      // 服务端有倒排索引时走索引：ctx.tagSet 返回「包含这段文字的标签」下的 pid 集合
      // （一次请求内缓存，见 selectRecords）。每条记录只剩一次 Set.has。
      if (typeof ctx?.tagSet === 'function') {
        const hit = ctx.tagSet(needle);
        if (hit) return hit.has(Number(record.pid));
      }

      // 没有索引时（自测、迁移工具）退回逐条比较
      for (const tag of Array.isArray(record.tags) ? record.tags : []) {
        if (String(tag ?? '').toLowerCase().includes(needle)) return true;
      }
      for (const tag of Array.isArray(record.bookmark_tags) ? record.bookmark_tags : []) {
        if (String(tag ?? '').toLowerCase().includes(needle)) return true;
      }
      return false;
    }

    case 'follow': {
      // 关注关系是账号维度的事实，查询层不直接摸 state，由调用方给判定。
      // 没给 ctx 时一律不匹配 —— 宁可少几条，也不要把「关注」当成恒真条件。
      if (!ctx?.isFollowed?.(record)) return false;
      if (value === 'private' || value === 'hide') return Boolean(ctx?.isPrivateFollow?.(record));
      if (value === 'public' || value === 'show') return !ctx?.isPrivateFollow?.(record);
      if (value === 'yes' || truthy(value)) return true;
      // 不认识的取值交给全文匹配兜底（几乎必然匹配不到）
      return null;
    }

    case 'is':
      switch (value) {
        case 'ai':
          return Number(record.ai_type) === 2;
        case 'r18':
          return Number(record.x_restrict) > 0;
        case 'ugoira':
          return record.type === 'ugoira';
        case 'manga':
          return record.type === 'manga';
        case 'novel':
          return record.type === 'novel';
        case 'illust':
          return record.type === 'illust';
        case 'removed':
          return record.removed === 'yes';
        case 'unavailable':
          return record.status === 'unavailable';
        // 失效之后，「还剩多少东西可看」是另一层信息 —— 图在、只有数据、什么都没有，
        // 三档对用户的意义完全不同（第一档还能看，后两档只能看个标题）
        case 'dead': {
          if (record.status !== 'unavailable') return false;
          return true;
        }
        case 'dead-image':
          return record.status === 'unavailable' && Boolean(ctx?.hasMedia?.(record));
        case 'dead-meta':
          return record.status === 'unavailable' && !ctx?.hasMedia?.(record) && hasMeta(record, ctx);
        case 'dead-bare':
          return record.status === 'unavailable' && !ctx?.hasMedia?.(record) && !hasMeta(record, ctx);
        // 便捷写法：失效且没有图（后两档），默认过滤器用它
        case 'lost':
          return record.status === 'unavailable' && !ctx?.hasMedia?.(record);
        case 'bookmarked':
          return record.removed !== 'yes';
        // 未评分 = 收藏标签里连一条 n/10 都没有
        case 'unrated':
          return !ownTags(record).some((tag) => parseRatingTag(tag) !== null);
        // 未打标签 = 除了评分之外一个标签都没有。
        // 空标签算「未打」，只挂着一个 7/10 的也算 —— 从整理的角度看，
        // 那一条是分数不是内容，和空标签没区别。
        case 'untagged':
          return !ownTags(record).some((tag) => parseRatingTag(tag) === null);
        default:
          return false;
      }

    default:
      return null;
  }
}

function matchWord(node, record, ctx) {
  const value = node.value;
  if (!value) return true;

  // 标签组：一次拿到整组的 pid 并集，不必逐个成员匹配
  if (node.groupId) {
    if (typeof ctx?.tagGroup === 'function') {
      const set = ctx.tagGroup(node.groupId, node.groupTags);
      if (set) return set.has(Number(record.pid));
    }
    // 没有组索引（自测 / 迁移工具）时退回逐个成员
    if (Array.isArray(node.groupTags)) {
      for (const member of node.groupTags) {
        if (matchField('tag', String(member).toLowerCase(), record, ctx) === true) return true;
      }
      return false;
    }
  }

  // 字段语法：key / value 在解析阶段就拆好了，这里不再 slice
  if (node.field) {
    // date: 的毫秒区间在编译阶段就算好了（见 parseDateRange），这里直接比数值
    if (node.field === 'date') return matchDate(record.published, node.dateRange);
    const handled = matchField(node.field, node.arg, record, ctx);
    if (handled !== null) return handled;
  }

  // 收藏可复用预热串。散作逐字段比较，避免首次搜索为整座作品库构造并保留长串。
  if (record.source || value.includes('\0')) return haystackOf(record).includes(value);
  if (contains(record.title, value) || contains(record.author, value) || contains(record.pid, value)) return true;
  // 大范围筛选时可复用作品池的标签倒排。保留空白和特殊分隔符的精确语义。
  if (ctx?.fullTextTags && value.trim() === value && Number.isSafeInteger(Number(record.pid))) {
    return ctx.tagSet(value).has(Number(record.pid));
  }
  if (Array.isArray(record.tags)) for (const tag of record.tags) if (contains(tag, value)) return true;
  if (Array.isArray(record.bookmark_tags)) for (const tag of record.bookmark_tags) if (contains(tag, value)) return true;
  return false;
}

function contains(part, value) {
  return part != null && String(part).toLowerCase().includes(value);
}

/* ── 全文搜索串（haystack） ────────────────────────────────────
 * 每条记录一份，把「标题 / 作者 / pid / 作品标签 / 收藏标签」拼成一个
 * 已小写的串，用 \0 隔开 —— 分隔符保证词不会跨字段误匹配。
 *
 * 以前每次过滤都对 8 个字段各做一次 toLowerCase，20 万条就是 160 万次
 * 字符串分配；预计算之后只剩一次 includes，实测快 4–6 倍。
 *
 * 用 WeakMap 而不是挂在记录对象上：
 *   · 不污染记录，落盘 / JSON / decorate 都不用管它；
 *   · `{ ...record }` 复制出来的新对象天然没有缓存，会自动重算（取消收藏就是这样）；
 *   · 记录被替换或删除后自动回收。
 *
 * 唯一要小心的是「改了字段但对象还是同一个」：改完必须调 invalidateHaystack。
 * 目前只有收藏标签编辑会这样（见 server.mjs 的 absorbEditResult）。
 */
const haystacks = new WeakMap();

function buildHaystack(record) {
  let out = '';

  const push = (part) => {
    if (part === undefined || part === null || part === '') return;
    const text = typeof part === 'string' ? part : String(part);
    if (!text) return;
    out = out ? `${out}\u0000${text}` : text;
  };

  push(record.title);
  push(record.author);
  push(record.pid);
  if (Array.isArray(record.tags)) for (const tag of record.tags) push(tag);
  if (Array.isArray(record.bookmark_tags)) for (const tag of record.bookmark_tags) push(tag);

  return out.toLowerCase();
}

/** 取这条记录的搜索串；没有就现算并缓存。 */
export function haystackOf(record) {
  let hay = haystacks.get(record);
  if (hay === undefined) {
    hay = buildHaystack(record);
    haystacks.set(record, hay);
  }
  return hay;
}

/** 字段改过之后调它（目前只有收藏标签编辑需要）。 */
export function invalidateHaystack(record) {
  haystacks.delete(record);
}

function evaluate(node, record, ctx) {
  switch (node.op) {
    case 'and':
      return evaluate(node.left, record, ctx) && evaluate(node.right, record, ctx);
    case 'or':
      return evaluate(node.left, record, ctx) || evaluate(node.right, record, ctx);
    case 'not':
      return !evaluate(node.expr, record, ctx);
    case 'word':
      return matchWord(node, record, ctx);
    default:
      return true;
  }
}

/**
 * 编译查询串；空串返回 null 表示「不过滤」。
 *
 * options.groups 是标签组（`[{ id, tags: [...] }]`）：词项命中组员时会展开成
 * `(a OR b OR c)`。展开发生在建树阶段，所以 `-词`、`NOT 词`、括号、
 * 显式 AND/OR 的优先级都由原解析器保证，不需要额外处理。
 */
export function compileQuery(text, options = {}) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return null;
  return parse(tokenize(trimmed), buildExpander(options.groups));
}

/**
 * 用编译结果过滤记录。
 *
 * ctx.hasMedia(record) —— 「这个作品本地有没有可看的文件」。只有 is:dead-* 需要它：
 * 失效作品还能分「有图」「无图有数据」「什么都没有」三档，查询层不该自己猜，
 * 由调用方给（服务端看 imageIndex，测试里可以传一个假的）。
 */
export function matches(ast, record, ctx) {
  if (!ast) return true;
  return evaluate(ast, record, ctx);
}

/** 查询串里是否用到了布尔语法（用于界面提示）。 */
export function usesBoolean(text) {
  return /\b(AND|OR|NOT)\b/i.test(String(text ?? ''));
}
