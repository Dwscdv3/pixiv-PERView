/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// 位置使用原始正文的 UTF-16 偏移，与浏览器 Range 一致，不依赖字体、容器或显示模式。
function safeLink(value) {
  if (!/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.username || url.password ? null : url.href;
  } catch {
    return null;
  }
}

function decode(raw) {
  if (raw === '[newpage]') return { type: 'newpage' };
  const double = raw.startsWith('[[');
  const tag = raw.slice(double ? 2 : 1, raw.indexOf(':'));
  const value = raw.slice(raw.indexOf(':') + 1, double ? -2 : -1);
  const text = value.trim();
  if (!text) return;
  if (double) {
    const split = value.indexOf('>');
    const label = value.slice(0, split).trim();
    const arg = value.slice(split + 1).trim();
    if (split < 1 || !label || !arg) return;
    if (tag === 'rb') return { type: 'ruby', text: label, rt: arg };
    if (tag === 'emphasismark' && [...arg].length === 1) return { type: 'emphasis', text: label, mark: arg };
    const href = tag === 'jumpuri' && safeLink(arg);
    if (href) return { type: 'link', text: label, href };
    return;
  }
  if (tag === 'chapter') return { type: 'chapter', text };
  if (tag === 'b' || tag === 'i') return { type: tag === 'b' ? 'bold' : 'italic', text: value };
  if (tag === 'jump') {
    if (/^\d+$/.test(text) && Number.isSafeInteger(+text) && +text > 0) return { type: 'jump', page: +text };
    const href = safeLink(text);
    if (href) return { type: 'link', text, href };
  }
  if (tag === 'uploadedimage' && /^\d{1,20}$/.test(value)) return { type: 'image', source: 'upload', id: value };
  if (tag === 'pixivimage') {
    const match = /^(\d{1,20})(?:-(\d{1,9}))?$/.exec(text);
    const page = Number(match?.[2] ?? 1);
    if (match && page > 0) return { type: 'image', source: 'pixiv', id: match[1], page: page - 1 };
  }
}

export function parseNovel(text) {
  const tags = /\[\[(?:rb|jumpuri|emphasismark):[^\[\]\n]*\]\]|\[(?:newpage|(?:chapter|b|i|pixivimage|uploadedimage|jump):[^\[\]\n]*)\]/g;
  const tokens = [];
  let start = 0;
  function plain(end) {
    if (end > start) tokens.push({ type: 'text', start, text: text.slice(start, end) });
  }
  for (const match of text.matchAll(tags)) {
    const raw = match[0];
    const token = decode(raw);
    if (!token) continue;
    plain(match.index);
    tokens.push({ ...token, start: match.index, raw });
    start = match.index + raw.length;
  }
  plain(text.length);
  return tokens;
}

// 把换行、章节、插图组和手动分页统一成顺序的定位点。空页也保留，jump 的页号不受影响。
export function layoutNovel(text) {
  const pages = [];
  const blocks = [];
  const chapters = [];
  let page;
  let line;
  function block(type, start, label = '') {
    const item = { type, start, page: pages.length, text: label, parts: [] };
    blocks.push(item);
    page.blocks.push(item);
    return item;
  }
  function newPage(start) {
    page = { start, blocks: [] };
    pages.push(page);
    block('page', start);
    line = null;
  }
  function append(token) {
    if (token.type === 'image') {
      if (line?.type !== 'images') line = block('images', token.start);
    } else {
      if (line?.type === 'images' && /^[ \t　]+$/.test(token.text)) return;
      if (line?.type !== 'paragraph') line = block('paragraph', token.start);
    }
    line.parts.push(token);
    line.text += token.text ?? '';
  }
  newPage(0);
  for (const token of parseNovel(text)) {
    if (token.type === 'newpage') {
      newPage(token.start + token.raw.length);
    } else if (token.type === 'chapter') {
      line = block('chapter', token.start, token.text);
      line.raw = token.raw;
      chapters.push(line);
    } else if (token.type === 'text') {
      let start = token.start;
      const lines = token.text.split('\n');
      for (const [i, value] of lines.entries()) {
        if (i > 0) line = null;
        if (value) append({ type: 'text', start, text: value });
        else if (!line && i < lines.length - 1 && (i > 0 || !start)) block('space', start);
        start += value.length + 1;
      }
    } else append(token);
  }
  return { pages, blocks, chapters };
}

// 找到不晚于当前位置的最后一项。页首、章首和首个段落允许拥有相同的偏移。
export function preceding(items, value, at = item => item.start) {
  let left = 0;
  let right = items.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (at(items[mid]) <= value) left = mid + 1;
    else right = mid;
  }
  return items[left - 1];
}

export function findInNovel(blocks, query) {
  const hits = [];
  if (!query) return hits;
  const pattern = new RegExp(query.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&'), 'giu');
  for (const block of blocks) {
    for (const m of block.text.matchAll(pattern)) {
      hits.push({ block, start: m.index, end: m.index + m[0].length });
    }
  }
  return hits;
}
