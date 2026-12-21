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
  for (const name of ['LiquidGlass', 'GlassMenu', 'GlassSegment', 'GlassSwitch', 'GlassSearch', 'GlassPicker', 'GlassSlider', 'GlassScrollEdge']) {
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
  const action = { label: '操作', run: (record, page) => order.push(['action', record.pid, page]) };
  scope.bindGlassCardMenu({ GlassMenu }, grid, [[action]], (record, source) => {
    assert.equal(source, card);
    order.push(['open', record.pid]);
  });
  const [panel, preview] = document.body.children;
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
    defaultValue: '50',
    setAttribute(k, v) { this[k] = v; },
  });
  Object.defineProperty(slider, 'valueAsNumber', { get: () => Number(slider.value) });
  const reset = new EventTarget();
  const restore = new EventTarget();
  const hint = { textContent: '提示' };
  const field = {
    hidden: true,
    querySelector: (s) => ({ ['#glass'+kind]: slider, ['#glass'+kind+'Reset']: reset, ['#glass'+kind+'Hint']: hint })[s],
    querySelectorAll: () => [],
  };
  const root = { style: { setProperty(k, value) {
    assert.equal(k, kind === 'Blur' ? '--lg-blur-scale' : '--lg-tint');
    root.level = Number(value);
  } } };
  const context = browser({ localStorage, matchMedia: () => media });
  context.createGlassLevel({ GlassSlider: class { refresh() {} } }, root, field, restore, kind);
  assert.equal(field.hidden, false);
  return { root, slider, reset, restore, hint,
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
