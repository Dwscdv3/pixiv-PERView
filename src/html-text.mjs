/*
 * pixiv 返回的简介是 HTML 片段：`<br />` 换行、`<a>` 链接、以及各种实体。
 * 界面上简介按纯文本显示（前端再 escape 一次），所以入库和下发给前端之前
 * 必须先把这层 HTML 剥掉，否则 `&lt;` 会被二次转义成字面的 `&amp;lt;`。
 *
 * 两个函数分工：
 *   decodeHtmlEntities —— 只解实体，给标签、标题这类「本来就是纯文本」的字段用
 *   htmlToText         —— 剥标签 + 解实体，给简介这类 HTML 片段用
 */

/**
 * 命名实体表。
 *
 * 完整 HTML5 有两千多个，这里只收 pixiv 文案里真会出现的那些：漏掉的名字
 * 原样保留，比凭直觉瞎猜成别的字符安全 —— 显示成 `&foo;` 至少能看出是漏了，
 * 猜错则悄悄改掉用户的文字。
 */
const NAMED_ENTITIES = {
  // 基础
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  // 标点
  hellip: '…',
  mdash: '—',
  ndash: '–',
  middot: '·',
  bull: '•',
  prime: '′',
  Prime: '″',
  laquo: '«',
  raquo: '»',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  sbquo: '‚',
  bdquo: '„',
  dagger: '†',
  Dagger: '‡',
  permil: '‰',
  sect: '§',
  para: '¶',
  // 符号与货币
  copy: '©',
  reg: '®',
  trade: '™',
  times: '×',
  divide: '÷',
  plusmn: '±',
  deg: '°',
  micro: 'µ',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  sup1: '¹',
  sup2: '²',
  sup3: '³',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
  larr: '←',
  rarr: '→',
  uarr: '↑',
  darr: '↓',
  // 空白
  ensp: '\u2002',
  emsp: '\u2003',
  thinsp: '\u2009',
  zwnj: '\u200c',
  zwj: '\u200d',
  // 常见装饰符
  hearts: '♥',
  star: '☆',
  starf: '★',
  spades: '♠',
  clubs: '♣',
  diams: '♦',
};

// `&#44;` `&#044;` `&#x2C;` `&#X2c;` 都算，末尾分号必须有：pixiv 的文案里
// 偶尔有 `&` 后面跟数字又没分号的写法（`AT&T` 之类），那种不能动。
const ENTITY_RE = /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]{1,31});/g;

/**
 * 解一层 HTML 实体。
 *
 * 只解一层是有意为之：`&amp;lt;` 解成 `&lt;` 而不是 `<`，因为原文里用户写的就是
 * 字面的 `&lt;`。调用方如果需要再解一层就再调一次。
 */
export function decodeHtmlEntities(raw) {
  const text = String(raw ?? '');
  if (!text.includes('&')) return text;

  return text.replace(ENTITY_RE, (whole, body) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      // 越界码点、代理区单独出现（U+D800–U+DFFF）都不是合法字符，原样留着
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole;
      if (code >= 0xd800 && code <= 0xdfff) return whole;
      try {
        return String.fromCodePoint(code);
      } catch {
        return whole;
      }
    }

    const named = NAMED_ENTITIES[body];
    return named === undefined ? whole : named;
  });
}

/**
 * HTML 片段 → 纯文本。
 *
 * 顺序不能反：先按原始的标签结构换行、剥标签，**最后**才解实体。
 * 反过来会把原文转义的 `&lt;b&gt;` 解成 `<b>` 然后当标签删掉，吃掉用户的内容。
 */
export function htmlToText(raw) {
  const text = String(raw ?? '');
  // 绝大多数记录里没有标签也没有实体，直接返回，省掉几次全串正则
  if (!/[<&]/.test(text)) return text.trim();

  const stripped = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6]|blockquote)>/gi, '\n')
    // 只剥「长得像标签」的：标签名限定为字母开头的标识符，后面要么直接收尾，
    // 要么先有空白再接属性。这样 `<m(__)m>`、`<(_ _)>` 这类日式颜文字和
    // `<3` 都不会被误吃 —— pixiv 的简介里这两种都很常见。
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9:-]*(?:\s[^<>]*)?\s*\/?>/g, '');

  return decodeHtmlEntities(stripped)
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
