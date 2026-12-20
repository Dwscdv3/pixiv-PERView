/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { openDb } from '../src/db.mjs';
import { scanMediaFiles } from '../server/media-scan.mjs';
import {
  createNovelImages, novelContent, readReading, rememberImages, saveReading, writeAtomic,
} from '../server/novel-reader.mjs';
import { findInNovel, layoutNovel, parseNovel, preceding } from '../web/novel-markup.js';

test('章节、两种插图、分页、内外链、注音与三种文字装饰保留原文位置', () => {
  const text = '[chapter:开场][uploadedimage:7][pixivimage:8][pixivimage:9-2][newpage][jump:1]' +
    '[[jumpuri:地图 >https://example.invalid/a ]][jump: http://example.invalid ][[rb: 汐 > しお ]]' +
    '[b:粗][i:斜][[emphasismark:星>﹅]]末尾';
  const tokens = parseNovel(text);
  assert.deepEqual(tokens.map(t => t.type), [
    'chapter', 'image', 'image', 'image', 'newpage', 'jump', 'link', 'link', 'ruby',
    'bold', 'italic', 'emphasis', 'text',
  ]);
  assert.equal(tokens[1].source, 'upload');
  assert.equal(tokens[2].page, 0);
  assert.equal(tokens[3].page, 1);
  assert.equal(tokens[5].page, 1);
  assert.equal(tokens[6].href, 'https://example.invalid/a');
  assert.equal(tokens[7].href, 'http://example.invalid/');
  assert.equal(tokens[8].rt, 'しお');
  assert.equal(tokens[11].mark, '﹅');
  for (const token of tokens) assert.ok(text.slice(token.start).startsWith(token.raw ?? token.text));
});

test('不认识、截断、危险协议和非法页码都按文本保留，正文字面量不被解析成 HTML', () => {
  const text = '<script>1</script>[???][chapter:][jump:0][jump:javascript:alert(1)]' +
    '[[jumpuri:点击 >data:text/html,x]][[jumpuri:点击 >file:///test]][pixivimage:8-0]' +
    '[[emphasismark:test>abc]][[rb:缺少分隔]][b:截断';
  assert.deepEqual(parseNovel(text), [{ type: 'text', start: 0, text }]);
});

test('页码保留空页，图片只在同行归组，查找可跨文字样式但不含注音或链接地址', () => {
  const text = '[chapter:一]\n[uploadedimage:1]\n' +
    Array.from({ length: 5 }, (_, i) => '[pixivimage:' + (i + 1) + ']').join('  ') +
    '\n[newpage][newpage]\n[chapter:二]\nA[b:b][[rb:c > reading]] .* $ [[jumpuri:地图>https://example.invalid]]';
  const { pages, chapters, blocks } = layoutNovel(text);
  assert.equal(pages.length, 3);
  assert.equal(pages[1].blocks.length, 1);
  assert.deepEqual(blocks.filter(b => b.type === 'images').map(b => b.parts.length), [1, 5]);
  assert.equal(chapters[1].page, 3);
  assert.equal(preceding(pages, chapters[1].start), pages[2]);
  assert.equal(preceding(chapters, text.indexOf('A')), chapters[1]);
  assert.equal(findInNovel(blocks, 'abc')[0].block.page, 3);
  assert.equal(findInNovel(blocks, '.* $').length, 1);
  assert.equal(findInNovel(blocks, 'reading').length, 0);
  assert.equal(findInNovel(blocks, 'example').length, 0);
  assert.equal(findInNovel(blocks, '').length, 0);
  assert.equal(layoutNovel('').pages.length, 1);
});

test('只移除下载器抬头，保留缩进、空行和正文里的井号', () => {
  const header = '# 小说\r\n# 作者: 无\r\n# 作品: https://www.pixiv.net/novel/show.php?id=12\r\n# 字数: 42\r\n';
  const raw = '　第一段\n\n# 保留\n';
  assert.equal(novelContent('\uFEFF' + header + raw + '\n'), raw);
  assert.equal(novelContent('# title\r\n# next'), '# title\n# next');
});

test('同书进度写入按序完成，重开等待最后一次保存，另一本和失败重试不被阻塞', async () => {
  const browser = vm.createContext({});
  vm.runInContext(await fs.readFile(new URL('../web/novel-reader.js', import.meta.url), 'utf8'), browser);
  const queue = browser.createReadingQueue();
  const order = [];
  let release;
  const first = queue.write('1', async () => {
    await new Promise(resolve => { release = resolve; });
    order.push('1A');
    throw Error('offline');
  });
  const second = queue.write('1', async () => { order.push('1B'); });
  const reopen = queue.drain('1').then(() => order.push('reopen'));
  await queue.write('2', async () => { order.push('2'); });
  assert.deepEqual(order, ['2']);
  release();
  await assert.rejects(first, /offline/);
  await Promise.all([second, reopen]);
  assert.deepEqual(order, ['2', '1A', '1B', 'reopen']);
  assert.equal(queue.drain('1'), undefined);
});

test('分栏按字符矩形定位长段，双页以左页为起点，缩窄后保持目标字所在页', async () => {
  const browser = vm.createContext({
    matchMedia: () => ({ matches: true }),
    document: {
      createRange() {
        let start;
        return {
          setStart(node, offset) { start = offset; },
          setEnd() {},
          getClientRects: () => [{ left: Math.floor(start / 10) * 464 }],
        };
      },
    },
  });
  vm.runInContext(await fs.readFile(new URL('../web/novel-pages.js', import.meta.url), 'utf8'), browser);
  const body = { clientWidth: 1050, clientHeight: 720, dataset: {} };
  const paper = {};
  const viewport = { style: {}, parentElement: { style: { setProperty(key, value) { paper[key] = parseFloat(value); } } } };
  const article = { style: {}, scrollWidth: 5 * 464 - 64, getBoundingClientRect: () => ({ left: 0 }) };
  const options = { mode: 'book', spread: 'two', width: 400, effect: 'curl' };
  const blocks = [{
    start: 0, type: 'paragraph', runs: [{ start: 0, node: { length: 50 } }],
    el: { getClientRects: () => Array.from({ length: 5 }, (_, i) => ({ left: i * 464 })) },
  }];
  const book = browser.createNovelPages({ body, viewport, article, blocks, options, preceding });
  book.measure();
  assert.equal(book.count, 5);
  const ratio = (paper['--height'] + 2 * paper['--inset']) / (paper['--leaf'] + paper['--gutter']);
  assert.ok(Math.abs(ratio - Math.SQRT2) < .002);
  assert.equal(book.spread, 2);
  for (let i = 0; i < 5; i++) {
    assert.equal(book.startOf(i), 10 * i);
    assert.equal(book.pageAt(10 * i + 9), i);
  }
  book.show(34);
  assert.equal(book.left, 2);
  body.clientWidth = 500;
  book.measure();
  book.show(34);
  assert.equal(book.spread, 1);
  assert.equal(book.left, 3);
});

test('从四个页角翻动时字形方向保持正向，折痕两面重合，翻完后准确落在相邻纸面', async () => {
  const browser = vm.createContext({});
  vm.runInContext(await fs.readFile(new URL('../web/novel-curl.js', import.meta.url), 'utf8'), browser);
  for (const forward of [true, false]) {
    for (const grabY of [0, 707]) {
      for (const t of [0, .1, .5, .75, 1]) {
        const { front, back, matrix } = browser.pageFold(500, 707, forward, grabY, t);
        const [a, b, c, d, x, y] = matrix;
        assert.ok(Math.abs(a * d - b * c - 1) < 1e-9);
        assert.ok(a > 0 && d > 0);
        if (t === 1) {
          assert.equal(x, forward ? -500 : 500);
          assert.equal(Math.abs(y), 0);
        } else if (t > 0) {
          const joined = back.filter(([u, v]) => front.some(([i, j]) =>
            Math.abs(a * u + c * v + x - i) < 1e-6 && Math.abs(b * u + d * v + y - j) < 1e-6));
          assert.equal(joined.length, 2);
        }
      }
    }
  }
});

test('相同横向行程随指针高度改变折痕，两侧拖动均不拉开书脊', async () => {
  const browser = vm.createContext({});
  vm.runInContext(await fs.readFile(new URL('../web/novel-curl.js', import.meta.url), 'utf8'), browser);
  for (const forward of [true, false]) {
    const fold = dy => browser.pageFold(500, 708, forward, 354, .5, dy);
    assert.ok(fold(-170).y > fold(-60).y && fold(-60).y > 0);
    assert.ok(fold(170).y < fold(60).y && fold(60).y < 0);
    assert.equal(fold(0).y, 0);
    for (const dy of [-1800, -160, 160, 1800]) {
      for (const y of [0, 354, 708]) {
        for (const t of [0, .03, .6, .96, 1]) {
          const page = browser.pageFold(500, 708, forward, y, t, dy);
          const spine = forward ? 0 : 500;
          assert.ok(page.front.some(([u, v]) => u === spine && v === 0));
          assert.ok(page.front.some(([u, v]) => u === spine && v === 708));
          if (t === 0 || t === 1) assert.ok(Math.abs(page.y) + page.radius < 1e-8);
        }
      }
    }
  }
});

test('纸面按圆弧连续投影，靠近折痕的字压窄，文字基线上弯且正反面在卷边相接', async () => {
  const browser = vm.createContext({});
  vm.runInContext(await fs.readFile(new URL('../web/novel-curl.js', import.meta.url), 'utf8'), browser);
  // 先把书页点放入对应窄带，再应用与浏览器相同的齐次坐标投影。
  function project(band, x, y) {
    const [a, b, c, d, e, f] = band.source;
    const u = a * x + c * y + e;
    const v = b * x + d * y + f;
    const m = band.matrix;
    const w = m[3] * u + m[7] * v + m[15];
    return [(m[0] * u + m[4] * v + m[12]) / w, (m[1] * u + m[5] * v + m[13]) / w];
  }
  function same([x, y], [u, v]) {
    assert.ok(Math.hypot(x - u, y - v) < 1e-6);
  }
  for (const forward of [true, false]) {
    const fold = browser.pageFold(500, 708, forward, 354, .5, 0);
    const direction = forward ? -1 : 1;
    for (const reverse of [true, false]) {
      const { bands } = browser.curlSurface(fold, reverse);
      const step = fold.radius * Math.PI / (2 * bands.length);
      const x = i => 250 + direction * i * step;
      const edge = project(bands[0], 250, 100);
      assert.ok(edge[1] < 95);
      let lastWidth = 0;
      for (const [i, band] of bands.entries()) {
        const start = project(band, x(i), 100);
        const end = project(band, x(i + 1), 100);
        const width = (end[0] - start[0]) * direction;
        assert.ok(width > lastWidth && width <= step + 1e-6);
        lastWidth = width;
        if (i + 1 < bands.length) same(end, project(bands[i + 1], x(i + 1), 100));
        else same(end, [x(i + 1), 100]);
      }
    }
    const tilted = browser.pageFold(500, 708, forward, 280, .56, -110);
    const face = browser.curlSurface(tilted, false).bands[0];
    const back = browser.curlSurface(tilted, true).bands[0];
    const [a, b, c, d, e, f] = tilted.matrix;
    for (const [x, y] of tilted.front.filter(([u]) => u > 0 && u < 500)) {
      const [u, v] = project(back, 500 - x, y);
      same(project(face, x, y), [a * u + c * v + e, b * u + d * v + f]);
    }
  }
});

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'PERView-novel-'));
  const file = path.join(dir, 'fixture.db');
  const f = { dir, file, db: openDb(file, { create: true }) };
  t.after(async () => {
    f.db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return f;
}

test('v17 升级、失败回滚和重开，书签按账号与作品隔离，自动进度独立且不产生收藏', async t => {
  const f = await fixture(t);
  f.db.exec('DROP TABLE novel_marks; DROP TABLE novel_progress; DROP TABLE novel_images; PRAGMA user_version=17');
  assert.throws(() => openDb(f.file, { onUpgrade() { throw Error('interrupt'); } }), /interrupt/);
  assert.equal(f.db.prepare('PRAGMA user_version').get().user_version, 17);
  assert.equal(f.db.prepare("SELECT name FROM sqlite_master WHERE name='novel_marks'").get(), undefined);
  f.db.close();
  f.db = openDb(f.file);
  const write = change => saveReading(f.db, '1', '11', { uid: '1', position: 35, op: 'mark', ...change });
  const first = write({ note: '初读' }).marks[0];
  write({ position: 0 });
  write({ op: 'progress', position: 990, percent: 67 });
  assert.throws(() => write({ op: 'progress', percent: 101 }), /进度/);
  write({ note: '再读', updated: first.updated });
  assert.throws(() => write({ op: 'delete', updated: first.updated }), /已变更/);
  assert.throws(() => write({ uid: '2', op: 'progress' }), /账号/);
  assert.throws(() => write({ position: -1 }), /位置/);
  assert.throws(() => write({ note: '字'.repeat(241) }), /参数/);
  f.db.close();
  f.db = openDb(f.file);
  assert.equal(f.db.prepare('PRAGMA user_version').get().user_version, 19);
  assert.equal(f.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.equal(f.db.prepare('SELECT count(*) n FROM bookmarks').get().n, 0);
  const { position, percent, marks } = readReading(f.db, '1', '11');
  assert.equal(position, 990);
  assert.equal(percent, 67);
  assert.deepEqual(marks.map(m => [m.position, m.note]), [[0, ''], [35, '再读']]);
  assert.equal(readReading(f.db, '2', '11').marks.length, 0);
  assert.equal(readReading(f.db, '1', '12').position, 0);
  assert.equal(write({ op: 'delete', updated: marks[1].updated }).marks.length, 1);
});

test('v18 位置书签原样升级，选区终点重开和编辑后保留，不接受无效选区', async t => {
  const f = await fixture(t);
  f.db.exec("ALTER TABLE novel_marks DROP COLUMN end_position; DROP TABLE series_works; DROP TABLE series_pages;" +
    "INSERT INTO novel_marks VALUES ('1','11',4,'旧书签',18); PRAGMA user_version=18");
  f.db.close();
  f.db = openDb(f.file);
  assert.equal(readReading(f.db, '1', '11').marks[0].end, null);
  const write = change => saveReading(f.db, '1', '11', { uid: '1', op: 'mark', position: 4, updated: 18, ...change });
  for (const end of [0, 4, 7.1, '8']) assert.throws(() => write({ end }), /选区/);
  const { updated } = write({ end: 12 }).marks[0];
  write({ note: '选中的原文', updated });
  f.db.close();
  f.db = openDb(f.file);
  const mark = readReading(f.db, '1', '11').marks[0];
  assert.deepEqual([mark.position, mark.end, mark.note], [4, 12, '选中的原文']);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM series_pages').get().n, 0);
});

test('上传插图只记正文引用的可信地址，旧正文按需补映射，同图与详情各自去重，失败可重试', async t => {
  const { db, dir } = await fixture(t);
  const text = '[uploadedimage:1][uploadedimage:2][uploadedimage:3]';
  const file = path.join(dir, '12.txt');
  await writeAtomic(file, text);
  const images = {
    1: { origin: 'https://i.pximg.net/path/another.jpg' },
    2: { origin: 'https://i.pximg.net.example.invalid/x.jpg', preview: 'https://i.pximg.net/p.jpg' },
    3: { origin: 'https://i.pximg.net@localhost/a.jpg' },
    4: { origin: 'https://i.pximg.net/not-in-text.jpg' },
  };
  rememberImages(db, '10', text, images);
  rememberImages(db, '10', text, images);
  assert.deepEqual(db.prepare('SELECT url FROM novel_images WHERE pid=? ORDER BY image_id').all('10').map(r => r.url),
    [images[1].origin, images[2].preview]);
  let details = 0, downloads = 0, saved = 0;
  let fail = true;
  const store = createNovelImages({
    dir, database: () => db,
    async detail() {
      details++;
      await new Promise(resolve => setTimeout(resolve, 60));
      return { content: '不可覆盖原文', images };
    },
    async download(url) {
      assert.ok([images[1].origin, images[2].preview].includes(url));
      downloads++;
      if (fail && url === images[1].origin) return Buffer.from('<html>bad image</html>');
      return Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    },
    saved(bytes) { saved += bytes; },
  });
  assert.equal(await store.local('12', '1'), null);
  await assert.rejects(store.fetchImage('12', '4'), /未引用/);
  assert.equal(details, 0);
  assert.equal(downloads, 0);
  await Promise.all([
    assert.rejects(store.fetchImage('12', '1'), /格式/),
    store.fetchImage('12', '2'), store.fetchImage('12', '2'),
  ]);
  assert.deepEqual([details, downloads, saved], [1, 2, 16]);
  assert.equal(await store.local('12', '1'), null);
  fail = false;
  await store.fetchImage('12', '1');
  await store.fetchImage('12', '1');
  assert.equal((await store.local('12', '1')).type, 'png');
  assert.deepEqual([details, downloads, saved], [1, 3, 32]);
  assert.equal(await fs.readFile(file, 'utf8'), text);
  const captured = [];
  const scan = await scanMediaFiles({
    images: dir, originals: path.join(dir, 'orig'), thumbnails: path.join(dir, 'thumb'),
    capture(pid, item) { captured.push(path.basename(item.path)); },
  });
  assert.deepEqual(scan.illustrations.get('12'), { bytes: 32, files: 2 });
  assert.deepEqual(captured, ['12.txt']);
});
