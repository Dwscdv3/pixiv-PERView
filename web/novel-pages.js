/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// CSS 多栏承担实际分行。正文只排一次，位置和翻页都用浏览器给出的片段坐标，
// 这样长段、标点避头尾、注音、字体回退都不必再按平均字宽猜一遍。
function createNovelPages({ body, viewport, article, pages, blocks, options, preceding }) {
  const binding = viewport.parentElement;
  let width, height, gap, stride, sheetHeight;
  let left = 0;
  let count = 1;
  let spread = 1;
  let turn;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');

  function measure() {
    stop();
    if (options.mode !== 'book') {
      binding.removeAttribute('style');
      viewport.removeAttribute('style');
      body.removeAttribute('data-spread');
      article.style.removeProperty('transform');
      return;
    }
    // 按单张纸 1:√2 同时限制宽和高。页边距包含在纸内，两页紧贴书脊。
    const available = body.clientWidth - (body.clientWidth < 600 ? 8 : 24);
    gap = body.clientWidth < 460 ? 36 : 64;
    spread = options.spread === 'two' && available >= 680 ? 2 : 1;
    stride = Math.max(gap + 1, Math.floor(Math.min(options.width + gap, available / spread,
      (body.clientHeight - 24) / Math.SQRT2)));
    sheetHeight = Math.round(stride * Math.SQRT2);
    const inset = Math.min(38, Math.floor(sheetHeight * .06));
    width = stride - gap;
    height = sheetHeight - inset * 2;
    body.dataset.spread = spread;
    binding.style.setProperty('--leaf', width + 'px');
    binding.style.setProperty('--gutter', gap + 'px');
    binding.style.setProperty('--height', height + 'px');
    binding.style.setProperty('--inset', inset + 'px');
    viewport.style.width = (stride * spread - gap) + 'px';
    count = Math.max(1, Math.round((article.scrollWidth + gap) / stride));
  }

  function column(rect) {
    if (!rect) return 0;
    return Math.max(0, Math.min(count - 1, Math.floor((rect.left - article.getBoundingClientRect().left + 1) / stride)));
  }

  function rects(block) {
    if (block.type === 'page') return [pages[block.page - 1].el.getClientRects()[0]];
    return block.el.getClientRects();
  }

  function letter(run, offset) {
    const range = document.createRange();
    const i = Math.min(run.node.length - 1, Math.max(0, offset));
    range.setStart(run.node, i);
    range.setEnd(run.node, i + 1);
    return column(range.getClientRects()[0]);
  }

  function pageAt(position) {
    const block = preceding(blocks, position);
    const run = preceding(block.runs, position);
    return run ? letter(run, position - run.start) : column(rects(block)[0]);
  }

  // 查找第一个延伸到指定栏的块和文本节点，再在这个文本节点内定位分栏点。
  function lowerBound(length, before) {
    let start = 0;
    let end = length;
    while (start < end) {
      const i = (start + end) >>> 1;
      if (before(i)) start = i + 1;
      else end = i;
    }
    return start;
  }

  function firstBlock(index) {
    return lowerBound(blocks.length, i => {
      const fragments = rects(blocks[i]);
      return column(fragments[fragments.length - 1]) < index;
    });
  }

  function startOf(index) {
    const block = blocks[firstBlock(index)] ?? blocks.at(-1);
    if (column(rects(block)[0]) >= index || !block.runs.length) return block.start;
    const runs = block.runs;
    const run = runs[lowerBound(runs.length, i => letter(runs[i], runs[i].node.length - 1) < index)];
    if (!run) return block.start;
    return run.start + lowerBound(run.node.length, i => letter(run, i) < index);
  }

  // 只复制翻动的纸面和被遮挡的半页。克隆不参与选择、焦点、插图下载或定位。
  function face(index) {
    const surface = document.createElement('article');
    surface.className = 'rd-face';
    surface.lang = article.lang;
    if (index < 0 || index >= count) return surface;
    const top = article.getBoundingClientRect().top;
    for (let i = firstBlock(index); i < blocks.length; i++) {
      const block = blocks[i];
      const parts = rects(block);
      if (column(parts[0]) > index) break;
      if (block.type === 'page') continue;
      const fragment = Array.from(parts).find(rect => column(rect) === index);
      if (!fragment) continue;
      const copy = block.el.cloneNode(true);
      copy.removeAttribute('id');
      for (const img of copy.querySelectorAll('button:not(.rd-loaded) img')) img.remove();
      const style = getComputedStyle(block.el);
      // 续段从当前栏的第一个字符起绘制，避免为上一栏的空余高度产生额外偏移。
      if (parts.length > 1 && block.runs.length) {
        const from = startOf(index);
        const to = index + 1 < count ? startOf(index + 1) : Infinity;
        const range = document.createRange();
        range.selectNodeContents(block.el);
        for (const run of block.runs) {
          if (from >= run.start && from < run.start + run.node.length) range.setStart(run.node, from - run.start);
          if (to >= run.start && to < run.start + run.node.length) range.setEnd(run.node, to - run.start);
        }
        copy.replaceChildren(range.cloneContents());
      }
      Object.assign(copy.style, {
        position: 'absolute', top: (fragment.top - top) + 'px', width: '100%', margin: '0',
        paddingTop: style.paddingTop, height: fragment.height + 'px', overflow: 'hidden',
      });
      surface.append(copy);
    }
    return surface;
  }

  function display(index) {
    article.style.transform = 'translateX(' + (-stride * index) + 'px)';
  }

  function stop() {
    if (!turn) return;
    turn.curl.remove();
    turn = null;
    display(left);
  }

  function start(next, grabY = sheetHeight) {
    const double = spread === 2;
    const forward = next > left;
    const front = face(left + (double && forward ? 1 : 0));
    const curl = createPageCurl({
      binding, width: stride, height: sheetHeight, forward, double, grabY, front,
      back: double ? face(next + (forward ? 0 : 1)) : front.cloneNode(true),
      under: double ? face(left + (forward ? 0 : 1)) : null,
    });
    display(next);
    turn = { curl, next, dragging: true };
  }

  function drag(delta, progress, grabY, dy) {
    const next = left + spread * delta;
    if (options.effect !== 'curl' || reduce.matches || next < 0 || next >= count) return;
    if (!turn?.dragging || turn.next !== next) {
      stop();
      start(next, grabY);
    }
    turn.curl.draw(progress, dy);
  }

  function cancelDrag() {
    if (!turn?.dragging) return;
    turn.dragging = false;
    turn.curl.finish(false, stop);
  }

  function show(position, animate = false) {
    const next = Math.floor(pageAt(position) / spread) * spread;
    if (animate && Math.abs(next - left) === spread && options.effect === 'curl' && !reduce.matches) {
      if (!turn?.dragging || turn.next !== next) {
        stop();
        start(next);
      }
      left = next;
      turn.dragging = false;
      turn.curl.finish(true, stop);
    } else {
      stop();
      left = next;
      display(left);
    }
  }

  return {
    measure, show, stop, startOf, pageAt, drag, cancelDrag,
    get left() { return left; },
    get count() { return count; },
    get spread() { return spread; },
  };
}
