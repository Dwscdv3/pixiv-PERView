/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// 同一标签页快速关闭、重开时，读正文要等上次保存完成。同一本书的写入也要按发出顺序落库。
function createReadingQueue() {
  const pending = new Map();
  function write(pid, send) {
    const result = pending.has(pid) ? pending.get(pid).then(send) : send();
    const done = result.catch(() => {}).finally(() => {
      if (pending.get(pid) === done) pending.delete(pid);
    });
    pending.set(pid, done);
    return result;
  }
  return { write, drain: pid => pending.get(pid) };
}

// 普通脚本。每次打开一本书独立拥有事件、查找结果和 DOM 映射。
function createNovelReader({ root, record, data, markup, settings, saveSettings, api, toast, current, onProgress, writes, series }) {
  const { layoutNovel, preceding, findInNovel } = markup;
  const view = Object.fromEntries([...root.querySelectorAll('[id]')].map(el => [el.id.slice(2), el]));
  const body = view.Body;
  const text = data.content || '';
  const { pages, blocks, chapters } = layoutNovel(text);
  const { uid, marks: initialMarks, position: initialPosition } = data.reading;
  const compact = matchMedia('(max-width: 880px)');
  const controller = new AbortController();
  const { signal } = controller;
  const listen = (el, name, handler) => el.addEventListener(name, handler, { signal });
  const click = (el, handler) => listen(el, 'click', handler);
  const clamp = position => Math.max(0, Math.min(position, text.length));
  const article = element('article');
  const viewport = element('div', 'rd-viewport');
  const binding = element('div', 'rd-binding');
  binding.append(viewport);
  const nodes = new WeakMap();
  const history = [];
  let marks = initialMarks;
  let position = clamp(initialPosition);
  let percent = 0;
  let page = 1;
  let lastTop = 0;
  let progressTimer;
  let frame;
  let activeEntry;
  let pendingImages = 0;
  const defaults = {
    size: 20, line: 2, gap: 0.4, width: 740, font: 'serif', theme: 'night', mode: 'scroll',
    spread: 'one', effect: 'curl',
  };
  const options = { ...defaults, ...settings.reader };
  const book = createNovelPages({ body, viewport, article, blocks, pages, options, preceding });
  const paginated = () => options.mode === 'book';
  const words = blocks.reduce((n, b) => n + b.text.replace(/\s/g, '').length, 0).toLocaleString();
  const displayPage = at => paginated() && viewport.style.width ? book.pageAt(at) + 1 : preceding(blocks, at).page;
  const markLabels = new Map();
  const jumpLabels = [];
  let layoutFrame;
  function reflow() {
    if (!current()) return;
    book.measure();
    seek(position);
    if (selected) placeSelection();
    // 先集中测量，避免逐个写标签导致反复重排。
    const labels = toc.map(entry => displayPage(entry.start));
    const numbers = marks.map(mark => displayPage(mark.position));
    view.Stats.textContent = words + ' 字 · ' + (paginated() ? book.count : pages.length) + ' 页';
    toc.forEach((entry, i) => {
      if (entry.heading) entry.button.lastChild.textContent = 'P. ' + labels[i];
      else if (entry.start) entry.button.textContent = '第 ' + labels[i] + ' 页';
    });
    marks.forEach((mark, i) => markLabels.get(mark).textContent = '第 ' + numbers[i] + ' 页');
    view.ModeHint.textContent = paginated()
      ? (options.spread === 'two' && book.spread === 1 ? '宽度不足，已临时改为单页。' : '') +
        '单页按 A 系列纸比例排版，作者分页处另起一页。拖动页边、滚轮或左右键翻页。'
      : options.mode === 'pages' ? '按作者的分页符分开显示，每页内可以滚动。' : '整篇连续阅读，作者的分页符显示为分隔线。';
  }

  function scheduleLayout() {
    if (!layoutFrame) layoutFrame = requestAnimationFrame(() => { layoutFrame = null; reflow(); });
  }

  function element(tag, name = '', label = '') {
    const el = document.createElement(tag);
    if (name) el.className = name;
    if (label) el.textContent = label;
    return el;
  }

  function imageButton(token) {
    const upload = token.source === 'upload';
    const path = upload ? '/api/novel-image/' + record.pid + '/' + token.id
      : '/api/full/' + token.id + '/' + token.page;
    const src = upload ? path : path + '?localOnly=1';
    const label = upload ? '上传插图 ' + token.id : '作品 ' + token.id + ' · 第 ' + (token.page + 1) + ' 页';
    const button = element('button');
    button.disabled = true;
    button.title = token.raw;
    let loaded;
    let active = false;
    function done() {
      if (active) pendingImages--;
      active = button.disabled = false;
    }
    function missing(message) {
      done();
      button.textContent = label + '\n' + message;
      if (paginated()) scheduleLayout();
    }
    function load(url) {
      const img = element('img');
      img.alt = label;
      img.loading = active ? 'eager' : 'lazy';
      img.decoding = 'async';
      img.onload = () => {
        if (!current()) return;
        done();
        loaded = img;
        button.classList.add('rd-loaded');
        button.title = '放大查看 · ' + label;
        button.replaceChildren(img);
        if (paginated()) scheduleLayout();
      };
      img.onerror = () => {
        if (current()) missing(active ? '无法取得 · 点击重试' : '本地缺图 · 点击补取');
      };
      img.src = url;
      button.replaceChildren(img);
    }
    load(src);
    click(button, async () => {
      if (loaded) {
        view.Zoom.classList.remove('rd-natural');
        view.Zoom.querySelector('img').src = loaded.src;
        view.Zoom.showModal();
        return;
      }
      if (pendingImages >= 2) return toast('已有两张插图正在补取，请稍候', 'warn');
      if (!uid) return toast('请先选择账号', 'warn');
      pendingImages++;
      active = button.disabled = true;
      button.textContent = '正在补取…';
      try {
        const withOwner = path + '?uid=' + encodeURIComponent(uid);
        if (upload) await api(withOwner, { method: 'POST', signal });
        if (current()) load(upload ? src : withOwner);
      } catch (error) {
        if (current()) missing(error.message + ' · 点击重试');
      }
    });
    return button;
  }

  function appendPart(block, part) {
    const { type, text: label } = part;
    const container = block.el;
    if (type === 'jump') {
      const jump = element('button', 'rd-jump', '前往第 ' + part.page + ' 页 →');
      jumpLabels.push({ jump, page: part.page });
      jump.disabled = part.page > pages.length;
      if (jump.disabled) jump.title = '目标页不存在';
      click(jump, () => navigate(pages[part.page - 1].start));
      container.append(jump);
      return;
    }
    const node = document.createTextNode(label);
    // 同时记录渲染文本与原始正文的坐标，两者之间跳过标记和注音。
    const entry = {
      node, start: part.start + (part.raw?.indexOf(label, part.raw.indexOf(':') + 1) ?? 0), index: block.length,
    };
    nodes.set(node, entry);
    block.runs.push(entry);
    block.length += label.length;
    if (type === 'text' || type === 'chapter') {
      container.append(node);
      return;
    }
    const wrapper = element(({ bold: 'strong', italic: 'em', link: 'a', ruby: 'ruby', emphasis: 'span' })[type]);
    wrapper.append(node);
    if (type === 'ruby') wrapper.append(element('rt', '', part.rt));
    if (type === 'link') {
      wrapper.href = part.href;
      wrapper.target = '_blank';
      wrapper.rel = 'noopener noreferrer';
      wrapper.title = part.href;
    }
    if (type === 'emphasis') {
      wrapper.className = 'rd-em';
      wrapper.style.textEmphasisStyle = JSON.stringify(part.mark);
    }
    container.append(wrapper);
  }

  function render() {
    if (/^[a-z]{2,3}(-[a-z0-9]+)*$/i.test(record.language)) article.lang = record.language;
    const content = document.createDocumentFragment();
    let number = 0;
    for (const [index, section] of pages.entries()) {
      section.el = element('section');
      section.el.id = 'rd-page-' + (index + 1);
      section.el.setAttribute('aria-label', '第 ' + (index + 1) + ' 页');
      for (const block of section.blocks) {
        block.runs = [];
        block.length = 0;
        switch (block.type) {
          case 'page':
            block.el = element('div', 'rd-break', '第 ' + (index + 1) + ' 页');
            break;
          case 'chapter':
            block.el = element('h3');
            block.el.id = 'rd-chapter-' + ++number;
            appendPart(block, block);
            break;
          case 'images':
            block.el = element('figure', 'rd-images');
            block.el.append(...block.parts.map(imageButton));
            break;
          case 'space':
            block.el = element('div', '', '\u00a0');
            break;
          default:
            block.el = element('p');
            for (const part of block.parts) appendPart(block, part);
        }
        section.el.append(block.el);
      }
      if (section.blocks.length === 1) {
        section.el.append(element('div', 'rd-loading', text ? '此页留白' : '正文为空'));
      }
      content.append(section.el);
    }
    article.append(content);
    viewport.append(article);
    body.replaceChildren(binding);
    view.Progress.disabled = !text;
  }

  // 长段落内按字符二分定位首个可见行，不逐段遍历全书。
  function caret(run, offset) {
    const range = document.createRange();
    range.setStart(run.node, Math.min(run.node.length, Math.max(0, offset)));
    range.collapse(true);
    return range.getBoundingClientRect();
  }

  function capture() {
    const top = body.getBoundingClientRect().top + 8;
    if (body.scrollTop <= 1) return options.mode === 'pages' ? pages[page - 1].start : 0;
    const visible = options.mode === 'pages' ? pages[page - 1].blocks : blocks;
    const block = preceding(visible, top, b => b.el.getBoundingClientRect().top) ?? visible[0];
    const run = preceding(block.runs, top, r => caret(r, 0).top);
    if (!run) return block.start;
    let lo = 0;
    let hi = run.node.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (caret(run, mid).bottom < top) lo = mid + 1;
      else hi = mid;
    }
    return run.start + lo;
  }

  function paintStatus() {
    const chapter = preceding(chapters, position);
    const entry = preceding(toc, position);
    if (activeEntry !== entry) {
      activeEntry?.button.removeAttribute('aria-current');
      entry?.button.setAttribute('aria-current', 'location');
      activeEntry = entry;
    }
    view.Context.textContent = entry?.heading || chapter?.text || view.Title.textContent;
    const count = paginated() ? book.count : pages.length;
    const number = paginated() ? book.left + 1 : page;
    const pair = paginated() && book.spread === 2 && number < count;
    view.Prev.disabled = number === 1;
    view.Next.disabled = number + Number(pair) >= count;
    view.Right.textContent = pair ? '– ' + (number + 1) : '';
    view.Total.textContent = count;
    view.Page.max = count;
    view.Page.style.width = Math.max(4, String(count).length + 2) + 'ch';
    view.Page.disabled = count === 1;
    if (document.activeElement !== view.Page) view.Page.value = number;
    const atBottom = paginated() ? view.Next.disabled && number > 1
      : page === pages.length && body.scrollTop > 0 && body.scrollHeight - body.clientHeight - body.scrollTop < 2;
    const end = atBottom || (position === text.length && text.length > 0);
    const ratio = end ? 1 : position / (text.length || 1);
    percent = end ? 100 : Math.min(99, Math.round(100 * ratio));
    view.Percent.textContent = percent + '%';
    view.Progress.value = Math.round(1000 * ratio);
    view.Back.hidden = !history.length;
  }

  let sent = position;
  let sentPercent = data.reading.percent ?? 0;
  function saveProgress() {
    clearTimeout(progressTimer);
    if (!uid || (sent === position && sentPercent === percent)) return;
    const at = sent = position;
    const saved = sentPercent = percent;
    write({ op: 'progress', position: at, percent: saved }).then(() => {
      if (sent === at && sentPercent === saved) onProgress(saved);
    }).catch(() => {
      if (sent !== at) return;
      sent = -1;
      if (current() || root.hidden) toast('未能保存阅读进度，请检查连接或账号', 'warn');
    });
  }

  function write(change) {
    return writes.write(record.pid, () => api('/api/novel-reading/' + record.pid, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid, ...change }), keepalive: true,
    }));
  }

  function scheduleSave() {
    clearTimeout(progressTimer);
    progressTimer = setTimeout(saveProgress, 600);
  }

  function readScroll() {
    if (paginated() || lastTop === body.scrollTop) return;
    lastTop = body.scrollTop;
    position = capture();
    page = preceding(pages, position).blocks[0].page;
    paintStatus();
    scheduleSave();
  }

  function seek(target, remember = false, animate = false) {
    if (remember && target !== position) {
      history.push(position);
      if (history.length > 100) history.shift();
    }
    position = clamp(target);
    const block = preceding(blocks, position);
    if (page !== block.page && options.mode === 'pages') {
      pages[page - 1].el.hidden = true;
      pages[block.page - 1].el.hidden = false;
    }
    page = block.page;
    if (paginated()) {
      book.show(position, animate);
      paintStatus();
      scheduleSave();
      return;
    }
    const run = preceding(block.runs, position);
    const rect = run ? caret(run, position - run.start) : block.el.getBoundingClientRect();
    const first = position === pages[page - 1].start;
    const offset = first ? pages[page - 1].el.getBoundingClientRect().top : rect.top;
    body.scrollTop = first && (page === 1 || options.mode === 'pages') ? 0
      : body.scrollTop + offset - body.getBoundingClientRect().top - 28;
    lastTop = body.scrollTop;
    paintStatus();
    scheduleSave();
  }

  function navigate(target) {
    if (compact.matches) closeDrawers();
    body.focus({ preventScroll: true });
    seek(target, true);
  }

  function step(delta) {
    if (!paginated()) {
      const target = pages[page - 1 + delta];
      if (target) navigate(target.start);
      return;
    }
    const index = book.left + delta * book.spread;
    if (index < 0 || index >= book.count) return;
    getSelection().removeAllRanges();
    body.focus({ preventScroll: true });
    seek(book.startOf(index), false, true);
  }

  function back() {
    if (history.length) seek(history.pop());
  }

  const toc = [];
  function renderToc() {
    for (const [index, section] of pages.entries()) {
      const headings = section.blocks.filter(b => b.type === 'chapter');
      if (!headings.length || text.slice(section.start, headings[0].start).trim()) headings.unshift(section.blocks[0]);
      for (const item of headings) {
        const button = element('button', '', item.text || (index ? '第 ' + (index + 1) + ' 页' : '开篇'));
        if (item.text) button.append(element('small', '', 'P. ' + item.page));
        click(button, () => navigate(item.start));
        view.Toc.append(button);
        const start = item === headings[0] ? section.start : item.start;
        toc.push({ start, button, heading: item.text });
      }
    }
  }

  // 只接收真实正文的选区。翻页副本、页眉和注音都不持有书签坐标。
  let selectionFrame;
  let choosing = false;
  let selected;
  function selectedText() {
    const selection = getSelection();
    if (!selection.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!article.contains(range.commonAncestorContainer)) return;
    const start = nodes.get(range.startContainer);
    const end = nodes.get(range.endContainer);
    if (!start || !selection.toString().trim()) return;
    return {
      range, at: start.start + range.startOffset, end: end && end.start + range.endOffset,
      value: selection.toString(),
    };
  }

  function hideSelection() {
    view.Selection.hidden = true;
    selected = null;
  }

  function placeSelection() {
    cancelAnimationFrame(selectionFrame);
    selectionFrame = requestAnimationFrame(() => {
      if (!current() || choosing || view.NoteDialog.open || view.Zoom.open) return hideSelection();
      const choice = selectedText();
      if (!choice) return hideSelection();
      const bounds = (paginated() ? viewport : body).getBoundingClientRect();
      const lines = Array.from(choice.range.getClientRects()).filter(r =>
        r.width > 0 && r.bottom > bounds.top && r.top < bounds.bottom && r.right > bounds.left && r.left < bounds.right);
      if (!lines.length) return hideSelection();
      selected = choice;
      root.classList.add('rd-quiet');
      const bar = view.Selection;
      bar.hidden = false;
      const above = lines[0].top - bar.offsetHeight - 10;
      const line = above > bounds.top ? lines[0] : lines.at(-1);
      const x = (line.left + line.right - bar.offsetWidth) / 2;
      bar.style.left = Math.max(6, Math.min(innerWidth - bar.offsetWidth - 6, x)) + 'px';
      bar.style.top = Math.min(innerHeight - bar.offsetHeight - 6, above > bounds.top ? above : line.bottom + 10) + 'px';
    });
  }

  function addMark() {
    const choice = selectedText() ?? selected;
    hideSelection();
    openNote(choice?.at ?? position, choice);
  }

  listen(document, 'selectionchange', placeSelection);
  listen(body, 'pointerdown', () => { choosing = true; hideSelection(); });
  listen(window, 'pointerup', () => { choosing = false; placeSelection(); });
  listen(window, 'pointercancel', () => { choosing = false; placeSelection(); });
  listen(view.Selection, 'mousedown', event => event.preventDefault());
  click(view.Mark, addMark);
  click(view.Copy, async () => {
    if (!selected) return;
    try {
      await navigator.clipboard.writeText(selected.value);
      if (current()) { getSelection().removeAllRanges(); toast('已复制'); }
    } catch {
      if (current()) toast('请按 Ctrl + C 复制选中的文字', 'warn');
    }
  });

  function excerpt(at) {
    const block = preceding(blocks, at);
    const run = preceding(block.runs, at);
    const index = run ? run.index + Math.min(at - run.start, run.node.length) : 0;
    const words = block.text.slice(index).trim() || block.text.trim();
    return words ? words.slice(0, 72) + (words.length > 72 ? '…' : '')
      : block.type === 'images' ? '插图' : text.slice(at, at + 72).trim() || '页末';
  }

  let flashTimer;
  function markRange(at, end) {
    const block = preceding(blocks, at);
    const run = preceding(block.runs, at) ?? block.runs[0];
    if (!run) return;
    const start = Math.min(run.node.length - 1, Math.max(0, at - run.start));
    const range = document.createRange();
    range.setStart(run.node, start);
    range.setEnd(run.node, Math.min(start + 12, run.node.length));
    if (end > at && end <= text.length) {
      const last = preceding(preceding(blocks, end - 1).runs, end - 1);
      if (last) range.setEnd(last.node, Math.min(last.node.length, end - last.start));
    }
    return range;
  }

  function quote(mark) {
    const range = mark.end && markRange(mark.position, mark.end);
    const words = range && range.toString().trim();
    return words ? words.slice(0, 120) + (words.length > 120 ? '…' : '') : excerpt(mark.position);
  }

  function renderMarks() {
    view.Count.textContent = marks.length;
    view.Badge.hidden = !marks.length;
    view.Badge.textContent = marks.length;
    view.Bookmarks.setAttribute('aria-label', '书签列表，' + marks.length + ' 枚书签');
    view.Marks.replaceChildren();
    markLabels.clear();
    if (CSS.highlights) {
      const saved = new Highlight();
      for (const mark of marks) {
        const range = markRange(mark.position, mark.end);
        if (range) saved.add(range);
      }
      CSS.highlights.set('rd-saved', saved);
    }
    if (!marks.length) {
      const hint = uid ? '选中正文后点击「加书签」，或按 Ctrl + D 标记当前位置。' : '选择账号后可保存书签和进度。';
      view.Marks.append(element('p', '', hint));
    }
    for (const mark of marks) {
      const item = element('div', 'rd-bookmark');
      const place = element('button', 'rd-place');
      const chapter = preceding(toc, mark.position)?.heading || preceding(chapters, mark.position)?.text;
      const num = displayPage(mark.position);
      const edit = element('button', '', '编辑');
      const meta = element('div');
      const label = element('span', '', '第 ' + num + ' 页');
      markLabels.set(mark, label);
      if (chapter) place.append(element('strong', '', chapter));
      if (mark.note) place.append(document.createTextNode(mark.note));
      place.append(element('span', '', quote(mark)));
      place.onclick = () => {
        navigate(mark.position);
        const range = markRange(mark.position, mark.end);
        if (CSS.highlights && range) {
          CSS.highlights.set('rd-target', new Highlight(range));
          clearTimeout(flashTimer);
          flashTimer = setTimeout(() => CSS.highlights.delete('rd-target'), 1800);
        }
      };
      edit.onclick = () => openNote(mark.position);
      meta.append(label, edit);
      item.append(place, meta);
      view.Marks.append(item);
    }
  }

  let editing;
  function openNote(at, choice) {
    if (!uid) return toast('请先选择账号', 'warn');
    const old = marks.find(mark => mark.position === at);
    editing = { position: at, updated: old?.updated, end: choice?.end ?? old?.end };
    view.NoteTitle.textContent = (old ? '编辑书签' : '添加书签') + ' · 第 ' + displayPage(at) + ' 页';
    view.Quote.textContent = quote(editing);
    getSelection().removeAllRanges();
    view.Note.value = old?.note ?? '';
    view.Delete.hidden = !old;
    view.Delete.textContent = '删除书签';
    view.NoteError.textContent = '';
    view.NoteDialog.showModal();
    view.Note.focus();
  }

  async function submitNote(op) {
    const { position, updated, end } = editing;
    if (op === 'delete' && view.Delete.textContent === '删除书签') {
      view.Delete.textContent = '确认删除';
      return;
    }
    const actions = view.NoteForm.querySelectorAll('button');
    actions.forEach(b => b.disabled = true);
    try {
      const result = await write({ op, position, updated, end, note: view.Note.value });
      if (!current()) return;
      marks = result.marks;
      renderMarks();
      view.NoteDialog.close();
      toast(op === 'delete' ? '书签已删除' : '书签已保存');
    } catch (error) {
      if (current()) view.NoteError.textContent = error.message;
    } finally {
      if (current()) actions.forEach(b => b.disabled = false);
    }
  }

  function sidebar(side, open, persist = false) {
    const right = side === 'right';
    const panel = right ? view.Shelf : view.Side;
    const button = right ? view.Bookmarks : view.Menu;
    if (compact.matches && open) sidebar(right ? 'left' : 'right', false);
    const focusInside = panel.contains(document.activeElement);
    root.classList.toggle(right ? 'rd-marked' : 'rd-open', open);
    button.setAttribute('aria-expanded', open);
    // 遮罩只拦指针，Tab、阅读快捷键和独立的正文滚动条也需要让给抽屉。
    const covered = compact.matches && root.matches('.rd-open, .rd-marked');
    if ((open && covered) || (!open && focusInside)) button.focus({ preventScroll: true });
    body.inert = view.Foot.inert = covered;
    if (persist && !compact.matches) {
      options[side] = open;
      settings.reader = { ...options };
      saveSettings();
    }
  }

  function closeDrawers() {
    const trigger = root.classList.contains('rd-marked') ? view.Bookmarks : view.Menu;
    sidebar('left', false);
    sidebar('right', false);
    trigger.focus({ preventScroll: true });
  }

  function restorePanels() {
    sidebar('left', !compact.matches && options.left !== false);
    sidebar('right', !compact.matches && options.right === true);
  }

  function togglePanel(side) {
    popup();
    if (!view.LeaveFocus.hidden) zen(false);
    sidebar(side, !root.classList.contains(side === 'left' ? 'rd-open' : 'rd-marked'), true);
    reflow();
  }

  let controlTimer;
  function reveal() {
    clearTimeout(controlTimer);
    root.classList.remove('rd-quiet');
    controlTimer = setTimeout(() => {
      if (view.Find.hidden && view.Options.hidden && !root.querySelector('.rd-bar:hover')) root.classList.add('rd-quiet');
    }, 2400);
  }
  listen(root, 'pointermove', event => {
    if (event.clientY < 54 && event.pointerType !== 'touch' && view.Selection.hidden) reveal();
  });
  listen(root.querySelector('.rd-bar'), 'pointerleave', reveal);
  listen(compact, 'change', restorePanels);

  function zen(on) {
    popup();
    if (on && body.inert) closeDrawers();
    root.classList.toggle('rd-zen', on);
    view.Focus.setAttribute('aria-pressed', on);
    view.LeaveFocus.hidden = !on;
    body.focus({ preventScroll: true });
    reflow();
  }

  function applyOptions(patch) {
    Object.assign(options, patch);
    for (const key of ['theme', 'font', 'mode', 'spread']) {
      const allowed = key === 'font' ? [...view.Font.options].map(o => o.value)
        : [...view.Options.querySelectorAll('[data-' + key + ']')].map(b => b.dataset[key]);
      if (!allowed.includes(options[key])) options[key] = defaults[key];
      root.dataset[key] = options[key];
    }
    view.Font.value = options.font;
    for (const button of view.Options.querySelectorAll('[data-mode], [data-theme], [data-spread]')) {
      const key = Object.keys(button.dataset)[0];
      button.setAttribute('aria-pressed', options[key] === button.dataset[key]);
    }
    const unit = { width: 'px', size: 'px', gap: 'em', line: '' };
    for (const input of view.Options.querySelectorAll('[data-opt]')) {
      const key = input.dataset.opt;
      input.value = Number.isFinite(options[key]) ? options[key] : defaults[key];
      options[key] = Number(input.value);
      const value = input.value + unit[key];
      input.nextElementSibling.textContent = value;
      root.style.setProperty(key === 'line' ? '--lh' : '--' + key, value);
    }
    const paged = options.mode === 'pages';
    view.Mode.textContent = paginated() ? '整屏翻页' : paged ? '作者分页' : '连续滚动';
    view.Animation.hidden = view.Spread.hidden = !paginated();
    view.Effect.value = options.effect === 'none' ? 'none' : 'curl';
    for (const { jump, page } of jumpLabels) {
      jump.textContent = (paginated() ? '前往原文第 ' : '前往第 ') + page + ' 页 →';
    }
    for (const [index, section] of pages.entries()) {
      section.el.hidden = paged && index !== page - 1;
      section.blocks[0].el.hidden = paged || paginated() || !index;
    }
    reflow();
    if (patch) {
      settings.reader = { ...options };
      saveSettings();
    }
  }

  let hits = [];
  let hitIndex = -1;
  function showHit(delta) {
    CSS.highlights?.delete('rd-hit');
    if (!hits.length) {
      view.Hits.textContent = view.Query.value ? '无结果' : '';
      return;
    }
    hitIndex = (hitIndex + delta + hits.length) % hits.length;
    const { block, start, end } = hits[hitIndex];
    const first = preceding(block.runs, start, r => r.index);
    const last = preceding(block.runs, end - 1, r => r.index);
    const range = document.createRange();
    range.setStart(first.node, start - first.index);
    range.setEnd(last.node, end - last.index);
    seek(first.start + start - first.index, true);
    if (CSS.highlights) CSS.highlights.set('rd-hit', new Highlight(range));
    else {
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    }
    view.Hits.textContent = (hitIndex + 1) + ' / ' + hits.length;
    const box = range.getBoundingClientRect();
    view.Find.classList.remove('rd-below');
    if (paginated() && box.top < view.Find.getBoundingClientRect().bottom) {
      view.Find.classList.add('rd-below');
    } else if (!paginated() && box.top < view.Find.getBoundingClientRect().bottom) {
      body.scrollTop -= view.Find.offsetHeight + 12;
      lastTop = body.scrollTop;
    }
  }

  function find() {
    hits = findInNovel(blocks, view.Query.value);
    hitIndex = -1;
    view.Later.disabled = view.Earlier.disabled = !hits.length;
    showHit(1);
  }

  function popup(panel) {
    // 查找会在显示命中时立即跳转，不能让目标段落留在窄屏抽屉背后。
    if (panel && body.inert) closeDrawers();
    reveal();
    view.Find.hidden = panel !== view.Find;
    view.Options.hidden = panel !== view.Options;
    view.View.setAttribute('aria-expanded', !view.Options.hidden);
    view.Search.setAttribute('aria-expanded', !view.Find.hidden);
    if (view.Find.hidden) {
      CSS.highlights?.delete('rd-hit');
      view.Find.classList.remove('rd-below');
    }
    else {
      view.Query.focus();
      view.Query.select();
      if (hits.length) showHit(0);
    }
  }

  // 读者重新打开时不保留上一部的弹层、搜索内容或焦点。
  render();
  view.Toc.replaceChildren();
  renderToc();
  renderMarks();
  const seriesPanel = series({ container: view.Series, directory: view.Toc,
    listButton: view.Contents, seriesButton: view.SeriesTab, owner: uid, current });
  restorePanels();
  view.Side.scrollTop = view.Shelf.scrollTop = 0;
  view.Query.value = view.Hits.textContent = '';
  view.Later.disabled = view.Earlier.disabled = true;
  view.NoteForm.querySelectorAll('button').forEach(b => b.disabled = false);
  popup();
  applyOptions();
  body.focus({ preventScroll: true });

  click(view.Menu, () => togglePanel('left'));
  click(view.Bookmarks, () => togglePanel('right'));
  click(view.Fold, () => togglePanel('right'));
  click(view.Dim, closeDrawers);
  click(view.Focus, () => zen(true));
  click(view.LeaveFocus, () => zen(false));
  click(view.Cancel, () => view.NoteDialog.close());
  click(view.Delete, () => submitNote('delete'));
  listen(view.NoteForm, 'submit', event => {
    event.preventDefault();
    submitNote('mark');
  });
  click(view.Zoom, event => {
    if (event.target.tagName === 'IMG') view.Zoom.classList.toggle('rd-natural');
    else view.Zoom.close();
  });
  listen(view.Zoom, 'close', () => view.Zoom.querySelector('img').removeAttribute('src'));
  click(view.Prev, () => step(-1));
  click(view.Next, () => step(1));
  click(view.Back, back);
  listen(view.Page, 'change', () => {
    const target = Number(view.Page.value);
    if (paginated() && Number.isInteger(target) && target >= 1 && target <= book.count) navigate(book.startOf(target - 1));
    else if (!paginated() && pages[target - 1]) navigate(pages[target - 1].start);
    view.Page.value = paginated() ? book.left + 1 : page;
  });
  listen(view.Page, 'keydown', event => {
    if (event.key === 'Enter') view.Page.blur();
  });
  listen(view.Progress, 'input', () => seek(Math.round(text.length * view.Progress.value / 1000)));
  click(view.Mode, () => applyOptions({ mode: { scroll: 'pages', pages: 'book', book: 'scroll' }[options.mode] }));
  click(view.View, () => popup(view.Options.hidden ? view.Options : null));
  click(view.Reset, () => applyOptions(defaults));
  for (const button of view.Options.querySelectorAll('[data-mode], [data-theme], [data-spread]')) {
    click(button, () => applyOptions(button.dataset));
  }
  listen(view.Font, 'change', () => applyOptions({ font: view.Font.value }));
  listen(view.Effect, 'change', () => applyOptions({ effect: view.Effect.value }));
  for (const input of view.Options.querySelectorAll('[data-opt]')) {
    listen(input, 'input', () => applyOptions({ [input.dataset.opt]: Number(input.value) }));
  }
  click(view.Search, () => popup(view.Find.hidden ? view.Find : null));
  click(view.FindClose, () => { popup(); body.focus(); });
  listen(view.Query, 'input', find);
  listen(view.Query, 'keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) showHit(event.shiftKey ? -1 : 1);
  });
  click(view.Earlier, () => showHit(-1));
  click(view.Later, () => showHit(1));
  listen(root, 'pointerdown', event => {
    if (!view.Options.hidden && !event.target.closest('#rdOptions, #rdView')) popup();
  });
  listen(body, 'scroll', () => {
    if (selected) placeSelection();
    if (!frame) frame = requestAnimationFrame(() => { frame = null; readScroll(); });
  });
  let wheelTime = -Infinity;
  listen(body, 'wheel', event => {
    if (!paginated() || event.ctrlKey) return;
    event.preventDefault();
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (Math.abs(delta) < (event.deltaMode ? 1 : 8) || event.timeStamp - wheelTime < 430) return;
    wheelTime = event.timeStamp;
    step(Math.sign(delta));
  });
  let gesture;
  let skipClick = false;
  listen(body, 'pointerdown', event => {
    skipClick = false;
    if (!paginated() || !event.isPrimary || event.button || event.target.closest('a,button')) return;
    const rect = binding.getBoundingClientRect();
    const inside = event.clientY >= rect.top && event.clientY <= rect.bottom;
    const width = rect.width / book.spread;
    const edge = Math.min(28, (rect.width - viewport.clientWidth) / 2);
    const x = event.clientX - rect.left;
    const side = inside && x >= 0 && x < edge ? -1 : inside && x <= rect.width && x > rect.width - edge ? 1 : 0;
    if (side) {
      body.setPointerCapture(event.pointerId);
      event.preventDefault();
    }
    if (side || event.pointerType === 'touch') {
      gesture = { event, side, width, grabY: event.clientY - rect.top };
    }
  });
  listen(body, 'pointermove', event => {
    if (gesture?.event.pointerId !== event.pointerId || !gesture.side) return;
    const dx = (gesture.event.clientX - event.clientX) * gesture.side;
    const dy = event.clientY - gesture.event.clientY;
    if (dx < 5 && !gesture.dragging) return;
    gesture.dragging = true;
    const progress = Math.min(1, Math.max(0, dx / (gesture.width * book.spread)));
    book.drag(gesture.side, progress, gesture.grabY, dy);
  });
  function cancelGesture(event) {
    if (!gesture || (event.pointerId != null && gesture.event.pointerId !== event.pointerId)) return;
    skipClick = true;
    gesture = null;
    book.cancelDrag();
  }
  listen(body, 'pointercancel', cancelGesture);
  listen(body, 'lostpointercapture', cancelGesture);
  listen(window, 'blur', cancelGesture);
  listen(body, 'pointerup', event => {
    if (gesture?.event.pointerId !== event.pointerId) return;
    const { event: start, side, width, dragging } = gesture;
    gesture = null;
    const dx = start.clientX - event.clientX;
    const dy = start.clientY - event.clientY;
    if (side) {
      skipClick = true;
      const threshold = event.timeStamp - start.timeStamp < 280 ? 32 : width * .28;
      const tap = !dragging && Math.hypot(dx, dy) < 6;
      if (tap || dx * side > threshold) step(side);
      else book.cancelDrag();
    } else if (Math.abs(dx) > Math.max(48, Math.abs(dy) * 1.4) && getSelection().isCollapsed) {
      skipClick = true;
      step(Math.sign(dx));
    }
  });
  click(body, event => {
    if (skipClick) { skipClick = false; return; }
    if (!getSelection().isCollapsed || event.target.closest('button, a')) return;
    const x = (event.clientX - body.getBoundingClientRect().left) / body.clientWidth;
    if (paginated() && (x < 0.16 || x > 0.84)) step(x < 0.5 ? -1 : 1);
    else if (root.classList.contains('rd-quiet')) reveal();
    else root.classList.add('rd-quiet');
  });
  listen(document, 'visibilitychange', () => {
    if (document.hidden) { readScroll(); saveProgress(); }
  });
  listen(window, 'pagehide', () => { readScroll(); saveProgress(); });
  const resize = new ResizeObserver(reflow);
  resize.observe(body);
  listen(document.fonts, 'loadingdone', scheduleLayout);

  function keydown(event) {
    if (view.NoteDialog.open || view.Zoom.open || event.isComposing) return;
    if (event.key === 'Tab') {
      const all = [...root.querySelectorAll('button:enabled, input:enabled, select, a[href], [tabindex="0"]')]
        .filter(el => el.tabIndex >= 0 && !el.closest('[inert]') && el.getClientRects().length);
      if (!root.contains(document.activeElement) || document.activeElement === (event.shiftKey ? all[0] : all.at(-1))) {
        event.preventDefault();
        (event.shiftKey ? all.at(-1) : all[0])?.focus();
      }
      return;
    }
    const key = event.key;
    const mod = event.ctrlKey || event.metaKey;
    if (key === 'Escape') {
      if (!view.Options.hidden || !view.Find.hidden) { popup(); body.focus(); }
      else if (!view.LeaveFocus.hidden) zen(false);
      else if (!view.Selection.hidden) { getSelection().removeAllRanges(); hideSelection(); }
      else if (compact.matches && root.matches('.rd-open, .rd-marked')) closeDrawers();
      else view.Close.click();
    } else if (body.inert && !['m', 'b', 'f'].includes(key.toLowerCase())) return;
    else if (mod && key.toLowerCase() === 'f') popup(view.Find);
    else if (mod && key.toLowerCase() === 'd') addMark();
    else if (event.altKey && key === 'ArrowLeft') back();
    else if (event.target.matches?.('input,select,textarea') || mod || event.altKey) return;
    else if (key === 'ArrowLeft') step(-1);
    else if (key === 'ArrowRight') step(1);
    else if (paginated() && (key === 'ArrowUp' || key === 'ArrowDown')) step(key === 'ArrowDown' ? 1 : -1);
    else if (key.toLowerCase() === 'f') zen(view.LeaveFocus.hidden);
    else if (key.toLowerCase() === 'm') togglePanel('left');
    else if (key.toLowerCase() === 'b') togglePanel('right');
    else if (key === 'Home') seek(0);
    else if (key === 'End') seek(text.length);
    else if (key === 'PageDown' || key === 'PageUp' || (key === ' ' && !event.target.closest?.('button'))) {
      const forward = key === 'PageDown' || (key === ' ' && !event.shiftKey);
      if (paginated()) step(forward ? 1 : -1);
      else if (forward && body.scrollHeight - body.scrollTop <= body.clientHeight + 1) step(1);
      else if (!forward && body.scrollTop < 1 && page > 1) seek(pages[page - 1].start - 1);
      else body.scrollTop += (forward ? 1 : -1) * body.clientHeight * 0.88;
    } else return;
    event.preventDefault();
  }

  function destroy() {
    body.inert = view.Foot.inert = false;
    readScroll();
    saveProgress();
    controller.abort();
    seriesPanel.destroy();
    cancelAnimationFrame(selectionFrame);
    hideSelection();
    resize.disconnect();
    book.stop();
    cancelAnimationFrame(layoutFrame);
    cancelAnimationFrame(frame);
    clearTimeout(flashTimer);
    CSS.highlights?.delete('rd-target');
    CSS.highlights?.delete('rd-saved');
    CSS.highlights?.delete('rd-hit');
    view.NoteDialog.close();
    view.Zoom.close();
    view.Zoom.querySelector('img').removeAttribute('src');
    view.LeaveFocus.hidden = true;
    root.classList.remove('rd-zen');
    view.Focus.setAttribute('aria-pressed', false);
    popup();
    clearTimeout(controlTimer);
    for (const el of [view.Toc, view.Marks, body]) el.replaceChildren();
  }

  return { keydown, destroy };
}
