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

// Grid previews and side lists share GlassMenu's icon and label layout.
// Only static paths belong in the SVG. Names and labels can include markup.
const glassActionPaths = {
  refresh: 'M20 8a8.5 8.5 0 1 0 .3 7M20 3v5h-5',
  external: 'M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5M13 3h8v8M21 3 10 14',
  copy: 'M10 8h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2ZM4 16q-1 0-1-2V5q0-2 2-2h9q2 0 2 1',
  add: 'M12 5v14M5 12h14M12 2a10 10 0 1 0 .01 0Z',
  search: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0ZM15 15l6 6',
  edit: 'M3 21l1-5L17 3a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L8 20ZM15 5l4 4',
  move: 'M3 18V6q0-2 2-2h5l3 3h6q2 0 2 2v9q0 2-2 2H5q-2 0-2-2ZM8 13h8m-3-3 3 3-3 3',
  remove: 'M12 2a10 10 0 1 0 .01 0ZM6.5 12h11',
  merge: 'M4 5c8 0 5 7 12 7h5m-4-4 4 4-4 4M4 19c7 0 5-7 12-7',
  dissolve: 'M3 7h18M9 7V4q0-1 1-1h4q1 0 1 1v3M5 7l1 12q0 2 2 2h8q2 0 2-2l1-12M10 11v6m4-6v6',
  link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7L12 5m2 6a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7L12 19',
  photo: 'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM3 17l5-5 4 4 4-5 5 5M14 8a1 1 0 1 0 .01 0Z',
  info: 'M12 2a10 10 0 1 0 .01 0ZM11 11h1v6m-1.5 0h3M12 7v.3',
  file: 'M13 3H7q-2 0-2 2v14q0 2 2 2h10q2 0 2-2V9ZM13 3v6h6M9 13h6m-6 4h4',
  send: 'M21 3 2 10l8 4 4 8ZM10 14 21 3',
  pages: 'M9 3h9q2 0 2 2v11q0 2-2 2H9q-2 0-2-2V5q0-2 2-2ZM4 7v12q0 2 2 2h10M10 10l2 2 4-4',
  folder: 'M3 18V6q0-2 2-2h5l3 3h6q2 0 2 2v9q0 2-2 2H5q-2 0-2-2ZM3 10h18',
};
function glassActionButton(item, label = item.label) {
  const button = document.createElement('button');
  button.type = 'button';
  if (Object.hasOwn(glassActionPaths, item.icon)) {
    button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
      stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${glassActionPaths[item.icon]}"/></svg>`;
  }
  const text = document.createElement('span');
  text.textContent = label;
  button.append(text);
  return { button, text };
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
      const { button: row } = glassActionButton(action);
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
    // Allow one line for the full Telegram action, including its icon.
    width: 320, preview, previewMaxWidth: 640, previewMaxHeight: 680,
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

// One delegated menu serves every virtual author, tag and group row. Only
// the visible commands get glass.
function bindGlassSideMenu(lib, list, selector, actionsFor) {
  const panel = document.createElement('div');
  panel.id = 'glassSideActions';
  panel.hidden = true;
  panel.setAttribute('aria-label', '侧栏操作');
  document.body.append(panel);
  const commands = new Map();
  let current;

  function populate(parent, items) {
    const fragment = document.createDocumentFragment();
    for (const item of items) {
      const back = parent !== panel && item.header;
      if (!back && (item.header || item.empty)) {
        const text = document.createElement('small');
        text.textContent = text.title = item.header || item.empty;
        fragment.append(text);
        continue;
      }
      if (item.danger || (parent !== panel && item.icon === 'add')) fragment.append(document.createElement('hr'));
      const { button, text } = glassActionButton(item, back || item.label);
      if (item.sub) {
        const note = document.createElement('small');
        note.textContent = item.sub;
        (parent === panel ? text : button).append(note);
      }
      if (item.danger) button.setAttribute('data-destructive', '');
      if (item.disabled) button.disabled = true;
      fragment.append(button);
      if (back) {
        button.setAttribute('data-lg-back', '');
        button.setAttribute('aria-label', '返回 · ' + back);
      } else {
        commands.set(button, item);
        if (item.submenu) {
          const groups = document.createElement('div');
          groups.hidden = true;
          groups.id = button.dataset.lgSubmenu = 'glassSideGroups';
          fragment.append(groups);
        }
      }
    }
    parent.replaceChildren(fragment);
  }

  const menu = new lib.GlassMenu(list, panel, {
    activation: 'context', contextTarget: selector, glass: false,
    // Updating, moving and dissolving must require a fresh activation.
    slideToSelect: false,
    onSelect({ trigger, item }) {
      if (menu.opened && trigger === current?.source && current.model.valid()) commands.get(item)?.action?.();
    },
  });
  // A user can have thousands of groups. Materialize them only when entering
  // the subpage, before GlassMenu measures it or moves keyboard focus.
  const prepare = (event) => {
    const opener = event.target.closest('[data-lg-submenu]');
    if (!opener || !menu.opened || opener.nextElementSibling.childElementCount) return;
    if (event.type === 'keydown' && event.key !== (opener.matches(':dir(rtl)') ? 'ArrowLeft' : 'ArrowRight')) return;
    populate(opener.nextElementSibling, commands.get(opener).submenu());
  };
  panel.addEventListener('click', prepare, true);
  panel.addEventListener('keydown', prepare);
  const observer = new MutationObserver(() => {
    if (current && !current.model.valid()) menu.close({ immediate: true, restore: false });
  });
  list.addEventListener('glassbeforeopen', (event) => {
    if (event.detail.panel !== panel) return;
    // Finish a closing submenu before replacing its opener and back button.
    if (menu.visible) menu.close({ immediate: true, restore: false });
    const { source } = event.detail;
    const model = actionsFor(source);
    if (!model) return event.preventDefault();
    current = { source, model };
    model.button.setAttribute('aria-controls', panel.id);
    model.button.setAttribute('aria-expanded', 'true');
    panel.setAttribute('aria-label', model.button.getAttribute('aria-label'));
    populate(panel, model.items);
    observer.observe(list, { childList: true, subtree: true, attributeFilter: [
      'data-author', 'data-author-more', 'data-tag', 'data-more', 'data-group-card', 'data-more-group',
    ] });
  });
  list.addEventListener('glassclose', (event) => {
    if (event.detail.panel !== panel) return;
    observer.disconnect();
    current?.model.button.setAttribute('aria-expanded', 'false');
    current = null;
    commands.clear();
    panel.replaceChildren();
  });
  return menu;
}

// Keep pan and zoom inside each page. The shared strip spans the entire
// stage so both pictures pass behind the stationary glass sidebars.
function createGlassViewer(lib, els) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const viewport = document.createElement('div');
  viewport.className = 'glass-photo-viewport';
  const strip = document.createElement('div');
  strip.className = 'glass-photo-strip';
  els.lbImage.before(viewport);
  viewport.append(strip);
  // Hit-test two stationary strips in CSS. Moving the pointer should not
  // measure the stage or chase a photo that is itself moving.
  const edges = [-1, 1].map((step) => {
    const edge = document.createElement('button');
    edge.type = 'button';
    edge.className = 'glass-page-edge';
    edge.hidden = true;
    edge.tabIndex = -1;
    edge.dataset.glassPageStep = String(step);
    edge.setAttribute('aria-label', step < 0 ? '上一页' : '下一页');
    els.lbStage.append(edge);
    return edge;
  });
  // A video element with a src cannot be cloned without reloading it.
  // Save only the original, unbound player with its native attributes.
  const player = els.lbVideo.cloneNode(false);
  function makePage() {
    const page = document.createElement('div');
    page.className = 'glass-photo-page';
    page.append(els.lbImage, els.lbVideo, els.lbEmpty);
    strip.append(page);
    return page;
  }
  let page = makePage();
  // Sample the album's critically damped response (28 rad/s) once. Play it
  // on the compositor and use the actual finish event for held-key repeats.
  const duration = 375, intervals = 90;
  const curve = Array.from({ length: intervals + 1 }, (_, i) => {
    const t = 28 * (duration / 1000) * (i / intervals);
    return i === intervals ? 1 : +(1 - (1 + t) * Math.exp(-t)).toFixed(6);
  });
  const timing = { duration, easing: 'linear(' + curve.join(',') + ')', fill: 'both' };
  let current, slide;
  function stopSlide() {
    if (!slide) return;
    slide.motion?.cancel();
    slide.previous?.remove();
    if (slide.video) {
      slide.video.removeAttribute('src');
      slide.video.removeAttribute('poster');
      slide.video.load();
    }
    page.style.translate = '';
    slide = null;
  }
  const stop = () => {
    stopSlide();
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
  reduced.addEventListener('change', () => { if (slide?.motion) stopSlide(); });
  window.addEventListener('resize', () => {
    // The page list moves to a bottom tray at the compact breakpoint.
    // A distance measured before rotation would land on the wrong edge.
    if (slide?.motion) stopSlide();
    else if (slide) slide.photo = null;
  });
  function turn(horizontal, direction, fitted) {
    if (!direction || reduced.matches) return stop();
    if (!slide || slide.motion) {
      stop();
      slide = {};
      // Preserve the visible media in place and move only the unused slots
      // into the new page. Replaying a no-store image or video can refetch
      // the original. Navigating again before a load only changes the target.
      const { lbImage: image, lbVideo: video, lbEmpty: empty } = els;
      if (!video.hidden) {
        slide.video = video;
        video.pause();
        video.onloadeddata = video.onerror = null;
        video.removeAttribute('id');
        els.lbVideo = player.cloneNode(false);
      } else if (!empty.hidden) {
        // The regular empty panel owns a delegated click listener. Keep it
        // with the active page and leave its old contents inert.
        const previous = empty.cloneNode(false);
        previous.removeAttribute('id');
        previous.append(...empty.childNodes);
        page.append(previous);
      } else if (image.complete && image.naturalWidth && !image.hidden) {
        if (fitted) slide.photo = image;
        const next = document.createElement('img');
        next.alt = '';
        next.id = image.id;
        image.removeAttribute('id');
        image.onload = image.onerror = null;
        els.lbImage = next;
      }
      page.inert = true;
      slide.previous = page;
      page = makePage();
    }
    slide.horizontal = horizontal;
    slide.direction = Math.sign(direction);
    // Park a progressive image outside the viewport until it has a fit.
    page.style.translate = horizontal ? 'calc(100% + 16px) 0px' : '0px calc(100% + 16px)';
  }
  return {
    stop,
    turn,
    setPages(index, count) {
      for (const edge of edges) {
        edge.hidden = count <= 1;
        const next = index + Number(edge.dataset.glassPageStep);
        edge.setAttribute('aria-disabled', String(next < 0 || next >= count));
      }
    },
    get turning() { return !!slide; },
    loaded(fitted = false) {
      if (!slide || slide.motion) return;
      if (reduced.matches) return stopSlide();
      const active = slide;
      const { horizontal, direction, photo } = active;
      // Subtract only unused space shared by BOTH travelling edges. The
      // new image starts outside the window, the old one finishes outside,
      // and two portraits don't spend the middle of the turn off screen.
      // Zoomed pages, video and placeholders keep the entire page width.
      let gap = 16;
      if (horizontal && fitted && photo && !els.lbImage.hidden) {
        const stage = viewport.getBoundingClientRect();
        const old = photo.getBoundingClientRect();
        const parked = page.getBoundingClientRect();
        const next = els.lbImage.getBoundingClientRect();
        const trailing = direction > 0 ? stage.right - old.right : old.left - stage.left;
        const leading = direction > 0 ? next.left - parked.left : parked.right - next.right;
        gap -= Math.max(0, Math.min(trailing, leading));
      }
      const offset = (sign) => {
        const value = 'calc(' + (sign * 100) + '% + ' + (sign * gap) + 'px)';
        return horizontal ? value + ' 0px' : '0px ' + value;
      };
      page.style.translate = offset(direction);
      active.motion = strip.animate([{ translate: '0px 0px' }, { translate: offset(-direction) }], timing);
      const finish = () => { if (slide === active) stopSlide(); };
      active.motion.finished.then(finish, finish);
    },
    open(record, card, origin, area) {
      const frame = thumb(record, card);
      const image = frame?.querySelector('img');
      if (!origin || !image || els.lbImage.hidden || !record.hasImage) return stop();
      const bounds = { x: area.left, y: 0, width: area.width, height: area.height };
      const from = origin.time && performance.now() - origin.time < 180 ? origin : frame;
      follow(lib.transitionPhoto(image, els.lbImage, { from, bounds }), true);
    },
    close(record, card, page, fitted) {
      stopSlide();
      const frame = thumb(record, card);
      if (!frame || !fitted || page !== 0 || els.lbImage.hidden ||
          !els.lbImage.complete || !els.lbImage.naturalWidth) return stop();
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

// Use the same persistent material as a standalone glass panel. In
// particular the page strip owns all its children, including its :empty
// state. No generated background or button belongs in that list.
function mountGlassPanels(els) {
  for (const id of ['sideLeft', 'sideRight', 'lbPages', 'lbPanel', 'rdSide', 'rdShelf',
    'searchSuggest', 'filterSuggest']) {
    document.getElementById(id).dataset.lg = 'panel';
  }
  const icon = (path) => '<svg class="glass-side-symbol" aria-hidden="true" viewBox="0 0 24 24">' +
    '<path d="' + path + '"/></svg>';
  els.followsRefresh.querySelector('.af-icon').innerHTML = icon('M20 10a8 8 0 1 0-2 7.6M20 4v6h-6');
  els.tagSettingsToggle.innerHTML = icon('M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0');
  els.tagSettingsToggle.setAttribute('aria-controls', 'tagSettings');
  els.sideQuery.setAttribute('aria-controls', 'sideList');
  els.addAuthor.innerHTML = icon('M4 19v-1a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v1M13.5 7.2a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M19 7v6m-3-3h6') + '添加作者';
  els.dlAll.insertAdjacentHTML('afterbegin', icon('M12 3v12m-5-5 5 5 5-5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3'));
  // Both actions belong to the panel. Keep a single material underneath
  // and use the kit's form feedback (dlAll is picked up by applyGlassForm).
  els.addAuthor.classList.add('lg-action');
  // The underlying status counter can update at 10 Hz. Group the existing
  // nodes once and let the app continue patching the individual rows.
  const head = els.dlSummary.closest('section');
  head.classList.add('glass-download-summary');
  head.prepend(els.dlScope);
  const sync = els.syncStart.closest('section');
  const title = document.createElement('div');
  title.className = 'side-sub';
  title.textContent = '同步与抓取';
  sync.prepend(title);
  for (const rows of [els.dlQueueRows, els.dlEncodeRows]) rows.closest('section').classList.add('glass-queue');
  const meter = els.dlBarDone.parentElement;
  meter.setAttribute('role', 'progressbar');
  meter.setAttribute('aria-label', '已下载页数');
}

function mountGlassForms(lib, els) {
  const fields = new Map();
  mountGlassPanels(els);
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
  // The close button is a sibling of the inspector. Both need the nominal
  // radius, not the longer CSS shoulder that GlassPanel computes for its rim.
  const panel = { radius: 34 };
  document.documentElement.style.setProperty('--pv-panel-radius', panel.radius + 'px');
  // Suggestions are live results, not commands. Keep focus in the input
  // and let GlassPanel follow the same scroll box as its contents change.
  const suggestions = { radius: 24 };
  // The grid never slides under its docked sidebars. Keep rim reflections
  // and allow native frost when the same panels overlay a narrow viewport.
  const sidebar = { refraction: 0 };
  lib.enhance(document, { panel, byId: {
    sideLeft: sidebar, sideRight: sidebar,
    searchSuggest: suggestions, filterSuggest: suggestions, gridNotices: { radius: 24 },
  } });
  const segment = { activateOnSelect: true };
  const viewer = lib.enhance(els.lbPanel, {
    observe: true,
    segment,
    button: { theme: 'dark' },
    group: { contactOnly: true, theme: 'dark' },
  });
  function mountSegment(track) {
    // scan snapshots the options synchronously. Read each row's own
    // selection before its first layout, including compressed-only pages.
    track.classList.remove('seg');
    track.dataset.lg = 'segment';
    segment.selected = Math.max(0, [...track.children].findIndex((b) => b.classList.contains('on')));
    viewer.scan(track);
  }
  return {
    refreshField(node) { fields.get(node)?.refresh(); },
    showDownloadProgress(done, total, missing, dead) {
      const meter = els.dlBarDone.parentElement;
      const ratio = total > 0 ? Math.floor(done * 100 / total) : 0;
      meter.setAttribute('aria-valuenow', ratio);
      meter.setAttribute('aria-valuetext', `已下载 ${done} 页，共 ${total} 页`);
      els.dlSummary.innerHTML = `
        <div class="glass-totals"><strong>${done}</strong><span>/ ${total} 页</span><b>${ratio}%</b></div>
        <div class="glass-pending"><span>待下载 ${missing} 页</span><span>失效或取消 ${dead} 件</span></div>`;
    },
    applyForm: applyGlassForm,
    mountSeriesTabs(contents, series) {
      // Keep the sticky background outside the moving lens. Manga replaces
      // both buttons on navigation, the reader keeps them across books.
      const track = document.createElement('div');
      track.className = 'glass-series-tabs';
      track.setAttribute('role', 'group');
      track.setAttribute('aria-label', '作品导航');
      contents.before(track);
      track.append(contents, series);
      const segment = new lib.GlassSegment(track, { activateOnSelect: true });
      return {
        destroy() {
          segment.destroy();
          track.replaceWith(contents, series);
        },
      };
    },
    mountDetails(body) {
      body.classList.add('lg-ui');
      for (const button of body.querySelectorAll('.section-btn,.trans-icon')) {
        button.classList.add('lg-action');
        button.setAttribute('data-lg-compact', '');
        if (button.matches('.trans-icon')) button.setAttribute('aria-label', button.title);
      }
      const modes = body.querySelector('.trans-seg');
      if (modes) {
        modes.setAttribute('role', 'group');
        modes.setAttribute('aria-label', '简介显示方式');
        mountSegment(modes);
      }
    },
    mountMedia(box) {
      box.classList.add('lg-ui');
      const versions = box.querySelector('.media-seg');
      if (versions) {
        // A mouse comparison shouldn't steal the viewer's arrow keys.
        // Tab still focuses each option for keyboard selection.
        versions.addEventListener('mousedown', (event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          if (versions.contains(document.activeElement)) els.lightbox.focus({ preventScroll: true });
        });
        mountSegment(versions);
      }
      for (const row of box.querySelectorAll('.media-actions')) {
        row.classList.add('lg-ui', 'lg-toolbar');
        row.dataset.lg = 'group';
        for (const btn of row.querySelectorAll('button')) btn.dataset.lg = 'button';
        viewer.scan(row);
      }
    },
    syncMediaVersion(track) {
      const control = viewer.get(track);
      if (control) syncGlassSelection(control, 'on');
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

function syncGlassSelection(control, active) {
  const index = control.buttons.findIndex((el) => el.classList.contains(active));
  if (index >= 0 && index !== control.selected) control.select(index, { silent: true });
}

// The original page owns filters, account state and viewer preferences. Keep
// all input elements and event listeners attached to their original nodes.
function createGlassUI(els) {
  const lib = globalThis.LiquidGlassJS;
  if (!lib || !HTMLElement.prototype.showPopover ||
      new URLSearchParams(location.search).get('glass') === 'off') return null;

  // Check before moving native controls. A partial bundle or a missing sheet
  // must leave the classic DOM intact, including in an inlined offline file.
  const required = ['LiquidGlass', 'GlassPanel', 'GlassButton', 'GlassMenu', 'GlassPicker', 'GlassSearch',
    'GlassSegment', 'GlassSwitch', 'GlassSlider', 'GlassScrollEdge', 'enhance',
    'resolveTheme', 'setTheme', 'transitionPhoto'];
  if (required.some((name) => typeof lib[name] !== 'function') ||
      typeof lib.GlassGroup?.connect !== 'function' || !lib.buttonMaterial) return null;
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  if (styles.getPropertyValue('--pv-glass-ready').trim() !== '1' ||
      !styles.getPropertyValue('--lg-base-scale').trim() ||
      !CSS.supports('width', 'round(nearest, 10px, 1px)')) return null;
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
  // A single anchored panel stays out of both flex layout and the virtual
  // scroller. Keep the original controls and progress nodes across polls.
  const notices = document.createElement('section');
  notices.id = 'gridNotices';
  notices.dataset.lg = 'panel';
  notices.setAttribute('aria-label', '任务提示');
  els.pacerText.innerHTML = '<b>随机休息中</b><span class="left" role="timer" aria-label="剩余时间"></span>';
  notices.append(els.guardBanner, els.pacerBanner, els.convertBanner);
  grid.after(notices);
  if (!CSS.supports('position-anchor', '--pv-grid')) {
    const followGrid = () => {
      notices.style.left = grid.offsetLeft + 14 + 'px';
      notices.style.right = grid.parentElement.clientWidth - grid.offsetLeft - grid.offsetWidth + 14 + 'px';
    };
    new ResizeObserver(followGrid).observe(grid);
    followGrid();
  }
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
  const touchRows = matchMedia('(any-pointer: coarse), (hover: none)');
  // Keep the variable-height filters scrollable on short screens. The virtual
  // author/tag list needs a real viewport of its own even in landscape.
  const sideFilters = document.createElement('div');
  sideFilters.className = 'glass-side-filters';
  for (const child of [...els.sideLeft.children]) {
    if (child === els.sideList) break;
    if (child !== els.sideTabs) sideFilters.append(child);
  }
  sideFilters.prepend(els.sideQuery.parentElement);
  els.sideList.before(sideFilters);
  // Let the search field lift across the gap to the tabs when all filters
  // fit. A short drawer still needs a real scrolling area of its own.
  // Observe the rows too, since a new row need not resize a full viewport.
  const filterSize = new ResizeObserver(() => {
    sideFilters.toggleAttribute('data-fits', sideFilters.scrollHeight <= sideFilters.clientHeight);
  });
  filterSize.observe(sideFilters);
  for (const row of sideFilters.children) filterSize.observe(row);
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
    pacerTimer: els.pacerText.querySelector('[role=timer]'),
    tagBlur: bindGlassTagBlur(els.grid),
    account,
    compactSides: matchMedia('(max-width: 970px)'),
    // Match --pv-row-height for unseen author, tag and member rows. A group
    // includes its margins, plus padding and divider only while expanded.
    get sideHeights() {
      const row = touchRows.matches ? 44 : 40;
      return { row, member: row, group: row + 8, inset: 7 };
    },
    compactViewer,
    viewer: createGlassViewer(lib, els),
    bindCardMenu(groups, openRecord) { bindGlassCardMenu(lib, els.grid, groups, openRecord); },
    bindSideMenu(selector, actionsFor) { return bindGlassSideMenu(lib, els.sideList, selector, actionsFor); },
    // Keep the rating hues on paper backgrounds without recoloring images.
    ratingInk(hex, kind) {
      // Allow for the coloured selection wash under small author labels.
      if (kind === 'author') return `light-dark(color-mix(in srgb, ${hex} 38%, #10121c), color-mix(in srgb, ${hex} 63%, white))`;
      return `light-dark(color-mix(in srgb, ${hex} 47%, #10121c), ${hex})`;
    },
    mountScopes,
    refreshTabs() {
      syncGlassSelection(tabs, 'active');
      const hint = tabs.selected ? '搜索标签' : '搜索作者';
      els.sideQuery.placeholder = hint;
      els.sideQuery.setAttribute('aria-label', hint);
    },
    refreshSearch() { search.refresh(); },
    refreshSort() { sort.refresh(); },
    refreshSwitch(node) { switches.get(node)?.refresh(); },
    refreshOptions() {
      for (const control of switches.values()) control.refresh();
      slider.refresh();
      syncGlassSelection(ratios, 'on');
      if (view.opened) view.refresh();
    },
  };
}
