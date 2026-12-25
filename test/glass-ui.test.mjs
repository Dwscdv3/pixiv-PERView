/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const read = (name) => readFileSync(new URL('../web/' + name, import.meta.url), 'utf8');
const scripts = [...read('index.html').matchAll(/<script src="([\w.-]+)\?v=\d+"><\/script>/g)].map((m) => m[1]);

function browser(globals = {}) {
  const context = vm.createContext({ URLSearchParams, ...globals });
  for (const file of scripts.slice(0, scripts.indexOf('app.js'))) {
    if (file === 'liquid-glass.js' || file === 'glass-ui.js') {
      vm.runInContext(read(file), context, { filename: file });
    }
  }
  return context;
}

test('玻璃外观可退出，缺少原生弹层或运行库时不改页面', () => {
  const context = browser({ location: { search: '?glass=off' }, HTMLElement: class { showPopover() {} } });
  for (const name of ['LiquidGlass', 'GlassPanel', 'GlassMenu', 'GlassSegment', 'GlassSwitch', 'GlassSearch', 'GlassPicker', 'GlassSlider', 'GlassScrollEdge']) {
    assert.equal(typeof context.LiquidGlassJS[name], 'function');
  }
  // 不提供 document 或后端，错误地访问它们会直接失败。
  assert.equal(context.createGlassUI(), null);
  context.location.search = '';
  context.HTMLElement = class {};
  assert.equal(context.createGlassUI(), null);
  context.LiquidGlassJS = null;
  assert.equal(context.createGlassUI(), null);
});

test('打开过滤条件不会立即收起自己的建议，Esc 只关闭当前列表，组合输入优先', () => {
  const source = read('app.js');
  const start = source.indexOf('const SEARCH_EDITOR =');
  const end = source.indexOf("els.sortMode.addEventListener('change'", start);
  assert.ok(start > 0 && end > start);
  const node = () => ({
    value: '', hidden: true, on: {}, shell: null,
    addEventListener(name, handler) { this.on[name] = handler; },
    focus() { document.activeElement = this; this.on.focus(); },
    contains(target) { return target === this || target?.shell === this; },
    closest(selector) { return selector === '.lg-search' ? this.shell : null; },
    select() {},
  });
  const document = node();
  const els = {
    search: node(), defaultFilter: node(), searchSuggest: node(), filterSuggest: node(),
    btnFilter: node(), filterEnabled: node(), filterPill: node(),
  };
  els.btnFilter.shell = els.filterPill;
  els.search.shell = node();
  vm.runInNewContext(source.slice(start, end), {
    els, document, glassUI: {}, settings: {}, saveSettings() {}, syncFilterUI() {}, escapeHtml: String,
  });
  els.defaultFilter.value = '-ty';
  els.btnFilter.on.click();
  document.on.click({ target: els.btnFilter });
  assert.equal(els.filterSuggest.hidden, false);
  assert.match(els.filterSuggest.innerHTML, /type:novel/);
  els.search.focus();
  assert.equal(els.filterSuggest.hidden, true);
  assert.equal(els.searchSuggest.hidden, false);
  document.on.click({ target: { shell: els.search.shell } });
  assert.equal(els.searchSuggest.hidden, false);
  let handled = 0;
  const escape = { key: 'Escape', preventDefault() { handled++; } };
  els.search.on.keydown({ ...escape, isComposing: true });
  assert.equal(handled, 0);
  assert.equal(els.searchSuggest.hidden, false);
  els.search.on.keydown(escape);
  assert.equal(els.searchSuggest.hidden, true);
  els.search.on.keydown(escape);
  assert.equal(handled, 1);
  els.search.focus();
  document.activeElement = els.searchSuggest;
  document.on.focusin({ target: els.searchSuggest });
  assert.equal(els.searchSuggest.hidden, false);
  els.searchSuggest.on.keydown({ ...escape, currentTarget: els.searchSuggest });
  assert.equal(handled, 2);
  assert.equal(document.activeElement, els.search);
  assert.equal(els.searchSuggest.hidden, true);
  els.defaultFilter.focus();
  document.on.focusin({ target: els.filterEnabled });
  assert.equal(els.filterSuggest.hidden, true);
  els.defaultFilter.focus();
  document.on.click({ target: {} });
  assert.equal(els.filterSuggest.hidden, true);
});

function appearance(localStorage) {
  const scheme = new EventTarget();
  const field = { hidden: true };
  scheme.closest = () => field;
  const media = new EventTarget();
  media.matches = false;
  const root = {
    dataset: {},
    closest() { return this; },
    setAttribute(key, value) {
      assert.equal(key, 'data-lg-theme');
      this.dataset.lgTheme = value;
    },
  };
  const context = browser({ localStorage, matchMedia: () => media });
  const lib = {
    ...context.LiquidGlassJS,
    GlassSegment: class {
      constructor(host, { selected }) { host.selected = selected; }
    },
  };
  context.createGlassAppearance(lib, root, scheme);
  assert.equal(field.hidden, false);
  return {
    initial: scheme.selected,
    colors: root.dataset,
    setDark(matches) {
      media.matches = matches;
      media.dispatchEvent(new Event('change'));
    },
    choose(index) {
      scheme.dispatchEvent(new CustomEvent('glassselect', { detail: { index } }));
    },
  };
}

test('跟随系统和手动指定外观互不覆盖，持久化只写自己的键', () => {
  const stored = new Map([['perview.liquid-glass.appearance.v1', 'invalid']]);
  const storage = { getItem: (key) => stored.get(key), setItem: (key, value) => stored.set(key, value) };
  const app = appearance(storage);
  assert.equal(app.initial, 0);
  assert.equal(app.colors.glassAppearance, 'light');
  app.setDark(true);
  assert.equal(app.colors.glassAppearance, 'dark');
  app.choose(1);
  app.setDark(false);
  app.setDark(true);
  assert.equal(app.colors.glassAppearance, 'light');
  assert.equal(appearance(storage).initial, 1);
  app.choose(2);
  app.choose(9);
  assert.deepEqual([...stored.entries()], [['perview.liquid-glass.appearance.v1', 'dark']]);
  assert.equal(appearance(storage).colors.glassAppearance, 'dark');
  app.choose(0);
  app.setDark(false);
  assert.equal(app.colors.glassAppearance, 'light');
});

test('不允许访问浏览器存储时可以临时切换外观', () => {
  const blocked = () => { throw new Error('storage unavailable'); };
  const app = appearance({ getItem: blocked, setItem: blocked });
  app.choose(2);
  assert.equal(app.colors.glassAppearance, 'dark');
  app.choose(1);
  assert.equal(app.colors.glassAppearance, 'light');
});


test('顶栏渐变独立调节、保存和复位，兼容旧的顶栏模式', () => {
  const name = 'perview.liquid-glass.edge.v1';
  const stored = new Map([[name, 'invalid'], ['perview.liquid-glass.blur.v1', '81']]);
  function setup(block = false) {
    const localStorage = {
      getItem(key) { if (block) throw new Error(); return stored.get(key); },
      setItem(key, value) { if (block) throw new Error(); stored.set(key, value); },
    };
    const context = browser({ localStorage });
    const reset = new EventTarget();
    const elements = {};
    for (const [kind, initial, max] of [['Blur', 4, 48], ['Dim', 40, 100]]) {
      const id = '#glassEdge' + kind;
      const input = elements[id] = Object.assign(new EventTarget(), {
        max, defaultValue: String(initial), value: String(initial), setAttribute(k, v) { this[k] = v; },
      });
      Object.defineProperty(input, 'valueAsNumber', { get() { return Number(input.value); } });
      elements[id + 'Reset'] = new EventTarget();
      elements[id + 'Value'] = { textContent: '' };
    }
    const panel = { hidden: true, querySelector: (selector) => elements[selector] };
    const seen = [];
    context.createGlassEdge({
      GlassScrollEdge: class {
        constructor(_host, config) {
          assert.equal(config.style, 'gradient');
          this.setGradient(config);
        }
        setGradient({ blur, dim }) { seen.push([blur, dim]); }
      },
      GlassSlider: class { refresh() {} },
    }, {}, {}, panel, reset);
    assert.equal(panel.hidden, false);
    return { seen, reset, elements, move(kind, value) {
      const input = elements['#glassEdge' + kind];
      input.value = String(value);
      input.dispatchEvent(new Event('input'));
      input.dispatchEvent(new Event('change'));
    } };
  }
  const first = setup();
  assert.deepEqual(first.seen[0], [4, 0.4]);
  first.move('Blur', 48);
  first.move('Dim', 100);
  assert.deepEqual(first.seen.at(-1), [48, 1]);
  first.move('Blur', 0);
  first.move('Dim', 37);
  const next = setup();
  assert.deepEqual(next.seen[0], [0, 0.37]);
  next.move('Blur', 16);
  assert.equal(next.elements['#glassEdgeBlurValue'].textContent, '16 px');
  next.elements['#glassEdgeDimReset'].dispatchEvent(new Event('click'));
  assert.deepEqual(next.seen.at(-1), [16, 0.4]);
  next.reset.dispatchEvent(new Event('click'));
  assert.deepEqual(setup().seen[0], [4, 0.4]);
  stored.delete('perview.liquid-glass.edge.blur.v2');
  stored.delete('perview.liquid-glass.edge.dim.v2');
  stored.set(name, 'blur');
  assert.deepEqual(setup().seen[0], [12, 0]);
  stored.set(name, 'off');
  assert.deepEqual(setup().seen[0], [0, 0]);
  stored.set(name, 'both');
  stored.set('perview.liquid-glass.edge.dim.v1', '32');
  assert.deepEqual(setup().seen[0], [12, 0.32]);
  const temporary = setup(true);
  temporary.move('Dim', 0);
  assert.deepEqual(temporary.seen.at(-1), [4, 0]);
  assert.equal(stored.get(name), 'both');
  assert.equal(stored.get('perview.liquid-glass.blur.v1'), '81');
});

test('长按只借用卡片像素，松手不执行命令，列表复用后不能操作旧作品', () => {
  class Element extends EventTarget {
    constructor(tag) {
      super();
      this.tag = tag;
      this.dataset = {};
      this.children = [];
    }
    append(...nodes) { this.children.push(...nodes); }
    setAttribute(key, value) { this[key] = value; }
    removeAttribute(key) { delete this[key]; }
    contains(el) { return this.children.includes(el); }
    getBoundingClientRect() { return { x: 2, y: 10, width: 300, height: 225 }; }
    getContext() { return { drawImage: (...args) => { this.drawn = args; } }; }
  }
  const document = { body: new Element('body'), createElement: (tag) => new Element(tag) };
  const scope = browser({
    document, performance, getComputedStyle: () => ({ borderTopLeftRadius: '22px' }),
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
  });
  const grid = new Element('section');
  const card = new Element('article');
  grid.append(card);
  card.isConnected = true;
  const image = { complete: true, naturalWidth: 640, naturalHeight: 480 };
  card.querySelector = (selector) => selector === '.frame img' ? image : null;
  card.dataset.pid = '42';
  const original = { pid: 42, title: '原有卡片' };
  card._record = original;
  let menu;
  const order = [];
  class GlassMenu {
    constructor(host, panel, options) {
      assert.equal(host, grid);
      assert.equal(options.slideToSelect, false);
      menu = this;
      Object.assign(this, { panel, options, visible: false });
    }
    close() {
      this.visible = false;
      grid.dispatchEvent(new CustomEvent('glassclose', { detail: { panel: this.panel } }));
    }
  }
  const action = { icon: 'copy', label: '复制 <PID>', run: (record, page) => order.push(['action', record.pid, page]) };
  scope.bindGlassCardMenu({ GlassMenu }, grid, [[action]], (record, source) => {
    assert.equal(source, card);
    order.push(['open', record.pid]);
  });
  const [panel, preview] = document.body.children;
  assert.equal(menu.options.previewMaxWidth, 640);
  assert.equal(menu.options.previewMaxHeight, 680);
  assert.equal(menu.options.radius, undefined);
  const [row] = panel.children;
  assert.match(row.innerHTML, /<svg[^>]+aria-hidden="true"/);
  assert.doesNotMatch(row.innerHTML, /<PID>/);
  assert.equal(row.children.at(-1).textContent, action.label);
  const surface = preview.children[0];
  const detail = { panel, source: card, preview };
  const show = () => {
    grid.dispatchEvent(new CustomEvent('glassbeforeopen', { detail }));
    menu.visible = true;
  };
  const activate = () => menu.options.onSelect({ trigger: card, item: panel.children[0] });
  const tap = () => grid.dispatchEvent(new CustomEvent('glasspreview', { detail }));
  show();
  assert.deepEqual(surface.drawn, [image, 0, 0, 640, 480]);
  assert.deepEqual(order, []);
  activate();
  assert.deepEqual(order, [['action', 42, 0]]);
  card._record = { ...original };
  activate();
  tap();
  assert.equal(order.length, 1);
  menu.close();
  assert.equal(surface.width, 0);
  assert.equal(preview['aria-label'], undefined);
  image.complete = false;
  show();
  assert.equal(surface.hidden, true);
  assert.equal(preview.children[1].textContent, original.title);
  tap();
  assert.equal(menu.visible, false);
  assert.deepEqual(order, [['action', 42, 0], ['open', 42]]);
});
function tint(localStorage, reduced = false, kind = 'Tint') {
  const media = new EventTarget();
  media.matches = reduced;
  const slider = Object.assign(new EventTarget(), {
    defaultValue: kind === 'Scale' ? '137.5' : '50',
    min: '100', max: '150', step: '2.5',
    setAttribute(k, v) { this[k] = v; },
  });
  Object.defineProperty(slider, 'valueAsNumber', { get: () => Number(slider.value) });
  const reset = new EventTarget();
  const restore = new EventTarget();
  const hint = { textContent: '提示' };
  const field = {
    hidden: true,
    querySelector: (s) => ({
      ['#glass'+kind]: slider, ['#glass'+kind+'Reset']: reset,
      ['#glass'+kind+'Hint']: hint, ['#glass'+kind+'Value']: hint,
    })[s],
    closest: () => ({ style: { removeProperty() {} } }),
    querySelectorAll: () => [],
  };
  const root = { style: { setProperty(k, value) {
    assert.equal(k, { Blur: '--lg-blur-scale', Tint: '--lg-tint', Scale: '--lg-scale' }[kind]);
    root.level = Number(value);
  } } };
  let pending;
  const context = browser({
    localStorage, matchMedia: () => media,
    requestAnimationFrame(fn) { pending = fn; return 1; },
    cancelAnimationFrame() { pending = undefined; },
  });
  context.createGlassLevel({ GlassSlider: class { refresh() {} } }, root, field, restore, kind);
  assert.equal(field.hidden, false);
  return { root, slider, reset, restore, hint,
    frame() { const callback = pending; pending = undefined; callback?.(); },
    preview(value) {
      slider.value = String(value);
      slider.dispatchEvent(new Event('input'));
    },
    commit() { slider.dispatchEvent(new Event('change')); },
    reduce(value) {
      media.matches = value;
      media.dispatchEvent(new Event('change'));
    },
  };
}

test('通透度拖动只预览，提交与重置只改本地色调偏好', () => {
  const key = 'perview.liquid-glass.tint.v1';
  const values = new Map([['paper', 'warm']]);
  const storage = { getItem: k => values.get(k), setItem: (k, v) => values.set(k, v) };
  const t = tint(storage);
  assert.equal(t.root.level, .5);
  assert.equal(t.reset.disabled, true);
  t.preview(17);
  assert.equal(t.root.level, .17);
  assert.equal(t.reset.disabled, false);
  assert.match(t.slider['aria-valuetext'], /通透/);
  t.preview(0);
  assert.equal(t.root.level, 0);
  assert.equal(values.has(key), false);
  t.commit();
  assert.deepEqual([...values], [['paper', 'warm'], [key, '0']]);
  assert.equal(tint(storage).root.level, 0);
  t.preview(100);
  t.commit();
  assert.equal(tint(storage).root.level, 1);
  t.reset.dispatchEvent(new Event('click'));
  assert.equal(t.slider.value, '50');
  assert.equal(values.get(key), '50');
  t.preview(81);
  t.commit();
  t.restore.dispatchEvent(new Event('click'));
  assert.equal(tint(storage).root.level, .5);
});

test('强制降低透明度时保留原偏好，离开该模式后恢复', () => {
  const t = tint({ getItem: () => '32', setItem: assert.fail }, true);
  assert.equal(t.slider.disabled, true);
  assert.equal(t.root.level, 1);
  assert.match(t.hint.textContent, /系统/);
  t.restore.dispatchEvent(new Event('click'));
  t.reduce(false);
  assert.equal(t.root.level, .32);
  assert.equal(t.slider.value, '32');
  assert.equal(t.slider.disabled, false);
  assert.equal(t.hint.textContent, '提示');
  t.reduce(true);
  assert.equal(t.root.level, 1);
});

test('通透度忽略无效存储，隐私模式仍可调节', () => {
  for (const value of [null, '', '100.1', '-1', '01', 'abc', '101', ' ', '99%']) {
    assert.equal(tint({ getItem: () => value }).root.level, .5);
  }
  const blocked = () => { throw Error('unavailable'); };
  const t = tint({ getItem: blocked, setItem: blocked });
  t.preview(94);
  t.commit();
  assert.equal(t.root.level, .94);
});

test('模糊和通透度独立保存，清晰端关闭模糊，增强对比度时保留选择', () => {
  const saved = new Map();
  const storage = { getItem: (k) => saved.get(k), setItem: (k, v) => saved.set(k, v) };
  const color = tint(storage);
  const blur = tint(storage, false, 'Blur');
  assert.equal(blur.root.level, 1);
  color.preview(19);
  color.commit();
  blur.preview(0);
  assert.equal(blur.root.level, 0);
  assert.equal(saved.size, 1);
  blur.commit();
  assert.equal(saved.get('perview.liquid-glass.blur.v1'), '0');
  assert.equal(tint(storage, false, 'Blur').root.level, 0);
  blur.preview(100);
  blur.commit();
  assert.equal(blur.root.level, 2);
  blur.reduce(true);
  assert.equal(blur.root.level, 0);
  assert.equal(blur.slider.disabled, true);
  blur.reduce(false);
  assert.equal(blur.root.level, 2);
  blur.reset.dispatchEvent(new Event('click'));
  assert.equal(blur.root.level, 1);
  assert.equal(tint(storage).root.level, .19);
});

test('控件缩放按帧预览，松手才写入，重置取消待处理帧，不与通透度和网格设置混用', () => {
  const key = 'perview.liquid-glass.scale.v1';
  const saved = new Map([['cardWidth', 210]]);
  const storage = { getItem: (k) => saved.get(k), setItem: (k, v) => saved.set(k, v) };
  const control = tint(storage, true, 'Scale');
  assert.equal(control.root.level, 1.375);
  control.preview(105);
  control.preview(112.5);
  assert.equal(control.root.level, 1.375);
  assert.equal(control.hint.textContent, '112.5%');
  control.frame();
  assert.equal(control.root.level, 1.125);
  assert.equal(saved.size, 1);
  control.commit();
  assert.equal(saved.get(key), '112.5');
  assert.equal(tint(storage, false, 'Scale').root.level, 1.125);
  for (const [value, button] of [[100, control.reset], [150, control.restore]]) {
    control.preview(value);
    button.dispatchEvent(new Event('click'));
    control.frame();
    assert.equal(control.root.level, 1.375);
    assert.equal(control.slider['aria-valuetext'], '137.5%');
    assert.equal(saved.get(key), '137.5');
  }
  for (const bad of ['-1', '99', '104', '152.5', 'NaN', 'Infinity', '']) {
    saved.set(key, bad);
    assert.equal(tint(storage, false, 'Scale').root.level, 1.375);
  }
  const blocked = tint({}, false, 'Scale');
  blocked.preview(150);
  blocked.commit();
  assert.equal(blocked.root.level, 1.5);
  assert.equal(saved.get('cardWidth'), 210);
});

test('封面标签共用窄带，换行和单张卡片上浮不改变相对坐标', () => {
  const { glassTagStrip } = browser({ getComputedStyle: () => ({ borderTopLeftRadius: '6px' }) });
  const box = (left, top, width, height) => ({
    getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }),
  });
  const card = (x, y, labels) => ({
    ...box(x, y, 150, 120),
    querySelectorAll: () => labels.map(([dx, dy, w]) => box(x + dx, y + dy, w, 19)),
  });
  const row = (y, lift = 0) => ({
    ...box(14, y, 312, 120),
    children: [
      card(14, y, [[10, 70.5, 42], [10, 92, 61]]),
      card(176, y - lift, [[12, 92, 43]]),
    ],
  });
  const strip = glassTagStrip(row(42));
  assert.deepEqual({ ...glassTagStrip(row(-713, 2)) }, { ...strip });
  assert.equal(strip.y, 70);
  assert.equal(strip.height, 41);
  const svg = decodeURIComponent(strip.mask);
  assert.match(svg, /viewBox="0 0 312 41"/);
  assert.equal(svg.match(/<rect /g).length, 3);
  assert.match(svg, /<rect x="10" y="0\.5" width="42" height="19" rx="6"/);
  assert.match(svg, /<rect x="174" y="22" width="43" height="19" rx="6"/);

  // 标签溢出短封面时，不把这一行以外的内容纳入模糊范围。
  const clipped = row(0);
  clipped.children[0] = card(14, 0, [[10, -1, 80]]);
  assert.equal(glassTagStrip(clipped), null);
  assert.equal(glassTagStrip({ ...row(0), children: [] }), null);
});

test('不支持遮罩时沿用逐个标签的 CSS，不建立尺寸监听', () => {
  const { bindGlassTagBlur } = browser({ CSS: { supports: () => false } });
  assert.equal(bindGlassTagBlur({}), undefined);
});
