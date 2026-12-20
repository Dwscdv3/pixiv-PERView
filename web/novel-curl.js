/*
 * Copyright (C) 2026 静瑶 (Dwscdv3)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// 用抓取点和指针连线的垂直平分线确定折痕。靠近书脊或刚起页时逐渐
// 降低倾角，让整条装订边留在原地，鼠标跨过纸张中线时也不会突然换角。
function pageFold(width, height, forward, grabY, progress, dy = 0) {
  const side = forward ? 1 : -1;
  const travel = width * progress;
  const rest = width - travel;
  const natural = .38 * (2 * grabY / height - 1) * (1 - progress) ** 1.45;
  const pull = natural - dy / Math.max(2 * travel, width * .12);
  const span = (pull >= 0 ? height - grabY : grabY) + 1;
  const limit = Math.min(.65, rest / (span + travel * .65), 1.6 * travel / span);
  const slope = limit > 0 ? limit * Math.tanh(pull / limit) : 0;
  const cos = 1 / Math.hypot(1, slope);
  const x = side * cos;
  const y = slope * cos;
  const tip = forward ? width : 0;
  const line = tip - side * travel * (1 + slope * slope);
  const distance = (u, v) => (u - line) * x + (v - grabY) * y;
  const corners = [[0, 0], [width, 0], [width, height], [0, height]];
  const front = cutPaper(corners, distance);
  const back = cutPaper(corners, (u, v) => -distance(u, v)).map(([u, v]) => [width - u, v]);

  // 背面用下一页的正向排版，折叠映射和两面相反的横坐标互相抵消。
  const shift = 2 * distance(width, 0);
  const c = 1 - 2 * y * y;
  const s = 2 * x * y;
  const lift = Math.sin(Math.PI * progress);
  return {
    width, height, front, back, x, y, lift,
    radius: width * (.16 + .035 * Math.abs(slope)) * lift,
    matrix: [c, s, -s, c, width - shift * x, -shift * y],
    // 两个纸面共用折痕上的同一个透视中心。
    center: [line - side * slope * (height * .44 - grabY), height * .44],
  };
}

function cutPaper(points, distance) {
  const result = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const d = distance(...a);
    const next = distance(...b);
    if (d <= 0) result.push(a);
    if (d * next < 0) {
      const ratio = d / (d - next);
      result.push([a[0] + ratio * (b[0] - a[0]), a[1] + ratio * (b[1] - a[1])]);
    }
  }
  return result;
}

// 折痕两侧各用四分之一圆柱。沿纸面从折痕向外量弧长，先投到圆弧上，
// 再按纸面高度做透视。靠近折痕的字就会自然压窄，整行字也会弯曲。
const CURL_BANDS = 10;
function curlSurface(fold, reverse) {
  const { width, height, radius, center } = fold;
  const paper = reverse ? fold.back : fold.front;
  const cx = reverse ? width - center[0] : center[0];
  const cy = center[1];
  // n 垂直于折痕，t 沿折痕。每条窄带只需绘制弧长所占的小块矩形。
  const nx = -fold.x;
  const ny = reverse ? fold.y : -fold.y;
  const tx = -ny;
  const ty = nx;
  const offset = -cx * nx - cy * ny;
  const top = Math.min(0, tx * width) + Math.min(0, ty * height);
  const centerY = tx * cx + ty * cy - top;
  const reach = radius * Math.PI / 2;
  const bands = [];

  function section(i) {
    const cos = Math.cos(i * Math.PI / (2 * CURL_BANDS));
    // 高度在平坦端以零斜率接回正文。齐次坐标 w = 1 - 高度 / 视距。
    return { x: reach - radius * cos, w: 1 - radius * cos * cos / (width * 3.8) };
  }
  if (paper.length >= 3 && radius > .5) {
    const length = reach / CURL_BANDS;
    let a = section(0);
    for (let i = 0; i < CURL_BANDS; i++) {
      const b = section(i + 1);
      const scale = (b.x - a.x) / length;
      const dw = (b.w - a.w) / length;
      bands.push({
        // 稍微多铺一点，由下一带覆盖裁切抗锯齿留下的接缝。
        width: length + Math.min(length, 1.4 / scale),
        // 先把原排版旋转到窄带内，再把截面投回书页上的坐标。
        source: [nx, tx, ny, ty, offset - i * length, -top],
        matrix: [
          nx * scale + cx * dw, ny * scale + cy * dw, 0, dw,
          tx, ty, 0, 0,
          0, 0, 1, 0,
          cx * a.w + nx * a.x - tx * centerY,
          cy * a.w + ny * a.x - ty * centerY,
          0, a.w,
        ],
      });
      a = b;
    }
  }
  const beyond = edge => cutPaper(paper, (u, v) => edge - (nx * u + ny * v + offset));
  return {
    flat: bands.length ? beyond(reach) : paper,
    shadow: reverse ? beyond(reach - radius) : null,
    bands, angle: Math.atan2(nx, -ny),
    crease: -offset - Math.min(0, nx * width) - Math.min(0, ny * height),
  };
}

function createPageCurl({ binding, width, height, double, forward, grabY, front, back, under }) {
  const origin = double && forward ? width : 0;
  const stage = document.createElement('div');
  stage.className = 'rd-flip';
  stage.inert = true;
  stage.setAttribute('aria-hidden', 'true');
  function leaf(parent, offset) {
    const sheet = document.createElement('div');
    sheet.className = 'rd-leaf';
    sheet.style.left = offset + 'px';
    sheet.style.width = width + 'px';
    parent.append(sheet);
    return sheet;
  }
  if (under) {
    const stationary = leaf(stage, width - origin);
    stationary.classList.add('rd-stationary');
    stationary.append(under);
  }
  const fixed = leaf(stage, origin);
  const moving = leaf(stage, origin);
  moving.classList.add('rd-turn-back');

  // 只给纸背轮廓投影，避免对整组变形文字逐帧做模糊合成。
  const shadow = document.createElement('div');
  shadow.className = 'rd-turn-shadow';
  shadow.style.filter = 'blur(' + width * .024 + 'px)';
  moving.append(shadow);
  function clip(points) {
    if (points.length < 3) return 'inset(100%)';
    return 'polygon(' + points.map(([x, y]) => x + 'px ' + y + 'px').join(',') + ')';
  }

  // 翻动时只更新裁切和投影，不重新分行。窄带外部裁切避免为每个截面
  // 合成一整页大小的图层，纸面原有的文字、注音和插图一起变形。
  stage.style.setProperty('--sheet-width', width + 'px');
  stage.style.setProperty('--sheet-height', height + 'px');
  function surface(sheet, content, reverse) {
    function paper(parent, node) {
      const el = document.createElement('div');
      el.className = 'rd-curl-band';
      el.append(node);
      parent.append(el);
      return el;
    }
    const strips = Array.from({ length: CURL_BANDS }, () => {
      const strip = document.createElement('div');
      strip.className = 'rd-roll';
      strip.style.height = Math.ceil(Math.hypot(width, height)) + 'px';
      sheet.append(strip);
      return { strip, ink: paper(strip, content.cloneNode(true)) };
    });
    const flat = paper(sheet, content);
    return fold => {
      const { angle, crease, bands, flat: rest, shadow: outline } = curlSurface(fold, reverse);
      sheet.style.setProperty('--angle', angle + 'rad');
      sheet.style.setProperty('--crease', crease + 'px');
      sheet.style.setProperty('--radius', Math.max(1, fold.radius) + 'px');
      for (let i = 0; i < strips.length; i++) {
        const { strip, ink } = strips[i];
        const band = bands[i];
        strip.hidden = !band;
        if (!band) continue;
        strip.style.width = band.width + 'px';
        ink.style.transform = 'matrix(' + band.source.join(',') + ')';
        strip.style.transform = 'matrix3d(' + band.matrix.join(',') + ')';
      }
      flat.style.clipPath = clip(rest);
      if (reverse) shadow.style.setProperty('--outline', clip(outline));
    };
  }

  const drawFront = surface(fixed, front, false);
  const drawBack = surface(moving, back, true);
  binding.append(stage);
  let frame;
  let progress = 0;
  let vertical = 0;

  function draw(t, dy = 0) {
    progress = t;
    vertical = dy;
    const fold = pageFold(width, height, forward, grabY, t, dy);
    drawFront(fold);
    drawBack(fold);
    moving.style.transform = 'matrix(' + fold.matrix.join(',') + ')';
    const shade = fold.radius * .14;
    shadow.style.opacity = .34 * fold.lift;
    shadow.style.transform = 'translate(' + (fold.x * shade) + 'px,' + ((.24 - fold.y) * shade) + 'px)';
  }

  function finish(commit, done) {
    let last = performance.now();
    let elapsed = 0;
    const from = progress;
    const dy = vertical;
    const to = commit ? 1 : 0;
    const duration = Math.max(100, Math.abs(to - from) * (commit ? 560 : 340));
    function tick(now) {
      // 首次合成或掉帧时限制单帧行程，避免直接跳过整段卷曲。
      elapsed += Math.max(0, Math.min(48, now - last));
      last = now;
      const t = Math.min(1, elapsed / duration);
      const eased = from === 0 ? t * t * (3 - 2 * t) : 1 - (1 - t) ** 3;
      draw(from + eased * (to - from), dy * (1 - eased));
      if (t < 1) frame = requestAnimationFrame(tick);
      else done();
    }
    tick(last);
  }
  return { draw, finish, remove() { cancelAnimationFrame(frame); stage.remove(); } };
}
