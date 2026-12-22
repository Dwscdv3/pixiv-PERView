/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// 外观只跟随浏览器。不要跟账号、阅读器的纸张配色或服务端设置混存。
function createGlassAppearance(lib, root, scheme) {
  const key = 'perview.liquid-glass.appearance.v1';
  const modes = ['auto', 'light', 'dark'];
  let appearance = 'auto';
  try {
    const value = localStorage.getItem(key);
    if (modes.includes(value)) appearance = value;
  } catch {
    // Local appearance preferences are optional.
  }
  const system = matchMedia('(prefers-color-scheme: dark)');
  const setColors = () => {
    root.dataset.glassAppearance = lib.resolveTheme(root);
  };
  const apply = (mode) => {
    appearance = mode;
    lib.setTheme(root, mode);
    setColors();
  };
  apply(appearance);
  system.addEventListener('change', setColors);
  scheme.closest('.glass-appearance').hidden = false;
  new lib.GlassSegment(scheme, { selected: modes.indexOf(appearance) });
  scheme.addEventListener('glassselect', (event) => {
    if (!modes[event.detail.index]) return;
    apply(modes[event.detail.index]);
    try {
      localStorage.setItem(key, appearance);
    } catch {
      // Keep the in-memory choice if storage is blocked.
    }
  });
}

// The toolbar and the controls on it have separate blur settings. Keep
// the default subtle and respect existing mode choices on upgrade.
function createGlassEdge(lib, toolbar, grid, field, resetView) {
  function read(key) {
    try { return localStorage.getItem('perview.liquid-glass.' + key); } catch { return null; }
  }
  const mode = read('edge.v1');
  function level(name, unit, legacyPeak) {
    const id = '#glassEdge' + name;
    const input = field.querySelector(id);
    const output = field.querySelector(id + 'Value');
    const reset = field.querySelector(id + 'Reset');
    const key = 'edge.' + name.toLowerCase();
    const normal = Number(input.defaultValue);
    const valid = (v) => /^\d+$/.test(v) && Number(v) <= Number(input.max);
    const saved = read(key + '.v2');
    if (valid(saved)) input.value = saved;
    else if (['off', 'dim', 'blur', 'both'].includes(mode)) {
      // Migrate each effect independently. Old sliders remembered a nonzero
      // strength even when the corresponding mode was disabled.
      const last = read(key + '.v1');
      const enabled = mode === 'both' || mode === name.toLowerCase();
      input.value = enabled ? (valid(last) ? last : String(legacyPeak)) : '0';
    }
    const value = () => input.valueAsNumber;
    const slider = new lib.GlassSlider(input);
    function label() {
      output.textContent = value() + unit;
      input.setAttribute('aria-valuetext', value() ? output.textContent : '关闭');
      reset.disabled = value() === normal;
    }
    function save() {
      try { localStorage.setItem('perview.liquid-glass.' + key + '.v2', input.value); } catch {
        // This session still works when storage is blocked.
      }
    }
    function update() {
      label();
      edge.setGradient(settings());
    }
    function restore() {
      input.value = input.defaultValue;
      slider.refresh();
      update();
      save();
    }
    label();
    input.addEventListener('input', update);
    input.addEventListener('change', save);
    reset.addEventListener('click', restore);
    resetView.addEventListener('click', restore);
    return value;
  }
  field.hidden = false;
  const blur = level('Blur', ' px', 12);
  const dim = level('Dim', '%', 10);
  const settings = () => ({ blur: blur(), dim: dim() / 100 });
  const edge = new lib.GlassScrollEdge(toolbar, {
    scrollTarget: grid, distance: 46, adaptive: false, style: 'gradient', ...settings(),
  });
}

// Local appearance controls share the slider, reset and persistence paths.
// Keep sizing independent of the system's transparency preference.
function createGlassLevel(lib, root, field, resetView, kind) {
  const isBlur = kind === 'Blur';
  const isScale = kind === 'Scale';
  const key = 'perview.liquid-glass.' + kind.toLowerCase() + '.v1';
  const id = '#glass' + kind;
  const slider = field.querySelector(id);
  const reset = field.querySelector(id + 'Reset');
  const hint = field.querySelector(id + (isScale ? 'Value' : 'Hint'));
  const guidance = hint.textContent;
  const system = isScale ? null : matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)');
  const normal = Number(slider.defaultValue);
  let choice = normal;
  try {
    const stored = localStorage.getItem(key);
    if (isScale) {
      const percent = Number(stored);
      if (percent >= Number(slider.min) && percent <= Number(slider.max) &&
          Number.isInteger((percent - Number(slider.min)) / Number(slider.step))) choice = percent;
    } else if (/^(?:100|[1-9]?\d)$/.test(stored)) choice = Number(stored);
  } catch {
    // The slider must also work when storage is disabled.
  }
  let frame = 0;
  const scale = () => {
    frame = 0;
    root.style.setProperty('--lg-scale', String(choice / 100));
  };
  const apply = (previewing = false) => {
    if (isScale) {
      // Coalesce input events. Do not resize a control for every hardware
      // pointer sample, or change browser zoom and artwork geometry.
      if (!previewing) {
        if (frame) cancelAnimationFrame(frame);
        scale();
      } else if (!frame) frame = requestAnimationFrame(scale);
      if (slider.valueAsNumber !== choice) slider.value = String(choice);
      slider.setAttribute('aria-valuetext', choice + '%');
      hint.textContent = choice + '%';
      reset.disabled = choice === normal;
      return;
    }
    const level = system.matches ? (isBlur ? 0 : 100) : choice;
    if (isBlur) root.style.setProperty('--lg-blur-scale', String(level / normal));
    else root.style.setProperty('--lg-tint', String(level / 100));
    if (slider.valueAsNumber !== level) slider.value = String(level);
    slider.disabled = system.matches;
    reset.disabled = system.matches || level === normal;
    const description = level === normal ? '默认' : level < normal ? '更通透' : '更浓郁';
    const blurDescription = level === normal ? '默认' : level === 0 ? '关闭' : level < normal ? '更清晰' : '更模糊';
    slider.setAttribute('aria-valuetext', isBlur
      ? `${blurDescription}，模糊 ${level}%`
      : `${description}，色调 ${level}%`);
    const message = system.matches ? '已遵循系统降低透明度或增强对比度的设置' : guidance;
    if (hint.textContent !== message) hint.textContent = message;
  };
  apply();
  field.hidden = false;
  const control = new lib.GlassSlider(slider);
  for (const sample of field.querySelectorAll('.glass-tint-sample')) {
    if (sample.matches(':last-child')) sample.setAttribute('data-lg-icon', '');
    new lib.GlassButton(sample, { interactive: false });
  }
  function save() {
    try {
      localStorage.setItem(key, String(choice));
    } catch {
      // Continue with the session value.
    }
  }
  if (isScale) {
    // Freeze just the open panel's layout during the native pointer drag.
    // The toolbar previews each change. Release lets the panel catch up.
    const panel = field.closest('#viewPopover');
    slider.addEventListener('pointerdown', (e) => {
      if (e.isPrimary && e.button === 0) panel.style.setProperty('--lg-scale', getComputedStyle(panel).getPropertyValue('--lg-scale'));
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) {
      slider.addEventListener(type, () => panel.style.removeProperty('--lg-scale'));
    }
  }
  const preview = (live) => {
    if (system?.matches) return;
    choice = slider.valueAsNumber;
    apply(live);
  };
  slider.addEventListener('input', () => preview(true));
  slider.addEventListener('change', () => {
    if (system?.matches) return;
    preview();
    save();
  });
  if (system) system.addEventListener('change', () => {
    apply();
    control.refresh();
  });
  const restore = () => {
    if (system?.matches) return;
    choice = normal;
    apply();
    control.refresh();
    save();
  };
  reset.addEventListener('click', restore);
  resetView.addEventListener('click', restore);
}

// Long press previews reuse only a decoded card image. Do not invoke the
// reader, mark a visit or request full-size media until a deliberate tap.
function bindGlassCardMenu(lib, grid, groups, openRecord) {
  const panel = document.createElement('div');
  const preview = document.createElement('button');
  const photo = document.createElement('canvas');
  const title = document.createElement('span');
  panel.id = 'glassCardActions';
  panel.setAttribute('aria-label', '作品操作');
  preview.className = 'glass-card-preview';
  preview.type = 'button';
  preview.hidden = panel.hidden = true;
  photo.setAttribute('aria-hidden', 'true');
  preview.append(photo, title);
  const commands = new Map();
  groups.forEach((group, index) => {
    if (index) panel.append(document.createElement('hr'));
    for (const action of group) {
      const row = document.createElement('button');
      row.type = 'button';
      row.textContent = action.label;
      commands.set(row, action);
      panel.append(row);
    }
  });
  document.body.append(panel, preview);

  let current;
  const valid = (card) => current && current.card === card && grid.contains(card) &&
    card.isConnected && card.dataset.pid === current.id &&
    card._record === current.record && String(card._record?.pid) === current.id;
  const menu = new lib.GlassMenu(grid, panel, {
    activation: 'context', contextTarget: '.card[data-pid]', glass: false,
    preview, width: 276, radius: 33,
    // Includes external actions. Always require a separate tap or keypress.
    slideToSelect: false,
    onSelect({ trigger, item }) {
      const action = commands.get(item);
      if (action && valid(trigger)) action.run(current.record, 0);
    },
  });
  const observer = new MutationObserver(() => {
    if (current && !valid(current.card)) menu.close({ immediate: true, restore: false });
  });
  grid.addEventListener('glassbeforeopen', (event) => {
    if (event.detail.panel !== panel) return;
    const card = event.detail.source;
    const record = card._record;
    if (!record || String(record.pid) !== card.dataset.pid) {
      event.preventDefault();
      return;
    }
    if (menu.visible && current?.card !== card) menu.close({ immediate: true, restore: false });
    current = { card, record, id: card.dataset.pid };
    title.textContent = card.querySelector('.title')?.textContent || record.title || '作品';
    preview.setAttribute('aria-label', '打开' + title.textContent);
    const img = card.querySelector('.frame img');
    photo.hidden = true;
    photo.width = photo.height = 0;
    if (img?.complete && img.naturalWidth && img.naturalHeight) {
      // One frame only, without pixel readback, a data URL or a second request.
      const scale = Math.min(1, 960 / Math.max(img.naturalWidth, img.naturalHeight));
      photo.width = Math.max(1, Math.round(img.naturalWidth * scale));
      photo.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const pen = photo.getContext('2d');
      if (pen) {
        pen.drawImage(img, 0, 0, photo.width, photo.height);
        photo.hidden = false;
      }
    }
    title.hidden = !photo.hidden;
    observer.observe(grid, { childList: true, subtree: true, attributeFilter: ['data-pid'] });
  });
  grid.addEventListener('glasspreview', (event) => {
    if (event.detail.preview !== preview || !valid(event.detail.source)) return;
    const { card, record } = current;
    const { x, y, width, height } = preview.getBoundingClientRect();
    const style = getComputedStyle(preview);
    const origin = { x, y, width, height, time: performance.now(),
      radius: parseFloat(style.borderTopLeftRadius) || 0, shape: style.cornerTopLeftShape };
    menu.close({ immediate: true, restore: false });
    void openRecord(record, card, origin);
  });
  grid.addEventListener('glassclose', (event) => {
    if (event.detail.panel !== panel) return;
    observer.disconnect();
    current = null;
    photo.width = photo.height = 0;
    title.textContent = '';
    preview.removeAttribute('aria-label');
  });
}

// The app retains its <img>, layout, page navigation and media loading.
// Keep a transient copy of the already decoded pixels only while zooming.
function createGlassViewer(lib, els) {
  let current;
  const stop = () => {
    current?.cancel();
    current = null;
    els.lightbox.classList.remove('glass-opening');
  };
  function follow(next, opening) {
    stop();
    if (!next) return;
    current = next;
    if (opening) els.lightbox.classList.add('glass-opening');
    next.finished.then(() => {
      if (next === current) stop();
    });
  }
  const thumb = (record, card) => {
    if (!card?.isConnected || !record || String(record.pid) !== card.dataset.pid ||
        record.type === 'ugoira' || record.type === 'novel') return null;
    return card.querySelector('.frame');
  };
  return {
    stop,
    open(record, card, origin, area) {
      const frame = thumb(record, card);
      const image = frame?.querySelector('img');
      if (!origin || !image || els.lbImage.hidden || !record.hasImage) return stop();
      const bounds = { x: area.left, y: 0, width: area.width, height: area.height };
      const from = origin.time && performance.now() - origin.time < 180 ? origin : frame;
      follow(lib.transitionPhoto(image, els.lbImage, { from, bounds }), true);
    },
    close(record, card, page, fitted) {
      const frame = thumb(record, card);
      if (!frame || !fitted || page !== 0 || els.lbImage.hidden) return stop();
      const source = current?.frame?.isConnected ? current.frame : els.lbImage;
      follow(lib.transitionPhoto(source, frame, { closing: true, shade: true }), false);
    },
  };
}

// Reserve full glass for independent controls. Actions embedded in a form
// use the kit's native form templates, retaining real inputs and submitters.
function applyGlassForm(root) {
  for (const node of root.querySelectorAll('button:not([data-lg], .lg-control *, .lg-segment *, .lg-button)')) {
    node.classList.add('lg-action');
    if (node.matches('.side button,.acct-ops button')) node.setAttribute('data-lg-compact', '');
    if (node.matches('.bm-primary, .primary, [data-act=save], [data-act=edit-save]')) node.setAttribute('data-primary', '');
    if (node.matches('.bm-danger')) node.setAttribute('data-destructive', '');
    if (node.matches('.bm-x')) node.setAttribute('data-lg-icon', '');
    if (node.matches('.acct-ops button, .queue-clear, .af-pause, .cfg-tab, .media-row button')) node.setAttribute('data-lg-inline', '');
  }
  for (const field of root.querySelectorAll('input:not([type]), input:is([type=text],[type=password],[type=url],[type=number],[type=search]), textarea, select')) {
    if (field.closest('.lg-control')) continue;
    field.classList.add(field.matches('select') ? 'lg-select' : 'lg-text');
  }
}

function mountGlassForms(lib, els) {
  const fields = new Map();
  const search = (node) => fields.set(node, new lib.GlassSearch(node));
  const tools = [els.authorFilter, els.sideQuery.parentElement, els.tagMinWorkWrap];
  for (const row of tools) {
    row.classList.add('lg-toolbar', 'lg-ui');
    lib.GlassGroup.connect(row, { contactOnly: true });
  }
  for (const node of [els.authorSort, els.tagMinWork]) {
    node.setAttribute('aria-label', node.title);
    fields.set(node, new lib.GlassPicker(node, { align: 'start', transition: 'pull-down' }));
  }
  for (const node of [els.tagIncludeWork, els.onlyGroups, els.hidePopularTags]) {
    fields.set(node, new lib.GlassSwitch(node));
  }
  for (const node of [els.followsRefresh, els.tagSettingsToggle]) {
    node.setAttribute('data-lg-icon', '');
    if (!node.hasAttribute('aria-label')) node.setAttribute('aria-label', node.title);
    new lib.GlassButton(node);
  }
  search(els.sideQuery);
  search(els.defaultFilter);

  const right = document.getElementById('sideRight');
  for (const panel of [right, ...document.querySelectorAll('.bm-dialog')]) {
    panel.classList.add('lg-ui');
    applyGlassForm(panel);
  }
  document.getElementById('addAuthor').classList.add('lg-action');
  document.getElementById('autoFetchToggle').classList.add('lg-action');
  document.getElementById('autoFetchToggle').setAttribute('data-lg-inline', '');
  for (const node of document.querySelectorAll('.guard-resume, .pacer-skip')) {
    node.parentElement.classList.add('lg-ui');
    node.classList.add('lg-action');
    node.setAttribute('data-lg-inline', '');
  }

  // The viewer replaces these short-lived rows as the work changes.
  // Observe only the tray. The kit tears down contacts when rows disappear.
  // Delegate native template feedback, including dynamically added rows.
  lib.enhance(document);
  const viewer = lib.enhance(els.lbPanel, {
    observe: true,
    button: { theme: 'dark' },
    group: { contactOnly: true, theme: 'dark' },
  });
  return {
    refreshField(node) { fields.get(node)?.refresh(); },
    applyForm: applyGlassForm,
    mountMedia(box) {
      for (const row of box.querySelectorAll('.media-seg,.media-actions')) {
        row.classList.add('lg-ui', 'lg-toolbar');
        row.dataset.lg = 'group';
        for (const btn of row.querySelectorAll('button')) {
          btn.dataset.lg = 'button';
          if (btn.hasAttribute('data-media-version')) btn.setAttribute('aria-pressed', String(btn.classList.contains('on')));
        }
      }
      viewer.scan(box);
    },
  };
}

// A drag over a clickable title finishes with a click in Chromium. Only
// consume that click when its own text is still selected. Other controls,
// keyboard activation and clicks elsewhere must continue to work.
function preserveWorkSelection(event) {
  if (!event.detail) return;
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed) return;
  const start = selection.anchorNode?.parentElement?.closest(
    '.card .title, .card .author-name, .card .card-tag, h3[data-open], [data-author-page], .pid-link',
  );
  if (!start || !(event.target.contains(start) || start.contains(event.target))) return;
  event.preventDefault();
  event.stopPropagation();
}

// Sample the narrow strip behind a row's labels, including wrapped lines.
// Read actual text boxes after layout. Align each moving card to the row
// origin so a hover translation never becomes part of the cached mask.
function glassTagStrip(row) {
  const { left, width } = row.getBoundingClientRect();
  const rects = [];
  let radius;
  for (const card of row.children) {
    const tags = card.querySelectorAll('.card-tag');
    if (!tags.length) continue;
    const bounds = card.getBoundingClientRect();
    for (const tag of tags) {
      const box = tag.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      // Very short covers can clip a line. Let the real card clip the
      // individual filters in that case rather than spill onto the next row.
      if (box.top < bounds.top || box.bottom > bounds.bottom ||
          box.left < bounds.left || box.right > bounds.right) return null;
      radius ??= parseFloat(getComputedStyle(tag).borderTopLeftRadius);
      rects.push({ x: box.left - left, y: box.top - bounds.top, w: box.width, h: box.height });
    }
  }
  if (!width || !rects.length) return null;
  const y = Math.floor(Math.min(...rects.map((box) => box.y)));
  const end = Math.ceil(Math.max(...rects.map((box) => box.y + box.h)));
  const height = end - y;
  // In Chromium a long CSS clip-path on a backdrop can paint across
  // the gaps between cards at fractional DPI. An alpha mask stays with
  // the filter's backing layer. Only numeric geometry enters the SVG.
  const shapes = rects.map((box) =>
    `<rect x="${box.x}" y="${box.y - y}" width="${box.w}" height="${box.h}" rx="${radius}"/>`,
  ).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">${shapes}</svg>`;
  return { y, height, mask: `url("data:image/svg+xml,${encodeURIComponent(svg)}")` };
}

function bindGlassTagBlur(grid) {
  if (!CSS.supports('mask-image', 'url("data:image/svg+xml,")')) return;
  let enabled = false;

  // Read all geometry after layout and before writing any masks. A scroll
  // changes none of these relative coordinates. Pool only the mounted rows.
  const sizes = new ResizeObserver((entries) => {
    const rows = new Set();
    for (const { target } of entries) {
      if (!target.isConnected) sizes.unobserve(target);
      else rows.add(target.closest('.grid-row'));
    }
    const batch = [...rows].filter(Boolean).map((row) => [row, glassTagStrip(row)]);
    for (const [row, strip] of batch) {
      row.toggleAttribute('data-tag-fallback', !strip);
      if (!strip) continue;
      row.style.setProperty('--tag-y', strip.y + 'px');
      row.style.setProperty('--tag-height', strip.height + 'px');
      row.style.setProperty('--tag-mask', strip.mask);
    }
  });
  const watch = (row) => {
    // A new page may replace the last placeholder without changing row height.
    sizes.unobserve(row);
    sizes.observe(row);
    for (const el of row.querySelectorAll('.card, .card-tag')) sizes.observe(el);
  };
  const content = new MutationObserver((changes) => {
    const changed = new Set();
    for (const { target, addedNodes } of changes) {
      if (target === grid) {
        for (const node of addedNodes) {
          if (!node.matches?.('.grid-row')) continue;
          // A transition can be interrupted when the row goes into the pool.
          for (const card of node.querySelectorAll('[data-card-lift]')) card.removeAttribute('data-card-lift');
          changed.add(node);
        }
      } else if (target.matches('.card,.grid-row')) changed.add(target.closest('.grid-row'));
    }
    for (const row of changed) if (row?.isConnected) watch(row);
  });

  // Track transform transitions that outlive :hover, including interruption.
  const motion = (event) => {
    if (!enabled || event.propertyName !== 'transform' || !event.target.matches('.card')) return;
    event.target.toggleAttribute('data-card-lift', event.type === 'transitionrun');
  };
  for (const type of ['transitionrun', 'transitioncancel', 'transitionend']) grid.addEventListener(type, motion);
  return (on) => {
    if (enabled === on) return;
    enabled = on;
    grid.toggleAttribute('data-tag-blur', on);
    content.disconnect();
    sizes.disconnect();
    if (!on) {
      for (const el of grid.querySelectorAll('[data-card-lift]')) el.removeAttribute('data-card-lift');
      return;
    }
    content.observe(grid, { childList: true, subtree: true });
    for (const row of grid.querySelectorAll('.grid-row')) watch(row);
  };
}

// The original page owns filters, account state and viewer preferences. Keep
// all input elements and event listeners attached to their original nodes.
function createGlassUI(els) {
  const lib = globalThis.LiquidGlassJS;
  if (!lib || !HTMLElement.prototype.showPopover ||
      new URLSearchParams(location.search).get('glass') === 'off') return null;

  const root = document.documentElement;
  root.setAttribute('data-lg-tint', '');
  const toolbar = els.btnLeft.closest('.toolbar');
  toolbar.classList.add('lg-ui', 'lg-toolbar');
  els.grid.addEventListener('click', preserveWorkSelection, true);
  els.lbPanelBody.addEventListener('click', preserveWorkSelection, true);
  for (const panel of [els.viewPopover, els.accountPop, els.sideTabs.parentElement]) {
    panel.classList.add('lg-ui');
  }
  els.optRatio.setAttribute('data-lg-compact', '');
  els.accountAvatar.classList.add('lg-avatar');
  els.filterPill.classList.add('lg-tool');
  els.optReset.classList.add('lg-action');
  for (const btn of document.querySelectorAll('#glassScaleReset, #glassTintReset, #glassBlurReset, #glassEdgeBlurReset, #glassEdgeDimReset')) {
    btn.classList.add('lg-action');
    btn.setAttribute('data-lg-inline', '');
  }
  createGlassAppearance(lib, root, document.getElementById('glassTheme'));
  for (const kind of ['Scale', 'Tint', 'Blur']) {
    createGlassLevel(lib, root, document.getElementById('glass' + kind + 'Field'), els.optReset, kind);
  }

  // Keep the first row below the controls at rest. As the grid scrolls,
  // thumbnails can pass behind the actual backdrop-filter surfaces.
  const grid = els.grid.closest('.grid-wrap');
  const updateOverlap = () => {
    const height = toolbar.offsetHeight;
    root.style.setProperty('--glass-overlap', height + 'px');
  };
  const onScroll = () => toolbar.toggleAttribute('data-over-art', grid.scrollTop > 10);
  createGlassEdge(lib, toolbar, grid, document.getElementById('glassEdgeField'), els.optReset);
  new ResizeObserver(updateOverlap).observe(toolbar);
  grid.addEventListener('scroll', onScroll, { passive: true });
  updateOverlap();
  onScroll();

  // Toggle buttons are independent, including the multi-select scope filters.
  // Reuse the kit's button material on their neighbours and on every bridge.
  const button = (node, options) => {
    if (!node.textContent.trim() && !node.hasAttribute('aria-label')) node.setAttribute('aria-label', node.title);
    if (node.matches('.icon-btn:not(.cfg-open),.sc-save,.lb-btn')) node.setAttribute('data-lg-icon', '');
    return new lib.GlassButton(node, options);
  };
  for (const id of ['btnLeft', 'btnRight', 'btnReshuffle', 'btnConfig', 'reload', 'btnView', 'btnAccount']) {
    button(els[id]);
  }
  for (const node of document.querySelectorAll('.lightbox > .lb-btn')) {
    button(node, { theme: 'dark' });
  }
  const compactViewer = matchMedia('(max-width: 760px)');
  for (const [node, side] of [[els.btnLeft, 'left'], [els.btnRight, 'right']]) {
    node.addEventListener('click', () => { root.dataset.topPanel = side; });
  }
  // Keep both editors and their suggestion lists in the original search slot.
  // The application still owns visibility, focus, selection and persistence.
  const pair = document.createElement('div');
  pair.className = 'glass-search-pair';
  const searchBox = els.search.closest('.search-box');
  searchBox.before(pair);
  pair.append(els.filterBox, searchBox);
  els.defaultFilter.setAttribute('aria-label', '默认过滤条件');
  // Keep suggestions outside the deforming input so their hit area is stable.
  const search = new lib.GlassSearch(els.search);
  const example = els.search.placeholder;
  els.search.title = example;
  new ResizeObserver(([entry]) => {
    const hint = entry.contentRect.width < 258 ? '搜索作品或标签' : example;
    if (els.search.placeholder !== hint) els.search.placeholder = hint;
  }).observe(els.search);
  new lib.LiquidGlass(els.filterPill, lib.buttonMaterial);
  const view = new lib.GlassMenu(els.btnView, els.viewPopover, {
    mode: 'popover', transition: 'pull-down', align: 'end', width: 452, radius: 39,
    highlightLabels: '.pop-title, .pop-label:not(:has(*)), .pop-label > label, .glass-tint-hint, .switch-text',
  });
  const account = new lib.GlassMenu(els.btnAccount, els.accountPop, {
    activation: 'manual', mode: 'popover', transition: 'pull-down', align: 'end', width: 448, radius: 39,
    highlightLabels: '.acct-title, .acct-name, .acct-hint',
  });
  els.sortMode.setAttribute('aria-label', els.sortMode.title);
  // Sorting uses a wider trigger than the automatic compact-button rule.
  // Retain the same motion if the panel must open upward.
  const sort = new lib.GlassPicker(els.sortMode, {
    align: 'end', transition: 'pull-down',
  });

  const switches = new Map();
  for (const node of [els.filterEnabled, ...els.viewPopover.querySelectorAll('input[type=checkbox]')]) {
    switches.set(node, new lib.GlassSwitch(node));
  }
  els.optWidth.setAttribute('aria-label', '卡片宽度');
  const slider = new lib.GlassSlider(els.optWidth);

  // A completed slide should activate the existing click path exactly once.
  const tabs = new lib.GlassSegment(els.sideTabs, { activateOnSelect: true });
  const ratios = new lib.GlassSegment(els.optRatio, { activateOnSelect: true });
  function syncSelection(control, active) {
    const index = control.buttons.findIndex((el) => el.classList.contains(active));
    if (index >= 0 && index !== control.selected) control.select(index, { silent: true });
  }

  // Share optical surfaces, never the controls' hit areas or activation.
  // A wrapped line is independent. Counter text breaks the run naturally.
  const toolbarGlass = lib.GlassGroup.connect(toolbar, { contactOnly: true });
  lib.GlassGroup.connect(document.getElementById('lightbox'), {
    selector: '.lb-close,.lb-copy,.lb-share', theme: 'dark', contactOnly: true,
  });

  function mountScopes() {
    for (const group of els.scopeBar.querySelectorAll('.sc-group')) {
      const actions = document.createElement('div');
      actions.setAttribute('data-glass-content', '');
      actions.append(...group.childNodes);
      group.append(actions);
      group.classList.add('lg-tool');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', actions.firstElementChild.dataset.dim === 'sources' ? '收藏来源' : '作品类型');
      group.setAttribute('data-glass-control', '');
      new lib.LiquidGlass(group, lib.buttonMaterial);
    }
    for (const node of els.scopeBar.querySelectorAll(':scope > button')) button(node);
    toolbarGlass.refresh();
  }
  return {
    ...mountGlassForms(lib, els),
    tagBlur: bindGlassTagBlur(els.grid),
    account,
    compactViewer,
    viewer: createGlassViewer(lib, els),
    bindCardMenu(groups, openRecord) { bindGlassCardMenu(lib, els.grid, groups, openRecord); },
    // Keep the rating hues on paper backgrounds without recoloring images.
    ratingInk(hex) { return `light-dark(color-mix(in srgb, ${hex} 47%, #10121c), ${hex})`; },
    mountScopes,
    refreshTabs() { syncSelection(tabs, 'active'); },
    refreshSearch() { search.refresh(); },
    refreshSort() { sort.refresh(); },
    refreshSwitch(node) { switches.get(node)?.refresh(); },
    refreshOptions() {
      for (const control of switches.values()) control.refresh();
      slider.refresh();
      syncSelection(ratios, 'on');
      if (view.opened) view.refresh();
    },
  };
}
