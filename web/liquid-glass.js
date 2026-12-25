/* LiquidGlass.js · browser runtime for the experimental 色廊 UI.
 * Rebuild with tools/export-perview.mjs in the LiquidGlass.js workspace.
 */
var LiquidGlassJS = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // src/liquid-glass.js
  var liquid_glass_exports = {};
  __export(liquid_glass_exports, {
    GlassButton: () => GlassButton,
    GlassCalendar: () => GlassCalendar,
    GlassCaret: () => GlassCaret,
    GlassCollapse: () => GlassCollapse,
    GlassColorWell: () => GlassColorWell,
    GlassDialog: () => GlassDialog,
    GlassEditMenu: () => GlassEditMenu,
    GlassGroup: () => GlassGroup,
    GlassList: () => GlassList,
    GlassMenu: () => GlassMenu,
    GlassNavigation: () => GlassNavigation,
    GlassPanel: () => GlassPanel,
    GlassPhotoViewer: () => GlassPhotoViewer,
    GlassPicker: () => GlassPicker,
    GlassScroll: () => GlassScroll,
    GlassScrollEdge: () => GlassScrollEdge,
    GlassSearch: () => GlassSearch,
    GlassSegment: () => GlassSegment,
    GlassSidebar: () => GlassSidebar,
    GlassSlider: () => GlassSlider,
    GlassStepper: () => GlassStepper,
    GlassSwitch: () => GlassSwitch,
    GlassTabBar: () => GlassTabBar,
    GlassTabs: () => GlassTabs,
    GlassToolbar: () => GlassToolbar,
    GlassWheel: () => GlassWheel,
    LiquidGlass: () => LiquidGlass,
    buttonMaterial: () => buttonMaterial,
    controlFor: () => controlFor,
    cornerGeometry: () => cornerGeometry,
    defaults: () => defaults,
    enhance: () => enhance,
    glassFor: () => glassFor,
    prewarmGlass: () => prewarmGlass,
    resolveTheme: () => resolveTheme,
    setTheme: () => setTheme,
    transitionPhoto: () => transitionPhoto
  });

  // src/optics.js
  var clamp = (x, low, high) => Math.max(low, Math.min(x, high));
  function bend(t, ior = 1.5) {
    const s = (1 - clamp(t, 0, 1) ** 2) ** 1.5;
    const height = Math.sqrt(1 - s * s);
    return (0.78 + 0.22 * height) * Math.tan(Math.asin(s) - Math.asin(s / ior));
  }
  function fieldAt(x, y, width, height, radius, power = 2) {
    return sampleField({}, x, y, width, height, radius, power);
  }
  function sampleField(out, x, y, width, height, radius, power = 2) {
    const u = x - width / 2, v = y - height / 2;
    const a = Math.abs(u) - width / 2 + radius, b = Math.abs(v) - height / 2 + radius;
    const ax = Math.max(0, a), ay = Math.max(0, b);
    if (power !== 2 && ax && ay) {
      const norm = (ax ** power + ay ** power) ** (1 / power);
      const gx = (ax / norm) ** (power - 1), gy = (ay / norm) ** (power - 1);
      const inv = 1 / Math.sqrt(gx * gx + gy * gy);
      out.d = (radius - norm) * inv;
      out.nx = Math.sign(u) * gx * inv;
      out.ny = Math.sign(v) * gy * inv;
      return out;
    }
    const len = Math.sqrt(ax * ax + ay * ay);
    const nx = len ? ax / len : +(a > b);
    const ny = len ? ay / len : +(a <= b);
    out.d = radius - len - Math.min(0, Math.max(a, b));
    out.nx = Math.sign(u) * nx;
    out.ny = Math.sign(v) * ny;
    return out;
  }
  function rim(d, nx, ny, dark = false, panel = false, crest = 1) {
    if (dark) {
      const facing = Math.min(1, Math.abs(nx + ny) * Math.SQRT1_2);
      const shoulder = panel && crest * (7e-3 + 0.182 * facing) * Math.exp(-(((d - 0.48) / 0.44) ** 2));
      if (+panel === 1) return shoulder;
      const t = (d - 0.31) / (d < 0.31 ? 0.39 : 0.625);
      const button = crest * (7e-3 + 0.185 * facing) * Math.exp(-t * t);
      return panel ? button + (shoulder - button) * panel : button;
    }
    const dot = -0.54 * nx - 0.842 * ny;
    const light = Math.pow(Math.abs(dot), 2.6) * (dot > 0 ? 1 : 0.82);
    const line = Math.exp(-(((d - 0.87) / (0.5 + 0.65 * light)) ** 2));
    const halo = Math.exp(-d * 0.43);
    return clamp(crest * (0.17 + 0.74 * light) * line + (0.045 + 0.15 * light) * halo, 0, 1);
  }
  function rimSample(d, nx, ny, dark, panel, crest, scale, aa) {
    if (d >= 14 * scale) return 0;
    if (!aa || !dark) return rim(Math.max(0, d) / scale, nx, ny, dark, panel, crest);
    const a = Math.max(0, d - 0.81 * aa) / scale;
    const b = Math.max(0, d - 0.09 * aa) / scale;
    return 0.5 * (rim(a, nx, ny, dark, panel, crest) + rim(b, nx, ny, dark, panel, crest));
  }
  var neutralRimLimit = (scale, aa) => 2 * scale + 0.81 * aa;
  function selectorOffset(t) {
    const x = clamp(t, 0, 1);
    return x * (1 - x * x) ** 2;
  }
  function menuOffset(d, width, depth = 16.25) {
    const span = Math.min(depth, width / 2);
    return (1 - clamp(d / span, 0, 1)) ** 2;
  }
  var cache = /* @__PURE__ */ new Map();
  var characters = 0;
  var lut = Float32Array.from({ length: 1025 }, (_, i) => bend(i / 1024));
  function writeVector(map, i, dx, dy) {
    const y = Math.round(127.5 - dy);
    const x = 127.5 - dx;
    map[i] = map[i + 1] = map[i + 2] = y;
    map[i + 3] = Math.abs(dy) < 0.5 ? clamp(2 * Math.round(x * 0.5), 2, 254) : Math.max(2, Math.round(x));
  }
  function paintMaps(map, mask, width, height, w, h, r, bezel, held = false, power = 2, frost, style = {}) {
    const { neutralRim = style.dark, field, coverage, pull, rimScale = 1, rimAA = 0 } = style;
    const span = style.ray ? Math.max(w, h) : Math.max(r, bezel, 14, pull ? style.depth ?? 16.25 : 0);
    const cols = field ? width : Math.min(Math.ceil(width / 2), Math.ceil(span * width / w) + 1);
    const rows = field ? height : Math.min(Math.ceil(height / 2), Math.ceil(span * height / h) + 1);
    const terms = !field && !style.ray && power > 2 && r <= Math.min(w, h) / 2 ? new Float64Array(cols * 2) : null;
    if (terms) {
      for (let x = 0; x < cols; x++) {
        const px2 = (x + 0.5) * w / width;
        const ax = Math.max(0, Math.abs(px2 - w / 2) - w / 2 + r);
        terms[2 * x] = ax ** power;
        terms[2 * x + 1] = ax ** (power - 1);
      }
    }
    const vector32 = map && new Uint32Array(map.buffer, map.byteOffset, width * height);
    const mask32 = mask && new Uint32Array(mask.buffer, mask.byteOffset, width * height);
    const frost32 = frost && new Uint32Array(frost.buffer, frost.byteOffset, width * height);
    const out = { d: 0, nx: 0, ny: 0 };
    const core = style.coreStart == null ? 0.5 : style.coreStart * bezel;
    const ramp3 = style.coreStart == null ? Math.max(7, bezel * 0.46) : 0.18 * bezel;
    function put(index, dx, dy, gloss, blur) {
      const i = index * 4;
      if (map) writeVector(map, i, dx, dy);
      if (mask) mask[i + 3] = gloss;
      if (frost) frost[i + 3] = blur;
    }
    const rimLimit = neutralRim && !held && !style.droplet ? neutralRimLimit(rimScale, rimAA) : 14 * rimScale;
    function light(d, nx, ny, alpha) {
      if (!mask || d >= rimLimit) return 0;
      if (style.droplet) {
        const edge = Math.abs(d / rimScale - 0.55);
        const facing = 0.36 + 0.64 * (nx * nx - ny * ny) ** 2;
        return Math.round(255 * facing * Math.exp(-edge * 1.18));
      }
      return Math.round(
        255 * (held ? Math.abs(ny) ** 4 * (ny < 0 ? 1 : 0.8) * Math.exp(-Math.max(0, d / rimScale - 0.5) * 1.25) : alpha * rimSample(d, nx, ny, neutralRim, pull, 1, rimScale, rimAA))
      );
    }
    function fillRow(row) {
      const start = row + cols, end = row + width - cols;
      vector32?.fill(vector32[start - 1], start, end);
      mask32?.fill(mask32[start - 1], start, end);
      if (frost32) frost32.fill(frost32[start - 1], start, end);
    }
    for (let y = 0; y < rows; y++) {
      const py = (y + 0.5) * h / height;
      const ay = terms ? Math.max(0, Math.abs(py - h / 2) - h / 2 + r) : 0;
      const yp = ay && ay ** power, gy = ay && ay ** (power - 1);
      const row = y * width, other = (height - 1 - y) * width;
      for (let x = 0; x < cols; x++) {
        const px2 = (x + 0.5) * w / width;
        let d, nx, ny;
        if (yp && terms[2 * x]) {
          const sum = terms[2 * x] + yp, norm = sum ** (1 / power);
          const gx = terms[2 * x + 1], inv = 1 / Math.sqrt(gx * gx + gy * gy);
          d = (r - norm) * sum / norm * inv;
          nx = -gx * inv;
          ny = -gy * inv;
        } else ({ d, nx, ny } = field ? field(px2, py) : sampleField(out, px2, py, w, h, r, power));
        const alpha = coverage ? clamp(0.5 + d * width / w, 0, 1) : 1;
        if (coverage) coverage[(row + x) * 4 + 3] = Math.round(255 * alpha);
        let dx, dy;
        if (!map) {
          if (d >= rimLimit) continue;
          dx = dy = 0;
        } else if (style.ray) {
          style.ray(out, px2, py, d, nx, ny);
          dx = out.dx;
          dy = out.dy;
        } else {
          const t = clamp(d / bezel, 0, 1);
          let ray;
          if (held) ray = -selectorOffset(t);
          else if (pull) {
            ray = (style.offset ?? menuOffset)(d, Math.min(w, h), style.depth, ny);
            if (pull < 1) ray += (lut[Math.round(t * 1024)] - ray) * (1 - pull);
          } else ray = lut[Math.round(t * 1024)];
          const offset = ray * 127.5;
          dx = nx * offset;
          dy = ny * offset;
        }
        const q = frost ? clamp((d - core) / ramp3, 0, 1) : 0;
        const blur = Math.round(255 * q * q * (3 - 2 * q));
        const shift = style.rimShift && ny > 0 ? style.rimShift * ny * ny : 0;
        const top = light(d + shift, nx, ny, alpha);
        put(row + x, dx, dy, top, blur);
        if (field) continue;
        const right = width - 1 - x;
        const across = held ? top : light(d, -nx, ny, alpha);
        const below = neutralRim && !held ? across : light(d, nx, -ny, alpha);
        const opposite = held ? below : neutralRim ? top : light(d, -nx, -ny, alpha);
        if (x !== right) put(row + right, -dx, dy, across, blur);
        if (row !== other) {
          put(other + x, dx, -dy, below, blur);
          if (x !== right) put(other + right, -dx, -dy, opposite, blur);
        }
      }
      if (2 * cols < width) {
        fillRow(row);
        if (row !== other) fillRow(other);
      }
    }
    for (let y = rows; y < height - rows; y++) {
      const row = y * width;
      vector32?.copyWithin(row, row - width, row);
      mask32?.copyWithin(row, row - width, row);
      frost32?.copyWithin(row, row - width, row);
    }
  }
  var dropletGuard = 4;
  var mapDensity = (w, h, ratio, neutral) => Math.min(ratio, neutral ? 3 : 2, Math.sqrt(6e5 / (w * h)), 4096 / w, 4096 / h);
  var mapLength = (size, density) => Math.max(1, Math.round(size * density));
  function makeMaps(w, h, r, bezel, ratio, held = false, power = 2, frosted = false, style = {}) {
    const neutral = style.neutralRim ?? style.dark;
    const scale = mapDensity(w, h, ratio, neutral);
    const width = mapLength(w, scale), height = mapLength(h, scale);
    const fixedDensity = held || frosted || style.field || style.ray || style.vectorOnly;
    const maskOnly = style.maskOnly && !fixedDensity;
    const vectorScale = fixedDensity || maskOnly ? scale : Math.min(scale, style.vectorScale ?? scale);
    const vw = mapLength(w, vectorScale), vh = mapLength(h, vectorScale);
    const split2 = vw !== width || vh !== height;
    const pad2 = style.ray ? Math.round(scale * dropletGuard) : 0;
    const shape = [
      pad2,
      w,
      h,
      r,
      bezel,
      width,
      height,
      held,
      power,
      frosted,
      !!neutral,
      +(style.pull || 0),
      style.depth,
      style.rimScale,
      style.rimAA,
      style.rimShift,
      !!style.droplet,
      !!style.vectorOnly,
      style.coreStart,
      style.key
    ].join("/");
    const key = (maskOnly ? "rim/" : vw + "/" + vh + "/") + shape;
    const cached = cache.get(key);
    if (cached) {
      cache.delete(key);
      cache.set(key, cached);
      return cached.maps;
    }
    let mask;
    if (maskOnly || style.vectorScale != null && !style.field) {
      for (const item of cache.values()) {
        if (item.shape === shape) {
          mask = item.maps.mask;
          if (maskOnly) return { vector: "", mask };
          break;
        }
      }
    }
    const canvas = document.createElement("canvas");
    canvas.width = vw + 2 * pad2;
    canvas.height = vh + 2 * pad2;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw Error("Cannot create a 2D canvas for the glass maps");
    const displacement = maskOnly ? null : ctx.createImageData(vw, vh);
    const highlight = style.vectorOnly || mask ? null : ctx.createImageData(width, height);
    const frost = frosted ? ctx.createImageData(width, height) : null;
    const coverage = style.field ? ctx.createImageData(width, height) : null;
    paintMaps(
      displacement?.data,
      split2 ? null : highlight?.data,
      vw,
      vh,
      w,
      h,
      r,
      bezel,
      held,
      power,
      frost?.data,
      {
        ...style,
        coverage: coverage?.data
      }
    );
    if (pad2) {
      ctx.fillStyle = "#80808080";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    if (displacement) ctx.putImageData(displacement, pad2, pad2);
    const vector = displacement ? canvas.toDataURL() : "";
    if (split2 && highlight || pad2 && (highlight || frost || coverage)) {
      canvas.width = width;
      canvas.height = height;
    }
    if (split2 && highlight)
      paintMaps(null, highlight.data, width, height, w, h, r, bezel, held, power, null, style);
    if (highlight) ctx.putImageData(highlight, 0, 0);
    const maps = { vector, mask: highlight ? canvas.toDataURL() : mask ?? "" };
    if (frost) {
      ctx.putImageData(frost, 0, 0);
      maps.frost = canvas.toDataURL();
    }
    if (coverage) {
      ctx.putImageData(coverage, 0, 0);
      maps.coverage = canvas.toDataURL();
      return maps;
    }
    cache.set(key, { shape, maps });
    characters += maps.vector.length + maps.mask.length + (maps.frost?.length || 0);
    while (cache.size > 32 || characters > 4e6) {
      const [id2, { maps: item }] = cache.entries().next().value;
      cache.delete(id2);
      characters -= item.vector.length + item.mask.length + (item.frost?.length || 0);
    }
    return maps;
  }

  // src/settings.js
  var defaults = Object.freeze({
    lens: "auto",
    light: "auto",
    variant: "clear",
    theme: "inherit",
    refraction: 38,
    bezel: 22,
    blur: 1.2,
    saturation: 1.18,
    shine: 1,
    peak: 2.4,
    interactive: true,
    pressStyle: "auto",
    adaptive: false,
    motionStrength: 1,
    cornerSmoothing: 0.55
  });
  var buttonMaterial = Object.freeze({
    variant: defaults.variant,
    bezel: 12,
    blur: 2,
    refraction: 20,
    saturation: defaults.saturation,
    shine: defaults.shine,
    peak: defaults.peak
  });
  var clearWash = "linear-gradient(125deg,#ffffff19,#ffffff07 48%,#ffffff11)";
  var bounds = {
    refraction: [0, 96],
    bezel: [1, 128],
    blur: [0, 64],
    saturation: [0, 4],
    shine: [0, 1],
    peak: [1, 4],
    motionStrength: [0, 1.5],
    cornerSmoothing: [0, 1]
  };
  var modes = {
    pressStyle: ["auto", "standard", "symbol", "accent"],
    lens: ["auto", "css", "svg", "external"],
    light: ["auto", "sdr", "avif", "gpu", "css"],
    variant: ["clear", "regular"],
    theme: ["inherit", "auto", "light", "dark"]
  };
  function settings(existing, changes) {
    const result = { ...existing };
    if (changes.variant && changes.variant !== existing.variant) {
      const { blur, refraction, bezel, saturation } = changes.variant === "regular" ? { blur: 7.5, refraction: 43, bezel: 24, saturation: 1.4 } : defaults;
      Object.assign(result, { blur, refraction, bezel, saturation });
    }
    for (const [key, v] of Object.entries(changes)) {
      if (!Object.hasOwn(defaults, key)) throw TypeError("Unknown liquid glass option: " + key);
      if (Object.hasOwn(bounds, key)) {
        if (!Number.isFinite(v)) throw TypeError("Invalid number: " + key);
        result[key] = clamp(v, ...bounds[key]);
      } else if (key === "interactive" || key === "adaptive" ? typeof v === "boolean" : modes[key].includes(v)) {
        result[key] = v;
      } else throw TypeError("Invalid option: " + key);
    }
    return result;
  }

  // src/metrics.js
  function scaleOf(node) {
    const style = getComputedStyle(node);
    const scale = Number(
      style.getPropertyValue("--lg-scale") || style.getPropertyValue("--lg-base-scale")
    );
    return Number.isFinite(scale) && scale > 0 ? scale : 1;
  }
  var controlDiameter = (unit) => Math.max(1, Math.floor(44 * unit));
  function pressLength(local, measured) {
    return measured > 0 && Math.abs(measured - local) <= 0.5 ? measured : local;
  }
  function rimMetrics(scale, dpr = devicePixelRatio) {
    return {
      rimScale: Math.max(scale, 1.25 / Math.max(1, dpr)),
      rimAA: Math.min(1, Math.max(0, 2 / dpr - 1))
    };
  }

  // src/timeline.js
  var scopes = /* @__PURE__ */ new WeakMap();
  function clockFor(node) {
    for (let el = node; el; el = el.parentNode || el.host) {
      const clock = scopes.get(el);
      if (clock) return clock;
    }
    return realtime;
  }
  var MotionClock = class {
    constructor(...roots2) {
      this.orig = 0;
      this.start = 0;
      this.rate = 1;
      this.running = /* @__PURE__ */ new Set();
      for (const root of roots2) this.attach(root);
    }
    now(stamp = performance.now()) {
      return this.orig + (stamp - this.start) * this.rate;
    }
    frame(tick) {
      if (this === realtime) return requestAnimationFrame(tick);
      return requestAnimationFrame((t) => tick(this.now(t)));
    }
    setRate(value) {
      if (!Number.isFinite(value) || value <= 0) throw RangeError("Invalid motion rate");
      if (value === this.rate) return;
      const real = performance.now();
      this.orig = this.now(real);
      this.start = real;
      this.rate = value;
      for (const effect of this.running) effect.updatePlaybackRate(value);
    }
    attach(root) {
      if (clockFor(root) === this) return () => {
      };
      scopes.set(root, this);
      const start = (event) => {
        for (const effect of event.target.getAnimations()) {
          if (effect.transitionProperty === event.propertyName && event.type === "transitionrun")
            this.track(effect);
          if (effect.animationName === event.animationName && event.type === "animationstart")
            this.track(effect);
        }
      };
      root.addEventListener("transitionrun", start);
      root.addEventListener("animationstart", start);
      return () => {
        root.removeEventListener("transitionrun", start);
        root.removeEventListener("animationstart", start);
        scopes.delete(root);
      };
    }
    track(effect) {
      if (this === realtime || this.running.has(effect)) return effect;
      this.running.add(effect);
      if (this.rate !== 1) effect.playbackRate = this.rate;
      const release = () => this.running.delete(effect);
      effect.finished.then(release, release);
      return effect;
    }
    animate(target, frames, timing) {
      return this.track(target.animate(frames, timing));
    }
  };
  var realtime = new MotionClock();

  // src/trajectory.js
  function trajectory(rows) {
    const n = rows.length - 1;
    const tangents = rows.map(
      (row, i) => row.map((value, k) => {
        if (!k || !i || i === n) return 0;
        const l = rows[i - 1], r = rows[i + 1];
        const a = (value - l[k]) / (row[0] - l[0]);
        const b = (r[k] - value) / (r[0] - row[0]);
        return a * b <= 0 ? 0 : 2 * a * b / (a + b);
      })
    );
    const duration = rows[n][0];
    function at(time) {
      if (time <= 0) return rows[0].slice(1);
      if (time >= duration) return rows[n].slice(1);
      let i = 0;
      while (time > rows[i + 1][0]) i++;
      const left = rows[i], right = rows[i + 1];
      const dt = right[0] - left[0], u = (time - left[0]) / dt;
      const s = u * u * (3 - 2 * u), a = u * (1 - u) * (1 - u) * dt, b = u * u * (u - 1) * dt;
      const result = [];
      for (let k = 1; k < left.length; k++)
        result.push(left[k] + s * (right[k] - left[k]) + a * tangents[i][k] + b * tangents[i + 1][k]);
      return result;
    }
    return { duration, at };
  }
  function mix(a, b, p) {
    return a + (b - a) * p;
  }
  function smooth(a, b, x) {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  }

  // src/button-pull.js
  function capsuleWeight(w, h) {
    const short = Math.min(w, h);
    return short > 0 ? smooth(1, 116 / 44, Math.max(w, h) / short) : 0;
  }
  var buttonResponse = 0.75;
  var falloff = 1.2;
  var gain = 0.9;
  function capsuleOffset(dx, dy, w, h, response = buttonResponse) {
    const short = Math.min(w, h);
    const x = Math.abs(dx) / w, y = Math.abs(dy) / h;
    const stretch = gain * (response / buttonResponse) * (x - y) / (1 + falloff * Math.max(x, y));
    return [dx / short, dy / short, stretch * w / short, -stretch * h / short];
  }
  function capsulePull(u, v, w, h, lift, response) {
    const q = Math.hypot(u, v);
    if (!q) return [0, 0, 0, 0];
    const norm = Math.max(Math.abs(u), Math.abs(v));
    const x = u / norm, y = v / norm;
    const progress = -Math.expm1(-0.55 * q - 0.25 * q ** 4);
    const drift = 4e-3 * q * Math.min(w, h) / Math.max(Math.abs(x) * w, Math.abs(y) * h);
    const base = drift + progress * lift / 2;
    const coeff = 1 - falloff * base - progress * gain * Math.abs(Math.abs(x) - Math.abs(y)) / 2;
    const r = 2 * base / (Math.sqrt(coeff * coeff + 4 * falloff * base) + coeff);
    return capsuleOffset(x * w * r, y * h * r, w, h, response);
  }

  // src/contact-field.js
  var ContactField = class {
    constructor(x, y, unit, box, layout = box) {
      this.box = box;
      this.layout = layout;
      this.zoomX = layout?.width ? box.width / layout.width : 1;
      this.zoomY = layout?.height ? box.height / layout.height : 1;
      this.startX = x;
      this.startY = y;
      this.diameter = controlDiameter(unit);
      this.elapsed = 0;
      this.diffuseAt = null;
    }
    // Release and elastic return have independent clocks. A partly diffused
    // beam starts expanding from exactly the last contact radius.
    release(now, level = 1) {
      this.up = now;
      this.mix = this.spread(now);
      this.startLight = this.light = clamp(level, 0, 1);
      this.flash = 1;
    }
    advance(now) {
      if (this.up === void 0) {
        this.mix = this.spread(now);
        return false;
      }
      this.elapsed = Math.max(0, now - this.up);
      const t = clamp(this.elapsed / 72, 0, 1);
      const target = Math.max(this.startLight, 0.76);
      const attack = mix(smooth(0, 1, t), 1 - (1 - t) ** 3, this.startLight / target);
      this.light = mix(this.startLight, target, attack);
      this.flash = mix(1, target, attack);
      return this.elapsed < releaseTime;
    }
    move(x, y, now, samples) {
      if (this.diffuseAt !== null) return;
      const crossed = (x2, y2) => Math.hypot((x2 - this.startX) / this.zoomX, (y2 - this.startY) / this.zoomY) >= this.diameter;
      if (crossed(x, y) || samples?.some((e) => crossed(e.clientX, e.clientY))) this.diffuseAt = now;
    }
    spread(now, reduced = false) {
      return this.diffuseAt === null ? 0 : reduced ? 1 : smooth(0, 180, now - this.diffuseAt);
    }
  };
  function lightPosition(r, x, y, sx = 1, sy = 1) {
    return "ellipse " + (r / sx).toFixed(2) + "px " + (r / sy).toFixed(2) + "px at " + x.toFixed(2) + "px " + y.toFixed(2) + "px";
  }
  function controlRelease(radius, elapsed, spread = 0, halfWidth = 0.4625) {
    const t = clamp(elapsed / releaseTime, 0, 1);
    const travel = 0.3 * releaseTime * (t + 0.6 * (1 - (1 - t) ** 3));
    return releaseProfile(radius, radius + travel / halfWidth, t, mix(0.2, 0.12, spread));
  }
  function buttonField(contact, spread, fx, fy, width, height, face) {
    const [sx, , , sy, tx, ty] = face || [1, 0, 0, 1, 0, 0];
    const focused = contact.diameter * (contact.direct ? 3 : 1.5);
    const initial = focused * (1 + spread);
    let r = initial, strength = mix(1, 0.59, spread);
    if (contact.elapsed) {
      const wave = controlRelease(initial, contact.elapsed, spread);
      r = wave.width;
      strength *= wave.fade * wave.density;
    }
    const { zoomX, zoomY, layout } = contact;
    const x = clamp(((fx - 0.5) * layout.width - tx) / sx, -width * 0.5, width * 0.5);
    const y = clamp(((fy - 0.5) * layout.height - ty) / sy, -height * 0.5, height * 0.5);
    const dx = x * sx + tx, dy = y * sy + ty;
    const surface2 = lightPosition(r, width / 2 + x, height / 2 + y, sx, sy);
    const mask = radial(surface2);
    const cx = contact.box.left + contact.box.width / 2 + dx * zoomX;
    const cy = contact.box.top + contact.box.height / 2 + dy * zoomY;
    return { r, strength, spread, cx, cy, zoomX, zoomY, surface: surface2, mask };
  }
  function pressWash(beam, amount, dark) {
    if (!beam?.direct) return 0;
    const held = beam.up === void 0 ? amount : beam.startLight;
    return (dark ? 0.052 : 0.04) * held * (1 - smooth(0, 150, beam.elapsed));
  }
  function materialMask(field, wash, opacity) {
    if (!wash || !opacity) return field.mask;
    const base = Math.min(1, wash / opacity).toFixed(4);
    return field.mask + ",linear-gradient(rgb(255 255 255 / " + base + ") 0 100%)";
  }
  var ramp = [1, 0.96, 0.8332, 0.4412, 0.25, 0.11, 0.032, 0];
  function whiteStops(power, floor) {
    return ramp.map((v, i) => {
      const a = floor ? 1 - v * power : v * power;
      const pos = i === 2 ? " 25%" : i === 3 ? " 50%" : "";
      return "rgb(255 255 255 / " + a.toFixed(4) + ")" + pos;
    }).join(",");
  }
  var contactStops = whiteStops(1, false);
  function radial(position2, power = 1, floor = false) {
    const stops2 = power === 1 && !floor ? contactStops : whiteStops(power, floor);
    return "radial-gradient(" + position2 + "," + stops2 + ")";
  }
  function lightReach(w, h, x, y, span = 0, power = 2) {
    const r = clamp(span, 0, Math.min(w, h) / 2);
    const a = Math.abs(x - w / 2) + w / 2 - r, b = Math.abs(y - h / 2) + h / 2 - r;
    if (!r || power === 2) return Math.hypot(a, b) + r;
    let maximum = 0;
    for (let i = 0; i <= 32; i++) {
      const u = i / 32, v = 1 - u;
      const radius = r / Math.pow(u ** power + v ** power, 1 / power);
      maximum = Math.max(maximum, (a + radius * u) ** 2 + (b + radius * v) ** 2);
    }
    return Math.sqrt(maximum);
  }
  var releaseTime = 300;
  function releaseField(initial, reach, elapsed, spread = 0) {
    const t = clamp(elapsed / releaseTime, 0, 1);
    const minimum = reach > 0 ? 0.1 * releaseTime : 0;
    const extra = Math.max(0, reach - initial - minimum);
    const travel = 1 - (1 - t) ** 3 * (1 + 2 * t);
    const width = initial + minimum * t + extra * travel;
    return releaseProfile(initial, width, t, mix(0.26, 0.12, spread));
  }
  function releaseProfile(initial, width, t, loss) {
    const core = 1 - loss * smooth(0, 80, t * releaseTime);
    const fade2 = (1 - smooth(0, 1, t)) * core;
    return { width, fade: fade2, density: 0.64 + 0.36 * Math.sqrt(initial / width) };
  }

  // src/white.js
  var white4x = "data:image/avif;base64,AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAAD5bWV0YQAAAAAAAAAvaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAFBpY3R1cmVIYW5kbGVyAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAASEAAAAYAAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAAGppcHJwAAAAS2lwY28AAAAUaXNwZQAAAAAAAAAgAAAAIAAAABBwaXhpAAAAAAMKCgoAAAAMYXYxQ4EATAAAAAATY29scm5jbHgACQAQAAkAAAAAF2lwbWEAAAAAAAAAAQABBAECgwQAAAAgbWRhdAoJGBE/9qhIgEggMgsQAAAALzXAW1V38A==";
  var white8x = "data:image/avif;base64,AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAAD5bWV0YQAAAAAAAAAvaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAFBpY3R1cmVIYW5kbGVyAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAASEAAAAYAAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAAGppcHJwAAAAS2lwY28AAAAUaXNwZQAAAAAAAAAgAAAAIAAAABBwaXhpAAAAAAMKCgoAAAAMYXYxQ4EATAAAAAATY29scm5jbHgACQAQAAkAAAAAF2lwbWEAAAAAAAAAAQABBAECgwQAAAAgbWRhdAoJGBE/9qhIgEggMgsQAAAALzXBAm238A==";
  var white16x = "data:image/avif;base64,AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAAD5bWV0YQAAAAAAAAAvaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAFBpY3R1cmVIYW5kbGVyAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAASEAAAAYAAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAAGppcHJwAAAAS2lwY28AAAAUaXNwZQAAAAAAAAAgAAAAIAAAABBwaXhpAAAAAAMKCgoAAAAMYXYxQ4EATAAAAAATY29scm5jbHgACQAQAAkAAAAAF2lwbWEAAAAAAAAAAQABBAECgwQAAAAgbWRhdAoJGBE/9qhIgEggMgsQAAAALzW/SmF9/A==";

  // src/menu-symbol.js
  var primitives = /* @__PURE__ */ new Set([
    "svg",
    "g",
    "circle",
    "ellipse",
    "line",
    "polyline",
    "polygon",
    "path",
    "rect"
  ]);
  var geometry = new Set(
    "viewBox width height x y x1 y1 x2 y2 r rx ry cx cy d points stroke-width stroke-linecap stroke-linejoin fill-rule opacity transform".split(
      " "
    )
  );
  function silhouette(source) {
    if (!primitives.has(source.localName)) return null;
    const result = document.createElementNS("http://www.w3.org/2000/svg", source.localName);
    for (const a of source.attributes) {
      if (geometry.has(a.name)) result.setAttribute(a.name, a.value);
      if (a.name === "fill" || a.name === "stroke")
        result.setAttribute(a.name, a.value === "none" ? "none" : "currentColor");
    }
    for (const child of source.children) {
      const part = silhouette(child);
      if (!part) return null;
      result.append(part);
    }
    return result;
  }
  function scrollPhase(host) {
    const dpr = devicePixelRatio;
    if (Number.isInteger(dpr)) return "";
    const phase = (n) => n - Math.round(n * dpr) / dpr;
    let x = 0, y = 0;
    for (let node = host; node; node = node.parentElement || node.getRootNode().host) {
      if (node !== host) {
        x += phase(node.scrollLeft);
        y += phase(node.scrollTop);
      }
      if (getComputedStyle(node).position === "fixed") break;
    }
    return x || y ? x + "px " + y + "px" : "";
  }
  function textInk(type, text) {
    const ink = document.createElement("span");
    ink.textContent = text;
    for (const key of [
      "fontFamily",
      "fontSize",
      "fontWeight",
      "fontStyle",
      "lineHeight",
      "letterSpacing",
      "wordSpacing",
      "direction",
      "textRendering",
      "textShadow",
      "fontSynthesis",
      "fontVariant",
      "fontKerning",
      "fontVariationSettings",
      "fontFeatureSettings"
    ])
      ink.style[key] = type[key];
    return ink;
  }
  function projectAvatar(origin, el, label, img) {
    if (!img.complete || !img.naturalWidth || !img.naturalHeight) return false;
    const box = img.getBoundingClientRect();
    const style = getComputedStyle(img);
    if (!box.width || !box.height || style.visibility !== "visible") return false;
    const place = (node, rect) => {
      node.style.position = "absolute";
      node.style.left = rect.x - origin.x + "px";
      node.style.top = rect.y - origin.y + "px";
      node.style.width = rect.width + "px";
      node.style.height = rect.height + "px";
      el.append(node);
    };
    const avatar = document.createElement("canvas");
    const edge = Math.min(512, Math.max(box.width, box.height) * devicePixelRatio * 2);
    const ratio = Math.min(1, edge / Math.max(img.naturalWidth, img.naturalHeight));
    avatar.width = Math.max(1, Math.round(img.naturalWidth * ratio));
    avatar.height = Math.max(1, Math.round(img.naturalHeight * ratio));
    const ctx = avatar.getContext("2d");
    if (!ctx) return false;
    ctx.drawImage(img, 0, 0, avatar.width, avatar.height);
    for (const key of ["objectFit", "objectPosition", "borderRadius", "backgroundColor", "opacity"])
      avatar.style[key] = style[key];
    place(avatar, box);
    for (const part of label.childNodes) {
      if (part === img || !(part instanceof HTMLElement || part instanceof Text)) continue;
      const text = part.textContent.trim();
      if (!text) continue;
      let rect;
      if (part instanceof Text) {
        const range = document.createRange();
        range.selectNode(part);
        rect = range.getBoundingClientRect();
      } else rect = part.getBoundingClientRect();
      const type = getComputedStyle(part instanceof Text ? label : part);
      if (!rect.width || !rect.height || type.visibility !== "visible") continue;
      if (part.clientWidth === 1 && part.clientHeight === 1) continue;
      const ink = textInk(type, text);
      if (part.scrollWidth > part.clientWidth) {
        ink.style.overflow = "hidden";
        ink.style.textOverflow = type.textOverflow;
      }
      ink.style.color = type.color;
      place(ink, rect);
    }
    return true;
  }
  function projectSymbol(host, el, landing) {
    el.replaceChildren();
    if (!host) return false;
    el.style.translate = scrollPhase(host);
    const label = host.querySelector(":scope > [data-glass-content]") || host;
    const avatar = label.querySelector(":scope > img.lg-avatar:not([hidden])");
    if (avatar) return !!landing && projectAvatar(landing, el, label, avatar);
    const icon = label.querySelector(':scope > svg:not([aria-hidden][width="0"])');
    const text = label.textContent.trim();
    const style = getComputedStyle(icon || label);
    el.style.color = style.color;
    if (label.classList.contains("lg-color-disc")) {
      const chip = label.querySelector(":scope > .lg-color-chip");
      if (!chip) return false;
      const color = getComputedStyle(chip, "::before");
      const disc = document.createElement("span");
      disc.className = "lg-color-disc";
      disc.style.width = style.width;
      disc.style.height = style.height;
      const swatch2 = document.createElement("span");
      swatch2.className = "lg-color-chip";
      swatch2.style.setProperty("--lg-swatch", color.backgroundColor);
      swatch2.style.setProperty("--lg-alpha", color.opacity);
      disc.append(swatch2);
      el.append(disc);
      return true;
    }
    let svg2;
    if (icon) {
      svg2 = silhouette(icon);
      if (!svg2) return false;
      svg2.style.width = style.width;
      svg2.style.height = style.height;
      svg2.style.fill = style.fill === "none" ? "none" : "currentColor";
      svg2.style.stroke = style.stroke === "none" ? "none" : "currentColor";
      svg2.style.strokeWidth = style.strokeWidth;
      if (!text) {
        el.append(svg2);
        return true;
      }
    }
    const picker = host.matches(".lg-picker > .lg-picker-button");
    if (text && (picker || [...text].length < 12)) {
      const type = getComputedStyle(label);
      const ink = textInk(type, text);
      if (picker) ink.className = "lg-return-picker";
      if (svg2) {
        ink.style.display = "inline-flex";
        ink.style.alignItems = "center";
        ink.style.gap = type.columnGap;
        if (label.firstChild === icon) ink.prepend(svg2);
        else ink.append(svg2);
      }
      el.append(ink);
      return true;
    }
    return false;
  }
  function drawSymbol(el, f, from, projected, opening) {
    if (!f.iconLight || !f.surface) {
      el.style.display = "none";
      if ((opening || !f.surface) && el.firstElementChild?.localName === "canvas") el.replaceChildren();
      return;
    }
    el.style.display = "grid";
    el.style.opacity = f.iconLight * (projected ? 1 : f.surface);
    el.style.left = from.x + f.iconX + "px";
    el.style.top = from.y + f.iconY + "px";
    el.style.width = from.width + "px";
    el.style.height = from.height + "px";
    const z = 0.88 + 0.12 * f.iconLight;
    el.style.transform = z === 1 ? "none" : "scale(" + z + ")";
    el.style.filter = f.iconLight < 0.9 ? "blur(" + (1 - f.iconLight) * 0.8 + "px)" : "none";
  }

  // src/ink.js
  var pad = 3;
  var recent = /* @__PURE__ */ new WeakMap();
  var px = (n) => Math.round(n * 1e3) / 1e3 + "px";
  var url = (src) => 'url("' + src + '")';
  function boxSize(css, rect, axis, near, far) {
    let length = parseFloat(css[axis]);
    if (!length) return rect[axis];
    if (css.boxSizing !== "border-box") {
      for (const side of [near, far])
        length += parseFloat(css["padding" + side]) + parseFloat(css["border" + side + "Width"]);
    }
    return length;
  }
  function maskBox(label) {
    const b = label.getBoundingClientRect();
    const css = getComputedStyle(label);
    if (!b.width || !b.height || css.display === "inline") return;
    const width = boxSize(css, b, "width", "Left", "Right");
    const height = boxSize(css, b, "height", "Top", "Bottom");
    if (!width || !height || width > 1800 || height > 420) return;
    const sx = width / b.width, sy = height / b.height;
    return {
      width,
      height,
      css,
      sx,
      sy,
      b,
      local: (r) => ({
        x: (r.x - b.x) * sx,
        y: (r.y - b.y) * sy,
        width: r.width * sx,
        height: r.height * sy
      })
    };
  }
  function textOwner(label) {
    const others = Array.from(label.children).filter((n) => n.localName !== "svg");
    if (!others.length) return label;
    const child = others[0];
    if (others.length !== 1 || !child.matches("span,strong,b,small,i,em") || child.matches("[aria-hidden=true],[hidden],[tabindex],[contenteditable],[role]") || child.childElementCount || Array.from(label.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.nodeValue.trim()))
      return null;
    return child;
  }
  function textMask(label, box, nested) {
    const { width, height, local } = box;
    const css = nested ? getComputedStyle(label) : box.css;
    if (nested && (css.visibility !== "visible" || css.opacity !== "1" || css.color !== box.css.color || css.transform !== "none" || css.filter !== "none" || css.mixBlendMode !== "normal" || css.maskImage !== "none" || css.scale !== "none" || css.rotate !== "none" || css.clipPath !== "none"))
      return;
    if (css.webkitTextFillColor && css.webkitTextFillColor !== css.color) return;
    if (css.writingMode !== "horizontal-tb" || css.textTransform !== "none" || css.textShadow !== "none" || css.textDecorationLine !== "none" || css.textOverflow === "ellipsis" && label.scrollWidth > label.clientWidth + 1 || !document.fonts)
      return;
    const nodes = Array.from(label.childNodes).filter(
      (n) => n.nodeType === Node.TEXT_NODE && n.nodeValue.trim()
    );
    if (nodes.length !== 1) return;
    const node = nodes[0];
    const raw = node.nodeValue;
    const text = css.whiteSpaceCollapse === "preserve" ? raw : raw.trim().replace(/[ \t\n\r\f]+/g, " ");
    if (!text || text.length > 160 || text.includes("\n") || /[\p{Extended_Pictographic}\uFE0F]/u.test(text))
      return;
    const tabular = css.fontVariantNumeric === "tabular-nums";
    const digits = tabular && raw === text && /^[\d\p{P}\p{Sc}\p{Sm} ]{1,32}$/u.test(text);
    const font = css.font || (tabular ? [css.fontStyle, css.fontWeight, css.fontSize, css.fontFamily].join(" ") : "");
    if (!font) return;
    if (document.fonts.status === "loading") {
      const family = css.fontFamily.toLowerCase();
      for (const face of document.fonts) {
        if (face.status === "loading" && family.includes(face.family.toLowerCase().replace(/^['"]|['"]$/g, "")))
          return;
      }
    }
    const range = new Range();
    range.selectNodeContents(node);
    const rect = local(range.getBoundingClientRect());
    if (!rect.width || !rect.height || rect.height > parseFloat(css.fontSize) * 1.8 || rect.width > width + 2 || rect.x < -2)
      return;
    const scale = Math.min(4, Math.sqrt(1e6 / (width * height)));
    const key = [
      text,
      font,
      css.fontVariantNumeric,
      css.letterSpacing,
      css.wordSpacing,
      css.direction,
      width,
      height,
      ...[rect.x, rect.y, rect.width, rect.height].map((n) => Math.round(n * 8))
    ].join("|");
    const previous = recent.get(label);
    if (previous?.key === key) return previous.image;
    const c = document.createElement("canvas");
    c.width = Math.ceil((width + 2 * pad) * scale);
    c.height = Math.ceil((height + 2 * pad) * scale);
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    ctx.scale(c.width / (width + 2 * pad), c.height / (height + 2 * pad));
    ctx.translate(pad, pad);
    ctx.direction = css.direction;
    ctx.font = font;
    ctx.fontKerning = css.fontKerning;
    if (css.letterSpacing !== "normal") ctx.letterSpacing = css.letterSpacing;
    if (css.wordSpacing !== "normal") ctx.wordSpacing = css.wordSpacing;
    ctx.textAlign = "center";
    const m = ctx.measureText(text);
    const baseline = rect.y + (rect.height + m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2;
    if (digits) {
      let start = 0;
      for (const glyph2 of text) {
        range.setStart(node, start);
        start += glyph2.length;
        range.setEnd(node, start);
        const cell = local(range.getBoundingClientRect());
        ctx.fillText(glyph2, cell.x + cell.width / 2, baseline);
      }
    } else {
      if (Math.abs(m.width - rect.width) > Math.max(2, rect.width * 0.045)) return;
      ctx.fillText(text, rect.x + rect.width / 2, baseline);
    }
    const image = url(c.toDataURL());
    recent.set(label, { key, image });
    return image;
  }
  function iconMask(svg2, box) {
    const vector = silhouette(svg2);
    if (!vector) return;
    const css = getComputedStyle(svg2);
    if (css.visibility === "hidden" || css.display === "none" || css.opacity !== "1") return;
    const parts = svg2.querySelectorAll("*");
    const copies = vector.querySelectorAll("*");
    for (let i = 0; i < parts.length; i++) {
      const node = parts[i];
      if (node.localName === "g") continue;
      const paint = getComputedStyle(node);
      for (const key of ["stroke", "fill"]) {
        const color = paint[key];
        if (color !== "none" && !(key === "fill" && node.localName === "line") && (color !== box.css.color || paint[key + "Opacity"] !== "1"))
          return;
        copies[i].setAttribute(key, color === "none" ? "none" : "black");
      }
      if (paint.filter !== "none" || paint.clipPath !== "none" || paint.maskImage !== "none") return;
      if (paint.stroke !== "none") {
        copies[i].style.strokeWidth = paint.strokeWidth;
        copies[i].style.strokeLinecap = paint.strokeLinecap;
        copies[i].style.strokeLinejoin = paint.strokeLinejoin;
      }
      copies[i].style.fillRule = paint.fillRule;
    }
    const r = box.local(svg2.getBoundingClientRect());
    if (!r.width || !r.height) return;
    vector.setAttribute("width", String(r.width));
    vector.setAttribute("height", String(r.height));
    vector.setAttribute("fill", css.fill === "none" ? "none" : "black");
    vector.setAttribute("stroke", css.stroke === "none" ? "none" : "black");
    vector.style.strokeWidth = css.strokeWidth;
    const xml = new XMLSerializer().serializeToString(vector);
    return {
      image: url("data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml)),
      size: px(r.width) + " " + px(r.height),
      position: px(r.x + pad) + " " + px(r.y + pad)
    };
  }
  function inkPlane(label, keep) {
    const box = maskBox(label);
    if (!box) return;
    const owner = textOwner(label);
    const text = owner && textMask(owner, box, owner !== label);
    const svg2 = label.querySelector(":scope > svg");
    const symbol = svg2 && iconMask(svg2, box);
    if (!text && !symbol) return;
    const plane = document.createElement("span");
    plane.setAttribute("aria-hidden", "true");
    plane.dataset.lgGlyph = "";
    const css = plane.style;
    css.cssText = "position:absolute;display:block;box-sizing:border-box;pointer-events:none;margin:0;padding:0;border:0;mask-repeat:no-repeat;";
    css.width = px(box.width + 2 * pad);
    css.height = px(box.height + 2 * pad);
    css.left = px(-pad - parseFloat(box.css.borderLeftWidth));
    css.top = px(-pad - parseFloat(box.css.borderTopWidth));
    const masks = [text && { image: text, size: "100% 100%", position: "0 0" }, symbol].filter(Boolean);
    css.maskImage = masks.map((m) => m.image).join(",");
    css.maskPosition = masks.map((m) => m.position).join(",");
    css.maskSize = masks.map((m) => m.size).join(",");
    if (!css.maskImage) return;
    if (box.css.position === "static") {
      keep("position");
      label.style.position = "relative";
    }
    if (text) {
      keep("-webkit-text-fill-color", owner);
      owner.style.webkitTextFillColor = "transparent";
    }
    if (symbol) {
      keep("opacity", svg2);
      svg2.style.opacity = "0";
    }
    label.append(plane);
    return plane;
  }

  // src/contact-light.js
  var accentEnvelope = trajectory([
    [0, 0],
    [16, 0.075],
    [50, 0.64],
    [83, 0.93],
    [116, 1],
    [738, 1],
    [795, 0.891],
    [857, 0.664],
    [945, 0.452],
    [1020, 0.358],
    [1130, 0.297],
    [1270, 0.265],
    [1450, 0.26]
  ]);
  var material = trajectory([
    [0, 0, 0.244],
    [17, 0.121, 0.244],
    [50, 0.477, 0.243],
    [83, 0.595, 0.241],
    [116, 0.621, 0.238],
    [167, 0.625, 0.236],
    [738, 0.625, 0.236],
    [835, 0.597, 0.291],
    [937, 0.453, 0.383],
    [1003, 0.393, 0.426],
    [1053, 0.366, 0.461],
    [1103, 0.347, 0.478],
    [1170, 0.333, 0.49],
    [1303, 0.324, 0.5],
    [1450, 0.32, 0.5]
  ]);
  var stops = ",#fff,#fffffffb,#ffffffef,#ffffffdc,#ffffffc3,#ffffffa8,#ffffff8c,#ffffff71,#ffffff5a,#ffffff48,#ffffff3b,#ffffff32,#ffffff2d)";
  function accentSpot(seconds, width, height, center2) {
    const [opacity, fraction] = material.at(seconds * 1e3);
    const radius = 3 * fraction * Math.max(width, height * 1.6);
    return [opacity, "radial-gradient(circle " + radius.toFixed(2) + "px at " + center2 + stops];
  }
  var symbolMaterial = trajectory([
    [0, 0],
    [17, 0.043],
    [33, 0.233],
    [50, 0.412],
    [67, 0.516],
    [83, 0.568],
    [100, 0.592],
    [117, 0.602],
    [165, 0.614],
    [230, 0.564],
    [480, 0.462],
    [780, 0.392]
  ]);
  function symbolGain(seconds, handoff2) {
    const [base] = symbolMaterial.at(seconds * 1e3);
    return base + (0.843 - base) * handoff2 * handoff2;
  }
  var symbolLight;
  var edgeLight;
  var afterLight;
  function spotImage(kind) {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    const fading = kind === "tail";
    const extent = fading ? 1 : Math.SQRT2;
    const ramp3 = ctx.createRadialGradient(64, 64, 0, 64, 64, 64 * extent);
    if (fading) {
      ramp3.addColorStop(0, "#fff");
      ramp3.addColorStop(0.65, "#ffffffc4");
      ramp3.addColorStop(1, "#ffffff00");
    } else {
      for (let i = 0; i <= 24; i++) {
        const r = i / 24;
        const value = 0.15 + 0.85 * Math.exp(-0.5 * (r * extent / 0.6) ** 2);
        const alpha = (value ** (1 / 2.4) - 0.19) / 0.81;
        ramp3.addColorStop(r, "rgba(255,255,255," + (kind === "edge" ? alpha ** 1.82 : alpha) + ")");
      }
    }
    ctx.fillStyle = ramp3;
    ctx.fillRect(0, 0, 128, 128);
    return 'url("' + c.toDataURL() + '")';
  }
  function lightSymbol(el, x, y, edge = false) {
    const style = el.style;
    const value = edge ? edgeLight ??= spotImage("edge") : symbolLight ??= spotImage("face");
    const prop = edge ? "mask" : "background";
    if (style[prop + "Image"] !== value) {
      style[prop + "Image"] = value;
      style[prop + "Repeat"] = "no-repeat";
      style[prop + "Size"] = "200% 200%";
    }
    style[prop + "Position"] = (1 - x) * 100 + "% " + (1 - y) * 100 + "%";
  }
  function projectContact(parent, soft = false) {
    const layer2 = document.createElement("span");
    layer2.setAttribute("aria-hidden", "true");
    layer2.style.cssText = "position:absolute;inset:0;pointer-events:none;mask-size:100% 100%";
    const spot = document.createElement("span");
    spot.style.cssText = "position:absolute;pointer-events:none;transform-origin:0 0";
    if (soft)
      spot.style.maskImage = "radial-gradient(ellipse closest-side,#000 0%,#000 57%,#000c 67.6%,#0003 99.4%,#0000 110%)";
    const planes = Array.from({ length: 2 }, () => {
      const el = document.createElement("span");
      el.style.cssText = "position:absolute;inset:0";
      spot.append(el);
      return el.style;
    });
    layer2.append(spot);
    parent.append(layer2);
    let crest;
    return {
      layer: layer2,
      draw(glass, { x, y, w, h }, alpha, surface2) {
        layer2.style.opacity = alpha;
        if (surface2) layer2.style.maskImage = surface2.shadow.style.maskImage;
        const pos = spot.style;
        pos.left = x + "px";
        pos.top = y + "px";
        const [width, height] = glass.size;
        pos.width = width + "px";
        pos.height = height + "px";
        pos.transform = "scale(" + w / width + "," + h / height + ")";
        const lights = [glass.glow.style, glass.feedback.light.style];
        for (let i = 0; i < planes.length; i++) {
          const src = lights[i], dst = planes[i];
          dst.opacity = src.opacity;
          dst.background = src.background;
          dst.maskImage = src.maskImage;
        }
        const band = glass.crest;
        if (surface2 && band && band.style.display !== "none") {
          if (!crest) {
            crest = band.cloneNode(true);
            spot.append(crest);
          }
          crest.style.opacity = band.style.opacity;
          crest.firstElementChild.style.maskImage = band.firstElementChild.style.maskImage;
          surface2.clipCrest(crest, {
            x,
            y,
            w: width,
            h: height,
            matrix: [w / width, 0, 0, h / height, (w - width) / 2, (h - height) / 2]
          });
        } else if (crest) crest.style.opacity = 0;
      }
    };
  }
  function fadingSymbol(viewport) {
    afterLight ??= spotImage("tail");
    const el = document.createElement("span");
    el.setAttribute("aria-hidden", "true");
    el.style.cssText = "position:absolute;display:block;pointer-events:none;background:" + afterLight + " 0 0/100% 100% no-repeat";
    viewport.prepend(el);
    return el.style;
  }
  var symbolEnvelope = trajectory([
    [0, 0],
    [17, 0.02],
    [33, 0.17],
    [50, 0.42],
    [67, 0.66],
    [83, 0.8],
    [100, 0.86],
    [117, 0.9],
    [133, 1],
    [192, 0.91],
    [480, 0.63],
    [780, 0.48]
  ]);
  function pressProfile(glass, label, unit = 1) {
    const { pressStyle } = glass.options;
    if (!label || !glass.size || pressStyle === "standard" || label.querySelector("img,video,canvas,iframe,object,picture"))
      return "standard";
    const [w, h] = glass.size;
    if (w > Math.round(200 * unit) || h > Math.round(80 * unit) || !glass.host.matches("button,a,[role=button]"))
      return "standard";
    if (pressStyle === "accent") {
      const color = getComputedStyle(label).color;
      const rgb = color.startsWith("rgb") ? color.match(/[\d.]+/g)?.map(Number) : null;
      return rgb?.length >= 3 && rgb[0] < 92 && rgb[1] >= 62 && rgb[1] < 165 && rgb[2] >= 210 ? "accent" : "standard";
    }
    if (pressStyle === "symbol") return "symbol";
    return glass.dark && w <= h * 1.3 && (glass.host.getAttribute("aria-haspopup") === "menu" || glass.host.closest(".lg-changing-toolbar") || label.querySelector("svg")) ? "symbol" : "standard";
  }
  function pressEnvelope(type, seconds) {
    return (type === "accent" ? accentEnvelope : symbolEnvelope).at(seconds * 1e3)[0];
  }
  function carrier(style, accent) {
    const url2 = (src) => 'url("' + src + '")';
    const list = accent ? url2(white8x) + "," + url2(white16x) : url2(white8x);
    style.backgroundImage = "var(--lg-ink-color,linear-gradient(var(--lg-ink-lit),var(--lg-ink-lit))),var(--lg-ink-field,linear-gradient(var(--lg-ink-floor),var(--lg-ink-floor)))," + list + ",linear-gradient(white,white)";
    style.backgroundSize = "cover";
    style.backgroundBlendMode = accent ? "multiply,normal,multiply,normal,normal" : "multiply,normal,normal,normal";
  }
  function mountInk(label, accent, spatial = false, hdr = true) {
    const restore = [];
    function keep(key, node = label) {
      const inline = node.getAttribute("style");
      const normalized = node.style.cssText;
      const v = node.style.getPropertyValue(key), priority = node.style.getPropertyPriority(key);
      restore.push(() => {
        if (v) node.style.setProperty(key, v, priority);
        else node.style.removeProperty(key);
        if (inline === null && !node.style.length && node.hasAttribute("style"))
          node.removeAttribute("style");
        else if (inline !== null && node.style.cssText === normalized && node.getAttribute("style") !== inline)
          node.setAttribute("style", inline);
      });
    }
    const plane = inkPlane(label, keep);
    const unmask = restore.splice(0).reverse();
    if (plane) {
      if (hdr) carrier(plane.style, accent);
      else plane.style.backgroundImage = "var(--lg-ink-color,linear-gradient(currentColor,currentColor))";
    }
    if (spatial) {
      keep("--lg-ink-field");
      keep("--lg-ink-color");
    }
    keep("--lg-ink-floor");
    keep("--lg-ink-lit");
    let watcher;
    function reveal3() {
      watcher?.disconnect();
      if (!undo.plane) return;
      undo.plane.remove();
      undo.plane = null;
      for (const fn of unmask) fn();
    }
    const undo = () => {
      reveal3();
      while (restore.length) restore.pop()();
    };
    undo.plane = plane;
    if (plane) {
      watcher = new MutationObserver((records) => {
        if (!label.contains(plane) || records.some(
          (r) => r.type === "characterData" || [...r.addedNodes, ...r.removedNodes].some((n) => !n.hasAttribute?.("data-lg-glyph"))
        ))
          reveal3();
      });
      watcher.observe(label, { childList: true, characterData: true, subtree: true });
    }
    return undo;
  }
  function localPosition(field, source) {
    const b = source.getBoundingClientRect();
    if (!b.width || !b.height) return;
    const sx = b.width / parseFloat(source.style.width), sy = b.height / parseFloat(source.style.height);
    return lightPosition(
      field.r,
      (field.cx - b.left) / sx,
      (field.cy - b.top) / sy,
      sx / field.zoomX,
      sy / field.zoomY
    );
  }
  var inkStops = [35.8, 66.8, 83.8, 92.4, 97.2, 99.2].map((t) => "color-mix(in oklab,var(--lg-ink-lit),currentColor " + t + "%) " + t + "%").join(",");
  function pressLamp(el, label) {
    let clear, style;
    function disable() {
      clear?.();
      clear = null;
      style = null;
    }
    function paint(profile2, signal, power, hdr, field) {
      const accent = profile2 === "accent";
      const standard = profile2 === "standard";
      const key = profile2 + hdr + !!field;
      if (key !== style || clear?.plane && !label.contains(clear.plane)) {
        disable();
        style = key;
        if (!standard) {
          el.style.background = "white";
          el.style.mixBlendMode = "normal";
        }
        if (label && (hdr || field)) clear = mountInk(label, accent, true, hdr);
      }
      if (!standard) {
        el.style.maskImage = field?.mask ?? "none";
        el.style.zIndex = field ? "-1" : "2147483646";
        el.style.opacity = power * (accent ? 0.034 : 0.057);
      }
      if (!clear?.plane) return;
      const gain2 = 1 + signal * (accent ? 90.5 : 6);
      const value = clamp((gain2 ** (1 / 2.4) - 1) / ((accent ? 133 : 8) ** (1 / 2.4) - 1), 0, 1);
      const lit = accent ? "rgb(0," + Math.round(136 - 29 * clamp(signal * 5, 0, 1)) + ",255)" : "white";
      if (hdr) {
        label.style.setProperty("--lg-ink-floor", "rgba(255,255,255," + (1 - value) + ")");
        label.style.setProperty("--lg-ink-lit", lit);
      }
      if (!field) return;
      const p = localPosition(field, clear.plane);
      if (!p) return;
      if (hdr) label.style.setProperty("--lg-ink-field", radial(p, value, true));
      const mix3 = clamp(signal, 0, 1);
      const center2 = accent ? lit : "color-mix(in srgb,white " + (mix3 * 100).toFixed(2) + "%,currentColor)";
      let stops2 = "," + center2;
      if (!hdr && !accent && getComputedStyle(clear.plane).color.startsWith("rgb")) {
        label.style.setProperty("--lg-ink-lit", center2);
        stops2 = " in srgb,var(--lg-ink-lit)," + inkStops;
      }
      label.style.setProperty("--lg-ink-color", "radial-gradient(" + p + stops2 + ",currentColor 100%)");
    }
    return { paint, disable, remove: disable };
  }

  // src/contact-rim.js
  var cache2 = /* @__PURE__ */ new Map();
  function edgeMap([w, h, r], power, accent, scale) {
    const thin = clamp((2.5 - devicePixelRatio) / 1.5, 0, 1);
    const key = [w, h, r, power, accent, thin, scale].join("/");
    if (cache2.has(key)) return cache2.get(key);
    const c = document.createElement("canvas");
    const resolution = Math.min(3, Math.sqrt(6e5 / (w * h)), 4096 / w, 4096 / h);
    const width = c.width = Math.max(1, Math.round(w * resolution)), height = c.height = Math.max(1, Math.round(h * resolution));
    const ctx = c.getContext("2d", { willReadFrequently: true });
    const image = ctx.createImageData(width, height);
    const normal = {};
    for (let y = 0; y < height; y++) {
      const v = (y + 0.5) * h / height;
      for (let x = 0; x < width; x++) {
        const u = (x + 0.5) * w / width;
        if (v > 2 * scale && h - v > 2 * scale && u > Math.max(r, 2 * scale) && w - u > Math.max(r, 2 * scale))
          continue;
        const { d, nx, ny } = sampleField(normal, u, v, w, h, r, power);
        if (d > 2 * scale || d < -0.5) continue;
        const facing = (nx + ny) * Math.SQRT1_2;
        const light = accent || facing < 0 ? 1 : 0.965;
        const alpha = (0.024 + 0.976 * Math.abs(facing) ** (accent ? 1.03 : 0.96)) * light;
        const centre = 0.4 * scale + 0.125 * thin;
        const t = (d - centre) / ((d < centre ? 0.43 : 0.56) * scale + 0.21 * thin);
        image.data[(y * width + x) * 4 + 3] = 255 * alpha * Math.exp(-t * t);
      }
    }
    ctx.putImageData(image, 0, 0);
    const value = 'url("' + c.toDataURL() + '")';
    if (cache2.size >= 12) cache2.delete(cache2.keys().next().value);
    cache2.set(key, value);
    return value;
  }
  function contactRim(glass) {
    let band, source, geometry2, mode;
    return (accent, level, hdr, fx, fy, gradient, bias) => {
      if (!level || !glass.dark && !gradient || !glass.size) {
        if (band) band.style.display = "none";
        return;
      }
      if (!band) {
        band = document.createElement("span");
        glass.crest = band;
        band.dataset.glassCrest = "";
        band.style.cssText = "position:absolute;inset:0;pointer-events:none;border-radius:inherit;corner-shape:inherit;mask-size:100% 100%;mask-repeat:no-repeat";
        source = document.createElement("span");
        source.style.cssText = "position:absolute;inset:0;border-radius:inherit;corner-shape:inherit;mask-size:100% 100%;mask-repeat:no-repeat";
        band.append(source);
        glass.root.append(band);
      }
      const next = accent + ":" + hdr + ":" + !!gradient;
      if (geometry2 !== glass.mapKey || mode !== next) {
        geometry2 = glass.mapKey;
        mode = next;
        band.style.setProperty(
          "--lg-crest",
          edgeMap(glass.size, glass.contour.power, accent, glass.rimStyle.rimScale)
        );
        if (!band.style.maskImage) band.style.maskImage = "var(--lg-crest)";
        source.style.maskComposite = accent ? "intersect" : "add";
        source.style.maskSize = gradient ? "100% 100%" : "200% 200%";
        source.style.maskPosition = "0 0";
        source.style.background = hdr ? 'white url("' + white8x + '") center/cover' : "white";
      }
      band.style.display = "block";
      const assist = clamp((2.5 - devicePixelRatio) / 1.5, 0, 1);
      const dense = hdr ? 1 - assist : 0;
      if (accent) {
        const upper = 1 - mix(0.178, 0.15, dense) * bias, lower = 1 - mix(0.14, 0.28, dense) * (1 - bias);
        source.style.maskImage = gradient + ",linear-gradient(rgba(0,0,0," + upper + "),rgba(0,0,0," + lower + "))";
      } else if (gradient) source.style.maskImage = gradient;
      else lightSymbol(source, fx, fy, true);
      const gain2 = hdr ? accent ? mix(0.57 + 0.3 * bias, 0.62 + 0.19 * bias, dense) * (1 + (0.67 - 0.16 * bias) * assist) : (0.793 - 0.071 * bias) * (1 + 0.4 * assist) : accent ? 1.91 : 2.1;
      band.style.opacity = clamp(level * gain2, 0, 1);
    };
  }

  // src/contour.js
  function cornerGeometry(width, height, radius, smoothing = 0.55) {
    const limit2 = Math.min(width, height) * 0.5;
    const r = Math.max(0, Math.min(limit2, radius));
    const span = Math.min(limit2, r * (1 + Math.max(0, Math.min(1, smoothing))));
    const power = span <= r ? 2 : -Math.LN2 / Math.log1p(-r * (1 - Math.SQRT1_2) / span);
    return { span, power };
  }
  function cssContour(width, height, radius, smoothing = 0.55) {
    return cornerGeometry(
      width,
      height,
      radius,
      CSS.supports("corner-shape", "superellipse(1.5)") ? smoothing : 0
    );
  }
  function applyContour(node, { span, power }) {
    node.style.borderRadius = span + "px";
    node.style.cornerShape = power === 2 ? "round" : "superellipse(" + Math.log2(power) + ")";
  }
  function radiusOf(host, width, height) {
    const raw = getComputedStyle(host).borderTopLeftRadius.split(" ")[0];
    return Math.min(
      Math.min(width, height) / 2,
      (parseFloat(raw) || 0) * (raw.endsWith("%") ? Math.min(width, height) / 100 : 1)
    );
  }
  var contourWGSL = `
fn contour(pos:vec2f,size:vec2f,r:f32,n:f32)->vec3f{
  let q=abs(pos)-.5*size+r;
  let edge=max(q,vec2f(0));
  let axis=select(vec2f(0,1),vec2f(1,0),q.x>q.y);
  if(min(q.x,q.y)<=0.){return vec3f(sign(pos)*axis,r-max(q.x,q.y));}
  let len=pow(dot(pow(edge,vec2f(n)),vec2f(1)),1./n);
  let g=pow(edge/max(len,.0001),vec2f(n-1.));
  return vec3f(sign(pos)*g,r-len)/max(length(g),.0001);
}
`;

  // src/panel-light.js
  var fullStops = [0, 0.18, 0.36, 0.55, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.3, 2.65, 3.1, 3.6, 4.2];
  var sdrStops = [0, 0.28, 0.64, 1.64, 2.08, 2.51, 3.22, 4.2];
  var gaussian = (x) => Math.exp(-0.5 * x * x);
  var valid = (v, fallback) => Number.isFinite(v) && v > 0 ? v : fallback;
  function panelProfile(radius, spreadRadius, spread, release = 0, opacity = 1, reach = 0, control = false) {
    const initial = mix(radius, spreadRadius, spread);
    const soft = mix(1.09, 1.25, spread);
    const { width, fade: fade2, density } = control ? controlRelease(initial, release, spread, Math.sqrt(2 * Math.LN2) * soft) : releaseField(initial, reach, release, spread);
    const energy = opacity * fade2 * density;
    const strength = mix(1, 0.59, spread) * energy;
    const inkStrength = mix(3.4, 1.7, spread) * energy;
    const inkSoft = mix(1.09, 1.36, spread);
    function envelope(distance, softness) {
      const d = distance / width;
      return gaussian(d / softness) * (1 - smooth(3.1, 4.2, d));
    }
    const at = (distance) => strength * envelope(distance, soft);
    const inkGain = (distance) => inkStrength * envelope(distance, inkSoft);
    return { width, strength, at, inkGain };
  }
  function reachOf(node, w, h, x, y) {
    const span = radiusOf(node, w, h);
    const shape = getComputedStyle(node).cornerTopLeftShape;
    const n = shape?.match(/^superellipse\(([-\d.]+)\)$/);
    return lightReach(w, h, x, y, span, n ? 2 ** Number(n[1]) : 2);
  }
  function radial2(x, y, r, stops2) {
    return "radial-gradient(circle " + r.toFixed(2) + "px at " + x.toFixed(2) + "px " + y.toFixed(2) + "px," + stops2 + ")";
  }
  function ramp2(profile2, stops2, ink = false, gain2 = 1, shade = false) {
    const rgb = shade ? "0 0 0" : "255 255 255";
    return stops2.map((d) => {
      const a = ink ? profile2.inkGain(d * profile2.width) : profile2.at(d * profile2.width);
      const alpha = ink ? 1 - ((1 + a) ** (1 / 2.4) - 1) / (8 ** (1 / 2.4) - 1) : a * gain2;
      return "rgb(" + rgb + " / " + alpha.toFixed(4) + ") " + Math.round(d * 100) + "%";
    }).join(",");
  }
  var PanelLight = class {
    constructor(node, signal, reduced, options = {}, rows) {
      this.node = node;
      this.clock = clockFor(node);
      this.reduced = reduced;
      this.radius = valid(options.highlightRadius, 80);
      this.spreadRadius = valid(options.dragHighlightRadius, 128);
      this.rows = rows;
      this.ink = [];
      this.hdr = matchMedia("(dynamic-range: high)");
      this.contrast = matchMedia(
        "(forced-colors: active), (prefers-contrast: more), (prefers-reduced-transparency: reduce)"
      );
      this.wide = options.glass?.peak !== 1 && options.glass?.light !== "sdr";
      for (const media of [this.hdr, reduced, this.contrast])
        media.addEventListener(
          "change",
          () => {
            if (this.held) this.wake();
            else this.clear();
          },
          { signal }
        );
      signal.addEventListener("abort", () => this.clear(), { once: true });
    }
    press(x, y, origin) {
      const now = this.clock.now();
      this.x = x;
      this.y = y;
      this.field = new ContactField(origin?.x ?? x, origin?.y ?? y, scaleOf(this.node));
      this.field.move(x, y, now, origin?.samples);
      this.down = now;
      this.held = true;
      this.level = 0;
      this.wake();
    }
    move(x, y, samples) {
      if (!this.held) return;
      this.x = x;
      this.y = y;
      this.field.move(x, y, this.clock.now(), samples);
      this.wake();
    }
    release(immediate = false) {
      if (immediate || this.reduced.matches) return this.clear();
      if (!this.held) return;
      this.held = false;
      this.field.release(this.clock.now(), this.level);
      this.wake();
    }
    wake() {
      if (!this.frame) this.frame = this.clock.frame((t) => this.tick(t));
    }
    tick(t) {
      this.frame = 0;
      if (!this.held && !this.field.advance(t)) return this.clear();
      if (this.held) this.level = this.reduced.matches ? 1 : smooth(0, 87, t - this.down);
      const spread = this.held ? this.field.spread(t, this.reduced.matches) : this.field.mix;
      this.paint(this.x, this.y, spread, this.field.elapsed, this.held ? this.level : this.field.light);
      if (!this.held || this.level < 1 || this.field.diffuseAt !== null && spread < 1) this.wake();
    }
    pose(x, y, spread, release, intensity) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.held = false;
      this.paint(x, y, spread, release, intensity);
    }
    restoreInk() {
      for (const { undo } of this.ink) undo();
      this.ink.length = 0;
    }
    clear() {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.held = false;
      this.resetPaint();
      this.onEnd?.();
    }
    resetPaint() {
      this.restoreInk();
      if (!this.painted) return;
      this.painted = false;
      this.node.removeAttribute("data-lg-spot");
      if (this.control) this.node.removeAttribute("data-lg-pulse");
      this.node.style.removeProperty("--lg-spot-mask");
      this.node.style.removeProperty("--lg-spot-source");
    }
    paint(x, y, spread, elapsed, opacity) {
      const node = this.node;
      if (opacity < 5e-4 || this.contrast.matches) return this.resetPaint();
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) return this.resetPaint();
      const sx = node.offsetWidth / rect.width, sy = node.offsetHeight / rect.height;
      const px2 = (x - rect.left) * sx - node.clientLeft, py = (y - rect.top) * sy - node.clientTop;
      const reach = elapsed && !this.control ? reachOf(node, node.offsetWidth, node.offsetHeight, px2, py) : 0;
      const profile2 = panelProfile(
        this.radius,
        this.spreadRadius,
        spread,
        elapsed,
        opacity,
        reach,
        this.control
      );
      if (profile2.strength < 5e-4) return this.resetPaint();
      const dark = node.closest("[data-theme]")?.dataset.theme === "dark";
      const hdr = this.wide && this.hdr.matches;
      const mode = dark ? "dark" : hdr ? "hdr" : "light";
      const glyphs = dark && hdr && this.rows && !this.reduced.matches;
      if (!glyphs) this.restoreInk();
      else if (!this.ink.length) {
        this.ink = this.rows().filter(
          (el) => el.getClientRects().length && !el.matches(":disabled,[aria-disabled=true],[data-lg-destructive],[data-destructive]") && !el.querySelector("img,canvas,input,video,select,iframe")
        ).slice(0, 24).map((el) => {
          const colour = getComputedStyle(el).color;
          const undo = mountInk(el, false, true);
          el.style.setProperty("--lg-ink-lit", colour);
          return { el, undo };
        });
      }
      const positions = this.ink.map(({ el, undo }) => (undo.plane || el).getBoundingClientRect());
      if (this.control && !this.painted) {
        node.dataset.lgPulse = node.matches(".lg-track,.lg-tabs,.lg-control") ? "rail" : "fill";
      }
      if (node.dataset.lgSpot !== mode) {
        node.dataset.lgSpot = mode;
        if (mode === "hdr") node.style.setProperty("--lg-spot-source", 'url("' + white4x + '")');
        else node.style.removeProperty("--lg-spot-source");
      }
      this.painted = true;
      const gain2 = this.control && node.dataset.lgPulse === "fill" ? dark ? 0.15 : 0.32 : 1;
      const shade = this.control && node.dataset.lgPulse === "fill" && node.matches("button");
      const stops2 = hdr ? fullStops : sdrStops;
      node.style.setProperty(
        "--lg-spot-mask",
        radial2(px2, py, profile2.width, ramp2(profile2, stops2, false, gain2, shade))
      );
      if (this.ink.length) {
        const light = ramp2(profile2, fullStops, true);
        for (let i = 0; i < this.ink.length; i++) {
          const b = positions[i];
          const el = this.ink[i].el;
          el.style.setProperty(
            "--lg-ink-field",
            radial2((x - b.left) * sx, (y - b.top) * sy, profile2.width, light)
          );
        }
      }
    }
  };

  // src/motion.js
  function liftLayer(host, held, returning = false) {
    const phase = held ? "held" : returning ? "return" : "";
    if (phase) {
      if (host.dataset.lgLifted !== phase) host.dataset.lgLifted = phase;
    } else if (host.hasAttribute("data-lg-lifted")) host.removeAttribute("data-lg-lifted");
  }
  var Spring = class {
    constructor(value = 0) {
      this.reset(value);
    }
    reset(value = 0) {
      this.x = value;
      this.v = 0;
    }
    settled(target) {
      return Math.abs(this.x - target) < 5e-4 && Math.abs(this.v) < 0.01;
    }
    step(target, dt, omega, zeta, settle = true) {
      if (dt <= 0) return this.x;
      const y = this.x - target, v = this.v;
      const a = omega * zeta, b = omega * Math.sqrt(1 - zeta * zeta);
      const envelope = Math.exp(-a * dt);
      const s = b > 1e-5 ? Math.sin(b * dt) / b : dt, c = Math.cos(b * dt);
      this.x = target + envelope * (y * c + (v + a * y) * s);
      this.v = envelope * (v * c - (omega * omega * y + a * v) * s);
      if (settle && this.settled(target)) this.reset(target);
      return this.x;
    }
  };
  function pullVector(dx, dy, shortSide) {
    const distance = Math.hypot(dx, dy);
    if (!distance) return [0, 0];
    const falloff2 = Math.log1p(3 * distance / Math.max(shortSide, 1)) / (Math.LN2 * 2 * distance);
    return [dx * falloff2, dy * falloff2];
  }
  function contactPull(origin, x, y, box, beam) {
    const { width, height } = beam?.layout ?? box;
    const span = Math.min(width, height, beam ? Infinity : 150);
    return pullVector((x - origin.x) / (beam?.zoomX ?? 1), (y - origin.y) / (beam?.zoomY ?? 1), span);
  }
  var contactTiming = Object.freeze({
    down: [25, 0.78],
    buttonDown: [24.3, 0.633],
    up: [19, 0.48],
    follow: [53, 0.9],
    return: [13, 0.61],
    relax: [12.25, 0.51],
    heldCapsule: [15.8, 0.38],
    lightIn: [34, 0.85],
    lightOut: [14.25, 0.96]
  });
  function anchoredAxis(component, extension, lift, response = 1) {
    const settle = -Math.expm1(-1.4 * component * component);
    const positive = Math.max(0, extension);
    const take = 0.4 * settle * lift, budget = 0.64 * positive;
    const absorbed = take && budget ? take * budget / (take ** 4 + budget ** 4) ** 0.25 : 0;
    const strain = response * (extension - absorbed);
    const remaining = lift + Math.min(strain, 0);
    const follow = (Math.max(strain, 0) + settle * 0.5 * (remaining + Math.hypot(remaining, 1e-3))) / 2;
    const bias = response * 7e-3 * component / (1 + 0.5 * Math.abs(component));
    return [Math.sign(component) * follow + bias, strain];
  }
  function buttonGrowth(w, h, unit = 1) {
    return 16 * unit / Math.max(controlDiameter(unit), w, h);
  }
  function liftFraction(w, h, unit) {
    const short = Math.min(w, h);
    if (unit) return buttonGrowth(w, h, unit) / Math.min(1, 136 / short);
    return 0.14 + 0.06 * short / Math.max(w, h);
  }
  function pullPose(u, v, w = 1, h = 1, unit = 0, response = 1) {
    const q = Math.hypot(u, v);
    if (!q || !w || !h) return [0, 0, 0, 0];
    const short = Math.min(w, h);
    const shape = unit ? capsuleWeight(w, h) : 0;
    const capsule = shape ? capsulePull(u, v, w, h, buttonGrowth(w, h, unit), response) : null;
    if (shape === 1) return capsule;
    const lift = liftFraction(w, h, unit) / short;
    const grow = 0.185 * q, narrow = -0.16 * q / (1 + 0.56 * q);
    const along = (grow - narrow) * (u / q) ** 2;
    const [x, sx] = anchoredAxis(u, narrow + along, lift * w, response);
    const [y, sy] = anchoredAxis(v, grow - along, lift * h, response);
    const round = [x, y, sx, sy];
    return capsule ? round.map((v2, i) => mix(v2, capsule[i], shape)) : round;
  }
  function rebound(pair, weight) {
    return weight ? pair.map((v, i) => mix(v, contactTiming.heldCapsule[i], weight)) : pair;
  }
  var PressMotion = class {
    constructor(response = 1) {
      this.response = response;
      this.pressure = new Spring();
      this.x = new Spring();
      this.y = new Spring();
      this.light = new Spring();
      this.symbol = new Spring();
      this.stretch = [new Spring(), new Spring()];
      this.all = [this.pressure, this.x, this.y, this.light, this.symbol, ...this.stretch];
      this.age = 0;
    }
    reset() {
      this.active = false;
      this.age = 0;
      this.menuStart = void 0;
      for (const s of this.all) s.reset();
    }
    touch(buttonUnit = 0, menu = false) {
      this.buttonUnit = buttonUnit;
      this.capsule = 0;
      this.delay = buttonUnit ? menu ? 9e-3 : 2e-3 : 0;
      this.active = true;
      this.age = 0;
      this.menuStart = void 0;
      if (this.symbol.x < 0.76) this.symbol.reset(0.76);
    }
    // The illuminated source contracts for 1–2 display frames before its
    // outline is handed to the expanding menu. A held button can already
    // be at full lift when that handoff starts.
    get handoff() {
      if (this.menuStart === void 0) return 0;
      return clamp((this.age - this.menuStart) / 0.018, 0, 1);
    }
    step(active4, dt, u = 0, v = 0, bounds4) {
      return this.advance(
        active4,
        dt,
        pullPose(u, v, bounds4?.width, bounds4?.height, this.buttonUnit, this.response),
        this.buttonUnit && bounds4 ? capsuleWeight(bounds4.width, bounds4.height) : 0
      );
    }
    // A recording supplies observed centre and dimensions, with no finger
    // coordinates. It uses the same springs from that initial geometry.
    advance(active4, dt, [u, v, sx, sy], shape = 0) {
      this.active = active4;
      if (active4) this.capsule = shape;
      const release = active4 ? 0 : (this.capsule || 0) * smooth(0.18, 0.36, this.age);
      const t = contactTiming;
      const elapsed = active4 && this.delay ? dt - clamp(this.delay - this.age, 0, dt) : dt;
      const down = this.buttonUnit ? t.buttonDown : t.down;
      const p = this.pressure.step(+active4, elapsed, ...active4 ? down : rebound(t.up, release));
      const tracking = active4 ? t.follow : rebound(t.return, release);
      this.x.step(active4 ? u : 0, dt, ...tracking);
      this.y.step(active4 ? v : 0, dt, ...tracking);
      const gain2 = active4 ? clamp(p * 2, 0, 1) : 0;
      const target = [sx * gain2, sy * gain2];
      const strain = active4 ? t.follow : rebound(t.relax, release);
      const pair = this.capsule === 1;
      for (let i = 0; i < this.stretch.length; i++) this.stretch[i].step(target[i], dt, ...strain, !pair);
      if (pair && this.stretch.every((s, i) => s.settled(target[i])))
        this.stretch.forEach((s, i) => s.reset(target[i]));
      this.light.step(+active4, dt, ...active4 ? t.lightIn : t.lightOut);
      if (active4) {
        const flashTime = clamp(0.17 - this.age, 0, dt);
        this.symbol.step(0.94, flashTime, ...t.lightIn);
        this.symbol.step(0.57, dt - flashTime, ...t.lightIn);
        this.age += dt;
      } else this.symbol.step(0, dt, ...t.lightOut);
      if (!active4) {
        const pressureLimit = release ? 1 / 512 : 1e-3;
        if (this.all.every(
          (s) => Math.abs(s.x) < (s === this.pressure ? pressureLimit : 1e-3) && Math.abs(s.v) < 0.024
        ))
          this.reset();
        return this.all.some((s) => s.x || s.v);
      }
      return this.age <= 0.17 || this.pressure.x !== 1 || this.light.x !== 1 || this.symbol.x !== 0.57 || this.x.x !== u || this.y.x !== v || this.stretch.some((s, i) => s.x !== target[i]) || this.all.some((s) => s.v);
    }
    matrix(w, h, amount = 1) {
      return deformation(
        this.pressure.x * (1 - 0.27 * this.handoff),
        this.x.x,
        this.y.x,
        w,
        h,
        amount,
        this.stretch.map((s) => s.x),
        this.buttonUnit
      );
    }
  };
  function deformation(pressure, u, v, w, h, amount = 1, strain, unit = 0) {
    const short = Math.min(w, h);
    const m = amount * Math.min(1, 136 / short);
    const lift = 1 + m * pressure * liftFraction(w, h, unit);
    if (!strain) {
      const [dx, dy, sx, sy] = pullPose(u, v, w, h, unit);
      const gain2 = clamp(pressure, 0, 1);
      u = dx;
      v = dy;
      strain = [sx * gain2, sy * gain2];
    }
    const x = short / w * m, y = short / h * m;
    const travel = m * short;
    return [lift + x * strain[0], 0, 0, lift + y * strain[1], u * travel, v * travel];
  }
  function contentBox(label, signal) {
    if (!label) return;
    const { transform, display } = label.style;
    const style = getComputedStyle(label);
    const authored = transform || style.transform;
    if (style.display === "inline" && label instanceof HTMLElement) {
      label.style.display = "inline-block";
      signal.addEventListener(
        "abort",
        () => {
          label.style.display = display;
        },
        { once: true }
      );
    }
    let pivot;
    return (matrix, w, h) => {
      if (!matrix) {
        pivot = null;
        return transform;
      }
      if (!pivot || pivot.w !== w || pivot.h !== h) {
        const host = label.parentElement;
        let x = 0, y = 0;
        if (host && label.offsetParent === host) {
          const css = getComputedStyle(label);
          const [ox, oy] = css.transformOrigin.split(" ").map(parseFloat);
          const base = host.getBoundingClientRect();
          const own = css.transform === "none" ? new DOMMatrixReadOnly() : new DOMMatrixReadOnly(css.transform);
          if (own.is2D && !own.b && !own.c && own.a > 0 && own.d > 0 && css.translate === "none" && css.rotate === "none" && css.scale === "none" && Math.abs(base.width - host.offsetWidth) <= 0.5 && Math.abs(base.height - host.offsetHeight) <= 0.5) {
            const ink = label.getBoundingClientRect();
            x = ink.x + own.a * ox - own.e - base.x - base.width / 2;
            y = ink.y + own.d * oy - own.f - base.y - base.height / 2;
          } else {
            x = label.offsetLeft + ox - host.clientWidth / 2;
            y = label.offsetTop + oy - host.clientHeight / 2;
          }
        }
        pivot = { x, y, w, h };
      }
      const m = matrix.slice();
      m[4] += (m[0] - 1) * pivot.x;
      m[5] += (m[3] - 1) * pivot.y;
      return "matrix(" + m.join(",") + ")" + (authored && authored !== "none" ? " " + authored : "");
    };
  }
  function illumination(host) {
    const el = document.createElement("span");
    el.setAttribute("aria-hidden", "true");
    el.dataset.glassLight = "";
    el.style.cssText = "position:absolute;inset:0;display:block;pointer-events:none;border-radius:inherit;z-index:2147483646;opacity:0";
    host.append(el);
    let last = "";
    return {
      el,
      invalidate() {
        last = "";
      },
      paint(strength, hdr, peak, x = 0.5, y = 0.5, field, behind = false, wash = 0) {
        const power = clamp(strength, 0, 1);
        if (!power) {
          el.style.opacity = 0;
          return;
        }
        el.style.zIndex = behind ? "-1" : "2147483646";
        const useHDR = hdr && peak > 1;
        const key = String(useHDR);
        if (key !== last) {
          el.style.background = useHDR ? 'url("' + white4x + '") center/cover' : "white";
          last = key;
        }
        const opacity = power * (useHDR ? (peak - 1) * (field ? 0.2 : 0.16) : 0.145);
        el.style.opacity = opacity;
        el.style.maskImage = field ? materialMask(field, wash, opacity * (useHDR ? 4 ** (1 / 2.4) : 1)) : "radial-gradient(ellipse at " + x * 100 + "% " + y * 100 + "%,#fff 0%,rgba(0,0,0,.74) " + Math.round(12 + power * 65) + "%,rgba(0,0,0,.64) 100%)";
      }
    };
  }
  function symbolLight2(label, signal) {
    if (!label) return () => {
    };
    const contrast = matchMedia("(prefers-contrast: more), (forced-colors: active)");
    let active4, effect, darkInk;
    const clear = () => {
      effect?.cancel();
      effect = active4 = null;
    };
    signal.addEventListener("abort", clear, { once: true });
    contrast.addEventListener("change", clear, { signal });
    return (level) => {
      const svg2 = label.firstElementChild;
      if (level <= 0 || contrast.matches || !svg2 || svg2.localName !== "svg" || label.childElementCount !== 1 || [...label.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) {
        if (effect) clear();
        return;
      }
      if (svg2 !== active4) {
        clear();
        if (!svg2.animate || svg2.querySelector("text,image,foreignObject")) return;
        active4 = svg2;
        const color = getComputedStyle(svg2).color;
        const rgb = color.startsWith("rgb") ? color.match(/[\d.]+/g)?.map(Number) : null;
        darkInk = rgb?.length >= 3 && 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] < 115;
        effect = svg2.animate([{ offset: 1, color: "#fff" }], { duration: 1e3, fill: "both" });
        effect.pause();
      }
      effect.currentTime = 1e3 * clamp(level, 0, 1);
      return darkInk;
    };
  }
  function bindPress(host, { motion, signal, draw, enabled = () => true, canPull = true, keepAlive, spot }) {
    const clock = clockFor(host);
    const live = new PressMotion(spot ? 1 : buttonResponse);
    let state = live;
    let frame2 = 0, last = 0, holdUntil = 0, source = null, origin, bounds4;
    let targetX = 0, targetY = 0, focusX = 0.5, focusY = 0.5;
    let tracking, beam, needsLift = false;
    function paint() {
      draw(state, focusX, focusY, beam);
    }
    function present(snapshot, fx, fy, contact = null) {
      state = snapshot;
      beam = contact;
      focusX = fx;
      focusY = fy;
      paint();
    }
    function tick(now) {
      frame2 = 0;
      const dt = Math.max(0, (now - last) / 1e3);
      last = now;
      const active4 = source !== null || now < holdUntil || needsLift;
      const moving = state.step(active4, dt, targetX, targetY, beam?.layout ?? bounds4);
      if (state.pressure.x >= 0.9) needsLift = false;
      const radiating = beam?.advance(now);
      if (!moving && !active4) {
        if (!radiating) beam = null;
        if (!spot) liftLayer(host, false);
      }
      paint();
      if (moving || radiating || active4 && (source === null || beam && beam.diffuseAt !== null && beam.mix < 1 || keepAlive?.(state)))
        frame2 = clock.frame(tick);
    }
    function wake() {
      if (frame2) return;
      last = clock.now();
      frame2 = clock.frame(tick);
    }
    function begin(id2, px2, py, target) {
      if (source !== null || host.matches(":disabled,[aria-disabled=true]") || host.closest("[inert]"))
        return;
      bounds4 = host.getBoundingClientRect();
      if (!bounds4.width || !bounds4.height) return;
      if (state !== live) {
        state = live;
        live.reset();
      }
      source = id2;
      if (!spot) liftLayer(host, true);
      const unit = spot ? 0 : scaleOf(host);
      const button = !spot && host.matches("button,a,[role=button],.lg-button,[data-lg=button],[data-glass-control]");
      if (spot) spot.press(px2, py);
      else {
        beam = new ContactField(px2, py, unit, bounds4, {
          width: pressLength(host.offsetWidth, bounds4.width) || bounds4.width,
          height: pressLength(host.offsetHeight, bounds4.height) || bounds4.height
        });
        beam.target = target;
        beam.direct = button || host.matches(".lg-search");
        beam.mix = 0;
      }
      origin = { x: px2, y: py };
      targetX = targetY = 0;
      holdUntil = clock.now() + 70;
      needsLift = true;
      focusX = clamp((px2 - bounds4.left) / bounds4.width, 0, 1);
      focusY = clamp((py - bounds4.top) / bounds4.height, 0, 1);
      if (motion.matches) {
        state.pressure.reset(0.65);
        state.light.reset(0.65);
        paint();
      } else {
        state.touch(button ? unit : 0, button && host.getAttribute("aria-haspopup") === "menu");
        paint();
        wake();
      }
    }
    function move(e) {
      if (e.pointerId !== source) return;
      if (e.buttons === 0) {
        end();
        return;
      }
      const samples = e.getCoalescedEvents?.();
      spot?.move(e.clientX, e.clientY, samples);
      if (beam && canPull) {
        beam.move(e.clientX, e.clientY, clock.now(), samples);
        focusX = (e.clientX - bounds4.left) / bounds4.width;
        focusY = (e.clientY - bounds4.top) / bounds4.height;
        if (motion.matches) {
          beam.mix = beam.spread(clock.now(), true);
          paint();
        }
      }
      if (motion.matches || !canPull) return;
      [targetX, targetY] = contactPull(origin, e.clientX, e.clientY, bounds4, beam);
      wake();
    }
    function end(cancel = false) {
      if (source === null) return;
      tracking?.abort();
      spot?.release(cancel);
      if (beam && !cancel && !motion.matches && state.menuStart === void 0) {
        beam.release(clock.now(), state.light.x);
        beam.symbol = state.symbol.x;
      }
      if (!spot) liftLayer(host, false, true);
      source = null;
      targetX = targetY = 0;
      if (cancel) {
        holdUntil = 0;
        needsLift = false;
      }
      if (motion.matches) reset2();
      else wake();
    }
    function reset2() {
      spot?.clear();
      if (!spot) liftLayer(host, false);
      tracking?.abort();
      source = null;
      holdUntil = 0;
      needsLift = false;
      cancelAnimationFrame(frame2);
      frame2 = 0;
      state = live;
      state.reset();
      beam = null;
      targetX = targetY = 0;
      focusX = focusY = 0.5;
      paint();
    }
    const on = (el, name, fn) => el.addEventListener(name, fn, { signal });
    let cancelledId;
    host.addEventListener(
      "click",
      (e) => {
        if (cancelledId !== void 0 && e.detail && (!e.pointerId || e.pointerId === cancelledId)) {
          cancelledId = void 0;
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      },
      { capture: true, signal }
    );
    function down(e, bridge = false) {
      if (!e.isPrimary || e.button !== 0 || source !== null || !enabled(e, bridge)) return;
      cancelledId = void 0;
      begin(e.pointerId, e.clientX, e.clientY, e.target);
      if (source !== e.pointerId) return;
      const framedButton = window !== window.parent && e.pointerType === "mouse" && host.matches("button") && !host.hasAttribute("data-glass-handle") && host.contains(e.target);
      if (framedButton) {
        try {
          host.setPointerCapture(e.pointerId);
        } catch {
        }
      }
      tracking = new AbortController();
      const listen = { capture: true, passive: true, signal: tracking.signal };
      window.addEventListener("pointermove", move, listen);
      for (const name of ["pointerup", "pointercancel", "lostpointercapture"])
        window.addEventListener(
          name,
          (event) => {
            if (event.pointerId !== source) return;
            if (framedButton && name === "pointerup" && host.hasPointerCapture(source)) {
              const hit = host.getRootNode().elementFromPoint?.(event.clientX, event.clientY);
              if (!hit || !host.contains(hit)) cancelledId = source;
            }
            end(name !== "pointerup");
          },
          listen
        );
    }
    on(host, "pointerdown", down);
    on(host, "keydown", (e) => {
      if (!e.repeat && [" ", "Enter"].includes(e.key) && e.target === host && host.matches("button,[role=button]") && enabled(e)) {
        const r = host.getBoundingClientRect();
        begin(e.key, r.left + r.width / 2, r.top + r.height / 2);
      }
    });
    on(host, "keyup", (e) => {
      if (e.key === source) end();
    });
    on(host, "blur", () => {
      if (typeof source === "string") end(true);
    });
    on(window, "blur", reset2);
    on(document, "visibilitychange", () => {
      if (document.hidden) reset2();
    });
    on(motion, "change", reset2);
    const dispose = () => {
      if (!spot) liftLayer(host, false);
      tracking?.abort();
      cancelAnimationFrame(frame2);
    };
    signal.addEventListener("abort", dispose, { once: true });
    function completeLift() {
      if (motion.matches || !state.active) return 0;
      if (beam) {
        beam.up = void 0;
        beam.elapsed = 0;
        beam.light = beam.flash = beam.symbol = void 0;
      }
      state.menuStart = Math.max(0.115, state.age);
      const until = clock.now() + (state.menuStart + 0.018 - state.age) * 1e3;
      holdUntil = Math.max(holdUntil, until + 29);
      wake();
      return until;
    }
    return { reset: reset2, down, release: () => end(), completeLift, paint, present, dispose };
  }
  function alignBackdrop(pane, face, box) {
    if (!face) {
      pane.style.transform = "";
      return;
    }
    const dpr = devicePixelRatio;
    function bias(pos, scale) {
      const origin = Math.round(pos) * dpr;
      return (Math.floor(origin) + 0.5 - origin) / (scale * dpr);
    }
    pane.style.transform = "translate(" + bias(box?.left || 0, face[0]) + "px," + bias(box?.top || 0, face[3]) + "px)";
  }
  function bindMotion(glass, mounted2) {
    const {
      host,
      root,
      glow,
      motion,
      events: { signal }
    } = glass;
    const light = illumination(host);
    const content = host.querySelector(":scope > [data-glass-content]");
    const editable = content?.classList.contains("lg-search-content");
    const initial = content?.style.transform;
    const styled = content?.hasAttribute("style");
    const project = contentBox(content, signal);
    const flash = symbolLight2(content, signal);
    const lamp = pressLamp(light.el, content);
    const crest = contactRim(glass);
    let profile2 = "standard", special = false;
    const contrast = matchMedia("(prefers-contrast:more),(forced-colors:active)");
    let sampleBox;
    let lastAge = -1, lastStyle, lastDark, lastSize;
    function draw(state, fx, fy, beam) {
      const power = state.pressure.x;
      const { motionStrength, shine, peak } = glass.options;
      const size = glass.size;
      const strength = motion.matches ? 0 : motionStrength;
      const amount = clamp(beam?.light ?? state.light.x, 0, 1);
      const symbol = beam?.symbol ?? state.symbol.x;
      if (state.age <= 0 || lastAge < 0 || state.age < lastAge || lastStyle !== glass.options || lastDark !== glass.dark || lastSize !== size) {
        profile2 = pressProfile(glass, content, state.buttonUnit || 1);
        lastStyle = glass.options;
        lastDark = glass.dark;
        lastSize = size;
      }
      lastAge = state.age;
      special = profile2 !== "standard" && !motion.matches && !contrast.matches;
      const accent = profile2 === "accent";
      let transform = "";
      const w = pressLength(size?.[0], beam?.layout.width), h = pressLength(size?.[1], beam?.layout.height);
      glass.face = null;
      if (strength && size && (power || state.x.x || state.y.x || state.stretch.some((s) => s.x))) {
        const m = state.matrix(w, h, strength);
        glass.face = m;
        transform = "matrix(" + m.join(",") + ")";
      }
      const lens = glass.state.lens === "svg" && glass.face;
      if (!lens) sampleBox = null;
      else if (beam) sampleBox = beam.box;
      else if (!Number.isInteger(devicePixelRatio)) sampleBox ??= host.getBoundingClientRect();
      alignBackdrop(glass.backdrop.pane, lens, sampleBox);
      root.style.transform = transform;
      if (project) content.style.transform = project(glass.face, w, h);
      if (editable) {
        if (glass.face && beam?.target?.value && beam.target.matches("input")) {
          const origin = (beam.startX - beam.box.left) / beam.box.width - 0.5;
          const lift = strength * power * buttonGrowth(w, h, state.buttonUnit);
          content.style.setProperty("--lg-caret-x", -origin * w * lift / glass.face[0] + "px");
        } else content.style.removeProperty("--lg-caret-x");
      }
      const field = beam && size ? buttonField(beam, beam.mix, fx, fy, w, h, glass.face) : null;
      const intensity = shine * (field?.strength ?? 1);
      const inkBacking = editable && glass.dark ? 0.4 : 1;
      const darkSymbol = flash(field || motion.matches || accent ? 0 : state.symbol.x * shine);
      light.el.style.transform = transform;
      const extended = glass.state.hdr && glass.state.light !== "sdr" && peak > 1;
      const flashGain = beam?.flash ?? (state.active ? 1 : amount);
      const signal2 = special ? Math.max(pressEnvelope(profile2, state.age), state.handoff) * flashGain * intensity : 0;
      if (special && signal2 > 0) {
        lamp.paint(profile2, signal2, amount * intensity, extended && glass.state.light === "avif", field);
        light.invalidate();
      } else {
        if (!special && field && !editable && !motion.matches && !contrast.matches && symbol * intensity > 0) {
          lamp.paint("standard", symbol * intensity, amount, false, field);
        } else lamp.disable();
        light.paint(
          amount * intensity * inkBacking,
          extended,
          peak,
          fx,
          fy,
          field,
          editable || motion.matches || contrast.matches
        );
      }
      glass.focus = [clamp(fx, 0, 1), clamp(fy, 0, 1), amount * (field?.strength ?? 1)];
      const bloom = darkSymbol && (!glass.state.hdr || glass.state.light === "sdr");
      let edgeLevel = 0, edgeGradient, edgeBias = 0;
      if (!amount) glow.style.opacity = 0;
      else if (field) {
        if (special) {
          const gain2 = accent ? accentSpot(Math.min(0.738, state.age), size[0], size[1], "center")[0] : symbolGain(state.age, state.handoff);
          edgeLevel = clamp(gain2 * intensity * flashGain, 0, 1);
          edgeBias = accent ? clamp((gain2 - 0.32) / 0.305, 0, 1) : state.handoff ** 2;
          edgeGradient = field.mask;
        } else if (!motion.matches && !contrast.matches) {
          edgeLevel = clamp(amount * intensity * 0.32, 0, 1);
          edgeGradient = field.mask;
        }
        const wash = extended ? 0.27 - 0.23 * clamp((peak - 1) / 1.4, 0, 1) : 0.27;
        const base = contrast.matches || motion.matches ? 0 : pressWash(beam, amount, glass.dark) * shine;
        const opacity = Math.max(base, special ? edgeLevel : amount * wash * intensity);
        glow.style.background = materialMask(field, base, opacity);
        glow.style.opacity = opacity * inkBacking;
      } else if (!special) {
        glow.style.opacity = amount * (bloom ? 1 : 0.57) * shine * inkBacking;
        const center2 = fx * 100 + "% " + fy * 100 + "%";
        glow.style.background = "radial-gradient(circle at " + center2 + ",#ffffff78,transparent " + Math.round(25 + amount * 52) + "%)" + (bloom ? ",radial-gradient(ellipse at 28% 44%, #ffffffba, #ffffff29 89%)" : "");
      } else {
        if (accent) {
          const center2 = fx * 100 + "% " + fy * 100 + "%";
          const [gain2, gradient] = accentSpot(state.age, size[0], size[1], center2);
          edgeLevel = clamp(gain2 * shine * (state.active ? 1 : amount), 0, 1);
          edgeGradient = gradient;
          edgeBias = clamp((gain2 - 0.32) / 0.305, 0, 1);
          glow.style.opacity = edgeLevel;
          glow.style.background = gradient;
        } else {
          const gain2 = symbolGain(state.age, state.handoff);
          edgeBias = state.handoff * state.handoff;
          edgeLevel = clamp(gain2 * shine * (state.active ? 1 : amount), 0, 1);
          glow.style.opacity = edgeLevel;
          lightSymbol(glow, fx, fy);
        }
      }
      crest(accent, edgeLevel, extended && glass.state.light === "avif", fx, fy, edgeGradient, edgeBias);
      glass.refractionGain = 1 + strength * clamp(power, 0, 1) * 0.18;
      glass.backdrop.gain(glass.refractionGain);
      glass.drawGPU();
      glass.onMotion?.();
    }
    const contact = bindPress(host, {
      motion,
      signal,
      draw,
      keepAlive: (state) => special && state.age < (profile2 === "accent" ? 1.46 : 0.79),
      enabled: (e, bridge) => glass.options.interactive && !(editable && content.querySelector("input:disabled")) && (bridge || e.composedPath().find((node) => mounted2.has(node)) === host)
    });
    contrast.addEventListener("change", contact.paint, { signal });
    return {
      ...contact,
      menuLift: contact.completeLift,
      light: light.el,
      dispose() {
        contact.dispose();
        lamp.remove();
        light.el.remove();
        if (content) {
          content.style.transform = initial;
          if (editable) content.style.removeProperty("--lg-caret-x");
          if (!styled && !content.style.length && content.hasAttribute("style"))
            content.removeAttribute("style");
        }
      }
    };
  }
  function bindSurface(host, motion, signal, strength, enabled, options = {}, viewport = host) {
    const captions = ":scope > :is(h1,h2,h3,p):not(:has(*))";
    const selector = options.highlightLabels ? captions + "," + options.highlightLabels : captions;
    const spot = new PanelLight(
      viewport,
      signal,
      motion,
      options,
      () => Array.from(viewport.querySelectorAll(selector))
    );
    let effect;
    const clear = () => {
      effect?.cancel();
      effect = void 0;
    };
    signal.addEventListener("abort", clear, { once: true });
    return bindPress(host, {
      motion,
      signal,
      spot,
      enabled(e) {
        if (e.type !== "pointerdown" || !enabled(e) || e.defaultPrevented) return false;
        if (e.target.closest(
          "input,textarea,select,[contenteditable=true],:disabled,[aria-disabled=true],.lg-control,.lg-button,.lg-tabs,.lg-segment,[data-glass-ignore]"
        ))
          return false;
        const r = host.getBoundingClientRect();
        return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      },
      draw(state) {
        const w = host.offsetWidth, h = host.offsetHeight;
        if (!w || !h || motion.matches || !state.all.some((s) => s.x || s.v)) {
          clear();
          return;
        }
        const m = state.matrix(w, h, strength);
        if (viewport !== host) {
          m[4] += w * (1 - m[0]) / 2;
          m[5] += h * (1 - m[3]) / 2;
        }
        const frame2 = { transform: "matrix(" + m.join(",") + ")" };
        if (!effect) {
          effect = host.animate([frame2, frame2], { duration: 1, fill: "both", composite: "add" });
          effect.pause();
        } else effect.effect.setKeyframes([frame2, frame2]);
      }
    });
  }

  // src/backdrop.js
  var serial = 0;
  var scaledBlur = (px2) => px2 + "px * var(--lg-blur-scale, 1)";
  var backdropBlur = (px2) => "blur(calc(" + scaledBlur(px2) + "))";
  var blurSteps = [2, 7, 14];
  var samplesPerPixel = [Infinity, 1, 0.625, 0.4];
  function observeBlur(parent, observer2, blur) {
    const probe = document.createElement("span");
    probe.setAttribute("aria-hidden", "true");
    probe.style.cssText = "all:initial;font:inherit;position:absolute;top:0;left:0;height:0;contain:strict;visibility:hidden;pointer-events:none";
    function set(px2) {
      const steps = blurSteps.map(
        (t) => "clamp(0px,round(down," + scaledBlur(px2) + " / " + t + ",1px),1px)"
      );
      probe.style.width = "calc(1px + " + steps.join(" + ") + ")";
    }
    set(blur);
    parent.append(probe);
    observer2.observe(probe);
    let delivered = 0;
    return {
      set,
      record(entries2) {
        for (const entry of entries2)
          if (entry.target === probe) delivered = Math.round(entry.contentRect.width);
      },
      // Read alongside the owner's existing layout measurements. A hidden
      // dialog prepared at idle has no offsetWidth, but has a computed width.
      limit(appliedBlur) {
        const width = Math.round(parseFloat(getComputedStyle(probe).width));
        if (delivered && delivered !== width) {
          observer2.unobserve(probe);
          observer2.observe(probe);
          delivered = 0;
        }
        if (Number.isFinite(appliedBlur)) {
          const band = blurSteps.findIndex((threshold) => appliedBlur < threshold);
          return band < 0 ? samplesPerPixel.at(-1) : samplesPerPixel[band];
        }
        return samplesPerPixel[width - 1] ?? Infinity;
      },
      remove: () => probe.remove()
    };
  }
  var ns = "http://www.w3.org/2000/svg";
  var blackFloor = [
    0.1,
    0.102,
    0.111,
    0.18,
    0.243,
    0.307,
    0.37,
    0.434,
    0.497,
    0.56,
    0.623,
    0.686,
    0.749,
    0.812,
    0.875,
    0.938,
    1
  ];
  var floorCurve = blackFloor.join(" ");
  function svg(tag, attrs) {
    const node = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
  }
  function colorMatrix(gray, color, base, opaque = false) {
    const y = [0.2126, 0.7152, 0.0722];
    const rows = y.map((_, i) => [
      ...y.map((weight, j) => (i === j ? color : 0) + weight * (gray - color)),
      0,
      base
    ]);
    rows.push(opaque ? [0, 0, 0, 0, 1] : [0, 0, 0, 1, 0]);
    return rows.flat().join(" ");
  }
  var buttonLight = colorMatrix(0.16, 0.8, 0.457, true);
  var panelLight = colorMatrix(-0.55, 0.8, 0.62);
  function autoLens() {
    const chromium = navigator.userAgentData?.brands?.some((b) => b.brand === "Chromium") || /(?:Chrome|Chromium)\//.test(navigator.userAgent);
    return chromium && CSS.supports("backdrop-filter", "url(#lg)") ? "svg" : "css";
  }
  var usesSvgFilter = (lens, refraction, dark) => lens === "svg" && (refraction > 0 || dark);
  function makeBackdrop(root, dispersion = false, attachPane = true) {
    const id2 = "liquid-optics-" + ++serial;
    const defs = svg("svg", {
      width: 0,
      height: 0,
      "aria-hidden": true,
      style: "position:absolute;pointer-events:none"
    });
    const pad2 = dispersion ? dropletGuard : 0;
    const filter = svg("filter", {
      id: id2,
      x: "0%",
      y: "0%",
      width: "100%",
      height: "100%",
      "color-interpolation-filters": "sRGB"
    });
    if (pad2) {
      filter.setAttribute("filterUnits", "userSpaceOnUse");
      filter.setAttribute("x", -pad2);
      filter.setAttribute("y", -pad2);
    }
    const field = svg("feImage", {
      x: -pad2,
      y: -pad2,
      width: "100%",
      height: "100%",
      preserveAspectRatio: "none",
      result: "vector"
    });
    const offset = svg("feDisplacementMap", {
      in: "SourceGraphic",
      in2: "vector",
      scale: 0,
      xChannelSelector: "A",
      yChannelSelector: "G"
    });
    filter.append(field);
    const offsets = [];
    const fields2 = [field];
    if (dispersion) {
      for (let i = 0; i < 3; i++) {
        const node = offset.cloneNode();
        if (i) {
          const band = field.cloneNode(false);
          band.setAttribute("result", "vector" + i);
          fields2.push(band);
          filter.append(band);
          node.setAttribute("in2", "vector" + i);
        }
        offsets.push(node);
        const pass = svg("feColorMatrix", {
          type: "matrix",
          result: "band" + i,
          values: Array.from({ length: 20 }, (_, j) => +(j === i * 6 || j === 18)).join(" ")
        });
        filter.append(node, pass);
      }
      filter.append(
        svg("feBlend", { mode: "screen", in: "band0", in2: "band1", result: "rg" }),
        svg("feBlend", { mode: "screen", in: "rg", in2: "band2" })
      );
    } else {
      filter.append(offset);
      offsets.push(offset);
    }
    filter.lastElementChild.setAttribute("result", "refracted");
    defs.append(filter);
    root.append(defs);
    const pane = document.createElement("span");
    pane.style.cssText = "position:absolute;inset:0;border-radius:inherit;pointer-events:none;";
    pane.style.cornerShape = "inherit";
    if (attachPane) root.append(pane);
    let amount = 0, gain2 = 1, lastWidth, lastHeight, lastVector;
    const displace = () => {
      for (const node of offsets) node.setAttribute("scale", 2 * amount * gain2);
    };
    let transfer, matte, composite, floor;
    const apply = (lens, vector, refraction, blur, saturation, width, height, dark = false, coverage) => {
      if (coverage && lens === "svg" && !matte) {
        matte = field.cloneNode(false);
        matte.setAttribute("result", "coverage");
        composite = svg("feComposite", { in2: "coverage", operator: "in" });
      }
      const clipped = coverage && lens === "svg";
      if (clipped) {
        if (matte.getAttribute("href") !== coverage) matte.setAttribute("href", coverage);
        if (!matte.parentNode) filter.prepend(matte);
      } else {
        matte?.remove();
        composite?.remove();
      }
      if (dark && floor !== +dark) {
        if (!transfer) {
          transfer = svg("feComponentTransfer", { result: "transmitted" });
          for (const component of "RGB") transfer.append(svg("feFunc" + component, { type: "table" }));
        }
        floor = +dark;
        const curve = floor === 1 ? floorCurve : blackFloor.map((v, i) => (i / 16 + (v - i / 16) * floor).toFixed(5)).join(" ");
        for (const channel of transfer.children) channel.setAttribute("tableValues", curve);
      }
      if (dark && !transfer.parentNode)
        filter.insertBefore(transfer, composite?.parentNode ? composite : null);
      if (!dark) transfer?.remove();
      if (clipped && !composite.parentNode) filter.append(composite);
      const previous = amount;
      amount = lens === "svg" ? refraction : 0;
      const warp = usesSvgFilter(lens, refraction, dark);
      if (previous !== amount) displace();
      if (warp) {
        if (lastVector !== vector) {
          apply.resize(width ?? root.clientWidth, height ?? root.clientHeight);
          fields2.forEach((node, i) => {
            const href = dispersion ? vector[i] : vector;
            if (node.getAttribute("href") !== href) node.setAttribute("href", href);
          });
          lastVector = vector;
        } else if (width && height) {
          apply.resize(width, height);
        }
      }
      const effects = [
        blur > 0 ? backdropBlur(blur) : "",
        saturation !== 1 ? "saturate(" + saturation + ")" : "",
        warp ? 'url("#' + id2 + '")' : ""
      ].filter(Boolean).join(" ") || "none";
      pane.style.backdropFilter = effects;
      pane.style.webkitBackdropFilter = effects;
    };
    let tone, crest;
    function reflect(mask, source, light, boost) {
      if (!mask || !boost) {
        crest?.forEach((node) => node.remove());
        return;
      }
      const end = composite?.parentNode ? composite : null;
      crest ??= [
        svg("feImage", { x: 0, y: 0, result: "crest", preserveAspectRatio: "none" }),
        svg("feColorMatrix", { in: source, type: "matrix", result: "light" }),
        svg("feComposite", { in: "light", in2: "crest", operator: "in", result: "reflection" }),
        svg("feComposite", { in: "transmitted", in2: "reflection", operator: "arithmetic", k2: 1 })
      ];
      if (crest[0].getAttribute("href") !== mask) {
        crest[0].setAttribute("width", lastWidth);
        crest[0].setAttribute("height", lastHeight);
        crest[0].setAttribute("href", mask);
      }
      if (crest[1].getAttribute("in") !== source) crest[1].setAttribute("in", source);
      if (crest[1].getAttribute("values") !== light) crest[1].setAttribute("values", light);
      if (+crest[3].getAttribute("k3") !== boost) crest[3].setAttribute("k3", boost);
      if (!crest[0].parentNode) for (const node of crest) filter.insertBefore(node, end);
    }
    apply.rim = (mask, strength) => reflect(mask, "refracted", buttonLight, 2 * strength);
    apply.tone = (profile2, mask) => {
      if (!profile2) {
        tone?.remove();
        reflect(null);
        return;
      }
      const { gray, color, base } = profile2;
      tone ??= svg("feColorMatrix", { type: "matrix", result: "transmitted" });
      tone.setAttribute("values", colorMatrix(gray, color, base / 255));
      const end = composite?.parentNode ? composite : null;
      if (!tone.parentNode) filter.insertBefore(tone, end);
      reflect(mask, "transmitted", panelLight, 2);
    };
    apply.softenRim = (mask, sigma) => {
      pane.style.maskImage = 'linear-gradient(black,black),url("' + mask + '")';
      pane.style.maskSize = "100% 100%";
      pane.style.maskComposite = "exclude";
      pane.style.backdropFilter += " blur(" + sigma.toFixed(3) + "px)";
    };
    const blends = /* @__PURE__ */ new Map();
    function variant(name, vectors) {
      let channels2 = blends.get(name);
      if (!vectors) {
        channels2?.forEach(({ image, mix: mix3 }) => {
          image.remove();
          mix3.remove();
        });
        blends.delete(name);
        return;
      }
      if (!channels2) {
        channels2 = fields2.map((field2, i) => {
          const image = field2.cloneNode(false);
          image.setAttribute("result", name + i);
          const mix3 = svg("feComposite", {
            in2: name + i,
            operator: "arithmetic",
            result: name + "Blend" + i
          });
          offsets[i].before(image, mix3);
          return { image, mix: mix3 };
        });
        blends.set(name, channels2);
      }
      channels2.forEach(({ image }, i) => {
        image.setAttribute("width", lastWidth + 2 * pad2);
        image.setAttribute("height", lastHeight + 2 * pad2);
        if (image.getAttribute("href") !== vectors[i]) image.setAttribute("href", vectors[i]);
      });
      let last;
      return (base, fraction) => {
        const changed = last !== fraction;
        last = fraction;
        return channels2.map(({ mix: mix3 }, i) => {
          if (changed) {
            mix3.setAttribute("k2", 1 - fraction);
            mix3.setAttribute("k3", fraction);
          }
          if (mix3.getAttribute("in") !== base[i]) mix3.setAttribute("in", base[i]);
          return fraction === 0 ? base[i] : fraction === 1 ? name + i : name + "Blend" + i;
        });
      };
    }
    apply.alternate = (rest, moving) => {
      const travel = variant("moving", moving);
      const shrink = variant("rest", rest);
      const primary = fields2.map((field2) => field2.getAttribute("result"));
      let lastTravel, lastShrink;
      const update2 = (weight, gap = 0) => {
        if (lastTravel === gap && lastShrink === weight) return;
        lastTravel = gap;
        lastShrink = weight;
        let sources = primary;
        if (travel) sources = travel(sources, gap);
        if (shrink) sources = shrink(sources, weight);
        offsets.forEach((offset2, i) => {
          if (offset2.getAttribute("in2") !== sources[i]) offset2.setAttribute("in2", sources[i]);
        });
      };
      update2(0);
      return travel || shrink ? update2 : null;
    };
    apply.gain = (value) => {
      if (gain2 === value) return;
      gain2 = value;
      if (amount) displace();
    };
    apply.resize = (w, h) => {
      if (lastWidth !== w) {
        lastWidth = w;
        if (pad2) filter.setAttribute("width", w + 2 * pad2);
        for (const node of fields2) node.setAttribute("width", w + 2 * pad2);
        matte?.setAttribute("width", w);
        crest?.[0].setAttribute("width", w);
      }
      if (lastHeight !== h) {
        lastHeight = h;
        if (pad2) filter.setAttribute("height", h + 2 * pad2);
        for (const node of fields2) node.setAttribute("height", h + 2 * pad2);
        matte?.setAttribute("height", h);
        crest?.[0].setAttribute("height", h);
      }
    };
    apply.pane = pane;
    apply.dispose = () => {
      defs.remove();
      pane.remove();
    };
    return apply;
  }

  // src/gpu.js
  var pending;
  function requestDevice() {
    if (!pending)
      pending = (async () => {
        const adapter = await navigator.gpu?.requestAdapter();
        if (!adapter) throw Error("无可用 WebGPU 适配器");
        const device = await adapter.requestDevice();
        device.lost.then(() => {
          pending = null;
        });
        return device;
      })().catch((e) => {
        pending = null;
        throw e;
      });
    return pending;
  }
  function configureGPU(canvas, device, { extended = true, opaque = false, readable = false, colorSpace = "srgb-linear" } = {}) {
    const context = canvas.getContext("webgpu");
    if (!context) throw Error("WebGPU 上下文不可用");
    context.configure({
      device,
      colorSpace,
      format: "rgba16float",
      alphaMode: opaque ? "opaque" : "premultiplied",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | (readable ? GPUTextureUsage.COPY_SRC : 0),
      toneMapping: { mode: extended ? "extended" : "standard" }
    });
    return context;
  }

  // src/shine.js
  var program = `
${contourWGSL}
struct Params { size:vec2f, radius:f32, strength:f32, focus:vec2f, peak:f32, energy:f32, power:f32, dark:f32, rimScale:f32, rimAA:f32 }
@group(0) @binding(0) var<uniform> p: Params;
struct Vertex { @builtin(position) position:vec4f, @location(0) uv:vec2f }
@vertex fn vertex(@builtin(vertex_index) i:u32) -> Vertex {
  let uv = vec2f(f32((i<<1u)&2u), f32(i&2u));
  return Vertex(vec4f(uv*vec2f(2,-2)+vec2f(-1,1),0,1),uv);
}
@fragment fn fragment(v:Vertex) -> @location(0) vec4f {
  let pos = (v.uv-.5)*p.size;
  let field=contour(pos,p.size,p.radius,p.power);
  let d=field.z/p.rimScale;
  if (d>15. || field.z<-.5) { return vec4f(0); }
  let normal=field.xy;
  if (p.dark > 0.) {
    let facing = min(1.,abs(normal.x+normal.y)*.70710678);
    let s = max(vec2f(0.),vec2f(d)-p.rimAA*vec2f(.81,.09)/p.rimScale);
    let t = (s-.31)/select(vec2f(.625),vec2f(.39),s<vec2f(.31));
    let alpha = (.007+.185*facing)*dot(exp(-t*t),vec2f(.5))*p.strength;
    return vec4f(vec3f(alpha),alpha);
  }
  let l = normalize(vec2f(-.54,-.842)+(p.focus-.5)*p.energy*.85);
  let facing = dot(normal,l);
  let light = pow(abs(facing),2.6)*select(.82,1.,facing>0.);
  let u = (d-.87)/(.50+.65*light);
  let rim = (.17+.74*light)*exp(-u*u) + (.045+.15*light)*exp(-max(0.,d)*.43);
  let glint = p.energy*exp(-length((v.uv-p.focus)*p.size)/48.)*exp(-abs(d-1.)*.6);
  let alpha = clamp((rim+.85*glint)*p.strength,0.,1.);
  return vec4f(vec3f(p.peak*alpha),alpha);
}`;
  var pipelines = /* @__PURE__ */ new WeakMap();
  async function gpuShine(canvas, onLost) {
    const device = await requestDevice();
    const ctx = configureGPU(canvas, device);
    if (ctx.getConfiguration && ctx.getConfiguration()?.colorSpace !== "srgb-linear") {
      ctx.unconfigure();
      throw Error("缺少线性 WebGPU 画布");
    }
    if (!pipelines.has(device)) {
      const module = device.createShaderModule({ code: program });
      pipelines.set(
        device,
        device.createRenderPipelineAsync({
          layout: "auto",
          vertex: { module, entryPoint: "vertex" },
          fragment: { module, entryPoint: "fragment", targets: [{ format: "rgba16float" }] }
        })
      );
    }
    const pipeline = await pipelines.get(device);
    const buffer = device.createBuffer({
      size: 48,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer } }]
    });
    let lost = onLost;
    device.lost.then(() => lost?.());
    return {
      paint(w, h, r, strength, x, y, peak, energy, power = 2, dark = false, { rimScale = 1, rimAA = 0 } = {}) {
        const ratio = Math.min(
          2,
          devicePixelRatio,
          Math.sqrt(2e6 / (w * h)),
          device.limits.maxTextureDimension2D / Math.max(w, h)
        );
        const width = Math.max(1, Math.round(w * ratio)), height = Math.max(1, Math.round(h * ratio));
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        device.queue.writeBuffer(
          buffer,
          0,
          new Float32Array([w, h, r, strength, x, y, peak, energy, power, +dark, rimScale, rimAA])
        );
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view: ctx.getCurrentTexture().createView(),
              loadOp: "clear",
              clearValue: [0, 0, 0, 0],
              storeOp: "store"
            }
          ]
        });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.draw(3);
        pass.end();
        device.queue.submit([encoder.finish()]);
      },
      dispose() {
        lost = null;
        buffer.destroy();
        ctx.unconfigure();
      }
    };
  }

  // src/theme.js
  var modes2 = ["auto", "light", "dark"];
  var system;
  var roots = /* @__PURE__ */ new Map();
  var subscriptions = /* @__PURE__ */ new Set();
  function systemDark() {
    return system ??= matchMedia("(prefers-color-scheme: dark)");
  }
  function setTheme(host, mode = "auto") {
    if (!modes2.includes(mode)) throw RangeError("Theme must be auto, light or dark");
    host.setAttribute("data-lg-theme", mode);
    update();
  }
  function resolveTheme(host, mode = "inherit") {
    if (mode === "inherit") {
      let parent = host?.closest("[data-lg-theme]");
      for (let shadow = host?.getRootNode?.()?.host; !parent && shadow; shadow = shadow.getRootNode()?.host)
        parent = shadow.closest("[data-lg-theme]");
      const choice = parent?.dataset.lgTheme;
      mode = modes2.includes(choice) ? choice : "auto";
    }
    return mode === "auto" ? systemDark().matches ? "dark" : "light" : mode;
  }
  function update() {
    for (const sync of subscriptions) sync();
  }
  function watchTheme(host, mode, signal, apply) {
    let last;
    function sync() {
      const next = resolveTheme(host, typeof mode === "function" ? mode() : mode);
      if (next !== last) {
        last = next;
        apply(next);
      }
    }
    if (!subscriptions.size) systemDark().addEventListener("change", update);
    const watched = [document];
    for (let root = host.getRootNode(); root?.host; root = root.host.getRootNode()) watched.push(root);
    for (const root of watched) {
      if (!roots.has(root)) {
        const observer2 = new MutationObserver(update);
        observer2.observe(root, { attributes: true, subtree: true, attributeFilter: ["data-lg-theme"] });
        roots.set(root, { observer: observer2, users: 0 });
      }
      roots.get(root).users++;
    }
    subscriptions.add(sync);
    signal.addEventListener(
      "abort",
      () => {
        subscriptions.delete(sync);
        for (const root of watched) {
          const record = roots.get(root);
          if (!--record.users) {
            record.observer.disconnect();
            roots.delete(root);
          }
        }
        if (!subscriptions.size) systemDark().removeEventListener("change", update);
      },
      { once: true }
    );
    sync();
    return sync;
  }

  // src/adaptation.js
  var luma = (r, g, b) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  var images = /* @__PURE__ */ new WeakMap();
  var probes = /* @__PURE__ */ new Set();
  var pending2 = /* @__PURE__ */ new Set();
  var frame;
  var events;
  var observer;
  function imageLuma(node, style, x, y) {
    const img = node instanceof HTMLImageElement;
    if (!img && !(node instanceof HTMLCanvasElement)) return;
    const w = img ? node.naturalWidth : node.width, h = img ? node.naturalHeight : node.height;
    if (!w || !h || img && !node.complete) return;
    const src = img ? node.currentSrc : "";
    if (src && !src.startsWith("data:") && new URL(src, location.href).origin !== location.origin) return;
    const key = [src, w, h, node.dataset.lgSample].join("|");
    let record = images.get(node);
    if (!record || record.key !== key) {
      record = { key };
      images.set(node, record);
      try {
        const small = document.createElement("canvas");
        small.width = small.height = 16;
        const ctx = small.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(node, 0, 0, 16, 16);
        const data = ctx.getImageData(0, 0, 16, 16).data;
        const values = new Float32Array(256);
        for (let i = 0; i < values.length; i++) {
          const p = 4 * i;
          values[i] = data[p + 3] >= 192 ? luma(data[p], data[p + 1], data[p + 2]) : -1;
        }
        record.values = values;
      } catch {
      }
    }
    if (!record.values) return;
    const rect = node.getBoundingClientRect();
    let dw = rect.width, dh = rect.height;
    if (style.objectFit === "cover" || style.objectFit === "contain") {
      const scale = (style.objectFit === "cover" ? Math.max : Math.min)(dw / w, dh / h);
      dw = w * scale;
      dh = h * scale;
    }
    const [px2, py] = style.objectPosition.split(" ").map((v) => v.endsWith("%") ? parseFloat(v) / 100 : 0.5);
    const ix = Math.floor(16 * (x - rect.x - (rect.width - dw) * px2) / dw);
    const iy = Math.floor(16 * (y - rect.y - (rect.height - dh) * py) / dh);
    if (ix >= 0 && ix < 16 && iy >= 0 && iy < 16) {
      const value = record.values[iy * 16 + ix];
      if (value >= 0) return value;
    }
  }
  function sampleAt(root, exclude, x, y, styles) {
    let sum = 0, weight = 0, busy = false;
    for (const el of root.elementsFromPoint(x, y)) {
      if (exclude.contains(el) || el.closest("[data-liquid-glass],[data-glass-light],[data-glass-group],.lg-menu-layer"))
        continue;
      const tone = el.dataset?.lgTone;
      if (tone === "dark" || tone === "light") {
        return { luminance: sum + (1 - weight) * (tone === "dark" ? 0.16 : 0.88), busy };
      }
      let style = styles.get(el);
      if (!style) {
        style = getComputedStyle(el);
        styles.set(el, style);
      }
      if (style.visibility !== "visible" || +style.opacity === 0) continue;
      if (el.hasAttribute("data-lg-sample")) {
        const value = imageLuma(el, style, x, y);
        if (value !== void 0) return { luminance: sum + (1 - weight) * value, busy: true };
      }
      if (el.matches("img,canvas,video,iframe") || style.backgroundImage !== "none") return { busy: true };
      if (el.hasAttribute("data-lg-busy") || el.matches("p,li,h1,h2,h3,h4,pre,code,figcaption") || el.firstChild?.nodeType === 3 && el.firstChild.nodeValue.trim())
        busy = true;
      const color = style.backgroundColor;
      if (!color.startsWith("rgb")) continue;
      const [r, g, b, alpha = 1] = color.match(/[\d.]+/g).map(Number);
      const part = (1 - weight) * alpha * +style.opacity;
      sum += part * luma(r, g, b);
      weight += part;
      if (weight > 0.96) break;
    }
    return { luminance: weight > 0.68 ? sum / weight : void 0, busy };
  }
  function chooseAppearance(samples, base, previous, compact) {
    const values = samples.map((s) => s.luminance).filter(Number.isFinite);
    let tone = base;
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    if (compact && values.length >= Math.ceil(samples.length * 0.6)) {
      tone = mean < 0.4 ? "dark" : mean > 0.61 ? "light" : previous || base;
    }
    const mixed = values.length > 1 && Math.max(...values) - Math.min(...values) > 0.42;
    const opposite = !compact && (tone === "light" ? mean < 0.47 : mean > 0.58);
    const busy = mixed || opposite || samples.filter((s) => s.busy).length >= Math.ceil(samples.length * 0.4);
    return { tone, busy };
  }
  function read(probe, styles) {
    const { host } = probe;
    const rect = host.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.bottom < 0 || rect.right < 0 || rect.x > innerWidth || rect.y > innerHeight)
      return;
    const root = host.getRootNode();
    if (!root.elementsFromPoint) return;
    const ignore = host.closest(".lg-tab-bar") || host;
    const points = [
      [0.5, 0.5],
      [0.18, 0.5],
      [0.82, 0.5],
      [0.36, 0.28],
      [0.64, 0.72]
    ];
    const samples = points.map(
      ([u, v]) => sampleAt(root, ignore, rect.x + u * rect.width, rect.y + v * rect.height, styles)
    );
    return chooseAppearance(
      samples,
      probe.base(),
      probe.tone,
      Math.min(rect.width, rect.height) <= 96 || rect.width * rect.height <= 14400
    );
  }
  function flush() {
    frame = 0;
    const styles = /* @__PURE__ */ new Map();
    const batch = Array.from(pending2);
    pending2.clear();
    const result = batch.map((probe) => read(probe, styles));
    result.forEach((value, i) => {
      const probe = batch[i];
      if (!value || !probes.has(probe) || probe.tone === value.tone && probe.busy === value.busy) return;
      Object.assign(probe, value);
      probe.paint(value);
    });
  }
  function queue(probe) {
    pending2.add(probe);
    frame ||= requestAnimationFrame(flush);
  }
  function refreshAll() {
    for (const probe of probes) queue(probe);
  }
  function watchBackdrop(host, base, paint) {
    const probe = { host, base, paint };
    if (!probes.size) {
      events = new AbortController();
      const opts = { capture: true, passive: true, signal: events.signal };
      window.addEventListener("scroll", refreshAll, opts);
      window.addEventListener("resize", refreshAll, opts);
      window.addEventListener(
        "load",
        (e) => {
          if (e.target?.hasAttribute?.("data-lg-sample")) refreshAll();
        },
        opts
      );
      observer = new MutationObserver(refreshAll);
      observer.observe(document, {
        subtree: true,
        attributes: true,
        attributeFilter: ["data-lg-tone", "data-lg-busy", "data-lg-sample"]
      });
    }
    probes.add(probe);
    queue(probe);
    return {
      refresh() {
        if (probes.has(probe)) queue(probe);
      },
      dispose() {
        pending2.delete(probe);
        probes.delete(probe);
        if (!probes.size) {
          events.abort();
          observer.disconnect();
          cancelAnimationFrame(frame);
          frame = 0;
        }
      }
    };
  }

  // src/glass.js
  var mounted = /* @__PURE__ */ new WeakMap();
  var glassFor = (host) => mounted.get(host);
  var avif;
  function avifSupported() {
    if (!avif) {
      const i = new Image();
      i.src = white4x;
      avif = i.decode().then(
        () => true,
        () => false
      );
    }
    return avif;
  }
  var cast = (color) => "color-mix(in srgb," + color + " calc(100% * var(--lg-material-share,1)),transparent)";
  function layer(parent, tag = "span") {
    const el = document.createElement(tag);
    el.style.cssText = "display:block;position:absolute;inset:0;width:100%;height:100%;pointer-events:none;border-radius:inherit;";
    parent.append(el);
    el.style.cornerShape = "inherit";
    return el;
  }
  function materialFade(glass) {
    const { root, backdrop, external, tint, rim: rim2, glow, feedback } = glass;
    return (level) => {
      const alpha = level === 1 ? "" : String(level);
      root.style.setProperty("--lg-material-share", alpha);
      backdrop.pane.style.opacity = external.style.opacity = alpha;
      if (glass.canvas) glass.canvas.style.opacity = alpha;
      const filter = alpha ? "opacity(" + alpha + ")" : "";
      tint.style.filter = rim2.style.filter = glow.style.filter = feedback.light.style.filter = filter;
      if (glass.crest) glass.crest.style.filter = filter;
    };
  }
  var LiquidGlass = class {
    constructor(host, options = {}) {
      if (!(host instanceof HTMLElement) || host.matches("img,input,textarea,select,video,canvas,iframe"))
        throw TypeError("Use an HTML container or a button");
      if (mounted.has(host)) throw Error("This element already has LiquidGlass");
      this.options = settings(defaults, options);
      this.host = host;
      this.undo = [];
      this.hadStyle = host.hasAttribute("style");
      this.events = new AbortController();
      this.state = { lens: "css", light: "sdr", hdr: false, reason: "" };
      this.focus = [0.5, 0.5, 0];
      const { signal } = this.events;
      const style = getComputedStyle(host);
      const set = (prop, value) => {
        const old = host.style[prop];
        host.style[prop] = value;
        this.undo.push(() => {
          if (host.style[prop] === value) host.style[prop] = old;
        });
      };
      if (style.position === "static") set("position", "relative");
      if (style.display === "inline") set("display", "inline-block");
      if (style.zIndex === "auto") set("zIndex", "0");
      mounted.set(host, this);
      const root = this.root = layer(host);
      root.setAttribute("aria-hidden", "true");
      root.dataset.liquidGlass = "";
      root.toggleAttribute("data-glass-interactive", this.options.interactive);
      root.style.zIndex = "-1";
      this.backdrop = makeBackdrop(root);
      this.backdrop.pane.dataset.glassPane = "";
      this.external = layer(root);
      this.external.style.overflow = "hidden";
      this.tint = layer(root);
      this.tint.dataset.glassTint = "";
      this.rim = layer(root);
      this.rim.dataset.glassRim = "";
      this.rim.style.backgroundColor = "white";
      this.source = layer(this.rim);
      this.glow = layer(root);
      this.glow.style.opacity = 0;
      this.media = matchMedia("(dynamic-range: high)");
      this.motion = matchMedia("(prefers-reduced-motion: reduce)");
      this.media.addEventListener("change", () => this.syncLight(), { signal });
      this.feedback = bindMotion(this, mounted);
      this.syncTheme = watchTheme(
        host,
        () => this.options.theme,
        signal,
        (theme) => {
          this.state.theme = theme;
          if (this.size) this.refresh();
          else this.paintTint();
          this.notify();
        }
      );
      const painted = "devicePixelContentBoxSize" in ResizeObserverEntry.prototype;
      this.observer = new ResizeObserver((entries2) => {
        this.sampling?.record(entries2);
        const box = entries2.find((e) => e.target === root);
        if (!box) {
          if (!this.sampleBlur || !this.size) return;
          const [w, h] = this.size;
          const next = this.sampleDensity(w, h);
          if (mapLength(w, next) === mapLength(w, this.vectorScale) && mapLength(h, next) === mapLength(h, this.vectorScale))
            return;
        }
        const device = box?.devicePixelContentBoxSize?.[0];
        if (device) {
          const { inlineSize, blockSize } = device;
          const vertical = getComputedStyle(root).writingMode !== "horizontal-tb";
          const dpr = devicePixelRatio;
          this.painted = {
            dpr,
            width: (vertical ? blockSize : inlineSize) / dpr,
            height: (vertical ? inlineSize : blockSize) / dpr
          };
        }
        this.refresh();
      });
      this.observer.observe(root, painted ? { box: "device-pixel-content-box" } : void 0);
      window.addEventListener("resize", () => this.refresh(), { signal });
      try {
        this.syncAdaptation();
        this.refresh();
        this.syncLight();
      } catch (error) {
        this.destroy();
        throw error;
      }
    }
    set(options) {
      if (this.dead) throw Error("Glass has been destroyed");
      const old = this.options;
      this.options = settings(old, options);
      this.root.toggleAttribute("data-glass-interactive", this.options.interactive);
      this.syncTheme();
      this.syncAdaptation();
      if (!this.options.interactive) this.feedback.reset();
      this.refresh();
      if (this.options.light !== old.light) this.syncLight();
      return this;
    }
    notify() {
      const key = JSON.stringify(this.state);
      if (key === this.lastState) return;
      this.lastState = key;
      this.host.dispatchEvent(new CustomEvent("glasschange", { detail: { ...this.state } }));
    }
    syncAdaptation() {
      const { adaptive, variant } = this.options;
      if (adaptive && variant === "regular") {
        if (this.environment) return;
        const { host } = this;
        const old = host.getAttribute("data-lg-contrast");
        this.restoreTone = () => old === null ? host.removeAttribute("data-lg-contrast") : host.setAttribute("data-lg-contrast", old);
        this.environment = watchBackdrop(
          host,
          () => this.state.theme,
          ({ tone, busy }) => {
            this.state.appearance = tone;
            this.state.busy = busy;
            host.setAttribute("data-lg-contrast", tone);
            if (this.size && this.dark !== (tone === "dark")) this.refresh();
            else this.paintTint();
            this.notify();
          }
        );
      } else if (this.environment) {
        this.environment.dispose();
        this.environment = null;
        this.restoreTone();
        this.restoreTone = null;
        delete this.state.appearance;
        delete this.state.busy;
      }
    }
    async syncLight() {
      const token = this.lightToken = {};
      const active4 = () => !this.dead && this.lightToken === token;
      const hdr = this.media.matches;
      const css = CSS.supports("color", "color(rec2100-linear 2 2 2)");
      let light = this.options.light, reason = "";
      if (light === "auto") light = !hdr ? "sdr" : "avif";
      if (light === "css" && !css) {
        reason = "浏览器不支持 CSS HDR 颜色";
        light = "sdr";
      }
      if (light === "avif" && !await avifSupported()) {
        if (this.options.light === "auto" && navigator.gpu) light = "gpu";
        else {
          reason = "无法解码 HDR AVIF";
          light = "sdr";
        }
      }
      if (!active4()) return;
      this.gpu?.dispose();
      this.gpu = null;
      this.canvas?.remove();
      this.canvas = null;
      this.paintRim();
      if (light === "gpu") {
        const c = document.createElement("canvas");
        try {
          const gpu = await gpuShine(c, () => {
            if (!active4()) return;
            gpu.dispose();
            c.remove();
            this.gpu = null;
            this.state = { ...this.state, light: "sdr", reason: "WebGPU 设备已断开" };
            this.paintLight();
            this.notify();
          });
          if (!active4()) {
            gpu.dispose();
            return;
          }
          c.style.cssText = "position:absolute;inset:0;width:100%;height:100%;border-radius:inherit;pointer-events:none;";
          this.root.append(c);
          c.style.cornerShape = "inherit";
          this.gpu = gpu;
          this.canvas = c;
        } catch (e) {
          if (!active4()) return;
          light = "sdr";
          reason = e.message;
        }
      }
      this.state = { ...this.state, hdr, light, reason };
      this.paintLight();
      if (this.focus[2]) this.feedback.paint();
      this.notify();
    }
    drawGPU() {
      if (!this.gpu || !this.size) return;
      const [x, y, power] = this.focus;
      this.gpu.paint(
        ...this.size,
        this.options.shine,
        x,
        y,
        this.options.peak,
        power,
        this.contour.power,
        this.dark,
        this.rimStyle
      );
    }
    // Automatic material reflects ambient colour at rest in either theme.
    // Only contact uses extended white. Keep explicit HDR lab sources selectable.
    get neutralRim() {
      return this.dark || this.options.light === "auto" || this.options.light === "sdr";
    }
    paintRim() {
      const grouped = this.maps && this.dark && this.state.lens === "svg" && !this.gpu && !this.host.hasAttribute("data-primary");
      const tint = this.options.variant === "regular" ? (this.state.busy ? 166 : 97) / 255 : 0;
      this.backdrop.rim(grouped ? this.maps.mask : null, this.options.shine / (1 - tint));
      this.rim.style.display = grouped || this.gpu ? "none" : "block";
    }
    paintLight() {
      const { peak, shine } = this.options;
      const light = this.neutralRim ? "sdr" : this.state.light;
      this.paintRim();
      this.rim.style.opacity = Math.min(1, shine);
      this.source.style.background = light === "css" ? "color(rec2100-linear " + [peak, peak, peak].join(" ") + ")" : light === "avif" ? 'url("' + white4x + '") center/cover' : "white";
      this.source.style.opacity = light === "avif" ? (peak - 1) / 3 : 1;
      this.drawGPU();
    }
    paintTint() {
      const dark = (this.state.appearance ?? this.state.theme) === "dark";
      const regular = this.options.variant === "regular";
      const busy = regular && this.state.busy;
      const undercoat = this.state.lens === "css" ? "#36363675" : "transparent";
      this.paintRim();
      this.tint.style.backgroundImage = dark ? "none" : this.neutralRim ? clearWash : "linear-gradient(125deg,#fff3,#ffffff09 48%,#ffffff20)";
      this.tint.style.backgroundColor = dark ? regular ? busy ? "#161616a6" : "#19191961" : undercoat : regular ? busy ? "#f9faff97" : "#ffffff51" : "transparent";
      this.tint.style.boxShadow = dark ? "none" : this.neutralRim ? "inset 0 -1px 2px #1214311a,inset 0 0 1px 1px #1214310e" : "inset 0 1px 2px #fff5,inset 0 -1px 3px #12143126,inset 0 0 10px #ffffff30,inset 0 0 1px 1px #1214311a";
      this.root.style.boxShadow = busy ? dark ? `0 9px 26px -5px ${cast("#000a")},0 2px 6px ${cast("#0004")}` : `0 9px 28px -6px ${cast("#11193868")},0 2px 7px ${cast("#0c14312b")}` : dark ? `0 9px 28px -7px ${cast("#0008")},0 2px 5px ${cast("#0002")}` : `0 9px 28px -7px ${cast("#0c0e2f47")},0 2px 5px ${cast("#0c0e2f14")}`;
    }
    sampleDensity(w, h) {
      const max = mapDensity(w, h, devicePixelRatio, this.neutralRim);
      if (!this.sampleBlur || this.minimumDensity >= max) return max;
      return Math.min(max, Math.max(this.minimumDensity, this.sampling.limit()));
    }
    refresh() {
      if (this.dead) return;
      this.environment?.refresh();
      const { lens, refraction, bezel, blur, saturation } = this.options;
      const active4 = lens === "auto" ? autoLens() : lens;
      this.dark = (this.state.appearance ?? this.state.theme) === "dark";
      const sampleBlur = usesSvgFilter(active4, refraction, this.dark) ? blur : 0;
      if (this.sampleBlur !== sampleBlur) {
        this.sampleBlur = sampleBlur;
        if (this.sampling) this.sampling.set(sampleBlur);
        else if (sampleBlur) this.sampling = observeBlur(this.backdrop.pane, this.observer, sampleBlur);
      }
      const w = this.root.clientWidth, h = this.root.clientHeight;
      if (!w || !h) return;
      const width = clamp(bezel, 1, Math.min(w, h) / 2);
      this.minimumDensity = Math.max(10 / width, Math.sqrt(6400 / (w * h)));
      const vectorScale = this.sampleDensity(w, h);
      const scale = scaleOf(this.host);
      this.contour = cssContour(w, h, radiusOf(this.host, w, h), this.options.cornerSmoothing);
      const { span: r, power } = this.contour;
      applyContour(this.root, this.contour);
      applyContour(this.feedback.light, this.contour);
      this.size = [w, h, r];
      const key = [w, h, r, width, power, devicePixelRatio, this.neutralRim, scale, vectorScale].join("/");
      if (this.mapKey !== key) {
        const rimStyle = rimMetrics(scale);
        this.maps = makeMaps(w, h, r, width, devicePixelRatio, false, power, false, {
          neutralRim: this.neutralRim,
          vectorScale,
          ...rimStyle
        });
        this.rimStyle = rimStyle;
        this.vectorScale = vectorScale;
        this.mapKey = key;
        this.rim.style.maskImage = 'url("' + this.maps.mask + '")';
        this.rim.style.maskSize = "100% 100%";
      }
      this.state.lens = active4;
      const pixels = this.painted;
      const snap = this.state.lens === "svg" && pixels?.dpr === devicePixelRatio && Math.abs(pixels.width - w) <= 0.5 + 1 / pixels.dpr && Math.abs(pixels.height - h) <= 0.5 + 1 / pixels.dpr;
      const pane = this.backdrop.pane.style;
      pane.width = snap ? pixels.width + "px" : "";
      pane.height = snap ? pixels.height + "px" : "";
      this.backdrop(
        this.state.lens,
        this.maps.vector,
        refraction,
        this.state.lens === "external" ? 0 : blur,
        this.state.lens === "external" ? 1 : saturation,
        snap ? pixels.width : w,
        snap ? pixels.height : h,
        this.dark
      );
      this.paintTint();
      this.paintLight();
      if (this.focus[2]) this.feedback.paint();
      this.notify();
    }
    destroy() {
      if (this.dead) return;
      this.dead = true;
      this.observer.disconnect();
      this.events.abort();
      this.environment?.dispose();
      this.restoreTone?.();
      this.feedback.dispose();
      this.gpu?.dispose();
      this.root.remove();
      this.undo.forEach((fn) => fn());
      if (!this.hadStyle && !this.host.style.length && this.host.hasAttribute("style"))
        this.host.removeAttribute("style");
      mounted.delete(this.host);
    }
  };

  // src/fusion.js
  function join(a, b, spacing, out = {}, slope = 0) {
    if (!spacing || Math.abs(a.d - b.d) >= 2 * spacing) return a.d > b.d ? a : b;
    const t = 0.5 + (b.d - a.d) / (4 * spacing);
    const opposed = clamp((0.7 - a.nx * b.nx - a.ny * b.ny) / 0.8, 0, 1);
    const shoulder = clamp((Math.abs(2 * t - 1) - 0.12) / 0.63, 0, 1);
    const gate = 1 - opposed * (1 - shoulder * shoulder * (3 - 2 * shoulder));
    out.crest = gate * ((a.crest ?? 1) * (1 - t) + (b.crest ?? 1) * t);
    out.d = a.d + (b.d - a.d) * t + 2 * spacing * t * (1 - t);
    out.nx = a.nx + (b.nx - a.nx) * t;
    out.ny = a.ny + (b.ny - a.ny) * t + 2 * slope * t * (1 - t);
    return out;
  }
  function fusionContour(s, smoothing = 0.55) {
    const contour = { ...s, ...cornerGeometry(s.w, s.h, s.r, smoothing) };
    if (!s.matrix) return contour;
    const [a, b, c, d, x, y] = s.matrix, det = a * d - b * c;
    return {
      ...contour,
      cx: s.x + s.w / 2 + x,
      cy: s.y + s.h / 2 + y,
      ia: d / det,
      ib: -b / det,
      ic: -c / det,
      id: a / det
    };
  }
  function fusionField(s, x, y, out = {}) {
    out.crest = 1;
    if (!s.matrix) return sampleField(out, x - s.x, y - s.y, s.w, s.h, s.span, s.power);
    const dx = x - s.cx, dy = y - s.cy;
    sampleField(
      out,
      s.ia * dx + s.ic * dy + s.w / 2,
      s.ib * dx + s.id * dy + s.h / 2,
      s.w,
      s.h,
      s.span,
      s.power
    );
    const nx = s.ia * out.nx + s.ib * out.ny, ny = s.ic * out.nx + s.id * out.ny;
    return normalizeField(out, nx, ny);
  }
  function normalizeField(out, nx, ny) {
    const inv = 1 / (Math.sqrt(nx * nx + ny * ny) || 1);
    out.d *= inv;
    out.nx = nx * inv;
    out.ny = ny * inv;
    return out;
  }
  var lut2 = Float32Array.from({ length: 257 }, (_, i) => bend(i / 256) * 127.5);
  function neckProfile(y, radius, spacing, out = {}) {
    const z = y / radius;
    const p = Math.max(0, 1 - z * z);
    const a = spacing * Math.sqrt(p);
    out.width = a * p;
    out.slope = 3 * a * z / radius;
    return out;
  }
  function flatSpan(contours, width, w, h, spacing) {
    if (width < 384 || contours.some(
      (s) => s.matrix && (s.matrix[1] || s.matrix[2] || s.matrix[0] <= 0 || s.matrix[3] <= 0)
    ))
      return;
    const body = contours.reduce((a, b) => a.w - a.h > b.w - b.h ? a : b);
    const cx = body.cx ?? body.x + body.w / 2;
    const cy = body.cy ?? body.y + body.h / 2;
    const half = (body.w - body.h) * (body.matrix?.[0] ?? 1) / 2;
    let left = cx - half, right = cx + half;
    const reach = Math.max(cy, h - cy) + (2 + contours.length / 2) * spacing + 1;
    for (const other of contours) {
      if (other === body) continue;
      const x = other.cx ?? other.x + other.w / 2;
      const sx = other.matrix?.[0] ?? 1, sy = other.matrix?.[3] ?? 1;
      const extent = other.w * sx / 2 + reach * Math.max(1, sx / sy);
      if (x < cx) left = Math.max(left, x + extent);
      else right = Math.min(right, x - extent);
    }
    const from = Math.max(0, Math.ceil(left * width / w));
    const to = Math.min(width, Math.floor(right * width / w));
    if (to - from >= 64) return { from, to };
  }
  function repeatPixel(planes, base, span) {
    const index = base + span.from;
    for (const plane of planes) plane.fill(plane[index], index + 1, base + span.to);
  }
  function capsuleAxis(count, size, origin, length, span, center2, inverse) {
    const values = new Float64Array(count);
    const half = length / 2;
    for (let i = 0; i < count; i++) {
      const p = (i + 0.5) * size / count;
      const u = inverse == null ? p - origin - half : inverse * (p - center2) + half - half;
      values[i] = Math.sign(u) * Math.max(0, Math.abs(u) - half + span);
    }
    return values;
  }
  function rasterField(s, width, height, w, h) {
    const scalar = (x, y, out) => fusionField(s, (x + 0.5) * w / width, (y + 0.5) * h / height, out);
    const { span, matrix, ia, id: id2 } = s;
    if (s.power !== 2 || span !== Math.min(s.w, s.h) / 2 || matrix && (matrix[1] || matrix[2]))
      return scalar;
    const columns = capsuleAxis(width, w, s.x, s.w, span, s.cx, ia);
    const rows = capsuleAxis(height, h, s.y, s.h, span, s.cy, id2);
    return (x, y, out) => {
      const u = columns[x], v = rows[y];
      if (!u && !v) return scalar(x, y, out);
      const len = Math.sqrt(u * u + v * v);
      out.crest = 1;
      out.d = span - len;
      out.nx = u / len;
      out.ny = v / len;
      return matrix ? normalizeField(out, ia * out.nx, id2 * out.ny) : out;
    };
  }
  function paintFusion(coverage, reflection, displacement, width, height, w, h, scale, shapes, spacing, bezel, smoothing = 0.55, dark = false, taper = false, { rimScale = 1, rimAA = 0 } = {}) {
    const contours = shapes.map((s) => fusionContour(s, smoothing));
    const fields2 = contours.map((s) => rasterField(s, width, height, w, h));
    const first = fields2[0], count = contours.length;
    const mirror = contours.every(
      (s) => (!s.matrix || !s.matrix[1] && !s.matrix[2] && !s.matrix[5]) && Math.abs(s.y * 2 + s.h - h) < 1e-6
    );
    const radius = taper && mirror && count === 2 ? Math.min(...shapes.map((s) => s.h * (s.matrix?.[3] ?? 1))) * 0.5 : 0;
    const neck = { width: spacing, slope: 0 };
    const rows = mirror ? Math.ceil(height / 2) : height;
    const rimLimit = dark ? Math.min(13, neutralRimLimit(rimScale, rimAA)) : 13;
    const span = flatSpan(contours, width, w, h, spacing);
    const bytes = span && [coverage, reflection, displacement];
    const planes = span && bytes.every((b2) => b2.byteOffset % 4 === 0) ? bytes.map((b2) => new Uint32Array(b2.buffer, b2.byteOffset, width * height)) : null;
    const start = planes ? span.from : -1;
    const a = { d: 0, nx: 0, ny: 0, crest: 1 }, b = { d: 0, nx: 0, ny: 0, crest: 1 };
    for (let y = 0; y < rows; y++) {
      const py = (y + 0.5) * h / height, reflected = height - 1 - y;
      if (radius) neckProfile(py - h / 2, radius, spacing, neck);
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        let f = first(x, y, a);
        for (let k = 1; k < count; k++) {
          const g = fields2[k](x, y, f === a ? b : a);
          f = join(f, g, neck.width, f, neck.slope);
        }
        const d = f.d;
        const alpha = clamp(0.5 + d * scale, 0, 1);
        const normalizer = 1 / Math.max(0.33, Math.sqrt(f.nx * f.nx + f.ny * f.ny));
        const dx = f.nx * normalizer, dy = f.ny * normalizer;
        const offset = lut2[clamp(Math.round(d / bezel * 256), 0, 256)];
        const gate = alpha && d < 4 * rimScale ? Math.round(255 * f.crest * f.crest * clamp(4 - d / rimScale, 0, 1)) : 0;
        coverage[i] = coverage[i + 1] = coverage[i + 2] = gate;
        coverage[i + 3] = Math.round(255 * alpha);
        writeVector(displacement, i, dx * offset, dy * offset);
        if (alpha && d < rimLimit)
          reflection[i + 3] = Math.round(
            255 * alpha * rimSample(d, dx, dy, dark, false, f.crest, rimScale, rimAA)
          );
        if (mirror && reflected !== y) {
          const j = (reflected * width + x) * 4;
          coverage[j] = coverage[j + 1] = coverage[j + 2] = gate;
          coverage[j + 3] = coverage[i + 3];
          writeVector(displacement, j, dx * offset, -dy * offset);
          if (alpha && d < rimLimit)
            reflection[j + 3] = Math.round(
              255 * alpha * rimSample(d, dx, -dy, dark, false, f.crest, rimScale, rimAA)
            );
        }
        if (x === start) {
          repeatPixel(planes, y * width, span);
          if (mirror && reflected !== y) repeatPixel(planes, reflected * width, span);
          x = span.to - 1;
        }
      }
    }
  }

  // src/fusion-surface.js
  function fusionImages(width, height, shapes, spacing, bezel, smoothing, dark = false, moving = false, unit = 1) {
    const scale = Math.min(
      devicePixelRatio,
      dark ? 3 : 1.5,
      Math.sqrt((moving && !dark ? 38400 : 8e4) / (width * height)),
      2048 / width,
      2048 / height
    );
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(width * scale));
    c.height = Math.max(1, Math.round(height * scale));
    const ctx = c.getContext("2d", { willReadFrequently: true });
    const create = () => ctx.createImageData(c.width, c.height);
    const coverage = create(), reflection = create(), displacement = create();
    paintFusion(
      coverage.data,
      reflection.data,
      displacement.data,
      c.width,
      c.height,
      width,
      height,
      scale,
      shapes,
      spacing,
      bezel,
      smoothing,
      true,
      // use the measured neutral crest in both themes
      moving,
      rimMetrics(unit)
    );
    function url2(image) {
      ctx.putImageData(image, 0, 0);
      return c.toDataURL();
    }
    return { coverage: url2(coverage), mask: url2(reflection), vector: url2(displacement) };
  }
  function fusionRim(back, foreground, lens, dark, mask) {
    const shared = dark && lens === "svg";
    back.rim(shared ? mask : null, 1);
    foreground.style.background = "white";
    foreground.style.display = shared ? "none" : "block";
    if (!shared) foreground.style.maskImage = 'url("' + mask + '")';
  }
  var GroupBase = class {
    constructor(host, {
      spacing = 20,
      refraction = 20,
      bezel = 14,
      blur = 2,
      peak = 2.4,
      saturation = 1.16,
      theme = "inherit",
      cornerSmoothing = 0.55
    } = {}) {
      this.host = host;
      for (const n of [spacing, refraction, bezel, blur, saturation, peak, cornerSmoothing])
        if (!Number.isFinite(n)) throw TypeError("Invalid group parameter");
      this.smoothing = CSS.supports("corner-shape", "superellipse(1.5)") ? clamp(cornerSmoothing, 0, 1) : 0;
      this.spacing = clamp(spacing, 0, 80);
      this.bezelWidth = clamp(bezel, 1, 80);
      this.refraction = clamp(refraction, 0, 96);
      this.blur = clamp(blur, 0, 64);
      this.peak = clamp(peak, 1, 4);
      this.saturation = clamp(saturation, 0, 4);
      const ctrl = this.events = new AbortController(), { signal } = ctrl;
      this.undo = [];
      const authoredStyle = host.hasAttribute("style");
      this.undo.push(() => {
        if (!authoredStyle && !host.style.length && host.hasAttribute("style"))
          host.removeAttribute("style");
      });
      const set = (el, k, v) => {
        const prior = el.style[k];
        el.style[k] = v;
        this.undo.push(() => {
          if (el.style[k] === v) el.style[k] = prior;
        });
      };
      if (getComputedStyle(host).position === "static") set(host, "position", "relative");
      if (getComputedStyle(host).zIndex === "auto") set(host, "zIndex", "0");
      this.media = matchMedia("(dynamic-range: high)");
      this.media.addEventListener("change", () => this.refresh(), { signal });
      watchTheme(host, theme, signal, (value) => {
        this.dark = value === "dark";
        if (this.root) this.refresh();
      });
    }
    teardown() {
      this.dead = true;
      this.events.abort();
      this.observer.disconnect();
      this.children.disconnect();
      this.root.remove();
      this.undo.reverse().forEach((fn) => fn());
    }
  };
  var FusionSurface = class {
    constructor(host, linked = false) {
      this.maps = /* @__PURE__ */ new Map();
      this.cachedSize = 0;
      const layer2 = (parent) => {
        const e = document.createElement("span");
        e.style.cssText = "position:absolute;inset:0;display:block;pointer-events:none;mask-size:100% 100%";
        e.setAttribute("aria-hidden", "true");
        parent.append(e);
        return e;
      };
      const root = this.root = layer2(host);
      if (linked) root.dataset.glassFusion = "";
      else root.dataset.glassGroup = "";
      root.style.zIndex = "-1";
      if (linked) this.fill = layer2(root);
      this.backdrop = makeBackdrop(root);
      this.backdrop.pane.style.maskSize = "100% 100%";
      this.outside = layer2(root);
      this.outside.style.maskClip = "no-clip, border-box";
      this.outside.style.maskSize = "calc(100% + 64px) calc(100% + 64px), 100% 100%";
      this.outside.style.maskRepeat = "no-repeat";
      this.outside.style.maskPosition = "center";
      this.outside.style.maskComposite = "exclude";
      const shadow = layer2(this.outside);
      shadow.style.filter = "blur(11px)";
      shadow.style.transform = "translateY(6px)";
      this.shadow = layer2(shadow);
      this.rim = layer2(root);
      this.linked = linked;
    }
    render(w, h, shapes, unit, group, moving = false) {
      this.width = w;
      this.height = h;
      const { dark, spacing, refraction, blur, smoothing, bezelWidth } = group;
      if (this.dark !== dark) {
        this.dark = dark;
        this.shadow.style.background = dark ? "rgba(0,0,0,.34)" : "rgba(16,19,33,.12)";
        const fill = dark ? autoLens() === "svg" ? "transparent" : "#36363675" : clearWash;
        if (this.fill) this.fill.style.background = "var(--lg-fusion-fill," + fill + ")";
        else this.backdrop.pane.style.background = fill;
      }
      const key = JSON.stringify([w, h, unit, devicePixelRatio, this.dark, spacing, moving, shapes]);
      if (this.key === key) return;
      this.key = key;
      let maps = this.maps.get(key);
      if (maps) this.maps.delete(key);
      else {
        maps = fusionImages(w, h, shapes, spacing, bezelWidth, smoothing, this.dark, moving, unit);
        maps.cost = maps.coverage.length + maps.mask.length + maps.vector.length;
        this.cachedSize += maps.cost;
      }
      this.maps.set(key, maps);
      while (this.maps.size > 32 || this.cachedSize > 2e6) {
        const [oldest, entry] = this.maps.entries().next().value;
        this.cachedSize -= entry.cost;
        this.maps.delete(oldest);
      }
      const { coverage, mask, vector } = maps;
      const lens = autoLens();
      this.backdrop(lens, vector, refraction, blur, group.saturation, w, h, this.dark, coverage);
      this.shadow.style.maskImage = this.backdrop.pane.style.maskImage = 'url("' + coverage + '")';
      if (this.fill) this.fill.style.maskImage = this.shadow.style.maskImage;
      this.outside.style.maskImage = 'linear-gradient(#000 0 0),url("' + coverage + '")';
      fusionRim(this.backdrop, this.rim, lens, this.dark, mask);
    }
    fade(level) {
      const alpha = level === 1 ? "" : String(level);
      this.backdrop.pane.style.opacity = this.rim.style.opacity = this.outside.style.opacity = alpha;
      if (this.fill) this.fill.style.opacity = alpha;
    }
    // Match the shared coverage in a member's own (pre-transform) space.
    // The luminance channel gates just the specular line at the neck.
    clipCrest(crest, { x, y, w, h, matrix }) {
      if (!crest || crest.style.display === "none") return;
      const [sx, , , sy, tx, ty] = matrix ?? [1, 0, 0, 1, 0, 0];
      const left = x + (1 - sx) * w / 2 + tx;
      const top = y + (1 - sy) * h / 2 + ty;
      const style = crest.style;
      style.maskImage = "var(--lg-crest)," + this.shadow.style.maskImage;
      style.maskSize = "100% 100%, " + this.width / sx + "px " + this.height / sy + "px";
      style.maskPosition = "0 0, " + -left / sx + "px " + -top / sy + "px";
      style.maskMode = "alpha, luminance";
      style.maskComposite = "intersect";
    }
    destroy() {
      this.maps.clear();
      this.root.remove();
    }
  };
  function hitLobe(shapes, x, y, group) {
    let combined, nearest = -Infinity, target;
    for (const [item, shape] of shapes) {
      const f = fusionField(fusionContour(shape, group.smoothing), x, y);
      combined = combined ? join(combined, f, group.spacing) : f;
      if (f.d > nearest) {
        nearest = f.d;
        target = item;
      }
    }
    if (combined?.d >= 0) return target;
  }

  // src/connections.js
  function runs(items, spacing, vertical = false, contactOnly = false) {
    const lines = [];
    const along = vertical ? "y" : "x";
    const across = vertical ? "x" : "y";
    const length = vertical ? "w" : "h";
    const start = vertical ? "top" : "left";
    const end = vertical ? "bottom" : "right";
    const near = vertical ? "left" : "top";
    const far = vertical ? "right" : "bottom";
    for (const item of items) {
      const size = item.shape[length];
      const mid = item.shape[across] + size / 2;
      let line = lines.find((r) => Math.abs(r.mid - mid) < Math.min(r.size, size) * 0.45);
      if (!line) lines.push(line = { mid, size, items: [] });
      line.items.push(item);
    }
    const result = [];
    for (const line of lines) {
      const sorted = line.items.sort((a, b) => a.shape[along] - b.shape[along]);
      let part = [];
      for (const item of sorted) {
        const prev = part.at(-1);
        if (prev && (contactOnly && !item.shape.matrix && !prev.shape.matrix || item[start] - prev[end] >= spacing || prev[far] <= item[near] || item[far] <= prev[near])) {
          if (part.length > 1) result.push(part);
          part = [];
        }
        part.push(item);
      }
      if (part.length > 1) result.push(part);
    }
    return result;
  }
  var owners = /* @__PURE__ */ new WeakMap();
  var GlassConnections = class extends GroupBase {
    constructor(host, { selector, orientation = "auto", spacing = 9, contactOnly = false, ...options } = {}) {
      if (!["auto", "horizontal", "vertical"].includes(orientation))
        throw TypeError("Unknown group orientation");
      if (selector !== void 0) host.querySelectorAll(selector);
      super(host, { ...buttonMaterial, ...options, spacing });
      this.orientation = orientation;
      this.contactOnly = contactOnly;
      this.selector = selector;
      this.items = [];
      this.joined = /* @__PURE__ */ new Set();
      this.surfaces = [];
      const root = this.root = document.createElement("span");
      root.setAttribute("aria-hidden", "true");
      root.dataset.glassConnections = "";
      root.style.cssText = "position:absolute;display:block;inset:0;z-index:-1;pointer-events:none";
      host.append(root);
      this.observer = new ResizeObserver(() => this.refresh());
      this.observer.observe(host);
      const { signal } = this.events;
      const refresh = () => this.refresh();
      this.contrast = matchMedia("(forced-colors:active),(prefers-reduced-transparency:reduce)");
      this.contrast.addEventListener("change", refresh, { signal });
      window.addEventListener("resize", refresh, { signal });
      this.children = new MutationObserver((changes) => {
        if (changes.some(({ target: t, type }) => {
          if (t === host || this.members.has(t)) return true;
          if (t.matches("[data-liquid-glass]"))
            return type === "attributes" && this.members.has(t.parentNode);
          if (t.closest(
            "[data-glass-connections],[data-liquid-glass],[data-glass-light],[data-glass-content],.lg-menu-layer"
          ))
            return false;
          return type === "childList" || t.matches(this.selector ?? "[data-glass-ignore]") || this.items.some((el) => t.contains(el));
        }))
          this.refresh();
      });
      this.children.observe(host, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["style", "class", "hidden", "data-lg-lifted", "data-glass-ignore"]
      });
      host.addEventListener("pointerdown", (e) => this.contact(e), { signal });
      this.refresh();
    }
    contact(e) {
      if (e.target.closest("button,input,select,a,[role=button],[contenteditable]") || this.items.some((item) => item.contains(e.target)))
        return;
      for (const surface2 of this.surfaces) {
        const box = surface2.root.getBoundingClientRect();
        if (!box.width || !box.height || e.clientX < box.x || e.clientY < box.y || e.clientX > box.right || e.clientY > box.bottom)
          continue;
        const x = (e.clientX - box.x) * surface2.width / box.width;
        const y = (e.clientY - box.y) * surface2.height / box.height;
        const glass = hitLobe(surface2.shapes, x, y, this);
        if (glass) {
          glass.feedback.down(e, true);
          return;
        }
      }
    }
    syncItems() {
      if (this.root.parentNode !== this.host) this.host.append(this.root);
      const candidates = this.selector !== void 0 ? this.host.querySelectorAll(this.selector) : Array.from(this.host.querySelectorAll("[data-liquid-glass]"), (el) => el.parentElement);
      const next = /* @__PURE__ */ new Set();
      for (const el of candidates) {
        const g = glassFor(el);
        if (el === this.host || !g || g.dead || g.state.lens === "external" || g.gpu || el.hasAttribute("data-glass-ignore") || owners.has(el) && owners.get(el) !== this)
          continue;
        let parent = el.parentElement;
        while (parent && parent !== this.host && !next.has(parent)) parent = parent.parentElement;
        if (parent !== this.host) continue;
        next.add(el);
        if (!this.members?.has(el)) this.observer.observe(el);
      }
      for (const el of this.items) if (!next.has(el)) this.observer.unobserve(el);
      this.members = next;
      this.items = [...next];
    }
    refresh() {
      if (this.dead) return;
      this.syncItems();
      const base = this.root.getBoundingClientRect();
      const items = [];
      if (base.width && base.height && !this.contrast.matches && this.spacing > 0) {
        const sx = this.root.clientWidth / base.width, sy = this.root.clientHeight / base.height;
        for (const node of this.items) {
          const glass = glassFor(node);
          const area = glass.root.getBoundingClientRect();
          if (!area.width || !area.height || getComputedStyle(node).opacity === "0" || getComputedStyle(glass.root).visibility !== "visible")
            continue;
          const left = (area.left - base.left) * sx, top = (area.top - base.top) * sy;
          const sw = area.width * sx, sh = area.height * sy;
          const m = glass.face;
          const w = sw / (m?.[0] || 1), h = sh / (m?.[3] || 1);
          const shape = {
            x: left + (sw - w) / 2 - (m?.[4] || 0),
            y: top + (sh - h) / 2 - (m?.[5] || 0),
            w,
            h,
            r: radiusOf(node, w, h),
            matrix: m
          };
          items.push({ node, glass, shape, left, top, right: left + sw, bottom: top + sh });
        }
      }
      const joined = /* @__PURE__ */ new Set();
      const vertical = this.orientation === "auto" ? getComputedStyle(this.host).flexDirection.startsWith("column") : this.orientation === "vertical";
      const groups = runs(items, this.spacing, vertical, this.contactOnly);
      const unit = scaleOf(this.host);
      groups.forEach((row, i) => {
        const surface2 = this.surfaces[i] ??= new FusionSurface(this.root, true);
        const left = Math.floor(Math.min(...row.map((el) => el.left))) - 1;
        const top = Math.floor(Math.min(...row.map((el) => el.top))) - 1;
        const width = Math.ceil(Math.max(...row.map((el) => el.right))) - left + 1;
        const height = Math.ceil(Math.max(...row.map((el) => el.bottom))) - top + 1;
        surface2.shapes = row.map(({ glass, node, shape }) => {
          joined.add(node);
          return [glass, { ...shape, x: shape.x - left, y: shape.y - top }];
        });
        if (surface2.left !== left || surface2.top !== top || surface2.width !== width || surface2.height !== height) {
          Object.assign(surface2.root.style, {
            left: left + "px",
            top: top + "px",
            width: width + "px",
            height: height + "px"
          });
          surface2.left = left;
          surface2.top = top;
        }
        surface2.render(
          width,
          height,
          surface2.shapes.map(([, s]) => s),
          unit,
          this
        );
        for (const [glass, shape] of surface2.shapes) surface2.clipCrest(glass.crest, shape);
      });
      while (this.surfaces.length > groups.length) this.surfaces.pop().destroy();
      this.mark(joined);
      this.children.takeRecords();
    }
    mark(joined) {
      for (const item of this.joined)
        if (!joined.has(item)) {
          const style = glassFor(item)?.crest?.style;
          if (style) {
            style.maskImage = "var(--lg-crest)";
            style.maskSize = "100% 100%";
            style.maskPosition = style.maskMode = style.maskComposite = "";
          }
          item.removeAttribute("data-lg-joined");
          owners.delete(item);
        }
      for (const item of joined)
        if (!this.joined.has(item)) {
          owners.set(item, this);
          item.setAttribute("data-lg-joined", "");
        }
      this.joined = joined;
    }
    destroy() {
      if (this.dead) return;
      this.teardown();
      this.mark(/* @__PURE__ */ new Set());
      for (const surface2 of this.surfaces) surface2.destroy();
      this.surfaces = [];
      this.items = [];
      this.members.clear();
    }
  };

  // src/group.js
  var GlassGroup = class extends GroupBase {
    static connect(host, options) {
      return new GlassConnections(host, options);
    }
    constructor(host, options) {
      if (!Array.from(host.children).some(eligible)) throw TypeError("GlassGroup needs child elements");
      super(host, options);
      const { signal } = this.events;
      this.faces = /* @__PURE__ */ new Map();
      this.motion = matchMedia("(prefers-reduced-motion: reduce)");
      this.contrast = matchMedia("(prefers-contrast:more),(forced-colors:active)");
      this.material = new FusionSurface(host);
      this.root = this.material.root;
      this.observer = new ResizeObserver(() => this.refresh());
      this.observer.observe(host);
      this.members = /* @__PURE__ */ new Map();
      this.syncItems();
      this.children = new MutationObserver(() => {
        this.syncItems();
        this.refresh();
      });
      this.children.observe(host, { childList: true });
      const gap = (name) => name === "column-gap" || name === "row-gap";
      const follow = () => {
        this.gapFrame = 0;
        this.refresh();
        if (host.getAnimations().some((a) => gap(a.transitionProperty) && a.playState === "running"))
          this.gapFrame = requestAnimationFrame(follow);
      };
      host.addEventListener(
        "transitionrun",
        (e) => {
          if (e.target === host && gap(e.propertyName) && !this.gapFrame)
            this.gapFrame = requestAnimationFrame(follow);
        },
        { signal }
      );
      host.addEventListener(
        "pointerdown",
        (e) => {
          if (e.target !== host || !this.shapes?.length) return;
          const base = this.root.getBoundingClientRect();
          const x = (e.clientX - base.x) * this.root.clientWidth / base.width;
          const y = (e.clientY - base.y) * this.root.clientHeight / base.height;
          const target = hitLobe(this.shapes, x, y, this);
          if (target) this.members.get(target)?.down(e);
        },
        { signal }
      );
      this.refresh();
    }
    controls() {
      return Array.from(this.host.children).filter((el) => el !== this.root && eligible(el));
    }
    syncItems() {
      if (this.root.parentNode !== this.host) this.host.append(this.root);
      const items = this.items = this.controls();
      for (const [el, member] of this.members)
        if (!items.includes(el)) {
          member.dispose();
          this.members.delete(el);
        }
      for (const el of items) if (!this.members.has(el)) this.members.set(el, this.attach(el));
    }
    attach(item) {
      const controller = new AbortController();
      const authoredStyle = item.hasAttribute("style");
      const position2 = item.style.position;
      const place = getComputedStyle(item).position === "static";
      if (place) item.style.position = "relative";
      const light = illumination(item);
      const label = item.querySelector(":scope > [data-glass-content]");
      const flash = symbolLight2(label, controller.signal);
      const lamp = pressLamp(light.el, label);
      const member = { root: item };
      const crest = contactRim(member);
      const hadStyle = label?.hasAttribute("style");
      const transform = label?.style.transform;
      const project = contentBox(label, controller.signal);
      this.observer.observe(item);
      const press = bindPress(item, {
        motion: this.motion,
        signal: controller.signal,
        canPull: !item.hasAttribute("data-glass-handle"),
        draw: (state, fx, fy, beam) => {
          const p = state.pressure.x;
          const h = pressLength(item.offsetHeight, beam?.layout.height), w = pressLength(item.offsetWidth, beam?.layout.width);
          let face = "";
          if (!this.motion.matches && w && h && (p || state.x.x || state.y.x || state.stretch.some((s) => s.x))) {
            const matrix = state.matrix(w, h).map((value, index) => {
              const grid = index < 4 ? 2048 : 32;
              return Math.round(value * grid) / grid;
            });
            this.faces.set(item, matrix);
            face = "matrix(" + matrix.join(",") + ")";
          } else this.faces.delete(item);
          if (project) label.style.transform = project(this.faces.get(item), w, h);
          light.el.style.transform = face;
          const field = beam && w && h ? buttonField(beam, beam.mix, fx, fy, w, h, this.faces.get(item)) : null;
          const gain2 = field?.strength ?? 1;
          const amount = beam?.light ?? state.light.x;
          const symbol = beam?.symbol ?? state.symbol.x;
          flash(this.motion.matches || field ? 0 : state.symbol.x);
          const preserve = this.motion.matches || this.contrast.matches;
          const hdr = this.media.matches && this.peak > 1;
          if (field && symbol * gain2 > 0 && !preserve)
            lamp.paint("standard", symbol * gain2, amount, hdr, field);
          else lamp.disable();
          const wash = preserve ? 0 : pressWash(beam, amount, this.dark);
          light.paint(amount * gain2, hdr, this.peak, fx, fy, field, preserve || beam?.direct, wash);
          member.level = field && !preserve ? amount * gain2 * 0.32 : 0;
          member.mask = field?.mask;
          member.transform = face;
          this.refresh();
        }
      });
      this.contrast.addEventListener("change", press.paint, { signal: controller.signal });
      this.media.addEventListener("change", press.paint, { signal: controller.signal });
      const reflect = (shape, unit) => {
        if (member.level) {
          const { w, h, r } = shape;
          const key = [w, h, r, unit, devicePixelRatio].join("/");
          if (member.mapKey !== key) {
            member.mapKey = key;
            member.contour = cornerGeometry(w, h, r, this.smoothing);
            member.size = [w, h, member.contour.span];
            member.rimStyle = rimMetrics(unit);
          }
        }
        crest(false, member.level, this.media.matches && this.peak > 1, 0.5, 0.5, member.mask, 0);
        if (!member.level) return;
        member.crest.style.transform = member.transform;
        this.material.clipCrest(member.crest, shape);
      };
      const dispose = () => {
        controller.abort();
        this.observer.unobserve(item);
        this.faces.delete(item);
        member.crest?.remove();
        lamp.remove();
        light.el.remove();
        if (label) {
          label.style.transform = transform;
          if (!hadStyle && !label.style.length && label.hasAttribute("style"))
            label.removeAttribute("style");
        }
        if (place && item.style.position === "relative") item.style.position = position2;
        if (!authoredStyle && !item.style.length && item.hasAttribute("style"))
          item.removeAttribute("style");
      };
      return { dispose, reflect, present: press.present, down: press.down };
    }
    refresh() {
      if (this.dead) return;
      if (this.children.takeRecords().length) this.syncItems();
      const base = this.root.getBoundingClientRect();
      const w = this.root.clientWidth, h = this.root.clientHeight;
      if (!w || !h || !base.width || !base.height) return;
      this.shapes = [];
      const shapes = this.items.map((el) => {
        const rect = el.getBoundingClientRect();
        const sw = rect.width * w / base.width, sh = rect.height * h / base.height;
        const r = radiusOf(el, sw, sh);
        const x = (rect.left - base.left) * w / base.width, y = (rect.top - base.top) * h / base.height;
        const matrix = this.faces.get(el);
        const shape = { x, y, w: sw, h: sh, r, matrix };
        if (sw && sh) this.shapes.push([el, shape]);
        return shape;
      }).filter((s) => s.w && s.h);
      this.root.style.visibility = shapes.length ? "visible" : "hidden";
      if (!shapes.length) return;
      const unit = scaleOf(this.host);
      this.material.render(w, h, shapes, unit, this);
      for (const [el, shape] of this.shapes) this.members.get(el)?.reflect(shape, unit);
    }
    destroy() {
      if (this.dead) return;
      cancelAnimationFrame(this.gapFrame);
      this.teardown();
      for (const member of this.members.values()) member.dispose();
      this.members.clear();
      this.material.destroy();
      this.faces.clear();
    }
  };
  function eligible(el) {
    return el instanceof HTMLElement && !el.matches("script,template,style,[data-glass-ignore]");
  }

  // src/dom.js
  var id = 0;
  function uid(name) {
    let value;
    do {
      value = "lg-" + name + "-" + ++id;
    } while (document.getElementById(value));
    return value;
  }
  function element(tag, cls, content) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (content !== void 0) el.textContent = content;
    return el;
  }
  function searchContent(shell, ...nodes) {
    shell.dataset.glassControl = "";
    const row = element("span", "lg-search-content");
    row.dataset.glassContent = "";
    row.append(...nodes);
    shell.append(row);
    return row;
  }
  function action(label, cls = "") {
    const node = element("button", cls, label);
    node.type = "button";
    return node;
  }
  function updateInput(input) {
    for (const type of ["input", "change"]) input.dispatchEvent(new Event(type, { bubbles: true }));
  }
  function emit(host, type, detail) {
    return host.dispatchEvent(new CustomEvent(type, { bubbles: true, cancelable: true, detail }));
  }
  function restoreAttr(el, name) {
    const old = el.getAttribute(name);
    return () => {
      if (old === null) el.removeAttribute(name);
      else el.setAttribute(name, old);
    };
  }
  function disabled(node) {
    return node.matches(":disabled,[aria-disabled=true]") || !!node.closest("[inert]");
  }
  var reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)");
  var activeIn = (node) => node.getRootNode().activeElement ?? null;
  var Enhancement = class {
    constructor(host) {
      if (!(host instanceof HTMLElement)) throw TypeError("An HTMLElement is required");
      this.host = host;
      this.clock = clockFor(host);
      this.events = new AbortController();
      this.undo = [];
      this.dead = false;
    }
    on(el, name, callback, options = {}) {
      el.addEventListener(name, callback, { ...options, signal: this.events.signal });
    }
    attr(el, name, value) {
      this.undo.push(restoreAttr(el, name));
      if (value !== null) el.setAttribute(name, String(value));
      else el.removeAttribute(name);
    }
    cls(el, name) {
      if (!el.classList.contains(name)) this.undo.push(addClass(el, name));
    }
    ensureGlass(el, options = {}) {
      const existing = glassFor(el);
      if (existing) return existing;
      const g = new LiquidGlass(el, options);
      this.undo.push(() => g.destroy());
      return g;
    }
    destroy() {
      if (this.dead) return;
      this.dead = true;
      this.events.abort();
      for (const undo of this.undo.reverse()) undo();
      this.undo.length = 0;
    }
  };
  function addClass(el, name) {
    const hadClass = el.hasAttribute("class");
    el.classList.add(name);
    return () => {
      el.classList.remove(name);
      if (!hadClass && !el.classList.length) el.removeAttribute("class");
    };
  }

  // src/sidebar.js
  var reveal = trajectory(
    [
      [0, 0],
      [17, 98],
      [33, 294],
      [50, 466],
      [67, 664],
      [83, 818],
      [100, 944],
      [117, 1032],
      [133, 1094],
      [150, 1136],
      [167, 1166],
      [183, 1184],
      [200, 1196],
      [233, 1210],
      [267, 1216],
      [300, 1220]
    ].map(([ms, x]) => [ms, x / 1220])
  );
  var GlassSidebar = class extends Enhancement {
    constructor(host, { open = false, mode = "split" } = {}) {
      super(host);
      const side = this.side = host.querySelector(":scope > [data-lg-side]");
      const main = this.main = host.querySelector(":scope > [data-lg-main]");
      if (!side || !main || side === main)
        throw TypeError("Expected separate data-lg-side and data-lg-main children");
      if (!["split", "push"].includes(mode)) throw TypeError("Unknown sidebar mode");
      this.triggers = [...host.querySelectorAll("[data-lg-sidebar-toggle]")].filter(
        (el) => !el.closest('[data-lg="sidebar"],.lg-sidebar') || el.closest('[data-lg="sidebar"],.lg-sidebar') === host
      );
      this.cls(host, "lg-sidebar");
      this.attr(host, "data-lg-sidebar-mode", mode);
      if (!side.id) this.attr(side, "id", uid("sidebar"));
      this.attr(side, "hidden", null);
      this.undo.push(restoreAttr(side, "inert"), restoreAttr(main, "inert"));
      this.mainInert = main.inert;
      const style = host.style, name = "--lg-sidebar-offset", value = style.getPropertyValue(name);
      const priority = style.getPropertyPriority(name), original = host.getAttribute("style"), initial = style.cssText;
      this.undo.push(() => {
        if (value) style.setProperty(name, value, priority);
        else style.removeProperty(name);
        if (original === null && !style.length) host.removeAttribute("style");
        else if (original !== null && style.cssText === initial) host.setAttribute("style", original);
      });
      for (const btn of this.triggers) {
        this.attr(btn, "aria-expanded", String(!!open));
        this.attr(btn, "aria-controls", side.id);
        this.on(btn, "click", (e) => {
          if (disabled(btn) || e.defaultPrevented) return;
          e.preventDefault();
          this.toggle();
        });
      }
      this.on(host, "keydown", (e) => {
        if (e.key !== "Escape" || e.defaultPrevented || !this.opened) return;
        e.stopPropagation();
        e.preventDefault();
        this.show(false);
      });
      this.motion = reduceMotion();
      this.on(this.motion, "change", () => {
        if (this.motion.matches) this.finish();
      });
      this.observer = new ResizeObserver(() => this.refresh());
      this.observer.observe(side);
      this.observer.observe(host);
      this.undo.push(() => this.observer.disconnect());
      this.opened = !!open;
      this.position = +this.opened;
      side.inert = !open;
      this.refresh();
    }
    refresh() {
      if (this.dead) return;
      this.width = this.side.offsetWidth;
      this.covered = this.width > 0 && this.width >= this.host.clientWidth - 1;
      this.paint(this.position);
    }
    paint(position2) {
      this.position = position2;
      this.host.style.setProperty("--lg-sidebar-offset", position2 * this.width + "px");
      this.main.inert = this.mainInert || this.covered && this.opened && this.triggers.some((node) => !this.main.contains(node));
    }
    show(open, { immediate = false } = {}) {
      if (this.dead) return;
      open = !!open;
      const changed = this.opened !== open;
      if (changed) {
        const panel = this.side;
        if (!emit(this.host, open ? "glassbeforeopen" : "glassbeforeclose", { panel }) || this.dead)
          return;
        this.opened = open;
        for (const btn of this.triggers) btn.setAttribute("aria-expanded", String(open));
        const restore = !open && panel.contains(activeIn(panel));
        panel.inert = !open;
        this.refresh();
        if (restore)
          this.triggers.find((btn) => !panel.contains(btn) && !btn.matches(":disabled"))?.focus({ preventScroll: true });
      } else if (!immediate) return;
      cancelAnimationFrame(this.raf);
      this.pending ||= changed;
      const from = this.position, goal = +open;
      if (this.motion.matches || immediate || from === goal || !this.width) {
        this.finish();
        return;
      }
      const start = this.clock.now();
      const tick = (now) => {
        const age = Math.max(0, now - start);
        if (age >= reveal.duration) {
          this.finish();
          return;
        }
        this.paint(mix(from, goal, reveal.at(age)[0]));
        this.raf = this.clock.frame(tick);
      };
      this.raf = this.clock.frame(tick);
    }
    toggle() {
      this.show(!this.opened);
    }
    finish() {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.paint(+this.opened);
      if (!this.pending) return;
      this.pending = false;
      emit(this.host, this.opened ? "glassopen" : "glassclose", { panel: this.side });
    }
    destroy() {
      cancelAnimationFrame(this.raf);
      super.destroy();
    }
  };

  // src/panel.js
  var sheetMapStep = 62;
  var panelBlur = 18;
  var panelRefraction = 18;
  function scopedProperties(owner, names2) {
    const style = owner.host.style;
    const initial = names2.map((name) => [
      name,
      style.getPropertyValue(name),
      style.getPropertyPriority(name)
    ]);
    const absent = !owner.host.hasAttribute("style");
    owner.undo.push(() => {
      for (const [name, value, priority] of initial) {
        if (value) style.setProperty(name, value, priority);
        else style.removeProperty(name);
      }
      if (absent && !style.length) owner.host.removeAttribute("style");
    });
    return (name, value) => style.setProperty(name, value);
  }
  var PanelOptics = class {
    constructor(owner, options, layer2) {
      const host = this.host = owner.host;
      this.layer = layer2;
      this.radius = layer2 ? options.radius : void 0;
      this.alert = owner.alert;
      this.sheet = !!owner.sheet;
      const set = scopedProperties(owner, [
        "--lg-panel-field",
        "--lg-panel-shape",
        "--lg-panel-span",
        "--lg-panel-radius",
        "--lg-panel-mask",
        "--lg-panel-light",
        "--lg-panel-scroll"
      ]);
      this.set = (name, value) => {
        if (layer2 && name !== "--lg-panel-field") layer2.style.setProperty(name, value);
        if (!layer2 || name !== "--lg-panel-mask" && name !== "--lg-panel-light") set(name, value);
      };
      this.refraction = options.refraction ?? panelRefraction;
      if (this.refraction) this.field = makeBackdrop(layer2 ?? host, 0, false);
      else this.set("--lg-panel-field", "initial");
      if (!layer2)
        this.contact = bindSurface(
          host,
          owner.motion,
          owner.events.signal,
          this.alert ? 0.1 : 0.075,
          (e) => owner.opened && !owner.sheet?.drag && !e.target.closest(".lg-grip"),
          options
        );
      const media = matchMedia("(dynamic-range: high)");
      const light = () => this.set("--lg-panel-light", media.matches ? 'url("' + white4x + '") center/cover' : "white");
      light();
      owner.on(media, "change", light);
      if (!this.sheet) {
        if (!layer2)
          owner.on(host, "scroll", () => this.set("--lg-panel-scroll", host.scrollTop + "px"), {
            passive: true
          });
        owner.on(window, "resize", () => this.refresh());
      }
      this.observer = new ResizeObserver((entries2) => {
        this.sampling?.record(entries2);
        this.refresh();
      });
      this.observer.observe(host, layer2 ? { box: "border-box" } : void 0);
      if (this.field && (layer2 || this.sheet) && autoLens() === "svg")
        this.sampling = observeBlur(layer2 ?? host, this.observer, panelBlur);
      owner.undo.push(() => {
        this.observer.disconnect();
        this.sampling?.remove();
        this.field?.dispose();
      });
    }
    refresh() {
      const host = this.host;
      if (!this.layer && !host.open) return;
      if (this.layer) {
        if (!host.parentNode) return this.layer.remove();
        if (host.parentNode !== this.layer.parentNode || !(host.compareDocumentPosition(this.layer) & Node.DOCUMENT_POSITION_FOLLOWING))
          host.parentNode.append(this.layer);
      }
      const w = this.layer ? host.offsetWidth : host.clientWidth, h = this.layer ? host.offsetHeight : host.clientHeight;
      if (this.layer && this.layer.hidden !== !(w && h)) this.layer.hidden = !(w && h);
      if (!w || !h) return;
      if (this.layer) {
        const style = getComputedStyle(host);
        const visibility = style.visibility === "visible" ? "" : style.visibility;
        if (this.layer.style.visibility !== visibility) this.layer.style.visibility = visibility;
        if (this.layer.style.zIndex !== style.zIndex) this.layer.style.zIndex = style.zIndex;
        const opacity = style.opacity === "1" || host.getAnimations().length ? "" : style.opacity;
        if (this.layer.style.opacity !== opacity) this.layer.style.opacity = opacity;
        if (this.sampling)
          this.appliedBlur = parseFloat(style.backdropFilter.match(/blur\(([^)]*)\)/)?.[1]);
      }
      this.prepare(w, h, scaleOf(host));
    }
    prepare(w, h, scale) {
      const moving = this.moving;
      const dark = (this.alert || this.sheet) && this.host.dataset.theme === "dark";
      const band = moving ? Math.round(h / sheetMapStep) * sheetMapStep : h;
      const maxRadius = this.radius ?? 36 * scale;
      const mapHeight = moving && band - sheetMapStep / 2 >= 4 * maxRadius ? band : h;
      const limit2 = moving ? Infinity : this.sampling?.limit(this.appliedBlur) ?? Infinity;
      const key = [w, scale, mapHeight, devicePixelRatio, !!moving, dark, limit2].join("/");
      this.field?.resize(w, h);
      if (this.key === key) return;
      const radius = this.layer ? Math.min(maxRadius, w / 2, h / 2) : Math.min(maxRadius, w / 7, h / 3);
      const { span, power } = cssContour(w, h, radius);
      const ratio = Math.min(
        dark ? 3 : 1.5,
        devicePixelRatio,
        Math.sqrt((moving ? 34e3 : dark ? 95e4 : 23e4) / (w * mapHeight))
      );
      const unit = this.sheet ? scale : 1;
      const bevel = Math.min(24 * unit, h / 4);
      const depth = 16.25 * unit;
      const maps = makeMaps(w, mapHeight, span, bevel, ratio, false, power, false, {
        neutralRim: true,
        maskOnly: !this.field,
        pull: dark && this.sheet,
        depth,
        // Keep at least eight samples across the bent edge without resizing
        // the sharp reflection, even at the strongest blur.
        vectorScale: Math.max(limit2, 8 / (dark ? depth : bevel)),
        ...rimMetrics(scale)
      });
      this.set("--lg-panel-radius", radius + "px");
      this.set("--lg-panel-span", span + "px");
      this.set("--lg-panel-shape", power === 2 ? "round" : "superellipse(" + Math.log2(power) + ")");
      if (this.field) {
        this.field(autoLens(), maps.vector, this.refraction * unit, panelBlur, 1.52, w, h);
        this.set("--lg-panel-field", this.field.pane.style.backdropFilter);
      }
      this.set("--lg-panel-mask", 'url("' + maps.mask + '")');
      this.key = key;
    }
  };
  var GlassPanel = class extends Enhancement {
    constructor(host, { radius = 20, theme = "inherit", refraction = panelRefraction } = {}) {
      super(host);
      if (!Number.isFinite(radius) || radius < 0) throw RangeError("Invalid panel radius");
      if (!Number.isFinite(refraction) || refraction < 0) throw RangeError("Invalid panel refraction");
      if (!["inherit", "auto", "dark", "light"].includes(theme)) throw RangeError("Unknown panel theme");
      if (host instanceof HTMLDialogElement) throw TypeError("Use GlassDialog for a native dialog");
      this.cls(host, "lg-panel");
      const layer2 = element("span", "lg-panel-optics");
      layer2.setAttribute("aria-hidden", "true");
      if (theme !== "inherit") {
        this.attr(host, "data-lg-theme", theme);
        layer2.dataset.lgTheme = theme;
      }
      if (CSS.supports("width:anchor-size(width)")) {
        const anchor = "--" + uid("panel");
        const names2 = getComputedStyle(host).anchorName || host.style.anchorName;
        scopedProperties(this, ["anchor-name"])(
          "anchor-name",
          names2 && names2 !== "none" ? names2 + ", " + anchor : anchor
        );
        layer2.style.positionAnchor = anchor;
      }
      host.parentNode?.append(layer2);
      this.undo.push(() => layer2.remove());
      try {
        this.optics = new PanelOptics(this, { radius, refraction }, layer2);
        this.refresh();
        const changes = new MutationObserver(() => this.refresh());
        changes.observe(host, { attributes: true, attributeFilter: ["style", "class"] });
        this.undo.push(() => changes.disconnect());
        for (const type of ["animationend", "animationcancel", "transitionend", "transitioncancel"])
          this.on(host, type, (event) => {
            if (event.target === host) this.refresh();
          });
      } catch (error) {
        this.destroy();
        throw error;
      }
    }
    refresh() {
      if (!this.dead) this.optics.refresh();
    }
  };
  var SheetGesture = class {
    constructor(owner) {
      const host = this.host = owner.host;
      this.owner = owner;
      this.set = scopedProperties(owner, ["--lg-sheet-height", "--lg-sheet-depth", "--lg-sheet-down"]);
      const grip = this.grip = action("", "lg-grip");
      grip.setAttribute("aria-label", "调整面板高度");
      const content = this.content = element("div", "lg-sheet-scroll");
      content.append(...host.childNodes);
      host.append(grip, content);
      this.height = new Spring(0);
      this.down = new Spring(0);
      owner.undo.push(() => {
        this.stop();
        host.removeEventListener("wheel", this.wheel);
        grip.remove();
        if (content.parentNode === host) content.replaceWith(...content.childNodes);
      });
      const on = (type, func) => owner.on(grip, type, func);
      on("click", (event) => {
        if (!event.detail || !this.dragged)
          owner.detent(host.dataset.detent === "medium" ? "large" : "medium");
      });
      on("keydown", (e) => {
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          owner.detent(e.key === "ArrowUp" ? "large" : "medium");
        }
      });
      on("pointerdown", (e) => this.start(e));
      on("pointermove", (e) => this.move(e));
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
        on(type, (e) => this.release(e));
      let idle;
      this.prepareWhenIdle = () => {
        if (owner.dead || owner.kind !== "sheet" || !window.requestIdleCallback || idle != null) return;
        idle = requestIdleCallback(() => {
          idle = void 0;
          if (host.open || !host.isConnected || host.closest("[hidden]")) return;
          const scale = scaleOf(host);
          const width = Math.min(innerWidth - 18, Math.round(548 * scale));
          this.measure();
          if (width > 0) owner.optics.prepare(width, Math.round(this.target()), scale);
        });
      };
      this.prepareWhenIdle();
      owner.undo.push(() => {
        if (idle != null) cancelIdleCallback(idle);
      });
      const resize = () => {
        if (host.open) {
          this.reset();
          owner.optics.refresh();
        } else this.prepareWhenIdle();
      };
      owner.on(window, "resize", resize);
      if (window.visualViewport) owner.on(window.visualViewport, "resize", resize);
      owner.on(window, "blur", () => {
        if (this.drag) this.release({ pointerId: this.drag.id, type: "blur" });
      });
      owner.on(owner.motion, "change", resize);
      this.wheel = (e) => {
        if (e.deltaY < 2 || this.drag || e.ctrlKey || e.target.closest("textarea,input,select")) return;
        if (e.cancelable) e.preventDefault();
        owner.detent("large");
      };
      owner.on(
        host,
        "touchstart",
        (e) => {
          this.pan = e.touches.length === 1 && !e.target.closest("button,textarea,input,select") ? e.touches[0].clientY : null;
        },
        { passive: true }
      );
      owner.on(
        host,
        "touchmove",
        (e) => {
          if (this.pan == null || this.drag || host.dataset.detent !== "medium" || e.touches.length !== 1)
            return;
          if (this.pan - e.touches[0].clientY > 14) {
            this.pan = null;
            owner.detent("large");
          }
        },
        { passive: true }
      );
    }
    stop() {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      const drag = this.drag;
      this.drag = null;
      if (drag && this.grip.hasPointerCapture(drag.id)) this.grip.releasePointerCapture(drag.id);
      this.owner.optics.moving = false;
    }
    measure() {
      const H = window.visualViewport?.height || innerHeight;
      this.large = Math.max(86, H - 38);
      this.medium = Math.min(this.large, Math.round(H * 0.52));
    }
    reset() {
      this.stop();
      this.measure();
      this.syncDetent();
      if (this.owner.kind !== "sheet") {
        this.host.style.removeProperty("--lg-sheet-height");
        this.medium = Math.min(this.medium, this.host.scrollHeight + 2);
      }
      this.height.reset(this.target());
      this.down.reset();
      this.paint();
    }
    target() {
      return this.host.dataset.detent === "medium" ? this.medium : this.large;
    }
    syncDetent() {
      const medium = this.host.dataset.detent === "medium";
      if (medium === this.expandable) return;
      this.expandable = medium;
      this.grip.setAttribute("aria-expanded", String(!medium));
      if (medium) this.host.addEventListener("wheel", this.wheel, { passive: false });
      else this.host.removeEventListener("wheel", this.wheel);
    }
    paint() {
      const h = this.height.x;
      const depth = clamp((h - this.medium) / Math.max(1, this.large - this.medium), 0, 1);
      this.set("--lg-sheet-height", h.toFixed(2) + "px");
      this.set("--lg-sheet-depth", depth.toFixed(3));
      this.set("--lg-sheet-down", this.down.x.toFixed(2) + "px");
    }
    start(e) {
      if (!e.isPrimary || e.button !== 0 || this.host.dataset.state === "closing") return;
      this.stop();
      if (this.owner.animation) {
        const top = this.host.getBoundingClientRect().top;
        this.owner.animation.cancel();
        this.owner.animation = null;
        this.down.reset(this.down.x + top - this.host.getBoundingClientRect().top);
        this.paint();
      }
      this.grip.setPointerCapture(e.pointerId);
      const time = performance.now();
      this.drag = {
        id: e.pointerId,
        y: e.clientY,
        h: this.height.x - this.down.x,
        time,
        start: time,
        last: e.clientY,
        v: 0
      };
      this.dragged = false;
      this.owner.optics.moving = true;
    }
    move(e) {
      const drag = this.drag;
      if (drag?.id !== e.pointerId) return;
      const dy = e.clientY - drag.y;
      if (Math.abs(dy) > 4) this.dragged = true;
      if (!this.dragged) return;
      const now = performance.now();
      drag.v = (e.clientY - drag.last) / Math.max(8, now - drag.time);
      drag.time = now;
      drag.last = e.clientY;
      const raw = drag.h - dy;
      const h = clamp(raw, this.medium, this.large);
      this.height.reset(h);
      this.down.reset(raw < h ? h - raw : Math.max(-20, (h - raw) * 0.12));
      this.paint();
    }
    release(e) {
      const drag = this.drag;
      if (drag?.id !== e.pointerId) return;
      this.drag = null;
      const dy = e.clientY - drag.y;
      const time = performance.now();
      const v = time - drag.time > 110 ? 0 : drag.v * 0.4 + 0.6 * dy / Math.max(8, time - drag.start);
      if (e.type === "pointerup" && this.dragged) {
        const flick = v > 0.72 && dy > 95 && drag.h - dy - v * 420 < this.medium;
        const dismiss = this.down.x > Math.min(132, this.medium * 0.32) || this.down.x > 27 && v > 0.74 || flick;
        if (dismiss && this.owner.dismissible) {
          this.owner.close("cancel", false, "0 " + this.down.x + "px");
          if (!this.owner.opened) return;
        }
        const next = Math.abs(dy) > 30 || Math.abs(v) > 0.48 ? dy > 0 ? "medium" : "large" : this.height.x < (this.medium + this.large) / 2 ? "medium" : "large";
        this.owner.detent(next);
      } else this.snap();
    }
    snap() {
      if (!this.host.open) {
        this.prepareWhenIdle();
        return;
      }
      this.syncDetent();
      if (this.drag) return;
      const target = this.target();
      if (this.owner.motion.matches || this.height.x === target && !this.down.x) {
        this.height.reset(target);
        this.down.reset();
        this.owner.optics.moving = false;
        this.paint();
        this.owner.optics.refresh();
        return;
      }
      if (this.raf) return;
      this.owner.optics.moving = true;
      let last = this.owner.clock.now();
      const tick = (now) => {
        const dt = clamp((now - last) / 1e3, 0, 0.065);
        last = now;
        const h = this.target();
        this.height.step(h, dt, 26, 0.88);
        this.down.step(0, dt, 27, 0.8);
        const rest = Math.abs(this.height.x - h) < 0.12 && Math.abs(this.down.x) < 0.12 && Math.abs(this.height.v) < 4 && Math.abs(this.down.v) < 4;
        if (rest) {
          this.height.reset(h);
          this.down.reset();
          this.raf = 0;
          this.owner.optics.moving = false;
        } else this.raf = this.owner.clock.frame(tick);
        this.paint();
        if (rest) this.owner.optics.refresh();
      };
      this.raf = this.owner.clock.frame(tick);
    }
  };

  // src/symbols.js
  var symbols = {
    done: { d: "M2.9 13.4 9.5 21.4 21.1 3.4", weight: 2.15 },
    close: { d: "M3.75 3.75 20.25 20.25M3.75 20.25 20.25 3.75", weight: 2.2 },
    back: { d: "M14.5 4.6 7 12 14.5 19.4", weight: 2.35 },
    forward: { d: "M9.5 4.6 17 12 9.5 19.4", weight: 2.35 }
  };
  function glyph(shape) {
    const ns2 = "http://www.w3.org/2000/svg";
    const svg2 = document.createElementNS(ns2, "svg");
    svg2.setAttribute("viewBox", "0 0 24 24");
    svg2.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(ns2, "path");
    if (typeof shape === "string") path.setAttribute("d", shape);
    else {
      svg2.classList.add("lg-symbol");
      path.setAttribute("d", shape.d);
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", "currentColor");
      path.setAttribute("stroke-width", shape.weight);
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
    }
    svg2.append(path);
    return svg2;
  }

  // src/button.js
  var GlassButton = class extends Enhancement {
    constructor(host, { styled = true, ...options } = {}) {
      super(host);
      if (styled) this.cls(host, "lg-button");
      const old = glassFor(host);
      if (old) {
        this.glass = old;
        return;
      }
      const icon = host.dataset.lgIcon;
      if (Object.hasOwn(symbols, icon) && !host.firstElementChild && !host.textContent.trim()) {
        const mark = glyph(symbols[icon]);
        host.append(mark);
        this.undo.push(() => mark.remove());
      }
      this.label = host.querySelector(":scope > [data-glass-content]");
      if (!this.label) {
        this.label = element("span", "lg-button-label");
        this.label.dataset.glassContent = "";
        this.label.append(...host.childNodes);
        host.append(this.label);
        this.undo.push(() => {
          if (this.label.parentNode === host) this.label.replaceWith(...this.label.childNodes);
        });
      }
      try {
        this.glass = this.ensureGlass(host, { ...buttonMaterial, ...options });
      } catch (error) {
        super.destroy();
        throw error;
      }
      this.light = host.querySelector(":scope > [data-glass-light]");
      this.observer = new MutationObserver(() => this.refresh());
      this.observer.observe(host, { childList: true });
    }
    refresh() {
      if (this.dead) return;
      const { host, glass, label, light } = this;
      if (label) {
        const before = [], after = [];
        let found = false;
        for (const node of host.childNodes) {
          if (node === label) {
            found = true;
            continue;
          }
          if (node === glass.root || node === light) continue;
          (found ? after : before).push(node);
        }
        if (!found) {
          label.replaceChildren(...before);
          host.prepend(label);
        } else if (before.length || after.length) {
          label.prepend(...before);
          label.append(...after);
        }
        if (!host.contains(glass.root)) host.append(glass.root);
        if (!host.contains(light)) host.append(light);
      }
      glass.refresh();
    }
    destroy() {
      this.observer?.disconnect();
      super.destroy();
    }
  };

  // src/toolbar-motion.js
  var gather = trajectory([
    [0, 66, 44, 0, 122, 44, 44, 1, 0, 0, 9],
    [28, 69, 46, -1.3, 122, 44, 44, 0.94, 1.15, 0, 9],
    [50, 72, 48, -2.7, 122, 44, 44, 0.84, 2.7, 0, 9],
    [72, 75.5, 50, -4.4, 121.6, 44.5, 44.5, 0.8, 4.5, 0, 9],
    [95, 77.3, 51.8, -6, 120, 44, 44, 0.7, 6, 0, 9],
    [130, 75.7, 53.4, -7, 107.3, 44, 44, 0.56, 7.6, 0, 9],
    [147, 73.3, 52.9, -7, 98.3, 43, 43, 0.46, 8.4, 0.02, 9],
    [180, 65.9, 51, -6, 79.6, 40, 40, 0.24, 9, 0.08, 8.6],
    [213, 58, 48.1, -4, 62.6, 35, 35, 0.12, 9, 0.21, 7.3],
    [247, 51, 46, -2, 49, 0, 0, 0.02, 9, 0.34, 5.2],
    [280, 47, 44.6, -0.7, 46.3, 0, 0, 0, 9, 0.52, 3],
    [314, 44.5, 43.4, 0, 44.5, 0, 0, 0, 9, 0.68, 2.1],
    [351, 43, 43.3, 0.7, 43.7, 0, 0, 0, 9, 0.81, 1.3],
    [405, 43, 43.3, 0.6, 43.6, 0, 0, 0, 9, 0.95, 0.48],
    [490, 44, 44, 0, 44, 0, 0, 0, 9, 1, 0]
  ]);
  var split = trajectory([
    [0, 44, 44, 0, 44, 0, 0, 1, 0, 0, 9],
    [32, 48.8, 45.8, -1, 47.8, 0, 0, 0.97, 1.15, 0, 9],
    [59, 51.7, 47.5, -2.2, 49.5, 0, 0, 0.75, 3.1, 0, 9],
    [92, 57.3, 50.7, -4.3, 53, 0, 0, 0.5, 5.4, 0.05, 9],
    [125, 63.5, 53.3, -3.4, 60.1, 0, 0, 0.22, 7.5, 0.13, 8.8],
    [165, 70.6, 54, 0, 70.6, 0, 0, 0.1, 8, 0.24, 8.5],
    [208, 74.5, 52, 3.6, 78.1, 0, 0, 0.02, 9, 0.34, 7.4],
    [240, 73.5, 49.4, 6.5, 80, 0, 0, 0, 9, 0.46, 6.3],
    [267, 71, 47.4, 8.2, 79.2, 0, 0, 0, 9, 0.56, 5.6],
    [290, 69, 46, 8.6, 77.6, 0, 0, 0, 9, 0.63, 4.9],
    [308, 67.5, 45.4, 8.6, 89, 32, 32, 0, 9, 0.7, 4.3],
    [327, 66.4, 44.7, 8.4, 100, 37.5, 36, 0, 9, 0.75, 3.8],
    [344, 66, 44, 8, 109, 41.7, 39, 0, 9, 0.79, 3.2],
    [360, 65.6, 43.4, 7.3, 115.6, 43.8, 42, 0, 9, 0.83, 2.6],
    [378, 65.4, 43.1, 6.6, 121, 45.6, 45, 0, 9, 0.86, 2.15],
    [395, 65.2, 43.2, 5.8, 124.3, 46.5, 46.3, 0, 9, 0.9, 1.7],
    [430, 64.3, 43.4, 4.2, 127.4, 46.76, 46, 0, 9, 0.95, 0.95],
    [494, 65.4, 43.7, 2.4, 125, 45.58, 44, 0, 9, 1, 0.18],
    [630, 66, 44, 0, 122, 44, 44, 0, 9, 1, 0]
  ]);
  var heldSplit = trajectory([
    [0, 81.6, 44, 0, 81.6, 0, 0, 1, 0, 0, 9],
    [32, 84, 46, -1.3, 82.7, 0, 0, 0.96, 1.4, 0, 9],
    [68, 91, 49.3, -4.6, 86.4, 0, 0, 0.72, 4.4, 0, 9],
    [104, 96, 52.6, -6.6, 89.4, 0, 0, 0.35, 7, 0.08, 9],
    [133, 96, 54, -5, 91, 0, 0, 0.16, 8, 0.18, 8.3],
    [170, 92, 52.6, -2, 90, 0, 0, 0.06, 9, 0.28, 7.5],
    [202, 85, 50, 1.5, 86.5, 0, 0, 0, 9, 0.38, 6.5],
    [235, 77.6, 47.3, 4.6, 82.2, 0, 0, 0, 9, 0.53, 5.4],
    [245, 75.6, 46.5, 5.1, 80.7, 0, 0, 0, 9, 0.58, 5],
    [266, 71.1, 44.8, 6, 94.6, 43.5, 28, 0, 9, 0.66, 4.4],
    [283, 69.2, 43.95, 6.3, 104.4, 46.4, 27.5, 0, 9, 0.73, 3.9],
    [300, 67, 43.5, 6.3, 109.6, 46, 37.5, 0, 9, 0.77, 3.3],
    [317, 65.7, 43.1, 6, 120.6, 51.8, 41.4, 0, 9, 0.81, 2.8],
    [333, 64.7, 42.9, 5.8, 126, 53, 44.15, 0, 9, 0.85, 2.3],
    [350, 64.2, 42.7, 5.4, 129.3, 53, 46, 0, 9, 0.88, 1.95],
    [367, 64, 42.7, 5, 130.6, 52, 46.9, 0, 9, 0.909, 1.65],
    [382, 64, 42.8, 4.3, 131.3, 51, 47.26, 0, 9, 0.93, 1.35],
    [398, 64.1, 42.9, 3.85, 130.65, 49.3, 47.2, 0, 9, 0.946, 1.1],
    [417, 64.2, 43.1, 3.3, 129.7, 47.9, 46.8, 0, 9, 0.96, 0.8],
    [445, 64.7, 43.4, 2.4, 127.4, 45.75, 45.96, 0, 9, 0.98, 0.54],
    [468, 65, 43.5, 1.7, 125.7, 44.5, 45.3, 0, 9, 0.99, 0.45],
    [520, 65.6, 43.8, 0.5, 122.5, 43, 43.4, 0, 9, 1, 0.04],
    [558, 66, 44, 0, 121.2, 42.8, 43.45, 0, 9, 1, 0],
    [580, 66, 44, 0, 121.4, 43.6, 43.7, 0, 9, 1, 0],
    [630, 66, 44, 0, 122, 44, 44, 0, 9, 1, 0]
  ]);
  var toolbarDuration = {
    merge: gather.duration,
    split: split.duration,
    cancel: 285,
    pull: Infinity
  };
  var cap = (w, h, inset = 0) => ({ w, h, inset });
  function toolbarPose(mode, ms, progress = 0) {
    progress = clamp(progress, 0, 1);
    if (mode === "pull" || mode === "cancel") {
      const t = mode === "pull" ? progress : progress * (1 - smooth(0, toolbarDuration.cancel, ms));
      return {
        primary: cap(44 + 37.6 * t, 44),
        reach: 44 + 37.6 * t,
        lobeWidth: 0,
        lobeHeight: 0,
        pair: 0,
        pairBlur: 9,
        solo: 1,
        soloBlur: 0,
        press: t
      };
    }
    const merging = mode === "merge";
    const a = merging ? gather.at(ms) : split.at(ms);
    if (!merging && progress) {
      const b = heldSplit.at(ms);
      for (let i = 0; i < a.length; i++) a[i] = mix(a[i], b[i], progress);
    }
    const [w, h, inset, reach, lobeWidth, lobeHeight, leave, fall, enter, rise] = a;
    return {
      primary: cap(w, h, inset),
      reach,
      lobeWidth,
      lobeHeight,
      pair: merging ? leave : enter,
      pairBlur: merging ? fall : rise,
      solo: merging ? enter : leave,
      soloBlur: merging ? rise : fall,
      press: merging ? smooth(0, 280, ms) : 1 - smooth(60, 350, ms)
    };
  }
  function toolbarRects(pose, many, one) {
    const b = many.at(-1), s = one[0];
    const factor = pose.lobeWidth / 44;
    const scale = Math.min(1.5, s.h / 44);
    const p = clamp((pose.primary.w - 44) / 22, 0, 1);
    const main = cap(
      mix(s.w, b.w, p) + (pose.primary.w - 44 - 22 * p) * scale,
      mix(s.h, b.h, p) + (pose.primary.h - 44) * scale,
      mix(s.inset, b.inset, p) + pose.primary.inset * scale
    );
    const change = (pose.reach - 44) / 78;
    const reach = mix(s.w + s.inset, many[0].inset + many[0].w, change);
    const primaryCenter = main.inset + main.w * 0.5;
    const shapes = many.slice(0, -1).map((item) => {
      const w = item.w * factor, h = item.h * factor;
      const extent = many[0].inset + many[0].w;
      const f = (item.w + item.inset - b.inset - b.w) / (extent - b.inset - b.w || 1);
      const gap = reach - (main.w + main.inset);
      const outer = mix(primaryCenter + w * 0.5, main.inset + main.w + gap * f, smooth(1, 22, h));
      const scaleY = pose.lobeWidth ? pose.lobeHeight / pose.lobeWidth : 1;
      return { ...cap(w, h, outer - w), scaleY };
    });
    shapes.push(main);
    return shapes;
  }
  function toolbarSpacing(mode, ms, progress = 0) {
    if (mode === "merge") return mix(0.49, 0.75, smooth(35, 98, ms));
    if (mode === "split") return mix(0.8, 0.61, smooth(300 - 26 * progress, 420 - 30 * progress, ms));
    return 0.49;
  }

  // src/scrollbar.js
  function overlayScrollbar(owner, port, frame2, insets) {
    const bar = element("span", "lg-scrollbar");
    const thumb = element("span", "lg-scroll-thumb");
    bar.setAttribute("aria-hidden", "true");
    bar.dataset.glassIgnore = "";
    bar.append(thumb);
    const forced = matchMedia("(forced-colors: active)");
    const self = port === frame2;
    let drag, travel = 0, limit2 = 0, length = 0;
    owner.attr(port, "data-lg-scroll-overlay", "");
    const release = (e) => {
      if (!drag || e?.pointerId !== void 0 && e.pointerId !== drag.id) return;
      bar.removeAttribute("data-drag");
      drag = null;
    };
    const hide = () => {
      release();
      bar.remove();
    };
    function position2(y) {
      if (self) bar.style.translate = "0 " + y + "px";
      thumb.style.translate = "0 " + travel * clamp(y / limit2, 0, 1) + "px";
    }
    function move() {
      if (!bar.isConnected) return;
      limit2 = Math.max(1, port.scrollHeight - port.clientHeight);
      position2(port.scrollTop);
    }
    function layout() {
      const height = frame2.clientHeight;
      if (!height && owner.kind === "sheet" && !frame2.open && !drag && !forced.matches) return;
      if (!height || forced.matches) {
        hide();
        return;
      }
      if (self && bar.isConnected) {
        bar.style.translate = "";
        bar.style.height = "0px";
      }
      const total = port.scrollHeight;
      const visible2 = self ? height : port.clientHeight;
      limit2 = total - visible2;
      if (limit2 <= 1) {
        hide();
        return;
      }
      const y = port.scrollTop;
      const [head, foot] = insets();
      const top = clamp(head, 0, height * 0.4);
      const usable = height - top - clamp(foot, 0, height * 0.4);
      length = Math.min(usable, Math.max(24, usable * visible2 / total));
      travel = usable - length;
      if (!self) bar.style.zIndex = String(Math.max(4, Number(getComputedStyle(port).zIndex) || 0));
      bar.style.top = top + "px";
      bar.style.height = usable + "px";
      thumb.style.height = length + "px";
      position2(y);
      if (bar.parentNode !== frame2) frame2.append(bar);
    }
    owner.on(bar, "pointerdown", (e) => {
      if (!e.isPrimary || e.button !== 0 || drag || !travel) return;
      e.preventDefault();
      e.stopPropagation();
      const box = bar.getBoundingClientRect();
      const scale = bar.offsetHeight / box.height;
      const grab = (e.clientY - box.y) * scale;
      const offset = travel * port.scrollTop / limit2;
      if (grab < offset || grab > offset + length)
        port.scrollTop = limit2 * clamp((grab - length / 2) / travel, 0, 1);
      drag = { id: e.pointerId, y: e.clientY, scroll: port.scrollTop, scale };
      bar.setPointerCapture(e.pointerId);
      bar.setAttribute("data-drag", "");
      move();
    });
    owner.on(bar, "pointermove", (e) => {
      if (e.pointerId !== drag?.id || !travel) return;
      port.scrollTop = drag.scroll + (e.clientY - drag.y) * drag.scale * limit2 / travel;
      move();
    });
    owner.on(window, "blur", release);
    for (const type of ["pointerup", "lostpointercapture", "pointercancel"]) owner.on(bar, type, release);
    if (!self)
      owner.on(
        bar,
        "wheel",
        (e) => {
          if (e.ctrlKey || !e.deltaY) return;
          e.preventDefault();
          port.scrollTop += e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? port.clientHeight : 1);
        },
        { passive: false }
      );
    owner.on(port, "scroll", move, { passive: true });
    owner.on(forced, "change", layout);
    const resize = new ResizeObserver(layout);
    const observe = () => {
      resize.disconnect();
      resize.observe(port);
      for (const item of port.children) if (item !== bar) resize.observe(item);
    };
    const contents = new MutationObserver((records) => {
      if (records.some((r) => [...r.addedNodes, ...r.removedNodes].some((el) => el !== bar))) observe();
    });
    observe();
    contents.observe(port, { childList: true });
    owner.undo.push(() => {
      resize.disconnect();
      contents.disconnect();
      bar.remove();
    });
    return layout;
  }

  // src/callout.js
  var appear = trajectory([
    [0, 0.43, 0],
    [42, 0.637, 0.61],
    [65, 0.692, 0.7],
    [82, 0.747, 0.77],
    [98, 0.83, 0.84],
    [115, 0.888, 0.91],
    [133, 0.935, 0.95],
    [150, 0.966, 0.98],
    [167, 0.984, 0.996],
    [183, 1, 1],
    [217, 1.012, 1],
    [250, 1.013, 1],
    [317, 1.005, 1],
    [417, 1, 1]
  ]);
  var disappear = trajectory([
    [0, 1, 1],
    [17, 0.961, 0.958],
    [33, 0.88, 0.87],
    [52, 0.773, 0.743],
    [68, 0.65, 0.61],
    [85, 0.54, 0.48],
    [102, 0.446, 0.369],
    [118, 0.35, 0.271],
    [135, 0.273, 0.21],
    [152, 0.21, 0.14],
    [168, 0.15, 0.085],
    [202, 0.076, 0.026],
    [235, 0.03, 0]
  ]);
  function calloutBounds(rect, w, h, view, { side = "auto", margin = 10, align = "center", radius = 28 } = {}, unit = 1) {
    const tipHeight = 12 * unit;
    const top = view.y + margin, bottom = view.y + view.height - margin;
    const above = rect.y - top - 2, below = bottom - rect.y - rect.height - 2;
    const up = side === "top" || side === "auto" && below < h + tipHeight && above > below;
    const room = up ? above : below;
    const center2 = rect.x + rect.width / 2;
    const preferred = align === "start" ? rect.x : align === "end" ? rect.x + rect.width - w : center2 - w / 2;
    const x = clamp(preferred, view.x + margin, view.x + view.width - margin - w);
    const tip = room >= Math.min(44 * unit, h) + tipHeight && w >= 74 * unit ? tipHeight : 0;
    const maxHeight = Math.max(1, tip ? room - tip : bottom - top);
    const height = Math.max(1, Math.min(h, maxHeight));
    const y = clamp(up ? rect.y - height - tip - 2 : rect.y + rect.height + 2, top, bottom - height - tip);
    const guard = Math.min(45 * unit, height * 0.5 + 13 * unit, w / 2);
    const arrow = clamp(Math.round(center2 - x), guard, w - guard);
    return {
      x,
      y,
      width: w,
      height,
      maxHeight,
      tip,
      arrow,
      up,
      radius: Math.min(w / 2, height / 2, radius)
    };
  }
  function calloutField({ width, height, tip, up, arrow }, { span, power }) {
    const sign = up ? 1 : -1;
    const shoulder = 16.5 * (tip / 12), blendDepth = 14 * (tip / 12);
    return (x, y) => {
      const yy = up ? y : y - tip;
      const base = fieldAt(x, yy, width, height, span, power);
      const depth = up ? height - yy : yy;
      if (!tip) return base;
      const u = Math.abs(x - arrow) / shoulder;
      if (depth > blendDepth || u >= 1) return base;
      const slope = 6 * u * (1 - u) * tip / shoulder * Math.sign(x - arrow);
      const n = Math.hypot(1, slope);
      const blend = 1 - smooth(0, blendDepth, depth);
      const dx = mix(base.nx, slope / n, blend), dy = mix(base.ny, sign / n, blend);
      const normal = Math.hypot(dx, dy) || 1;
      return {
        d: mix(base.d, (depth + tip * (1 - smooth(0, 1, u))) / n, blend),
        nx: dx / normal,
        ny: dy / normal
      };
    };
  }
  function calloutPose(open, ms, to, rtl = false) {
    const [scale, opacity] = (open ? appear : disappear).at(ms);
    const anchorX = open ? rtl ? to.width : 0 : to.arrow;
    const anchorY = open ? to.height * 0.61 : to.height + to.tip;
    return {
      scale,
      opacity,
      dx: (1 - scale) * anchorX,
      dy: (1 - scale) * (to.up ? anchorY : to.height + to.tip - anchorY)
    };
  }
  function calloutOffset(d, width, depth = 19.47, ny = -1) {
    const extra = ny * ny * (10.25 - 3.25 * ny) * menuOffset(d, width, depth * 6.5 / 19.47);
    return (36 * menuOffset(d, width, depth) + extra) / 49.5;
  }
  var CalloutSurface = class {
    constructor(layer2, panel, { speed = 1, onRest }) {
      this.panel = panel;
      this.container = layer2;
      this.clock = clockFor(layer2);
      this.onRest = onRest;
      this.reduced = reduceMotion();
      this.speed = clamp(speed, 0.1, 3);
      this.progress = { x: 0 };
      this.goal = 0;
      this.frame = element("div", "lg-morph-frame lg-callout");
      this.viewport = element("div", "lg-morph-viewport");
      this.shine = element("div", "lg-morph-shine");
      this.shine.setAttribute("aria-hidden", "true");
      layer2.append(this.frame);
      this.back = makeBackdrop(this.frame);
      this.back.pane.classList.add("lg-callout-backdrop");
      this.back.pane.setAttribute("aria-hidden", "true");
      this.viewport.append(panel);
      this.frame.append(this.shine, this.viewport);
    }
    configure(from, to) {
      this.unit = scaleOf(this.container);
      this.from = from;
      this.to = to;
      this.rtl = getComputedStyle(this.panel).direction === "rtl";
      this.draw();
    }
    draw() {
      if (!this.to) return;
      const { width: w, height, up, tip, arrow, radius, x, y } = this.to;
      const h = height + tip;
      const dark = this.container.dataset.theme === "dark";
      const key = [w, h, tip, arrow, up, dark, radius, devicePixelRatio, this.unit].join("/");
      if (this.key !== key) {
        this.key = key;
        const contour = cssContour(w, height, radius);
        const maps = makeMaps(
          w,
          h,
          contour.span,
          Math.min(19, height / 3),
          devicePixelRatio,
          false,
          contour.power,
          false,
          {
            field: calloutField(this.to, contour),
            ...rimMetrics(this.unit),
            key: "callout/" + key,
            pull: true,
            depth: 19.47 * this.unit,
            offset: dark ? calloutOffset : void 0,
            rimShift: dark ? 0.125 * this.unit : 0,
            neutralRim: true
          }
        );
        const lens = autoLens(), graded = dark && lens === "svg";
        this.back(
          lens,
          maps.vector,
          Math.min((dark ? 49.5 : 36) * this.unit, height * (dark ? 0.62 : 0.48)),
          graded ? 3 : 7,
          graded ? 1 : 1.32,
          w,
          h,
          false,
          maps.coverage
        );
        this.back.tone(graded ? { gray: 0.2195, color: 0.4762, base: 25.724 } : null, maps.mask);
        this.frame.toggleAttribute("data-lg-graded", graded);
        const style = this.back.pane.style;
        style.maskImage = 'url("' + maps.coverage + '")';
        style.maskSize = "100% 100%";
        this.shine.style.maskImage = 'url("' + maps.mask + '")';
        this.frame.style.width = w + "px";
        this.frame.style.height = h + "px";
        this.viewport.style.top = (up ? 0 : tip) + "px";
        this.viewport.style.bottom = (up ? tip : 0) + "px";
        applyContour(this.viewport, contour);
      }
      const { opacity, scale, dx, dy } = this.pose || calloutPose(true, 0, this.to, this.rtl);
      this.progress.x = opacity;
      this.frame.style.visibility = opacity > 0 ? "visible" : "hidden";
      this.frame.style.transform = "translate(" + (x + dx) + "px," + (y + dy) + "px) scale(" + scale + ")";
      this.shine.style.opacity = this.back.pane.style.opacity = this.viewport.style.opacity = String(opacity);
    }
    seek(open, ms) {
      this.pose = calloutPose(open, ms, this.to, this.rtl);
      this.draw();
    }
    play(open, immediate = false) {
      const curve = open ? appear : disappear;
      const origin = this.pose;
      const fresh = !origin || (open ? origin.opacity === 0 : origin.opacity === 1 && origin.scale === 1);
      this.goal = +open;
      cancelAnimationFrame(this.raf);
      const start = this.clock.now();
      const tick = (now) => {
        const t = immediate || this.reduced.matches ? curve.duration : Math.max(0, (now - start) * this.speed);
        this.pose = calloutPose(open, t, this.to, this.rtl);
        if (!fresh && t < curve.duration) {
          const p = open ? (this.pose.scale - 0.43) / 0.57 : (1 - this.pose.scale) / 0.97;
          const end = calloutPose(open, curve.duration, this.to, this.rtl);
          for (const key of ["dx", "dy", "scale", "opacity"])
            this.pose[key] = mix(origin[key], end[key], key === "opacity" ? clamp(p, 0, 1) : p);
        }
        this.draw();
        if (t < curve.duration) this.raf = this.clock.frame(tick);
        else {
          this.raf = 0;
          this.onRest(open);
        }
      };
      tick(start);
    }
    destroy() {
      cancelAnimationFrame(this.raf);
      this.back.dispose();
      this.frame.remove();
    }
  };

  // src/pull-down.js
  var reveal2 = trajectory([
    [0, 0, 0, 0, 0, 1, 1.47, 0, 6, 0, 0, 0, 0, 0],
    [17, 0.071, 0.123, 15.6, 15.2, 1, 1.47, 0, 6, 0.03, 0.08, 0, 0, 0],
    [35, 0.295, 0.43, 13.3, 20.2, 1, 1.46, 0.06, 5.2, 0.17, 0.14, 0, 0, 0],
    [67, 0.53, 0.712, 9.5, 26, 0.98, 1.43, 0.14, 4.5, 0.42, 0.29, 0, 0, 0],
    [85, 0.65, 0.813, 7.9, 28, 0.92, 1.4, 0.24, 4, 0.6, 0.36, 0, 0, 0],
    [117, 0.826, 0.93, 5.7, 26.7, 0.89, 1.36, 0.5, 2.6, 0.92, 0.47, 0, 0, 0],
    [143, 0.9, 0.958, 3.8, 22.6, 0.81, 1.29, 0.77, 1.6, 1, 0.56, 0, 0, 0],
    [170, 0.99, 1.01, 1.3, 13.7, 0.72, 1.2, 0.91, 0.78, 0.87, 0.69, 0, 0, 0],
    [212, 1.025, 1.024, 0.3, 6.7, 0.54, 1.1, 0.99, 0.25, 0.5, 0.87, 0, 0, 0],
    [259, 1.032, 1.01, -0.5, 1.3, 0.2, 1.047, 1, 0, 0.16, 0.97, 0, 0, 0],
    [330, 1.017, 1.003, -0.3, -1, 0.03, 1.014, 1, 0, 0, 1, 0, 0, 0],
    [460, 1, 1, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0]
  ]);
  var retract = trajectory([
    [0, 1, 1, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0],
    [17, 0.974, 0.993, 0.1, 6.5, 0.13, 1.025, 0.95, 0.7, 0.18, 0.95, 0, 0, 0],
    [34, 0.835, 0.929, 1.9, 24.3, 0.36, 1.09, 0.44, 2.2, 0.55, 0.84, 0, 0, 0],
    [63, 0.634, 0.796, 4.5, 24.7, 0.62, 1.22, 0.12, 4.1, 0.72, 0.68, 0, 0, 0],
    [92, 0.432, 0.624, 7.2, 17.5, 0.78, 1.36, 0, 5.5, 0, 0.51, 0.12, 0, 0],
    [117, 0.33, 0.526, 8.4, 12.5, 0.89, 1.45, 0, 6, 0, 0.38, 0.39, 0, 0.02],
    [138, 0.245, 0.422, 9, 8, 0.95, 1.47, 0, 6, 0, 0.29, 0.72, 0, 0.23],
    [168, 0.138, 0.318, 10.3, 0.33, 1, 1.47, 0, 6, 0, 0.16, 1, 0, 0.59],
    [192, 0.051, 0.2, 8.8, -3.33, 1, 1.47, 0, 6, 0, 0.1, 1, 0.48, 0.83],
    [231, 3e-3, 0.087, 4.4, -5.33, 1, 1.47, 0, 6, 0, 0.03, 0.88, 1, 0.99],
    [267, -9e-3, -9e-3, 2.4, -5, 1, 1.47, 0, 6, 0, 0, 0, 1, 1],
    [306, -5e-3, -6e-3, 1, -4.7, 1, 1.47, 0, 6, 0, 0, 0, 0, 1],
    [365, 2e-3, 3e-3, -0.4, -2.35, 1, 1.47, 0, 6, 0, 0, 0, 0, 1],
    [466, 0, 0, 0, 0, 1, 1.47, 0, 6, 0, 0, 0, 0, 0]
  ]);
  var returnInk = trajectory([
    [0, 6.2, -8, 0],
    [133, 6.2, -8, 0],
    [168, 5.6, -8.1, 0.4],
    [185, 4.62, -8.24, 0.55],
    [202, 3.55, -8.17, 0.68],
    [235, 2.7, -7.78, 0.8],
    [252, 1.94, -7.18, 0.85],
    [268, 0.92, -5.63, 0.9],
    [302, 0.61, -4.83, 0.955],
    [335, 0.04, -3.3, 0.98],
    [368, -0.195, -2.075, 0.99],
    [402, -0.207, -1.145, 1],
    [435, -0.207, -0.5, 1],
    [466, 0, 0, 1]
  ]);
  function sample(open, ms) {
    const pose = (open ? reveal2 : retract).at(ms);
    const visible2 = open ? smooth(0, 21, ms) : 1 - smooth(354, 466, ms);
    const linger = open ? (1 - smooth(8, 134, ms)) * visible2 : 0;
    pose.push(visible2, linger, ...open ? [0, 0, 0] : returnInk.at(ms));
    return pose;
  }
  function verticalRoom(to) {
    if (!to.view) return 1;
    const spare = to.view.height - 20 - to.height;
    return smooth(0, 2 * (28 + 0.024 * to.height), spare);
  }
  function verticalGrowth(value, room) {
    if (room === 1 || value <= 0.75) return value;
    const t = Math.min(1, (value - 0.75) * 4);
    const eased = 0.75 + 0.25 * (t + t * t * (1 - t));
    return mix(eased, value, room);
  }
  var PullDownMotion = class {
    constructor() {
      this.progress = {};
      this.reset(0);
    }
    reset(value) {
      this.goal = !!value;
      this.clock = this.goal ? reveal2.duration : retract.duration;
      this.pose = sample(this.goal, this.clock);
      this.velocity = this.pose.map(() => 0);
      this.correction = null;
      this.progress.x = +this.goal;
      this.progress.v = 0;
    }
    retarget(open) {
      this.goal = open;
      const curve = open ? reveal2 : retract;
      const w = this.pose[0];
      let start = 0;
      if (this.progress.v) {
        let lo = 0, hi = open ? 185 : 252;
        for (let i = 0; i < 11; i++) {
          const mid = (lo + hi) / 2;
          if (curve.at(mid)[0] < w === open) lo = mid;
          else hi = mid;
        }
        start = (lo + hi) / 2;
      }
      this.clock = start;
      this.correction = null;
      if (this.progress.v) {
        const a = sample(open, start), b = sample(open, start + 0.25);
        const duration = Math.min(110, curve.duration - start);
        this.correction = {
          start,
          duration,
          offset: this.pose.map((v, i) => v - a[i]),
          speed: this.velocity.map(
            (v, i) => clamp(
              v - 4 * (b[i] - a[i]),
              -Math.max(6e-3, Math.abs(a[i]) * 0.08),
              Math.max(6e-3, Math.abs(a[i]) * 0.08)
            )
          )
        };
      }
    }
    evaluate(ms) {
      const p = sample(this.goal, ms), c = this.correction;
      if (c && ms < c.start + c.duration) {
        const t = (ms - c.start) / c.duration;
        for (let i = 0; i < p.length; i++) {
          p[i] += (1 - t) ** 2 * ((1 + 2 * t) * c.offset[i] + (ms - c.start) * c.speed[i]);
        }
      }
      return p;
    }
    step(goal, dt) {
      const open = !!goal;
      if (!(dt > 0)) return;
      if (open !== this.goal) this.retarget(open);
      if (!this.progress.v && this.progress.x === +open) return;
      this.clock += dt * 1e3;
      if (this.clock >= (open ? reveal2 : retract).duration) {
        this.reset(+open);
        return;
      }
      this.pose = this.evaluate(this.clock);
      const next = this.evaluate(this.clock + 0.125);
      this.velocity = next.map((v, i) => (v - this.pose[i]) * 8);
      this.progress.x = clamp(this.pose[0], 1e-3, 0.999);
      this.progress.v = this.velocity[0] * 1e3 || (open ? 1e-4 : -1e-4);
    }
    seek(open, seconds) {
      this.reset(+!open);
      this.step(open, Math.max(0, seconds));
    }
    frame(from, to) {
      const [
        width,
        height,
        retreat,
        fall,
        round,
        scale,
        ink,
        blur,
        warp,
        depth,
        tear,
        tail2,
        dots,
        visible2,
        linger,
        iconX,
        iconY,
        iconLight
      ] = this.pose;
      const dx = to.x - from.x + (to.width - from.width) / 2;
      const room = verticalRoom(to);
      const growX = clamp(width, -0.013, 1.055), growY = verticalGrowth(clamp(height, -0.016, 1.06), room);
      let w = Math.max(1, mix(from.width, to.width, growX));
      let h = Math.max(1, mix(from.height, to.height, growY));
      const size = clamp(Math.min(from.height / 44, to.height / 135), 0.32, 1);
      let x = mix(from.x, to.x, growX) + clamp(dx / 72, -1, 1) * retreat * size;
      let y = mix(from.y, to.y, growY) + room * fall * size * (to.up ? -1 : 1);
      if (to.view) {
        const v = to.view;
        const left = Math.min(v.x, from.x), top = Math.min(v.y, from.y);
        const right = Math.max(v.x + v.width, from.x + from.width);
        const bottom = Math.max(v.y + v.height, from.y + from.height);
        w = Math.min(w, right - left);
        h = Math.min(h, bottom - top);
        x = clamp(x, left, right - w);
        y = clamp(y, top, bottom - h);
      }
      const radius = mix(from.radius, to.radius, clamp(width, 0, 1));
      const r = mix(radius, Math.min(w, h) * 0.5, clamp(round, 0, 1) * smooth(0, 0.22, width + height));
      const reveal3 = !!to.reveal;
      const floating = reveal3 && !to.attached;
      const surface2 = floating ? smooth(0, 0.25, width) : clamp(visible2, 0, 1);
      return {
        x,
        y,
        w,
        h,
        r: clamp(r, 0, Math.min(w, h) * 0.5),
        surface: surface2,
        source: 1 - surface2,
        content: clamp(ink, 0, 1),
        blur: Math.max(0, blur),
        zoom: reveal3 ? 1 : clamp(scale, 0.95, 1.6),
        warp: clamp(warp, 0, 1),
        depth: clamp(depth, 0, 1),
        inkX: 0,
        inkY: 0,
        dots: reveal3 ? 0 : clamp(dots, 0, 1),
        iconX: iconX * size * (dx > 0 ? 1 : -1),
        iconY: iconY * size * (to.up ? -1 : 1),
        iconLight: clamp(iconLight, 0, 1),
        drop: floating ? 0 : clamp(tear, 0, 1),
        linger: floating ? 0 : clamp(linger, 0, 1),
        tail: clamp(tail2, 0, 1),
        flip: dx > 0,
        up: !!to.up
      };
    }
  };

  // src/retract-field.js
  var bulb = [
    1e3,
    1025,
    1047,
    1061,
    1063,
    1054,
    1037,
    1015,
    1e3,
    1017,
    1038,
    1056,
    1063,
    1063,
    1051,
    1029,
    1e3,
    968,
    933,
    890,
    843,
    794,
    783,
    897,
    1e3,
    1083,
    1142,
    1172,
    1174,
    1150,
    1099,
    1024
  ];
  var tail = [
    1e3,
    937,
    861,
    878,
    911,
    937,
    955,
    976,
    1e3,
    1029,
    1062,
    1089,
    1104,
    1104,
    1088,
    1055,
    1e3,
    944,
    869,
    800,
    841,
    881,
    923,
    961,
    1e3,
    1034,
    1067,
    1095,
    1111,
    1111,
    1092,
    1057
  ];
  function retractField(w, h, r, power, { drop, tail: phase, flip, up }) {
    const n = bulb.length;
    const nx = new Float64Array(n), ny = new Float64Array(n), bound = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = i * 2 * Math.PI / n;
      const x = (flip ? -1 : 1) * Math.cos(a) * 2 / w, y = (up ? -1 : 1) * Math.sin(a) * 2 / h;
      const length = Math.hypot(x, y);
      nx[i] = x / length;
      ny[i] = y / length;
      bound[i] = mix(bulb[i], tail[i], phase) / 1e3 / length;
    }
    const order = Array.from(nx.keys()).sort((a, b) => nx[a] - nx[b]);
    const ids = new Uint8Array(n);
    const starts = new Float64Array(n);
    const base = new Float64Array(n);
    let row, count, cursor;
    function prepare(v) {
      row = v;
      cursor = count = 0;
      for (const i of order) {
        base[i] = bound[i] - ny[i] * v;
        let x = -Infinity;
        while (count) {
          const prev = ids[count - 1];
          const slope = nx[i] - nx[prev];
          x = slope ? (base[i] - base[prev]) / slope : base[i] < base[prev] ? -Infinity : Infinity;
          if (x > starts[count - 1]) break;
          count--;
        }
        if (x === Infinity) continue;
        ids[count] = i;
        starts[count] = count ? x : -Infinity;
        count++;
      }
    }
    const field = {};
    return (x, y) => {
      const u = x - w / 2, v = y - h / 2;
      if (row !== v) prepare(v);
      while (cursor && u < starts[cursor]) cursor--;
      while (cursor + 1 < count && u >= starts[cursor + 1]) cursor++;
      const j = ids[cursor], best = bound[j] - nx[j] * u - ny[j] * v;
      const l = (j + n - 1) % n, k = (j + 1) % n;
      const dl = bound[l] - nx[l] * u - ny[l] * v - best;
      const dr = bound[k] - nx[k] * u - ny[k] * v - best;
      const delta = clamp(0.5 * (dl - dr) / (dl + dr + 1e-9), -0.5, 0.5);
      const next = delta < 0 ? l : k;
      const sx = mix(nx[j], nx[next], Math.abs(delta)), sy = mix(ny[j], ny[next], Math.abs(delta));
      const dist = best - 0.25 * (dl - dr) * delta;
      sampleField(field, x, y, w, h, r, power);
      field.d = mix(field.d, dist, drop);
      const vx = mix(field.nx, sx, drop), vy = mix(field.ny, sy, drop);
      const norm = Math.sqrt(vx * vx + vy * vy) || 1;
      field.nx = vx / norm;
      field.ny = vy / norm;
      return field;
    };
  }

  // src/morph.js
  var mix2 = (a, b, t) => a + (b - a) * t;
  var edges = ["x", "y", "width", "height", "radius"];
  var menuTiming = Object.freeze({
    open: [23, 0.69],
    close: [18, 0.72],
    heightIn: [25, 0.76],
    heightOut: [16.5, 0.72],
    centerIn: [19.5, 0.51],
    centerOut: [17.5, 0.76],
    tailIn: [8, 0.75],
    tailOut: [11, 0.6],
    inkIn: [14, 0.81],
    inkOut: [19, 0.85]
  });
  var channels = ["progress", "height", "center", "tail", "ink"];
  var MenuMotion = class {
    constructor() {
      for (const name of channels) this[name] = new Spring();
    }
    reset(value) {
      for (const name of channels) this[name].reset(value);
    }
    step(open, dt) {
      const goal = +open;
      for (const name of channels) {
        const key = name === "progress" ? open ? "open" : "close" : name + (open ? "In" : "Out");
        this[name].step(goal, dt, ...menuTiming[key]);
      }
      const p = this.progress;
      if (!open && p.x <= 0.012 && p.v <= 0 || p.x === goal && !p.v) this.reset(goal);
    }
    seek(open, seconds) {
      this.reset(open ? 0 : 1);
      this.step(open, Math.max(0, seconds));
      if (!open && this.progress.x <= 0.012) this.reset(0);
    }
    frame(from, to) {
      return morphFrame(from, to, this.progress.x, this.ink.x, {
        height: this.height.x,
        center: this.center.x,
        tail: this.tail.x
      });
    }
  };
  function smooth2(a, b, t) {
    t = clamp((t - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  }
  function menuBounds(rect, width, height, view, { align = "auto", side = "auto", margin = 10 } = {}) {
    const l = view.x + margin, t = view.y + margin, r = view.x + view.width - margin, b = view.y + view.height - margin;
    const w = Math.min(width, Math.max(1, r - l)), h = Math.min(height, Math.max(1, b - t));
    const fromRight = align === "end" || align === "auto" && rect.x + rect.width / 2 > (l + r) / 2;
    const up = side === "top" || side === "auto" && b - rect.y < h && rect.y - t > b - rect.y - rect.height;
    const x = align === "center" ? rect.x + (rect.width - w) / 2 : fromRight ? rect.x + rect.width - w + 4 : rect.x - 4;
    const y = up ? rect.y + rect.height - h + 4 : rect.y - 4;
    return { x: clamp(x, l, r - w), y: clamp(y, t, b - h), width: w, height: h, up, fromRight, view };
  }
  function morphFrame(from, to, amount, ink = amount, axes = {}) {
    const q = clamp(amount, 0, 1), s = smooth2(0, 1, q);
    const p = clamp(amount, 0, 1.085), room = verticalRoom(to), v = verticalGrowth(clamp(axes.height ?? p, 0, 1.085), room), tail2 = axes.tail ?? v;
    const dx = to.x - from.x + (to.width - from.width) / 2, dy = to.y - from.y + (to.height - from.height) / 2;
    const lift = room * (v - tail2) * smooth2(0, 0.16, q);
    const drift = (axes.center ?? p) - p;
    const swing = clamp(dx, -72, 72) * drift;
    let w = mix2(from.width, to.width, p), h = mix2(from.height, to.height, v);
    let x = mix2(from.x, to.x, p) + clamp(swing, -9, 9), y = mix2(from.y, to.y, v) + clamp(dy, -80, 80) * 0.29 * lift;
    if (to.view) {
      const view = to.view;
      const l = Math.min(view.x, from.x), t = Math.min(view.y, from.y), r = Math.max(view.x + view.width, from.x + from.width), b = Math.max(view.y + view.height, from.y + from.height);
      w = Math.min(w, r - l);
      h = Math.min(h, b - t);
      x = clamp(x, l, r - w);
      y = clamp(y, t, b - h);
    }
    const round = mix2(from.radius, to.radius, s);
    const wave = Math.sin(Math.PI * q);
    const u = clamp(ink, 0, 1);
    const legibility = q * 0.64 + u * 0.36;
    return {
      x,
      y,
      w,
      h,
      r: Math.min(w / 2, h / 2, round + wave * 8),
      source: 1 - smooth2(0, 0.27, q),
      surface: smooth2(0, 0.18, q),
      content: smooth2(0.015, 0.965, legibility),
      blur: 2.6 * (1 - smooth2(0.24, 0.92, legibility)),
      zoom: 1 + 0.68 * (1 - u) + Math.sin(Math.PI * u) * 0.17,
      inkX: clamp(dx, -65, 65) * (0.85 * (1 - p) + 0.33 * (p - u) - 0.65 * drift + 0.06 * wave),
      inkY: clamp(dy, -75, 75) * (0.85 * (1 - v) - 0.03 * lift),
      warp: smooth2(0.05, 0.55, u) * (1 - smooth2(0.79, 1, u)),
      depth: s
    };
  }
  var MorphSurface = class {
    constructor(container, content, { speed = 1, onRest, cornerSmoothing = 0.55 } = {}) {
      this.smoothing = cornerSmoothing;
      this.clock = clockFor(container);
      this.frame = element("div", "lg-morph-frame");
      this.base = element("div", "lg-morph-base");
      this.shine = element("div", "lg-morph-shine");
      this.base.setAttribute("aria-hidden", "true");
      this.shine.setAttribute("aria-hidden", "true");
      this.shine.style.maskSize = "100% 100%";
      this.panel = content;
      container.append(this.frame);
      this.viewport = element("div", "lg-morph-viewport");
      this.viewport.append(content);
      this.frame.append(this.base, this.viewport);
      this.back = makeBackdrop(this.base);
      this.frost = element("div", "lg-morph-frost");
      this.frost.style.cssText = "position:absolute;inset:0;pointer-events:none;border-radius:inherit;corner-shape:inherit;mask-size:100% 100%;backdrop-filter:" + backdropBlur(13);
      this.base.append(this.frost);
      this.front = makeBackdrop(this.frame);
      this.front.pane.style.maskSize = this.viewport.style.maskSize = "100% 100%";
      this.symbol = element("span", "lg-return-symbol");
      this.symbol.setAttribute("aria-hidden", "true");
      this.symbol.style.cssText = "position:absolute;display:none;place-items:center;pointer-events:none;white-space:nowrap;line-height:1";
      this.frame.append(this.shine);
      container.append(this.symbol);
      this.container = container;
      this.reduced = reduceMotion();
      this.motion = new MenuMotion();
      this.progress = this.motion.progress;
      this.speed = clamp(speed, 0.1, 3);
      this.onRest = onRest;
      this.goal = 0;
    }
    configure(from, to, trigger) {
      this.unit = scaleOf(this.container);
      if (this.progress.x === 0 && !this.goal) {
        this.landing = null;
        const pull = !!(to.pullDown || to.reveal);
        if (pull !== this.motion instanceof PullDownMotion) {
          this.motion = pull ? new PullDownMotion() : new MenuMotion();
          this.progress = this.motion.progress;
        }
        this.pull = pull;
        this.returnInk = pull && (!to.reveal || to.attached);
        this.hasSymbol = this.returnInk && projectSymbol(trigger, this.symbol);
        this.symbol.style.display = "none";
      }
      this.from = from;
      this.trigger = trigger;
      const old = this.destination;
      this.destination = to;
      const resized = old && (old.height !== to.height || old.width !== to.width);
      if (this.goal && this.progress.x > 0.65 && (resized || this.edges) && !this.reduced.matches) {
        this.edges ??= Object.fromEntries(edges.map((k) => [k, new Spring(this.to[k])]));
        this.wake();
        return;
      }
      this.edges = null;
      this.to = to;
      this.mapIndex = null;
      this.draw();
    }
    // A held button can be bigger than its resting rect. Changing the source
    // in-place halfway through a morph jumps both near edges on that frame.
    // Retarget the source separately, retaining velocity on repeated reversals.
    landAt(rect) {
      if (this.returnInk) this.hasSymbol = projectSymbol(this.trigger, this.symbol, rect);
      this.handoff?.clearCoat();
      if (this.progress.x === 1 || this.reduced.matches) {
        this.landing = null;
        this.from = rect;
        return;
      }
      if (!this.landing && edges.every((k) => this.from[k] === rect[k])) return;
      this.landing ??= Object.fromEntries(edges.map((k) => [k, new Spring(this.from[k])]));
      this.anchor = rect;
    }
    // Interpolate the boundary every frame. A small intermediate vector field
    // follows the changing aspect ratio instead of stretching the final map.
    updateMaps(p, actual, dark, source, blend) {
      const index = Math.round(clamp(p, 0, 1) * 24);
      const vertical = this.pull ? index : Math.round(clamp(this.motion.height.x, 0, 1) * 24);
      const f = this.pull ? actual : morphFrame(this.from, this.to, index / 24, void 0, { height: vertical / 24 });
      const drop = f.drop > 0.012;
      const tip = f.tip || 0;
      const w = Math.max(1, Math.round(f.w)), h = Math.max(1, Math.round(f.h));
      const settled = p === 1 && !this.progress.v && !this.edges;
      const warp = actual.warp > 3e-3;
      const measured = this.pull && !this.to.reveal && dark;
      const key = [
        dark,
        blend,
        this.unit,
        devicePixelRatio,
        settled,
        warp,
        tip,
        tip && this.to.arrow,
        ...this.pull ? [
          w,
          h,
          Math.round(f.r * 2),
          drop,
          Math.round(f.drop * 32),
          Math.round(f.tail * 32),
          f.flip,
          f.up
        ] : [index, vertical, Math.round(w / 6), Math.round(h / 6)]
      ].join("/");
      if (this.mapIndex === key) return;
      this.mapIndex = key;
      const { span, power } = cssContour(w, h - tip, f.r, this.smoothing);
      const ratio = settled ? Math.min(dark ? 3 : 1.5, devicePixelRatio) : Math.min(drop ? 1.6 : 1, Math.sqrt(32e3 / w / h));
      const style = { neutralRim: true, pull: measured && blend, ...rimMetrics(this.unit) };
      if (drop) {
        style.field = retractField(w, h, span, power, f);
        style.key = "drop/" + key;
      } else if (tip) {
        const arrow = this.to.arrow * w / this.to.width;
        style.field = calloutField({ width: w, height: h - tip, tip, arrow, up: f.up }, { span, power });
        style.key = "tip/" + key;
      }
      const bezel = Math.min(32, w / 3, h / 3);
      const maps = makeMaps(
        w,
        h,
        span,
        source ? mix2(Math.min(source.bezel, w / 2, h / 2), bezel, blend) : bezel,
        ratio,
        false,
        power,
        !measured || warp,
        style
      );
      this.shine.style.background = "white";
      this.back.pane.style.maskSize = "100% 100%";
      this.back.pane.style.maskImage = maps.coverage ? 'url("' + maps.coverage + '")' : "none";
      this.frost.style.display = measured ? "none" : "";
      this.frost.style.maskImage = maps.frost ? 'url("' + maps.frost + '")' : "none";
      const reach = measured ? Math.min(43.65, 0.42 * Math.min(w, h)) : 22;
      const floor = dark && (measured ? 1 - blend : 1);
      this.back(autoLens(), maps.vector, reach, 0, 1, w, h, floor, maps.coverage);
      this.reach = reach;
      this.filter = this.back.pane.style.backdropFilter.replace(/^none$/, "");
      if (warp) this.front(autoLens(), maps.vector, 21, 0, 1, w, h);
      this.shine.style.maskImage = 'url("' + maps.mask + '")';
    }
    draw() {
      if (!this.from) return;
      const p = this.progress.x, f = this.motion.frame(this.from, this.to);
      const { frame: frame2, base, panel, front, back, shine } = this;
      if (this.to.tip !== void 0) {
        f.tip = this.to.tip * smooth2(0.44, 1, f.depth);
        f.inkY += (this.destination.tip - f.tip) / 2;
        this.viewport.style.top = (f.up ? 0 : f.tip) + "px";
        this.viewport.style.bottom = (f.up ? f.tip : 0) + "px";
        applyContour(this.viewport, cssContour(f.w, f.h - f.tip, f.r, this.smoothing));
      }
      let scaleX = 1, scaleY = 1;
      if (this.drag) {
        const dx = this.drag.x * f.depth, dy = this.drag.y * f.depth;
        if (this.drag.recorded) {
          const dw = Math.min(f.w, 250) * (0.043 * Math.abs(dx) - 0.051 * Math.abs(dy));
          const dh = Math.min(f.h, 150) * (0.07 * Math.abs(dy) - 0.047 * Math.abs(dx));
          f.w += dw;
          f.h += dh;
          f.x += 12 * dx - dw * (this.to.fromRight ? 0.96 : 0.04);
          f.y += 13.2 * dy - dh * 0.5;
        } else {
          const edge = Math.min(f.w, f.h, 150);
          const distance = Math.hypot(dx, dy);
          const along = 0.068 / (1 + 0.09 * distance);
          const across = 0.062 / (1 + 0.46 * distance);
          const [tx, sx] = anchoredAxis(dx, along * Math.abs(dx) - across * Math.abs(dy), 0);
          const [ty, sy] = anchoredAxis(dy, along * Math.abs(dy) - across * Math.abs(dx), 0);
          const dw = edge * sx, dh = edge * sy;
          f.x += edge * tx - dw / 2;
          f.y += edge * ty - dh / 2;
          scaleX += dw / Math.max(f.w, 1);
          scaleY += dh / Math.max(f.h, 1);
        }
      }
      const w = Math.max(1, f.w), h = Math.max(1, f.h);
      frame2.style.width = w + "px";
      frame2.style.height = h + "px";
      this.scaleX = scaleX;
      this.scaleY = scaleY;
      frame2.style.transform = "translate(" + f.x + "px," + f.y + "px)" + (scaleX === 1 && scaleY === 1 ? "" : " scale(" + scaleX + "," + scaleY + ")");
      const contour = cssContour(w, h, f.r, this.smoothing);
      applyContour(frame2, contour);
      if (this.to.tip === void 0) {
        this.viewport.style.cornerShape = this.smoothing > 0 && this.motion.goal && f.linger > 0 && contour.power === 2 ? "superellipse(1.0001)" : "";
      }
      const dark = this.container.dataset.theme === "dark";
      const custom = f.drop > 0.012 || !!f.tip;
      const source = this.to.attached && this.handoff?.glass?.options;
      const blend = source ? smooth2(0, 0.56, f.depth) : 1;
      this.updateMaps(p, f, dark, source, blend);
      base.style.setProperty("--lg-menu-mix", blend);
      if (source) this.handoff.coat(back.pane, f.surface * (1 - blend));
      if (custom) frame2.style.borderRadius = "0";
      base.style.boxShadow = custom || dark ? "none" : "";
      base.style.setProperty("--lg-surface", f.surface);
      if (source && f.linger > 3e-3 && this.handoff.glass.size && this.handoff.glass.focus[2]) {
        const { x, y, width, height } = this.from;
        const contact = this.contact ??= projectContact(this.viewport, true);
        const exposure = +this.handoff.glass.glow.style.opacity;
        const light = f.linger / Math.max(1e-5, 1 - exposure * f.source);
        const w2 = width * 1.18, h2 = height * 1.18;
        contact.draw(
          this.handoff.glass,
          {
            x: (x - f.x) * 0.65 + (width - w2) / 2,
            y: (y - f.y) * 0.65 + (height - h2) / 2,
            w: w2,
            h: h2
          },
          light
        );
      } else if (this.contact) {
        this.contact.layer.remove();
        this.contact = null;
      }
      if (this.pull && f.linger > 3e-3 && dark && !source) {
        const { x, y, width, height } = this.from;
        const wash = this.afterLight ??= fadingSymbol(this.viewport);
        wash.opacity = (0.365 * f.linger).toFixed(3);
        wash.width = 1.12 * width + "px";
        wash.height = 1.12 * height + "px";
        wash.left = x - 0.06 * width - f.x + "px";
        wash.top = y - 0.06 * height - f.y + "px";
      } else if (this.afterLight) this.afterLight.opacity = 0;
      const projected = this.hasSymbol && this.handoff?.ink && f.iconLight > 0;
      if (this.hasSymbol) drawSymbol(this.symbol, f, this.from, projected, this.goal);
      if (this.pull && !this.to.attached && !this.hasSymbol && f.dots) {
        const fallback = Math.max(0, (f.dots - 0.58) / 0.42);
        f.source = Math.max(f.source, fallback);
        f.surface = 1 - f.source;
      }
      this.onFrame?.(p);
      frame2.style.boxShadow = custom ? "none" : "0 " + (2 + 8 * f.depth) + "px " + (14 + 26 * f.depth) + "px rgba(6,10,29," + (0.08 + 0.075 * f.depth) * f.surface + ")";
      frame2.style.visibility = p > 0 ? "visible" : "hidden";
      if (this.handoff) this.handoff.fade(f.source, projected, source ? f : null, this.from);
      else if (this.trigger) this.trigger.style.opacity = String(f.source);
      const s = dark && source && !f.depth && !f.linger && f.surface ? f.source : 0;
      const coverage = 1 + s + s * s;
      back.pane.style.opacity = f.surface * coverage;
      const measured = this.pull && !this.to.reveal && dark;
      this.frost.style.opacity = measured ? 0 : f.surface * (0.06 * blend + 0.94 * f.depth ** 2);
      base.style.setProperty("--lg-depth", f.depth);
      back.resize(w, h);
      const gain2 = 0.7 + 0.3 * f.depth;
      back.gain(source ? mix2(source.refraction / this.reach / coverage, gain2, blend) : gain2);
      const compact = measured && !source ? 1 - smooth2(0.34, 0.88, f.depth) : 0;
      const blur = measured ? 2.25 + 2.7 * f.depth : 2.25;
      const saturation = 1.18 + f.depth * 0.48;
      const chroma = source ? source.saturation - 1 : 0;
      const remaining = Math.max(0, 1 + chroma / (coverage * (1 + s * chroma)));
      const filter = backdropBlur(source ? mix2(source.blur / Math.sqrt(coverage), blur, blend) : blur) + " saturate(" + (source ? mix2(remaining, saturation, blend) : saturation) + ") " + this.filter + (compact ? " contrast(" + (1 - 0.204 * compact).toFixed(4) + ")" : "");
      back.pane.style.backdropFilter = filter;
      shine.style.opacity = f.surface * 0.97;
      panel.style.opacity = f.content;
      const focusBlur = Math.hypot(f.blur / f.zoom, 0.63 * f.warp);
      panel.style.filter = focusBlur > 0.31 ? "blur(" + focusBlur.toFixed(2) + "px)" : "none";
      panel.style.transform = "translate(" + ((w - this.destination.width) / 2 + f.inkX) + "px," + ((h - this.destination.height) / 2 + f.inkY) + "px) scale(" + f.zoom + ")";
      if (f.warp > 3e-3) {
        front.pane.style.display = "block";
        this.viewport.style.maskImage = front.pane.style.maskImage = this.frost.style.maskImage;
        front.resize(w, h);
        front.gain(f.warp);
      } else {
        front.pane.style.display = "none";
        this.viewport.style.maskImage = "none";
      }
      frame2.style.pointerEvents = this.goal && p > 0.65 ? "auto" : "none";
    }
    play(open, immediate = false) {
      this.goal = +open;
      if (!open || immediate || this.reduced.matches) this.lift = null;
      if (immediate || this.reduced.matches) {
        cancelAnimationFrame(this.raf);
        this.raf = 0;
        this.edges = null;
        this.to = this.destination;
        if (this.landing) this.from = this.anchor;
        this.landing = null;
        this.motion.reset(this.goal);
        this.draw();
        this.onRest?.(open);
        return;
      }
      this.wake();
    }
    wake() {
      if (this.raf) return;
      this.time = this.clock.now();
      this.raf = this.clock.frame((t) => this.tick(t));
    }
    tick(now) {
      this.raf = 0;
      if (this.lift) {
        const { until, face } = this.lift;
        if (now < until) {
          this.raf = this.clock.frame((t) => this.tick(t));
          return;
        }
        const { x, y, width, height } = face.getBoundingClientRect();
        if (width && height) {
          const source = this.from;
          const scale = Math.min(width / source.width, height / source.height);
          this.from = {
            x,
            y,
            width,
            height,
            radius: Math.min(width / 2, height / 2, source.radius * scale)
          };
        }
        this.time = until;
        this.lift = null;
      }
      const dt = clamp((now - this.time) / 1e3, 0, 0.065) * this.speed;
      this.time = now;
      this.motion.step(this.goal, dt);
      if (this.landing) {
        const from = {};
        let done2 = true;
        for (const k of edges) {
          const spring = this.landing[k];
          from[k] = spring.step(this.anchor[k], dt, 40, 0.94);
          if (spring.v || spring.x !== this.anchor[k]) done2 = false;
        }
        this.from = from;
        if (done2 || !this.goal && this.progress.x <= 0.012) {
          this.from = this.anchor;
          this.landing = null;
        }
      }
      if (this.edges) {
        const to = { ...this.destination };
        let done2 = true;
        for (const k of edges) {
          const spring = this.edges[k];
          to[k] = spring.step(this.destination[k], dt, 29, 0.86);
          if (spring.v || spring.x !== this.destination[k]) done2 = false;
        }
        this.to = to;
        if (done2 || !this.goal && this.progress.x < 0.02) this.edges = null;
      }
      this.draw();
      if (!this.edges && this.progress.x === this.goal && !this.progress.v) {
        this.onRest?.(!!this.goal);
      } else this.raf = this.clock.frame((t) => this.tick(t));
    }
    destroy() {
      cancelAnimationFrame(this.raf);
      this.frame.remove();
      this.symbol.remove();
    }
  };

  // src/menu-contact.js
  function menuContact(menu) {
    const { surface: s, panel, layer: layer2 } = menu;
    const pill = element("span", "lg-menu-capsule");
    pill.setAttribute("aria-hidden", "true");
    s.viewport.prepend(pill);
    const light = new PanelLight(
      s.viewport,
      menu.events.signal,
      s.reduced,
      menu.options,
      () => menu.rows()
    );
    const x = new Spring(), y = new Spring(), slide = new Spring();
    let active4 = false, tx = 0, ty = 0, frame2 = 0, last = 0;
    let previous, top, showing = false, scrubbing = false;
    function paintSelection() {
      if (showing) pill.style.transform = "translateY(" + (slide.x + top) + "px)";
    }
    function render() {
      paintSelection();
      if (x.x || y.x || s.drag) {
        s.drag = x.x || y.x ? { x: x.x, y: y.x, recorded: scrubbing } : null;
        if (menu.visible) s.draw();
      }
    }
    function tick(t) {
      frame2 = 0;
      const dt = clamp((t - last) * 1e-3, 0, 0.065);
      last = t;
      x.step(tx, dt, active4 ? 39 : 17, active4 ? 0.92 : 0.68);
      y.step(ty, dt, active4 ? 39 : 17, active4 ? 0.92 : 0.68);
      slide.step(0, dt, 48, 0.92);
      render();
      if (!x.settled(tx) || !y.settled(ty) || !slide.settled(0)) frame2 = menu.clock.frame(tick);
    }
    function wake() {
      if (s.reduced.matches) {
        x.reset(0);
        y.reset(0);
        slide.reset();
        render();
      } else if (!frame2) {
        last = menu.clock.now();
        frame2 = menu.clock.frame(tick);
      }
    }
    function clear(immediate = false) {
      active4 = false;
      if (scrubbing) pill.style.removeProperty("--lg-pill-fill");
      scrubbing = false;
      light.release(immediate);
      previous = null;
      showing = false;
      top = void 0;
      slide.reset();
      tx = ty = 0;
      layer2.removeAttribute("data-lg-pressing");
      pill.style.opacity = "0";
      if (immediate) {
        cancelAnimationFrame(frame2);
        frame2 = 0;
        x.reset();
        y.reset();
        render();
      } else wake();
    }
    function update2(row, px2, py, recorded = false, origin) {
      if (scrubbing && !recorded) pill.style.removeProperty("--lg-pill-fill");
      scrubbing = recorded;
      if (!recorded) {
        if (!active4) light.press(px2, py, origin);
        else light.move(px2, py, origin?.samples);
      }
      if (!active4) {
        active4 = true;
        layer2.dataset.lgPressing = "";
      }
      const rect = panel.getBoundingClientRect();
      const pos = s.frame.getBoundingClientRect();
      tx = ty = 0;
      if (!recorded && origin && !s.reduced.matches) {
        [tx, ty] = contactPull(origin, px2, py, s.destination);
      } else if (recorded && menu.compact && !menu.preview && panel.scrollHeight <= panel.clientHeight + 1) {
        const box = s.destination;
        const dx = px2 - clamp(px2, box.x + 6, box.x + box.width - 6);
        const dy = py - clamp(py, box.y + 6, box.y + box.height - 6);
        tx = Math.tanh(dx / 71);
        ty = Math.tanh(dy / 71);
      }
      wake();
      const lastRow = previous;
      if (row) previous = row;
      const item = row || previous;
      const within = px2 >= rect.left && px2 <= rect.right && py >= rect.top && py <= rect.bottom;
      const hit = panel.getRootNode().elementFromPoint?.(px2, py);
      const blocked = !row && hit?.closest(":disabled,[aria-disabled=true],[inert]");
      const divider = !blocked && (hit?.closest('hr,[role="separator"]') || !row && Array.from(panel.querySelectorAll('hr,[role="separator"]')).find((el) => {
        const b = el.getBoundingClientRect();
        return b.width && Math.abs(py - b.y) < 12 * (s.unit || 1);
      }));
      if (!within || !item || !panel.contains(item) || disabled(item) || !row && !(divider && panel.contains(divider))) {
        showing = false;
        slide.reset();
        pill.style.opacity = "0";
        return;
      }
      const r = item.getBoundingClientRect();
      const height = Math.min(r.height, rect.height);
      const inset = Math.max(0, Math.min((r.width - height) / 2, r.left - rect.left));
      let anchor = r.top;
      if (recorded) {
        const start = rect.top + inset, end = Math.max(start, rect.bottom - inset - height);
        const centre = py - height * 0.5;
        const f = row ? clamp(1 - Math.abs(centre - r.top) / Math.max(1, height * 0.5), 0, 1) : 0;
        anchor = clamp(centre + (r.top - centre) * f * f * 0.94, start, end);
      }
      const next = (anchor - pos.top - pos.height / 2) / s.scaleY;
      if (!showing || s.reduced.matches || recorded) slide.reset();
      else if (item !== lastRow) slide.x += top - next;
      top = next;
      showing = true;
      pill.style.top = "50%";
      pill.style.left = "calc(50% + " + (r.left - pos.left - pos.width / 2) / s.scaleX + "px)";
      pill.style.width = r.width / s.scaleX + "px";
      pill.style.height = height / s.scaleY + "px";
      paintSelection();
      pill.style.opacity = "1";
    }
    menu.on(s.reduced, "change", wake);
    menu.events.signal.addEventListener(
      "abort",
      () => {
        cancelAnimationFrame(frame2);
        light.clear();
      },
      { once: true }
    );
    function pose(row, px2, py, level, burst, spot) {
      previous = row ?? menu.rows()[0];
      update2(row, px2, py, true);
      cancelAnimationFrame(frame2);
      frame2 = 0;
      x.reset(tx);
      y.reset(ty);
      const fill = clamp(level, 0, 1) * (0.211 - 0.146 * clamp(burst, 0, 1));
      pill.style.setProperty("--lg-pill-fill", fill.toFixed(4));
      render();
      light.pose(
        spot?.x ?? px2,
        spot?.y ?? py,
        spot?.spread ?? 1 - burst,
        spot?.release ?? 0,
        spot?.level ?? level
      );
    }
    return { clear, update: update2, pose, render };
  }

  // src/menu-tracking.js
  function trackMenu(menu, selector) {
    const { host, panel, options } = menu;
    const context = options.activation === "context";
    const delay = options.holdDelay ?? (context ? 510 : 185);
    let contact, swallow, highlight;
    const feedback = menu.contact = menuContact(menu);
    if (!context) menu.attr(host, "data-lg-menu-track", "");
    function mark(row) {
      if (row !== highlight) {
        highlight?.removeAttribute("data-lg-tracked");
        if (row) row.dataset.lgTracked = "";
        highlight = row;
      }
      if (contact) feedback.update(row, contact.x, contact.y, false, contact.origin);
    }
    function clear(immediate = false) {
      if (!contact) {
        if (immediate) feedback.clear(true);
        return;
      }
      const current2 = contact;
      contact = null;
      current2.tracking.abort();
      clearTimeout(current2.timer);
      cancelAnimationFrame(current2.raf);
      mark(null);
      feedback.clear(immediate);
      if (current2.capture?.hasPointerCapture(current2.id))
        current2.capture.releasePointerCapture(current2.id);
    }
    function underFinger() {
      const { x, y } = contact;
      const owner = panel.getRootNode();
      const hit = owner.elementFromPoint?.(x, y) ?? document.elementFromPoint(x, y);
      const row = hit?.closest(selector);
      return row && panel.contains(row) && !disabled(row) ? row : null;
    }
    function pick() {
      if (!contact || !menu.opened || !contact.direct && !contact.moved) return;
      if (!contact.slide) {
        mark(null);
        return;
      }
      const row = underFinger();
      mark(row);
      if (contact.nativeScroll) return;
      const rect = panel.getBoundingClientRect();
      const { x, y } = contact;
      const dy = y < rect.top + 25 ? -1 : y > rect.bottom - 25 ? 1 : 0;
      const previous = panel.scrollTop;
      if (dy && x > rect.left && x < rect.right && y > rect.top - 28 && y < rect.bottom + 28)
        panel.scrollTop += dy * 6;
      if (previous !== panel.scrollTop || menu.layer.dataset.state === "opening")
        contact.raf = requestAnimationFrame(pick);
    }
    function reveal3() {
      if (!contact || !host.isConnected || disabled(host)) {
        clear();
        return;
      }
      const { id: id2, startX: x, startY: y } = contact;
      menu.open(context ? { source: contact.source, point: { x, y } } : { contact: true });
      if (!menu.opened || !contact) {
        clear();
        return;
      }
      contact.open = true;
      contact.startX = contact.x;
      contact.startY = contact.y;
      swallow = id2;
      if (!host.hasPointerCapture(id2)) {
        try {
          host.setPointerCapture(id2);
          contact.capture = host;
        } catch {
        }
      }
      pick();
    }
    function update2(e) {
      contact.origin.samples = e.getCoalescedEvents?.();
      contact.x = e.clientX;
      contact.y = e.clientY;
      if (Math.hypot(contact.x - contact.startX, contact.y - contact.startY) > (contact.open && !contact.direct ? 2 : 9))
        contact.moved = true;
    }
    function disengage() {
      if (!context) swallow = contact.id;
      clear();
    }
    function move(e) {
      if (e.pointerId !== contact?.id) return;
      update2(e);
      if (!contact.open && contact.moved) return disengage();
      if (contact.open) {
        if (contact.direct && contact.moved && !contact.capture && e.pointerType === "mouse") {
          const frame2 = menu.surface.frame;
          try {
            frame2.setPointerCapture(contact.id);
            contact.capture = frame2;
          } catch {
          }
        }
        cancelAnimationFrame(contact.raf);
        pick();
      }
    }
    function release(e) {
      if (e.pointerId !== contact?.id) return;
      update2(e);
      if (!contact.open && contact.moved) return disengage();
      const direct = contact.direct;
      const select = contact.slide && contact.open && menu.opened && contact.moved;
      if (direct && !select) {
        if (underFinger() !== contact.row || !contact.slide && contact.moved) swallow = e.pointerId;
        clear();
        return;
      }
      if (direct) swallow = e.pointerId;
      const row = select ? underFinger() : null;
      clear();
      if (row) row.click();
    }
    function cancel(e) {
      if (!contact || e.pointerId !== void 0 && e.pointerId !== contact.id) return;
      clear();
    }
    menu.on(host, "pointerdown", (e) => {
      if (!e.isPrimary || e.button !== 0 || contact) return;
      swallow = void 0;
      if (menu.opened || disabled(host) || e.defaultPrevented || context && e.pointerType !== "touch")
        return;
      if (e.target.closest("input,textarea,select,[contenteditable=true]")) return;
      const source = menu.contextSource(e.target);
      if (!source || disabled(source)) return;
      const tracking = new AbortController();
      contact = {
        source,
        // Re-evaluate on every press. Never promote an existing long press
        // to a selection gesture after the user has already moved.
        slide: options.slideToSelect !== false,
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        startX: e.clientX,
        startY: e.clientY,
        origin: { x: e.clientX, y: e.clientY },
        tracking,
        timer: setTimeout(reveal3, delay)
      };
      listenForEnd(tracking);
    });
    function listenForEnd(tracking) {
      const listen = { capture: true, passive: true, signal: tracking.signal };
      window.addEventListener("pointermove", move, listen);
      window.addEventListener("pointerup", release, listen);
      window.addEventListener("pointercancel", cancel, listen);
      window.addEventListener("blur", cancel, { signal: tracking.signal });
      document.addEventListener(
        "visibilitychange",
        () => {
          if (document.hidden) cancel({});
        },
        listen
      );
    }
    menu.on(menu.surface.frame, "pointerdown", (e) => {
      if (!e.isPrimary || e.button !== 0 || e.defaultPrevented || !menu.opened || contact || e.ctrlKey || e.shiftKey || e.altKey || e.metaKey)
        return;
      if (e.target.closest("input,textarea,select,[contenteditable=true]")) return;
      const row = e.target.closest(selector);
      if (row && !panel.contains(row)) return;
      const tracking = new AbortController();
      contact = {
        direct: true,
        nativeScroll: e.pointerType === "touch" && panel.scrollHeight > panel.clientHeight + 1,
        row,
        open: true,
        slide: options.slideToSelect !== false && !(row && disabled(row)),
        id: e.pointerId,
        tracking,
        x: e.clientX,
        y: e.clientY,
        startX: e.clientX,
        startY: e.clientY,
        origin: { x: e.clientX, y: e.clientY }
      };
      listenForEnd(tracking);
      pick();
    });
    const suppressClick = (e) => {
      if (swallow !== void 0 && e.detail && (!e.pointerId || e.pointerId === swallow)) {
        swallow = void 0;
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    menu.on(host, "click", suppressClick, { capture: true });
    menu.on(menu.layer, "click", suppressClick, { capture: true });
    menu.on(
      menu.layer,
      "pointerdown",
      () => {
        swallow = void 0;
      },
      { capture: true }
    );
    menu.on(
      host,
      "contextmenu",
      (e) => {
        if (e.pointerType === "touch" && contact) {
          e.preventDefault();
          if (!context || contact.open) e.stopImmediatePropagation();
          else {
            clearTimeout(contact.timer);
            reveal3();
            e.stopImmediatePropagation();
          }
        }
      },
      { capture: true }
    );
    return clear;
  }

  // src/menu-handoff.js
  function handoff(host, glass) {
    const { style } = host;
    const { opacity, transition: transition2 } = style;
    const hadStyle = host.hasAttribute("style");
    const ink = glass && host.querySelector(":scope > [data-glass-content]");
    const hadInkStyle = ink?.hasAttribute("style");
    const inkOpacity = ink?.style.opacity;
    const strength = ink ? Number(getComputedStyle(ink).opacity) : 1;
    const material2 = glass && materialFade(glass);
    style.transition = "none";
    let layers;
    function coat(pane, amount) {
      if (!layers) {
        layers = [];
        const add = (source, below) => {
          const style2 = getComputedStyle(source);
          const { backgroundImage, opacity: opacity2 } = style2;
          const backgroundColor = below && style2.getPropertyValue("--lg-base-fill") || style2.backgroundColor;
          if (backgroundColor === "rgba(0, 0, 0, 0)" && backgroundImage === "none") return;
          const plane = document.createElement("div");
          plane.style.cssText = "position:absolute;inset:0;border-radius:inherit;corner-shape:inherit;mask-size:100% 100%";
          Object.assign(plane.style, { backgroundColor, backgroundImage, willChange: "opacity" });
          if (below) pane.before(plane);
          else pane.after(plane);
          layers.push({ plane, opacity: opacity2 });
        };
        add(glass.root, true);
        add(glass.tint, false);
      }
      for (const { plane, opacity: opacity2 } of layers) {
        plane.style.opacity = amount * opacity2;
        if (amount) plane.style.maskImage = pane.style.maskImage;
      }
    }
    let aligned = false;
    function align(frame2, from) {
      const overlap = !!(frame2?.linger && glass.size && frame2.source > 0);
      if (!overlap && !aligned) return;
      let scale = "", translate = "";
      if (overlap) {
        const [sx, , , sy, tx, ty] = glass.face || [1, 0, 0, 1, 0, 0];
        const dw = frame2.w / from.width, dh = frame2.h / from.height;
        const x = (frame2.x - from.x + (frame2.w - from.width) / 2) * glass.size[0] * sx / from.width;
        const y = (frame2.y - from.y + (frame2.h - from.height) / 2) * glass.size[1] * sy / from.height;
        scale = dw + " " + dh;
        translate = x + (1 - dw) * tx + "px " + (y + (1 - dh) * ty) + "px";
      }
      for (const plane of [glass.root, glass.feedback.light]) {
        plane.style.scale = scale;
        plane.style.translate = translate;
      }
      aligned = overlap;
    }
    function fade2(level, projected = false, frame2, from) {
      if (!glass) {
        style.opacity = String(level);
        return;
      }
      style.opacity = level ? opacity : "0";
      material2(level);
      align(frame2, from);
      if (ink) ink.style.opacity = level === 1 ? inkOpacity : projected ? "0" : String(level * strength);
    }
    function clearCoat() {
      for (const { plane } of layers || []) plane.remove();
      layers = null;
    }
    function restore() {
      clearCoat();
      fade2(1);
      style.opacity = opacity;
      style.transition = transition2;
      if (!hadStyle && !style.length) host.removeAttribute("style");
      if (ink && !hadInkStyle && !ink.style.length) ink.removeAttribute("style");
    }
    return { fade: fade2, restore, ink: !!ink, glass, coat, clearCoat };
  }

  // src/menu-levels.js
  var MenuLevels = class {
    constructor(menu) {
      this.menu = menu;
      this.stack = [];
      this.bound = /* @__PURE__ */ new Map();
    }
    register(item) {
      if (!item.hasAttribute("data-lg-submenu") || this.bound.has(item)) return;
      const group = Array.from(item.parentElement.children).find(
        (el) => el.id && el.id === item.dataset.lgSubmenu
      );
      if (!group || group === item || !group.hidden) return;
      const attrs = ["aria-haspopup", "aria-controls", "aria-expanded"].map(
        (name) => restoreAttr(item, name)
      );
      attrs.push(restoreAttr(group, "role"), restoreAttr(group, "data-lg-subpage"));
      item.setAttribute("aria-haspopup", "menu");
      item.setAttribute("aria-expanded", "false");
      item.setAttribute("aria-controls", group.id);
      group.setAttribute("role", "group");
      group.dataset.lgSubpage = "";
      this.bound.set(item, { group, restore: () => attrs.forEach((fn) => fn()) });
    }
    forget(item) {
      this.bound.get(item)?.restore();
      this.bound.delete(item);
    }
    get level() {
      return this.stack.at(-1)?.group ?? this.menu.panel;
    }
    forward(item, keyboard) {
      const next = this.bound.get(item)?.group;
      if (!next || next.parentElement !== this.level) return false;
      const parent = this.level;
      const visible2 = Array.from(parent.children).filter((node) => !node.hidden);
      const scroll = this.menu.panel.scrollTop;
      this.stack.push({ item, group: next, visible: visible2, scroll });
      for (const el of visible2) el.hidden = true;
      item.setAttribute("aria-expanded", "true");
      next.hidden = false;
      this.show(1, 0, keyboard ? this.menu.rows()[0] : null);
      return true;
    }
    back(animate = true) {
      if (!this.stack.length) return false;
      const { item, visible: visible2, group, scroll } = this.stack.pop();
      group.hidden = true;
      item.setAttribute("aria-expanded", "false");
      for (const node of visible2) node.hidden = false;
      if (animate) this.show(-1, scroll, item);
      return true;
    }
    show(direction, scroll, target) {
      const { menu } = this;
      menu.prefix = "";
      menu.typed = -Infinity;
      menu.refresh();
      menu.panel.scrollTop = scroll;
      (target ?? menu.panel).focus({ preventScroll: true });
      this.animate?.cancel();
      if (menu.surface.reduced.matches) return;
      const rtl = getComputedStyle(menu.panel).direction === "rtl";
      this.animate = menu.clock.animate(
        menu.panel,
        [
          { translate: (rtl ? -1 : 1) * direction * 23 + "px", opacity: 0.05, filter: "blur(4px)" },
          { translate: "0px", opacity: 1, filter: "blur(0px)" }
        ],
        { duration: 210 / menu.surface.speed, easing: "cubic-bezier(.16,.82,.24,1)" }
      );
    }
    key(e) {
      if (!this.stack.length && e.key === "Escape") return false;
      const rtl = getComputedStyle(this.menu.panel).direction === "rtl";
      const previous = rtl ? "ArrowRight" : "ArrowLeft", next = rtl ? "ArrowLeft" : "ArrowRight";
      if (e.key === previous || e.key === "Escape") return this.back();
      return e.key === next && this.forward(activeIn(this.menu.panel), true);
    }
    reset() {
      this.animate?.cancel();
      while (this.stack.length) this.back(false);
      this.menu.panel.scrollTop = 0;
    }
    destroy() {
      this.reset();
      for (const item of this.bound.keys()) this.forget(item);
    }
  };

  // src/context-preview.js
  var lerp = (a, b, t) => a + (b - a) * t;
  var center = (v, size, low, high) => clamp(v - 0.5 * size, low, Math.max(low, high - size));
  var limit = (value, fallback) => Number.isFinite(value) && value > 0 ? value : fallback;
  function previewBounds(source, view, menuWidth, menuHeight, ratio, options = {}) {
    const margin = Math.min(14, view.width * 0.04, view.height * 0.04);
    const x = view.x + margin, y = view.y + margin;
    const w = Math.max(1, view.width - 2 * margin), h = Math.max(1, view.height - 2 * margin);
    const gap = Math.min(11, w * 0.04, h * 0.04);
    const width = Math.max(1, Math.min(w, menuWidth));
    const row = w > h * 1.14 && w >= width + gap + 120;
    const fromRight = source.x + source.width / 2 > view.x + view.width / 2;
    const height = Math.min(menuHeight, row ? h : Math.max(1, h - gap - Math.min(h * 0.33, 138)));
    const maxWidth = Math.max(1, Math.min(limit(options.previewMaxWidth, 480), row ? w - width - gap : w));
    const maxHeight = Math.max(
      1,
      Math.min(limit(options.previewMaxHeight, 490), row ? h : h - height - gap)
    );
    const proportion = clamp(ratio || 1, 0.56, 2.5);
    const pw = Math.min(maxWidth, maxHeight * proportion);
    const ph = pw / proportion;
    const cx = source.x + source.width / 2, cy = source.y + source.height / 2;
    const frame2 = { width: pw, height: ph };
    const menu = { width, height };
    if (row) {
      const joint = width + gap + pw;
      const left = center(cx + (fromRight ? -1 : 1) * (width + gap) / 2, joint, x, x + w);
      frame2.x = left + (fromRight ? width + gap : 0);
      menu.x = left + (fromRight ? 0 : pw + gap);
      frame2.y = center(cy, ph, y, y + h);
      menu.y = center(frame2.y + ph / 2, height, y, y + h);
    } else {
      const total = ph + height + gap;
      frame2.x = center(cx, pw, x, x + w);
      frame2.y = center(cy + (gap + height) / 2, total, y, y + h);
      menu.x = clamp(fromRight ? frame2.x + pw - width : frame2.x, x, x + w - width);
      menu.y = frame2.y + ph + gap;
    }
    const start = {
      x: clamp(cx - 14, menu.x, menu.x + Math.max(0, width - 28)),
      y: row ? menu.y + height / 2 - 14 : menu.y - 8,
      width: 28,
      height: 28,
      radius: 14
    };
    return { menu, frame: frame2, start, row };
  }
  var ContextPreview = class {
    constructor(menu, node) {
      this.menu = menu;
      this.node = node;
      this.marker = document.createComment("preview-anchor");
      node.before(this.marker);
      this.restore = restoreAttr(node, "hidden");
      node.hidden = false;
      this.shade = element("div", "lg-context-shade");
      this.shade.setAttribute("aria-hidden", "true");
      this.frame = element("div", "lg-context-preview");
      this.frame.append(node);
      menu.layer.prepend(this.shade, this.frame);
      this.finish();
      menu.on(this.frame, "click", (e) => {
        if (!menu.opened || e.defaultPrevented || !this.source || !this.action()) return;
        if (emit(this.source, "glasspreview", { source: this.source, preview: node })) menu.close();
      });
    }
    action() {
      return this.node.matches('a[href],button:not([disabled]),[role=button],[tabindex="0"]') ? this.node : null;
    }
    focus() {
      const action3 = this.action();
      if (!action3 || this.frame.inert) return false;
      const next = activeIn(action3) === action3 ? this.menu.rows()[0] : action3;
      next?.focus({ preventScroll: true });
      return !!next;
    }
    begin(source) {
      this.finish();
      this.source = source;
      this.cover = restoreAttr(source, "data-lg-preview-covered");
      source.setAttribute("data-lg-preview-covered", "");
      this.shade.hidden = this.frame.hidden = false;
      this.frame.inert = true;
    }
    measure(view, width, height) {
      const source = this.source;
      const rect = source.getBoundingClientRect();
      const picture = this.node.querySelector("img,canvas") || source.querySelector("img,canvas");
      const w = picture instanceof HTMLCanvasElement ? picture.width : picture?.naturalWidth;
      const h = picture instanceof HTMLCanvasElement ? picture.height : picture?.naturalHeight;
      const ratio = w && h ? w / h : rect.width / Math.max(1, rect.height);
      const layout = previewBounds(rect, view, width, height, ratio, this.menu.options);
      this.from = rect;
      this.to = layout.frame;
      const style = getComputedStyle(source);
      this.radius = radiusOf(source, rect.width, rect.height);
      this.shape = style.cornerTopLeftShape || "round";
      this.frame.style.cornerShape = this.shape;
      this.menu.layer.dataset.previewLayout = layout.row ? "row" : "column";
      return layout;
    }
    draw(amount) {
      if (!this.source || !this.to) return;
      const { from: a, to: b, frame: frame2, shade } = this;
      const t = clamp(amount, 0, 1), p = clamp(amount, 0, 1.026);
      const width = lerp(a.width, b.width, p);
      const height = lerp(a.height, b.height, p);
      const x = lerp(a.x, b.x, p), y = lerp(a.y, b.y, p);
      const radius = lerp(this.radius, Math.min(38, Math.min(b.width, b.height) * 0.14), t);
      frame2.style.width = Math.max(1, width) + "px";
      frame2.style.height = Math.max(1, height) + "px";
      frame2.style.transform = "translate3d(" + x + "px," + y + "px,0)";
      frame2.style.borderRadius = radius + "px";
      frame2.style.setProperty("--lg-lift", t);
      shade.style.opacity = String(t);
      const inert = !this.menu.opened || amount < 0.72;
      if (frame2.inert !== inert) frame2.inert = inert;
    }
    finish() {
      this.cover?.();
      this.cover = null;
      this.source = this.to = null;
      this.frame.hidden = this.shade.hidden = true;
      delete this.menu.layer.dataset.previewLayout;
    }
    destroy() {
      this.finish();
      this.marker.replaceWith(this.node);
      this.restore();
      this.frame.remove();
      this.shade.remove();
    }
  };

  // src/menu.js
  var entries = "button,a[href],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio]";
  var fields = "input,button,textarea,select,a[href],[tabindex]";
  var available = (el) => !disabled(el) && !el.closest('[aria-hidden="true"]') && el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible";
  var tabStop = (el) => el.tabIndex >= 0 && available(el);
  function focusFirst(panel, selector, accepts) {
    for (const el of panel.querySelectorAll(selector)) {
      if (!accepts(el)) continue;
      el.focus?.({ preventScroll: true });
      if (activeIn(panel) === el) return true;
    }
    return false;
  }
  function focusRow(panel, item) {
    item.focus({ preventScroll: true });
    if (panel.scrollHeight > panel.clientHeight)
      item.scrollIntoView({
        block: "nearest",
        inline: "nearest",
        container: "nearest",
        behavior: "instant"
      });
  }
  var modeDefaultRadius = ({ mode }) => mode === "popover" ? 37 : 32;
  var containing = /* @__PURE__ */ new WeakMap();
  var previews = /* @__PURE__ */ new WeakSet();
  var active;
  function dismissMenuIn(node) {
    if (active && node.contains(active.host)) active.close({ restore: false, immediate: true });
  }
  var viewRect = () => ({
    x: window.visualViewport?.offsetLeft || 0,
    y: window.visualViewport?.offsetTop || 0,
    width: window.visualViewport?.width || document.documentElement.clientWidth,
    height: window.visualViewport?.height || document.documentElement.clientHeight
  });
  var GlassMenu = class extends Enhancement {
    constructor(trigger, panel, options = {}, design = {}) {
      super(trigger);
      if (!(panel instanceof HTMLElement) || panel === trigger || panel.contains(trigger) || trigger.contains(panel))
        throw TypeError("Use separate trigger and menu elements");
      if (containing.has(panel) || previews.has(panel)) throw Error("Menu already attached");
      if (options.highlightLabels) panel.querySelectorAll(options.highlightLabels);
      this.panel = panel;
      this.callout = options.transition === "callout";
      if (this.callout && options.mode !== "popover") throw TypeError("Use mode 'popover' with a callout");
      this.options = {
        mode: "menu",
        activation: "click",
        width: design.width ?? (this.callout ? 240 : 228),
        radius: design.radius ?? (this.callout ? 28 : modeDefaultRadius(options)),
        transition: "auto",
        align: "auto",
        side: "auto",
        ...options
      };
      const { mode, activation, glass, preview, contextTarget } = this.options;
      this.reveal = this.options.transition !== "standard" && (activation === "context" || !!design.reveal || mode === "popover");
      if (!["auto", "pull-down", "standard", "callout"].includes(this.options.transition))
        throw TypeError("Unknown menu transition");
      this.defaultWidth = options.width === void 0;
      this.useCompactWidth = this.defaultWidth && design.width === void 0;
      this.defaultRadius = options.radius === void 0;
      this.useCompactRadius = this.defaultRadius && design.radius === void 0;
      if (contextTarget) {
        if (activation !== "context") throw TypeError("Delegation requires a context menu");
        trigger.querySelector(contextTarget);
      }
      if (preview && (activation !== "context" || mode !== "menu" || !(preview instanceof HTMLElement) || previews.has(preview) || containing.has(preview) || preview.contains(trigger) || preview.contains(panel) || panel.contains(preview) || trigger.contains(preview))) {
        throw TypeError("Use a separate, unbound HTML preview for a context menu");
      }
      this.opened = false;
      this.glass = glassFor(trigger);
      if (glass !== false && !this.glass && !preview && !contextTarget) {
        const button = new GlassButton(trigger, {
          styled: false,
          ...trigger.closest(".lg-ui.lg-toolbar") ? buttonMaterial : { blur: 2, bezel: 13, refraction: 21 },
          theme: options.theme ?? "inherit",
          ...glass
        });
        this.glass = button.glass;
        this.undo.push(() => button.destroy());
      }
      containing.set(panel, this);
      if (!panel.id) this.attr(panel, "id", uid("menu"));
      this.attr(trigger, "aria-expanded", "false");
      this.attr(trigger, "aria-controls", panel.id);
      this.attr(trigger, "aria-haspopup", mode === "menu" ? "menu" : "dialog");
      this.attr(panel, "hidden", "");
      this.undo.push(restoreAttr(panel, "inert"));
      this.attr(panel, "role", mode === "menu" ? "menu" : "dialog");
      this.attr(panel, "tabindex", "-1");
      if (!panel.hasAttribute("aria-label") && !panel.hasAttribute("aria-labelledby")) {
        if (!trigger.id) this.attr(trigger, "id", uid("source"));
        this.attr(panel, "aria-labelledby", trigger.id);
      }
      this.cls(panel, "lg-menu");
      if (mode !== "menu") this.cls(panel, "lg-popover");
      this.originalStyle = panel.getAttribute("style");
      this.marker = document.createComment("menu-anchor");
      panel.before(this.marker);
      this.layer = element("div", "lg-menu-layer");
      this.layer.setAttribute("popover", "manual");
      const container = options.container || this.layer.showPopover && panel.parentElement || trigger.closest("dialog") || document.body;
      container.append(this.layer);
      this.undo.push(this.clock.attach(this.layer));
      this.syncTheme = watchTheme(trigger, options.theme, this.events.signal, (value) => {
        this.layer.dataset.theme = value;
        if (this.visible) {
          this.surface?.draw();
          this.contact?.render();
        }
      });
      this.floating = this.callout && (!this.glass || glass === false || activation === "context");
      const Surface = this.floating ? CalloutSurface : MorphSurface;
      this.surface = new Surface(this.layer, panel, {
        speed: options.speed,
        cornerSmoothing: options.cornerSmoothing,
        onRest: (open) => this.settled(open)
      });
      if (this.callout) this.surface.frame.classList.add("lg-callout");
      const port = design.scrollport || panel;
      this.scrollLayout = overlayScrollbar(this, port, this.surface.viewport, () => {
        const inset = Math.ceil(this.surface.to?.radius ?? this.options.radius);
        if (port === panel) return [inset, inset];
        const header2 = port.previousElementSibling;
        return [
          Math.max(inset, port.offsetTop, header2 ? header2.offsetTop + header2.offsetHeight : 0),
          Math.max(inset, panel.clientHeight - port.offsetTop - port.offsetHeight)
        ];
      });
      if (preview) {
        previews.add(preview);
        this.preview = new ContextPreview(this, preview);
        this.surface.onFrame = (p) => this.preview.draw(p);
      }
      this.restoreItems = /* @__PURE__ */ new Map();
      if (mode === "menu") this.levels = new MenuLevels(this);
      this.refreshItems();
      if (mode === "menu" && activation !== "manual" && options.tracking !== false)
        this.clearTracking = trackMenu(this, entries);
      else if (options.tracking !== false) {
        const press = bindSurface(
          this.surface.frame,
          this.surface.reduced,
          this.events.signal,
          0.16,
          () => this.opened,
          this.options,
          this.surface.viewport
        );
        this.clearTracking = (immediate) => immediate ? press.reset() : press.release();
      }
      if (activation === "click") {
        this.on(trigger, "click", (e) => {
          if (disabled(trigger) || e.defaultPrevented) return;
          e.preventDefault();
          this.toggle({ keyboard: e.detail === 0, contact: e.detail > 0 });
        });
      }
      if (activation === "context") {
        this.on(trigger, "contextmenu", (e) => {
          if (e.shiftKey || disabled(trigger) || e.target.closest("input,textarea,[contenteditable=true]"))
            return;
          const source = this.contextSource(e.target);
          if (!source || disabled(source)) return;
          e.preventDefault();
          this.open({ source, point: { x: e.clientX, y: e.clientY } });
        });
        this.on(
          trigger,
          "click",
          (e) => {
            if (this.opened && e.detail) {
              e.preventDefault();
              e.stopImmediatePropagation();
            }
          },
          { capture: true }
        );
      }
      if (activation !== "manual")
        this.on(trigger, "keydown", (e) => {
          if (!contextTarget && ["ArrowDown", "ArrowUp"].includes(e.key) || e.key === "ContextMenu" || e.shiftKey && e.key === "F10") {
            const source = this.contextSource(e.target);
            if (!source || disabled(source)) return;
            e.preventDefault();
            this.open({ source, keyboard: true, last: e.key === "ArrowUp" });
          }
        });
      this.on(this.layer, "pointerdown", (e) => {
        if (e.target === this.layer) {
          e.preventDefault();
          this.close();
        }
      });
      this.on(this.layer, "keydown", (e) => this.key(e));
      this.on(this.layer, "pointermove", (e) => {
        if (this.opened && e.pointerType === "mouse" && (e.movementX || e.movementY))
          this.layer.dataset.moved = "";
      });
      this.on(panel, "click", (e) => {
        if (mode !== "menu" && e.target.closest("[data-lg-dismiss]")) {
          this.close();
          return;
        }
        const item = e.target.closest(entries);
        if (!item || !panel.contains(item) || mode !== "menu") return;
        if (disabled(item)) {
          e.preventDefault();
          return;
        }
        if (e.defaultPrevented) return;
        if (item.hasAttribute("data-lg-submenu")) {
          e.preventDefault();
          this.levels.forward(item, e.detail === 0);
          return;
        }
        if (item.hasAttribute("data-lg-back")) {
          e.preventDefault();
          this.levels.back();
          return;
        }
        const detail = {
          value: item.dataset.value ?? item.getAttribute("value") ?? item.textContent.trim(),
          item,
          trigger: this.source || trigger
        };
        if (e.defaultPrevented || !emit(detail.trigger, "glassaction", detail)) return;
        if (this.options.onSelect?.(detail) === false || item.hasAttribute("data-lg-keep-open")) return;
        this.close();
      });
      this.on(this.layer, "toggle", (e) => {
        if (e.newState === "closed" && this.opened && !this.layer.matches(":popover-open"))
          this.close({ immediate: true });
      });
      this.on(this.surface.reduced, "change", () => {
        if (this.visible) this.surface.play(this.opened);
      });
      this.observer = new ResizeObserver(() => this.refresh());
    }
    contextSource(node) {
      const selector = this.options.contextTarget;
      if (!selector) return this.host;
      const source = node?.closest?.(selector);
      return source && this.host.contains(source) ? source : null;
    }
    refreshItems() {
      if (this.options.mode !== "menu") return;
      for (const [item, restore] of this.restoreItems) {
        if (this.panel.contains(item)) continue;
        restore();
        this.levels.forget(item);
        this.restoreItems.delete(item);
      }
      for (const item of this.panel.querySelectorAll(entries)) {
        this.levels.register(item);
        if (this.restoreItems.has(item)) continue;
        const attrs = ["role", "tabindex"].map((name) => [name, item.getAttribute(name)]);
        this.restoreItems.set(item, () => {
          for (const [name, value] of attrs)
            if (value === null) item.removeAttribute(name);
            else item.setAttribute(name, value);
        });
        if (!item.hasAttribute("role")) item.setAttribute("role", "menuitem");
        item.tabIndex = -1;
      }
    }
    rows() {
      return Array.from(this.panel.querySelectorAll(entries)).filter(available);
    }
    key(e) {
      if (!this.opened) return;
      if (["ArrowLeft", "ArrowRight", "Escape"].includes(e.key) && this.levels?.key(e)) {
        e.stopPropagation();
        e.preventDefault();
        return;
      }
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        this.close();
        return;
      }
      if (e.key === "Tab") {
        if (this.options.mode === "menu") {
          if (this.preview?.focus()) {
            e.preventDefault();
            return;
          }
          this.close({ immediate: true });
          return;
        }
        const stops2 = Array.from(this.panel.querySelectorAll(fields)).filter(tabStop);
        const first = stops2.at(0), last = stops2.at(-1);
        const focus = activeIn(this.panel);
        if (!stops2.length || e.shiftKey && focus === first || !e.shiftKey && focus === last) {
          e.preventDefault();
          (e.shiftKey ? last : first)?.focus();
        }
        return;
      }
      if (this.options.mode !== "menu" || e.ctrlKey || e.metaKey || e.altKey) return;
      const items = this.rows(), i = items.indexOf(activeIn(this.panel));
      if (!items.length) return;
      let index = {
        Home: 0,
        End: items.length - 1,
        ArrowDown: (i + 1) % items.length,
        ArrowUp: i <= 0 ? items.length - 1 : i - 1
      }[e.key];
      if (index === void 0 && e.key.length === 1 && e.key !== " ") {
        this.prefix = (performance.now() - this.typed < 660 ? this.prefix : "") + e.key.toLowerCase();
        this.typed = performance.now();
        index = items.findIndex((item) => item.textContent.trim().toLowerCase().startsWith(this.prefix));
      }
      if (index >= 0) {
        e.preventDefault();
        delete this.layer.dataset.moved;
        focusRow(this.panel, items[index]);
      }
    }
    measure(source) {
      const { options, host, panel } = this, view = viewRect();
      const origin = this.source || host;
      const unit = scaleOf(origin);
      this.layer.style.setProperty("--lg-scale", String(unit));
      const o = {
        ...options,
        width: options.width * (this.defaultWidth ? unit : 1),
        radius: options.radius * (this.defaultRadius ? unit : 1)
      };
      const trigger = origin.getBoundingClientRect();
      const rect = this.point ? { x: this.point.x - 10, y: this.point.y - 10, width: 20, height: 20 } : trigger;
      const normal = Math.max(1, Math.min(o.width, view.width - (this.preview ? 28 : 20)));
      const compact = this.useCompactWidth ? Math.max(1, Math.min(250 * unit, view.width - 20)) : normal;
      const opening = !this.surface.goal && !this.surface.progress.x;
      if (opening) {
        this.pull = !this.point && !this.preview && o.mode === "menu" && o.activation !== "context" && o.transition !== "standard" && (o.transition === "pull-down" || rect.height <= 82 * unit);
        this.compact = this.pull && o.side !== "top" && compact > rect.width && (o.transition === "pull-down" || rect.width <= rect.height * 2.8);
        this.layer.toggleAttribute("data-pull-down", this.compact);
      }
      let w = this.compact ? compact : normal;
      if (o.mode === "popover")
        this.layer.style.setProperty("--lg-panel-radius", Math.min(w / 2, o.radius) + "px");
      panel.style.width = w + "px";
      panel.style.maxHeight = Math.max(1, view.height - 20) + "px";
      let h = panel.offsetHeight;
      if (this.preview) {
        const { menu, start } = this.preview.measure(view, w, h);
        panel.style.maxHeight = menu.height + "px";
        menu.radius = Math.min(menu.width / 2, menu.height / 2, o.radius);
        menu.reveal = this.reveal;
        menu.view = view;
        this.surface.configure(start, menu, null);
        return;
      }
      let box;
      if (this.callout) {
        w = Math.max(1, Math.min(o.width, view.width - 2 * (o.margin ?? 10)));
        panel.style.width = w + "px";
        box = calloutBounds(rect, w, panel.offsetHeight, view, o, unit);
        panel.style.maxHeight = box.maxHeight + "px";
        if (this.floating) {
          this.surface.configure(rect, box);
          return;
        }
        box.height += box.tip;
        box.view = view;
      } else box = menuBounds(rect, w, h, view, o);
      if (opening && this.compact && (box.up || h <= rect.height)) {
        this.compact = false;
        this.layer.removeAttribute("data-pull-down");
        w = normal;
        panel.style.width = w + "px";
        h = panel.offsetHeight;
        box = menuBounds(rect, w, h, view, o);
      }
      if (this.compact) {
        if (!box.up) {
          box.y = Math.min(Math.max(rect.y, view.y + 10), view.y + view.height - box.height - 10);
          if (o.align !== "center") {
            const near = box.fromRight ? rect.x + rect.width - w + 6 * unit : rect.x - 6 * unit;
            box.x = Math.min(Math.max(near, view.x + 10), view.x + view.width - box.width - 10);
          }
        }
      }
      if (!this.callout)
        box.radius = Math.min(w / 2, h / 2, this.compact && this.useCompactRadius ? 28 * unit : o.radius);
      const face = source || rect;
      const radius = radiusOf(host, face.width, face.height);
      const from = {
        x: face.x,
        y: face.y,
        width: Math.max(1, face.width),
        height: Math.max(1, face.height),
        radius: this.point ? 10 : Math.min(face.height / 2, face.width / 2, radius)
      };
      this.layer.toggleAttribute(
        "data-lg-slide",
        o.mode === "menu" && o.tracking !== false && o.slideToSelect !== false && panel.scrollHeight <= panel.clientHeight + 1 && o.activation !== "manual"
      );
      box.pullDown = this.compact || this.pull && !!this.glass;
      box.reveal = this.reveal || !box.pullDown && o.transition === "pull-down";
      box.attached = !!this.glass && !this.point && (box.pullDown || box.reveal);
      this.layer.toggleAttribute("data-lg-pull-optics", box.pullDown && !box.reveal);
      this.surface.configure(from, box, this.point ? null : host);
    }
    refresh() {
      if (!this.visible || this.dead || !this.opened) return;
      if (!this.host.isConnected || !this.host.getClientRects().length || this.source && (!this.host.contains(this.source) || !this.source.getClientRects().length)) {
        this.close({ immediate: true, restore: false });
        return;
      }
      this.refreshItems();
      this.measure(this.surface.progress.x < 1 ? this.surface.from : null);
      if (this.layer.dataset.state === "open") this.scrollLayout();
    }
    open({
      keyboard = false,
      last = false,
      point = null,
      source: origin = this.host,
      contact = false
    } = {}) {
      if (this.dead || this.opened || disabled(this.host) || !this.host.isConnected) return;
      const target = this.contextSource(origin);
      if (!target || disabled(target) || !target.isConnected) return;
      if (!emit(target, "glassbeforeopen", { panel: this.panel, point, source: target })) return;
      if (!target.isConnected || !this.host.contains(target) || this.dead) return;
      if (this.visible && target !== this.source) this.close({ restore: false, immediate: true });
      this.source = target;
      if (active && active !== this) active.close({ immediate: true, restore: false });
      active = this;
      this.opened = true;
      const { host, panel, layer: layer2, surface: surface2 } = this;
      if (!this.visible) {
        if (!point && !this.preview && this.options.activation === "context") {
          const r = target.getBoundingClientRect();
          point = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }
        this.point = point;
        this.preview?.begin(target);
        this.visible = true;
        this.restoreFocus = true;
        if (!point && !this.preview && !this.floating) {
          surface2.handoff = handoff(host, this.glass);
        }
        delete layer2.dataset.moved;
        this.savedFocus = activeIn(host);
        const source = point ? null : (this.glass?.root || host).getBoundingClientRect();
        this.glass?.feedback.release();
        panel.hidden = false;
        this.syncTheme();
        if (layer2.showPopover) layer2.showPopover();
        else layer2.style.display = "block";
        this.refreshItems();
        this.measure(source);
        if (contact && surface2.to?.attached) {
          const until = this.glass.feedback.menuLift();
          if (until) surface2.lift = { until, face: this.glass.root };
        }
        this.observer.observe(host);
        this.observer.observe(panel);
        this.watching = new AbortController();
        const signal = this.watching.signal;
        const refresh = () => this.refresh();
        window.addEventListener("resize", refresh, { signal });
        window.visualViewport?.addEventListener("resize", refresh, { signal });
        const scroll = (event) => {
          if (this.layer.contains(event.target) || !this.opened) return;
          const b = target.getBoundingClientRect(), view = viewRect();
          if (b.bottom < view.y || b.top > view.y + view.height || b.right < view.x || b.left > view.x + view.width) {
            this.close({ restore: false, immediate: true });
            return;
          }
          if (!this.point || this.preview) this.refresh();
        };
        const root = host.getRootNode();
        for (const target2 of root === document ? [window] : [window, root])
          target2.addEventListener("scroll", scroll, { capture: true, passive: true, signal });
        document.addEventListener(
          "keydown",
          (e) => {
            if (e.key === "Escape" && !e.composedPath().includes(layer2) && !layer2.contains(activeIn(layer2)) && this.opened) {
              e.stopPropagation();
              e.preventDefault();
              this.close();
            }
          },
          { capture: true, signal }
        );
        window.addEventListener("blur", () => this.close({ restore: false, immediate: true }), { signal });
      }
      this.restoreFocus = true;
      host.setAttribute("aria-expanded", "true");
      panel.inert = false;
      layer2.dataset.state = "opening";
      surface2.play(true);
      this.focusPanel(keyboard, last);
    }
    focusPanel(keyboard, last) {
      if (!this.opened) return;
      if (this.surface.frame.style.visibility === "hidden") {
        cancelAnimationFrame(this.focusing);
        this.focusing = requestAnimationFrame(() => this.focusPanel(keyboard, last));
        return;
      }
      const { panel } = this;
      if (this.options.mode !== "menu") {
        if (focusFirst(panel, "[autofocus],[data-lg-autofocus]", available)) return;
        if (focusFirst(panel, fields, tabStop)) return;
      } else if (keyboard) {
        const item = this.rows().at(last ? -1 : 0);
        if (item) return focusRow(panel, item);
      }
      panel.focus({ preventScroll: true });
    }
    close({ restore = true, immediate = false } = {}) {
      this.clearTracking?.(immediate);
      if (!this.visible || this.dead) return;
      if (!this.opened && !immediate) return;
      this.opened = false;
      this.restoreFocus = restore;
      this.layer.dataset.state = "closing";
      this.host.setAttribute("aria-expanded", "false");
      cancelAnimationFrame(this.focusing);
      this.panel.inert = true;
      if (this.preview) {
        this.preview.frame.inert = true;
      } else if (!this.point && this.host.isConnected && !this.floating) {
        const r = this.host.getBoundingClientRect();
        if (r.width && r.height)
          this.surface.landAt({
            x: r.x,
            y: r.y,
            width: r.width,
            height: r.height,
            radius: radiusOf(this.host, r.width, r.height)
          });
      }
      this.surface.play(false, immediate);
    }
    toggle(opts) {
      if (this.opened) this.close();
      else this.open(opts);
    }
    settled(open) {
      if (open) {
        this.scrollLayout();
        if (this.layer.dataset.state === "open") return;
        this.layer.dataset.state = "open";
        emit(this.host, "glassopen", { panel: this.panel, source: this.source });
        return;
      }
      if (!this.visible) return;
      this.clearTracking?.(true);
      if (active === this) active = null;
      this.visible = false;
      this.observer.disconnect();
      this.watching?.abort();
      if (this.layer.hidePopover) {
        if (this.layer.matches(":popover-open")) this.layer.hidePopover();
      } else this.layer.style.display = "none";
      this.layer.dataset.state = "closed";
      const origin = this.source;
      this.preview?.finish();
      this.source = null;
      this.surface.handoff?.restore();
      this.surface.handoff = null;
      this.panel.hidden = true;
      this.layer.removeAttribute("data-pull-down");
      this.levels?.reset();
      this.panel.inert = false;
      const focus = activeIn(this.host);
      if (this.restoreFocus && this.host.isConnected && (!focus || focus === document.body || this.layer.contains(focus))) {
        const context = this.preview || this.options.contextTarget;
        const target = context ? origin?.contains(this.savedFocus) ? this.savedFocus : origin : this.point ? this.savedFocus : this.host;
        target?.focus?.({ preventScroll: true });
      }
      emit(this.host, "glassclose", { panel: this.panel, source: origin });
    }
    destroy() {
      if (this.dead) return;
      this.close({ restore: false, immediate: true });
      this.observer.disconnect();
      cancelAnimationFrame(this.focusing);
      const p = this.panel;
      containing.delete(p);
      this.marker.replaceWith(p);
      this.levels?.destroy();
      for (const restore of this.restoreItems.values()) restore();
      this.restoreItems.clear();
      if (this.originalStyle === null) p.removeAttribute("style");
      else p.setAttribute("style", this.originalStyle);
      if (this.preview) {
        previews.delete(this.preview.node);
        this.preview.destroy();
      }
      this.surface.destroy();
      this.layer.remove();
      super.destroy();
    }
  };

  // src/toolbar.js
  var slots = (host) => Array.from(host.querySelectorAll(":scope > [data-lg-tools]"));
  var action2 = ':is(button,a,[role="button"]):not([hidden])';
  var buttons = (host) => Array.from(host.querySelectorAll(":scope > " + action2));
  var rects = (group, rtl) => buttons(group).map((el) => ({
    el,
    w: el.offsetWidth,
    h: el.offsetHeight,
    inset: rtl ? el.offsetLeft : group.offsetWidth - el.offsetLeft - el.offsetWidth
  }));
  var GlassToolbar = class extends Enhancement {
    constructor(host, { initial, theme = "inherit", spacing = 9, speed = 1 } = {}) {
      super(host);
      this.groups = slots(host);
      if (!this.groups.length || this.groups.some((g) => !buttons(g).length))
        throw TypeError("Toolbar needs [data-lg-tools] groups with actions");
      this.byName = new Map(this.groups.map((g) => [g.dataset.lgTools, g]));
      if (this.groups.length !== this.byName.size) throw TypeError("Duplicate toolbar state");
      if (!Number.isFinite(speed) || !Number.isFinite(spacing))
        throw TypeError("Invalid toolbar parameters");
      this.speed = clamp(speed, 0.1, 3);
      this.spacing = clamp(spacing, 0, 60);
      this.motion = reduceMotion();
      this.cls(host, "lg-changing-toolbar");
      this.ink = /* @__PURE__ */ new Map();
      this.undo.push(restoreAttr(host, "data-lg-composing"));
      this.observe = new ResizeObserver(() => this.refresh());
      this.contacts = [];
      for (const group of this.groups) {
        for (const name of ["hidden", "aria-hidden", "inert", "data-lg-visible"])
          this.undo.push(restoreAttr(group, name));
        group.hidden = false;
        this.observe.observe(group);
        for (const item of buttons(group)) {
          if (!item.hasAttribute("data-lg") && !glassFor(item)) {
            const b = new GlassButton(item, { theme });
            this.undo.push(() => b.destroy());
          }
        }
        if (buttons(group).length > 1 && this.spacing) {
          const joined = new GlassConnections(group, {
            theme,
            spacing: this.spacing,
            contactOnly: true,
            orientation: "horizontal",
            selector: ":scope:not([inert]) > " + action2 + ':not([aria-expanded="true"])'
          });
          this.contacts.push(joined);
          this.undo.push(() => joined.destroy());
        }
      }
      const layer2 = this.lens = element("span", "lg-toolbar-lens");
      layer2.setAttribute("aria-hidden", "true");
      this.material = new FusionSurface(layer2, true);
      this.undo.push(() => this.material.destroy());
      host.prepend(layer2);
      this.undo.push(() => layer2.remove());
      this.active = this.byName.get(initial) || this.groups[0];
      this.finish();
      watchTheme(host, theme, this.events.signal, (appearance) => {
        this.dark = appearance === "dark";
        this.refresh();
      });
      this.on(this.motion, "change", () => this.finish());
      queueMicrotask(() => this.refresh());
    }
    get value() {
      return this.active.dataset.lgTools;
    }
    finish() {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.phase = null;
      this.fraction = 0;
      this.keep = null;
      this.lastPose = null;
      this.departing = null;
      this.endPaint();
      for (const group of this.groups) {
        group.toggleAttribute("data-lg-visible", group === this.active);
        group.inert = group !== this.active;
        group.setAttribute("aria-hidden", String(group !== this.active));
      }
      for (const joined of this.contacts) joined.refresh();
      if (this.restoreFocus) {
        this.restoreFocus = false;
        buttons(this.active).find((b) => !b.matches(':disabled,[aria-disabled="true"]'))?.focus({ preventScroll: true });
      }
    }
    endPaint() {
      this.transfer(0);
      this.contact?.layer.remove();
      this.contact = null;
      this.host.removeAttribute("data-lg-composing");
      this.lens.hidden = true;
      this.lens.style.removeProperty("width");
      this.lens.style.removeProperty("height");
      for (const anim of this.ink.values()) anim.cancel();
      this.ink.clear();
    }
    refresh() {
      if (this.dead) return;
      this.unit = scaleOf(this.host);
      this.rtl = getComputedStyle(this.host).direction === "rtl";
      if (this.phase) {
        this.measure();
        this.sample(this.elapsed);
      } else for (const joined of this.contacts) joined.refresh();
    }
    measure() {
      this.many = rects(this.pair, this.rtl);
      this.single = rects(this.one, this.rtl);
    }
    start(pair, one) {
      this.transfer(0);
      this.pair = pair;
      this.one = one;
      this.measure();
      const origin = this.active === one ? this.many : this.single;
      this.departing = origin.map((item, i) => {
        const glass = glassFor(item.el);
        return {
          glass,
          face: this.phase ? null : glass?.face,
          item,
          index: origin === this.single ? -1 : i,
          joined: item.el.hasAttribute("data-lg-joined")
        };
      });
      for (const g of this.groups) {
        const visible2 = g === pair || g === one;
        g.toggleAttribute("data-lg-visible", visible2);
        g.inert = true;
        g.setAttribute("aria-hidden", String(g !== this.active));
      }
      for (const joined of this.contacts) joined.refresh();
    }
    pull(target, fraction) {
      const other = this.byName.get(target);
      if (this.dead || this.motion.matches || !other || other === this.active) return;
      if (this.phase !== "pull") {
        if (buttons(this.active).length !== 1 || buttons(other).length < 2) return;
        this.finish();
        this.start(other, this.active);
        this.phase = "pull";
      }
      this.fraction = clamp(fraction, 0, 1);
      this.sample(0);
    }
    cancelPull() {
      if (this.phase === "pull") this.animate("cancel");
    }
    show(name, { immediate = false } = {}) {
      const next = this.byName.get(name);
      if (this.dead || !next) return;
      if (next === this.active) {
        if (immediate) this.finish();
        else this.cancelPull();
        return;
      }
      const prev = this.active;
      const a = buttons(prev).length, b = buttons(next).length;
      const fromPull = this.phase === "pull" && next === this.pair;
      const reverse = this.phase && !fromPull && this.lastPose && (this.one === next || this.pair === next);
      this.keep = reverse ? this.lastPose : null;
      if (!fromPull) this.fraction = 0;
      this.restoreFocus ||= prev.contains(activeIn(this.host));
      dismissMenuIn(prev);
      this.active = next;
      if (immediate || this.motion.matches || !a || !b || !this.host.offsetWidth) {
        this.finish();
      } else if (Math.min(a, b) === 1 && a !== b) {
        this.start(a > b ? prev : next, a > b ? next : prev);
        this.animate(a > b ? "merge" : "split");
      } else {
        this.start(prev, next);
        this.animate("swap");
      }
      emit(this.host, "glasstoolbar", { value: this.value, previous: prev.dataset.lgTools });
    }
    animate(mode) {
      cancelAnimationFrame(this.raf);
      this.phase = mode;
      let last = this.clock.now();
      this.elapsed = 0;
      this.sample(0);
      const draw = (t) => {
        const next = this.elapsed + clamp(t - last, 0, 65) * this.speed;
        last = t;
        if (next >= (toolbarDuration[mode] || 260)) this.finish();
        else {
          this.sample(next);
          this.raf = this.clock.frame(draw);
        }
      };
      this.raf = this.clock.frame(draw);
    }
    // Animate only the label. A blur or fractional opacity on the whole
    // button would also flatten the live lens when it returns.
    // WAAPI cancellation restores authored inline transforms and transitions.
    label(item, shape, alpha, blur) {
      const el = item.el.querySelector(":scope > [data-glass-content]") || item.el;
      const dx = (item.inset + item.w / 2 - shape.inset - shape.w / 2) * (this.rtl ? -1 : 1);
      const frame2 = {
        transform: shape.lift ? "translate(" + dx + "px," + shape.y + "px) scale(" + shape.lift + ")" : "translateX(" + dx + "px)",
        opacity: clamp(alpha, 0, 1),
        filter: blur > 0.25 ? "blur(" + blur + "px)" : "none"
      };
      let anim = this.ink.get(el);
      if (!anim) {
        anim = el.animate([frame2, frame2], { duration: 1e3, fill: "both" });
        anim.pause();
        anim.currentTime = 0;
        this.ink.set(el, anim);
      } else anim.effect.setKeyframes([frame2, frame2]);
    }
    // A pressed action can already touch its neighbour at pointerup. The
    // measured toolbar path starts at rest, so blend in from that live pose.
    carry(shapes, time) {
      if (this.phase === "pull" || !this.departing?.some((s) => s.face)) return 0;
      const joined = this.departing.some((s) => s.joined);
      const held = 1 - (joined ? smooth(0, 146, time) ** 2 : smooth(0, 115, time));
      if (!held) return 0;
      for (const { item, face, index } of this.departing || []) {
        if (!face) continue;
        const shape = shapes.at(index);
        if (!shape) continue;
        const [sx, , , sy, tx, ty] = face;
        const inset = item.inset + item.w * (1 - sx) / 2 + (this.rtl ? tx : -tx);
        shape.w = mix(shape.w, item.w * sx, held);
        shape.h = mix(shape.h, item.h * sy, held);
        shape.inset = mix(shape.inset, inset, held);
        shape.y = ty * held;
        shape.lift = [mix(1, sx, held), mix(1, sy, held)];
      }
      return held;
    }
    sample(time) {
      this.elapsed = time;
      const many = this.many, one = this.single;
      if (!many?.length || !one?.length) return;
      if (this.phase === "swap") {
        const t = smooth(0, 260, time);
        const next = t > 0.5;
        const active4 = next ? one : many;
        const other = next ? many : one;
        const f = next ? 1 - t : t;
        for (const el of other) this.label(el, el, 0, 0);
        const shapes2 = active4.map((a, i) => {
          const b = other[i + other.length - active4.length] || other[0];
          const s = { inset: mix(a.inset, b.inset, f), w: mix(a.w, b.w, f), h: mix(a.h, b.h, f) };
          this.label(a, s, 1 - 2 * f, 12 * f);
          return s;
        });
        this.paint(shapes2);
        return;
      }
      const pose = toolbarPose(this.phase, time, this.fraction);
      if (this.keep) {
        const t = smooth(0, 159, time);
        for (const k of ["w", "h", "inset"])
          pose.primary[k] = mix(this.keep.primary[k], pose.primary[k], t);
        for (const k of ["reach", "lobeWidth", "lobeHeight", "pair", "pairBlur", "solo", "soloBlur"])
          pose[k] = mix(this.keep[k], pose[k], t);
      }
      this.lastPose = pose;
      const shapes = toolbarRects(pose, many, one);
      const held = this.carry(shapes, time);
      const main = shapes.at(-1);
      for (let i = 0; i < many.length; i++) {
        const extra = i < many.length - 1;
        const alpha = pose.pair * (extra ? smooth(0, 42, pose.lobeHeight) : 1);
        this.label(many[i], shapes[i], alpha, pose.pairBlur + (extra ? 1.6 * (1 - alpha) : 0));
      }
      this.label(one[0], main, pose.solo, pose.soloBlur);
      const radius = this.spacing * toolbarSpacing(this.phase, time, this.fraction);
      pose.spacing = this.keep ? mix(this.keep.spacing, radius, smooth(0, 159, time)) : radius;
      if (held) pose.spacing = mix(pose.spacing, this.spacing, held);
      this.paint(shapes, pose.spacing);
    }
    // Once the lobes have separated, let their own lenses and shadows
    // take over during the settling motion. The caption keeps its trajectory.
    transfer(amount) {
      if (!amount && !this.returning) return;
      if (!this.returning)
        this.returning = buttons(this.active).map(glassFor).filter(Boolean).map(materialFade);
      for (const fade2 of this.returning) fade2(amount || 1);
      this.material.fade(1 - amount);
      if (!amount) this.returning = null;
    }
    paint(controls, spacing = this.spacing) {
      const items = controls.filter((s) => s.w > 0.5 && s.h > 0.5);
      if (!items.length) return;
      const gap = 2 + Math.ceil(items.length < 2 ? 0 : items.length === 2 ? spacing / 2 : spacing);
      const pad2 = gap - Math.floor(Math.min(...items.map((s) => s.inset)));
      const w = Math.ceil(Math.max(...items.map((s) => s.inset + s.w))) + pad2 + gap;
      const h = 2 * (Math.ceil(Math.max(...items.map((s) => s.h * (s.scaleY || 1) / 2 + Math.abs(s.y || 0)))) + gap);
      const shapes = items.map((s) => ({
        x: this.rtl ? pad2 + s.inset : w - pad2 - s.inset - s.w,
        y: (h - s.h) / 2 + (s.y || 0),
        w: s.w,
        h: s.h,
        r: s.h * 0.5,
        matrix: s.scaleY && s.scaleY !== 1 ? [1, 0, 0, s.scaleY, 0, 0] : void 0
      }));
      const duration = toolbarDuration[this.phase] || 260;
      const amount = Number.isFinite(duration) ? smooth(duration - 88, duration, this.elapsed) : 0;
      this.transfer(amount);
      this.host.dataset.lgComposing = amount ? "returning" : "";
      this.lens.hidden = false;
      this.lens.style.insetInlineEnd = -pad2 + "px";
      this.lens.style.width = w + "px";
      this.lens.style.height = h + "px";
      this.material.render(
        w,
        h,
        shapes,
        this.unit,
        {
          ...buttonMaterial,
          dark: this.dark,
          spacing,
          bezelWidth: buttonMaterial.bezel,
          smoothing: defaults.cornerSmoothing
        },
        true
      );
      const fade2 = 1 - smooth(36, 226, this.elapsed);
      const lit = fade2 && this.departing?.find((s) => s.glass?.focus[2] && items.includes(controls.at(s.index)));
      if (lit) {
        const shape = shapes[items.indexOf(controls.at(lit.index))];
        const contact = this.contact ??= projectContact(this.material.root);
        contact.draw(lit.glass, shape, fade2, this.material);
      } else if (this.contact) this.contact.layer.style.opacity = 0;
    }
    destroy() {
      if (this.dead) return;
      this.restoreFocus = false;
      this.finish();
      this.observe.disconnect();
      super.destroy();
    }
  };

  // src/control-light.js
  var current = /* @__PURE__ */ new WeakMap();
  var handled = /* @__PURE__ */ new WeakSet();
  function bindControlLight(root, signal, target = root, peak) {
    function start(event) {
      const key = event.type === "keydown" ? event.key : null;
      if (key ? event.repeat || ![" ", "Enter"].includes(key) : !event.isPrimary || event.button !== 0)
        return;
      if (handled.has(event) || event.target.closest(":disabled,[aria-disabled=true],[inert],[data-glass-ignore]"))
        return;
      const node = typeof target === "function" ? target(event.target) : target;
      if (!node || node.matches(":disabled,[aria-disabled=true]") || node.querySelector(":scope > [data-glass-interactive]"))
        return;
      if (key && event.target.matches(
        "textarea,[contenteditable],input:not([type=checkbox],[type=range],[type=button])"
      ))
        return;
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      handled.add(event);
      current.get(node)?.abort();
      const contact = new AbortController();
      current.set(node, contact);
      const end = () => contact.abort();
      const lifetime = AbortSignal.any([signal, contact.signal]);
      const reduced = matchMedia("(prefers-reduced-motion: reduce)");
      const diameter = controlDiameter(scaleOf(node));
      const lamp = new PanelLight(node, lifetime, reduced, {
        highlightRadius: 1.5 * diameter,
        dragHighlightRadius: 3 * diameter,
        glass: { peak }
      });
      const ownStyle = !node.hasAttribute("style");
      lamp.control = true;
      lamp.onEnd = end;
      lifetime.addEventListener(
        "abort",
        () => {
          current.delete(node);
          if (ownStyle && !node.style.length && node.hasAttribute("style")) node.removeAttribute("style");
        },
        { once: true }
      );
      const point = (x2, y2) => [
        Math.max(rect.left, Math.min(rect.right, x2)),
        Math.max(rect.top, Math.min(rect.bottom, y2))
      ];
      const [x, y] = key ? [rect.left + rect.width / 2, rect.top + rect.height / 2] : point(event.clientX, event.clientY);
      lamp.press(x, y);
      const listen = { signal: lifetime, capture: true, passive: true };
      const release = (e) => {
        if (!lamp.held || (key ? e.key !== key : e.pointerId !== event.pointerId)) return;
        lamp.release(e.type !== "pointerup" && e.type !== "keyup");
      };
      if (key) {
        window.addEventListener("keyup", release, listen);
        event.target.addEventListener("blur", end, listen);
      } else {
        window.addEventListener(
          "pointermove",
          (e) => {
            if (lamp.held && e.pointerId === event.pointerId)
              lamp.move(...point(e.clientX, e.clientY), e.getCoalescedEvents?.());
          },
          listen
        );
        for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
          window.addEventListener(type, release, listen);
      }
      window.addEventListener("blur", end, { signal: lifetime });
      document.addEventListener(
        "visibilitychange",
        () => {
          if (document.hidden) end();
        },
        listen
      );
    }
    for (const type of ["pointerdown", "keydown"])
      root.addEventListener(type, start, { signal, passive: true });
  }

  // src/droplet-optics.js
  function selectorScale(offset, width, lift, segment = false) {
    if (segment) return 1;
    const distance = 2 * Math.abs(offset) / width;
    return 1 + 0.155 * lift * (1 - smooth(0.38, 1, distance));
  }
  function capSample(u, phase, segment) {
    const pull = segment ? u < 0.2 ? 0.35 - u : Math.max(0, 0.5 - u) ** 2 / 0.6 : 0.32 * Math.max(0, 1 - u / 0.345) ** 2;
    return pull * (1 + 0.105 * phase);
  }
  function railBend(rail, phase, segment) {
    if (rail >= 1) return () => 0;
    const inset = rail * (segment ? 0.18 : 0.112);
    const hit = 1 - rail + inset;
    const fringe = phase * (segment ? 9e-3 : 0.015);
    return (u) => {
      const folded = segment ? 0 : (0.19 + phase * 0.032) * (1 - smooth(0.01, 0.105, u));
      const entry = smooth(0, hit * 0.68, u);
      const core = 1 - smooth(hit, hit + 0.115, u);
      return folded - (inset + fringe) * entry * core;
    };
  }
  function segmentRay(w, h, channel, moving, rail) {
    const r = Math.min(w, h) / 2;
    const phase = 1 - channel;
    const bend2 = railBend(rail, phase, true);
    const ray = (out, x, y, d, nx, ny) => {
      const u = clamp(d / r, 0, 1);
      const side = smooth(0.3, 0.78, Math.abs(nx));
      const edge = rail - Math.abs(y - h / 2) / r;
      const lateral = moving ? capSample(u, phase, true) : 0;
      const arc = bend2(u);
      out.dx = 255 * nx * (moving ? lateral * side * smooth(0, 0.32, edge) : arc * 0.5);
      out.dy = 255 * ny * mix(arc, lateral, side * smooth(0.18, 0.47, edge));
    };
    return { ray, amount: r / 2 };
  }
  function switchRay(w, h, channel) {
    const r = Math.min(w, h) / 2;
    const amount = 0.5 * r, slope = 127.5 / amount;
    const power = 1.58 * (1 + 0.31 * (1 - channel));
    const reach = 0.24 * r;
    const ray = (out, x, y, d, nx, ny) => {
      const u = clamp(d / r, 0, 1);
      const taper = Math.min(1, u / 0.4);
      const edge = r * u * -Math.expm1(-power * (1 - u) ** 3);
      const center2 = 0.095 * taper * (2 - taper);
      out.dx = -slope * (reach * Math.tanh((x - w / 2) * center2 / reach) + nx * edge);
      out.dy = -slope * ((y - h / 2) * center2 + ny * edge);
    };
    return { ray, amount };
  }
  function sliderRay(w, h, channel) {
    const r = Math.min(w, h) / 2;
    const amount = r / 2;
    const slope = 127.5 / amount;
    const power = 0.53 * (1 + 0.27 * (1 - channel));
    const flare = 0.69 + 0.075 * (channel - 1);
    const ray = (out, x, y, d, nx) => {
      const q = clamp(1 - d / r, 0, 1);
      const cap2 = power * r * q * nx * nx * smooth(0.49, 1, q);
      const dy = y - h / 2;
      const shoulder = smooth(0.2, 0.5, Math.abs(dy) / r);
      const inset = 0.16 * dy * shoulder * (1 - nx * nx) * Math.min(1, 4 * (1 - q));
      const depth = 1 - q;
      const falloff2 = Math.max(0, 1 - depth / 0.42);
      const roll = 0.65 + 0.35 * smooth(0, 0.045, depth);
      const spread = flare * falloff2 ** 3 * roll * smooth(0.4, 0.93, Math.abs(nx));
      out.dx = slope * nx * cap2 * 0.62;
      out.dy = slope * (dy * spread - inset);
    };
    return { ray, amount };
  }
  function dropletRay(kind, w, h, channel, moving = false, rail = kind === "tab" ? 0.865 : 2 / 3) {
    if (kind === "slider") return sliderRay(w, h, channel);
    if (kind === "switch") return switchRay(w, h, channel);
    if (kind === "segment") return segmentRay(w, h, channel, moving, rail);
    const r = Math.min(w, h) / 2;
    const phase = 1 - channel;
    const bend2 = railBend(rail, phase, false);
    const ray = (out, x, y, d, nx, ny) => {
      const u = clamp(d / r, 0, 1);
      const arc = bend2(u);
      const side = moving ? smooth(0.27, 0.7, Math.abs(nx)) : 0;
      const lateral = capSample(u, phase, false);
      const line = rail - Math.abs(y - h / 2) / r;
      out.dx = 255 * nx * mix(arc, lateral, side);
      out.dy = 255 * ny * mix(arc, lateral, side * smooth(0.14, 0.32, line));
    };
    return { ray, amount: r / 2 };
  }
  function restingRay(kind, w, h, rw, rh, channel, rail) {
    const { ray } = dropletRay(kind, rw, rh, channel, false, rail);
    const sx = rw / w, sy = rh / h, r = Math.min(rw, rh) / 2;
    const scale = Math.min(rw, rh) / Math.min(w, h);
    return (out, x, y) => {
      const { d, nx, ny } = sampleField(out, x * sx, y * sy, rw, rh, r);
      ray(out, x * sx, y * sy, d, nx, ny);
      out.dx *= scale / sx;
      out.dy *= scale / sy;
    };
  }
  function dropletLens(backdrop, node, rim2, kind, w, h, rw, rh, unit, plateHeight, trackHeight) {
    const radius = Math.min(w, h) / 2;
    const lens = autoLens();
    const restRatio = rh * w / (rw * h);
    const selector = kind === "tab" || kind === "segment";
    const rail = selector ? plateHeight / h : 0;
    const restRail = selector ? trackHeight / rh : 0;
    const alternate = lens === "svg" && (selector || Math.abs(restRatio - 1) * radius > 0.5) ? [] : null;
    const moving = lens === "svg" && selector ? [] : null;
    const maps = [];
    let scale;
    for (let channel = 0; channel < 3; channel++) {
      const { ray, amount } = dropletRay(kind, w, h, channel, false, rail);
      scale = amount;
      if (moving) {
        moving.push(
          makeMaps(w, h, radius, radius, devicePixelRatio, true, 2, false, {
            vectorOnly: true,
            ray: dropletRay(kind, w, h, channel, true, rail).ray,
            key: "crossing-" + kind + "-" + channel + "-" + rail
          }).vector
        );
      }
      if (alternate) {
        alternate.push(
          makeMaps(w, h, radius, radius, Math.min(1, devicePixelRatio), true, 2, false, {
            vectorOnly: true,
            ray: restingRay(kind, w, h, rw, rh, channel, restRail),
            key: [kind, channel, rw, rh, restRail].join("-")
          }).vector
        );
      }
      maps.push(
        makeMaps(w, h, radius, radius, devicePixelRatio, true, 2, selector && channel === 1, {
          ...rimMetrics(unit),
          vectorOnly: channel !== 1,
          ray,
          droplet: kind !== "tab",
          coreStart: selector && channel === 1 ? kind === "tab" ? 0.27 : 0.45 : void 0,
          key: kind + "-" + channel + "-" + rail
        })
      );
    }
    backdrop(
      lens,
      maps.map((map) => map.vector),
      scale,
      0,
      // The selection tint is already the authored ink colour.
      selector ? 1 : 1.06,
      w,
      h
    );
    if (lens === "svg" && selector) {
      backdrop.softenRim(maps[1].frost, 0.72 / Math.max(1, devicePixelRatio));
    } else if (lens === "svg" && (kind === "slider" || devicePixelRatio > 1)) {
      const ratio = Math.max(1, devicePixelRatio);
      const sigma = kind === "slider" ? Math.min(0.64, 0.87 / ratio) : 0.54 / ratio;
      backdrop.pane.style.backdropFilter += " blur(" + sigma.toFixed(3) + "px)";
    }
    const bend2 = backdrop.alternate(alternate, moving);
    rim2.style.maskImage = 'url("' + maps[1].mask + '")';
    return (p, gap = 0, ratio = rail) => {
      const sx = p + (1 - p) * (rw / w), sy = p + (1 - p) * (rh / h);
      const r = Math.min(w * sx, h * sy) / 2;
      const curve = (r / sx).toFixed(3) + "px / " + (r / sy).toFixed(3) + "px";
      node.style.borderRadius = curve;
      if (node !== rim2.parentElement) rim2.style.borderRadius = curve;
      const shrink = selector ? clamp((ratio - rail) / (restRail - rail), 0, 1) : alternate ? clamp((sy / sx - 1) / (restRatio - 1), 0, 1) : 0;
      const crossing = kind === "segment" ? smooth(0.57, 0.98, gap / radius) : smooth(0.1, 0.72, gap / radius);
      bend2?.(shrink, moving ? crossing : 0);
      backdrop.gain(smooth(0, 0.38, p));
    };
  }

  // src/tab-flex.js
  function colorInk(button, tabs, hdr) {
    const undo = mountInk(button, false, true, hdr);
    const plane = undo.plane;
    if (!plane) return { undo };
    const coat = document.createElement("span");
    const spot = document.createElement("span");
    coat.dataset.lgGlyph = spot.dataset.lgGlyph = "";
    coat.style.cssText = "position:absolute;inset:0;background:currentColor;pointer-events:none";
    spot.style.cssText = "position:absolute;left:50%;top:50%;pointer-events:none";
    spot.style.width = tabs.w + "px";
    spot.style.height = tabs.h + "px";
    if (hdr) {
      plane.style.setProperty("--lg-ink-lit", "white");
      coat.style.mixBlendMode = "multiply";
    } else plane.style.backgroundImage = "none";
    coat.append(spot);
    plane.append(coat);
    return { undo, coat, spot };
  }
  var TabFlex = class {
    constructor(tabs) {
      this.tabs = tabs;
      this.state = new PressMotion();
      this.pull = [0, 0];
      this.ink = [];
      this.effects = [];
    }
    resize(width, height) {
      if (this.ink.length) this.clearInk();
      this.size = { width, height };
      this.amount = 0.054 / (0.14 + 0.06 * Math.min(width, height) / Math.max(width, height));
    }
    move(event) {
      const r = this.tabs.host.getBoundingClientRect();
      const dy = event.clientY - this.tabs.startY;
      this.pull = pullVector(
        event.clientX - clamp(event.clientX, r.left, r.right),
        dy - clamp(dy, -3, 3),
        r.height
      );
    }
    step(held, dt) {
      if (this.tabs.pointer === void 0) this.pull = [0, 0];
      return this.state.step(held, dt, ...this.pull, this.size);
    }
    get matrix() {
      const { width, height } = this.size;
      return this.fitSearch(this.state.matrix(width, height, this.amount), this.state.pressure.x);
    }
    // Keep the centres of the outer arcs together at full lift, including
    // on a wide rail whose end travels less to avoid the Search accessory.
    heldWidth(height, span) {
      const { width: w, height: h } = this.size;
      const [a, , , d] = this.fitSearch(deformation(1, 0, 0, w, h, this.amount), 1);
      this.heldHeight = d * h;
      return height + Math.max(0, a * (w - span) - this.heldHeight);
    }
    fitSearch(m, pressure) {
      const { width, height } = this.size;
      if (!this.tabs.hasSearch) return m;
      const normal = 4.25 * height;
      m[0] -= 0.054 * pressure * Math.max(0, 1 - normal / width);
      const dir = this.tabs.rtl ? -1 : 1;
      const extra = (m[0] - 1) * width / 2 + dir * m[4] - 0.027 * normal;
      if (extra > 0) {
        const softness = 0.02 * height;
        const correction = extra - softness * Math.log1p(extra / softness);
        m[0] -= correction / width;
        m[4] -= dir * correction / 2;
      }
      return m;
    }
    clearInk() {
      for (const { undo } of this.ink) undo();
      this.ink = [];
      this.inkIndex = void 0;
      this.tabs.host.removeAttribute("data-lg-lens-ink");
    }
    clear() {
      this.clearInk();
      for (const { animation } of this.effects) animation.cancel();
      this.effects = [];
      if (this.last) this.tabs.host.style.removeProperty("--lg-rail-transform");
      this.last = "";
      if (this.plate) this.plate.style.transform = "";
      this.plate = null;
    }
    paint(level, relative) {
      const tabs = this.tabs;
      if (tabs.motion.matches || !level && !this.state.all.some((s) => s.x || s.v)) {
        this.clear();
        return [relative, 0];
      }
      const [a, , , d, x, y] = tabs.segment ? [1, 0, 0, 1, 0, 0] : this.matrix;
      this.scaleY = d;
      const matrix = "matrix(" + [a, 0, 0, d, x, y].join(",") + ")";
      const plate = tabs.underlay || tabs.plate?.root;
      const n = tabs.buttons.length;
      if (!tabs.segment && (matrix !== this.last || plate !== this.plate)) {
        this.plate = plate;
        if (plate) plate.style.transform = matrix;
        tabs.host.style.setProperty("--lg-rail-transform", matrix);
        this.last = matrix;
      }
      tabs.buttons.forEach((button, i) => {
        const lane = (i + 0.5 - n / 2) * tabs.pitch * (tabs.rtl ? -1 : 1);
        const scale = selectorScale(a * (lane - relative), tabs.w, level, tabs.segment);
        const sx = a * scale, sy = d * scale;
        const tx = x + (a - 1) * lane;
        const transform = "matrix(" + [sx, 0, 0, sy, tx, y].join(",") + ")";
        const current2 = this.effects[i];
        const laneX = a * lane + x;
        if (current2?.transform === transform) {
          current2.laneX = laneX;
          return;
        }
        const frame2 = { transform };
        if (current2) {
          current2.animation.effect.setKeyframes([frame2, frame2]);
          Object.assign(current2, { transform, laneX, sx, sy });
        } else {
          const animation = button.animate([frame2, frame2], {
            duration: 1,
            fill: "both",
            composite: "add"
          });
          animation.pause();
          this.effects[i] = { animation, transform, laneX, sx, sy };
        }
      });
      return [a * relative + x, y];
    }
    syncInkColors() {
      const { host, buttons: buttons2, marked } = this.tabs;
      const active4 = buttons2[marked];
      const idle = buttons2.find((b) => b !== active4 && !disabled(b));
      const selected = getComputedStyle(active4).color;
      const normal = getComputedStyle(idle || host).color;
      this.ink.forEach(({ coat, spot }, index) => {
        if (!spot) return;
        coat.style.backgroundColor = index === marked ? normal : "currentColor";
        spot.style.backgroundColor = selected;
      });
      this.inkIndex = marked;
    }
    paintInk(level, sx, sy, offset, dy) {
      const tabs = this.tabs;
      if (!level && tabs.pointer === void 0 || tabs.contrast.matches || tabs.motion.matches) {
        if (this.ink.length) this.clearInk();
        return;
      }
      const hdr = !tabs.segment && tabs.media.matches && tabs.peak > 1;
      if (this.ink.length && this.hdr !== hdr) this.clearInk();
      if (!this.ink.length) {
        this.hdr = hdr;
        tabs.host.setAttribute("data-lg-lens-ink", "");
        this.ink = tabs.buttons.map((button) => colorInk(button, tabs, hdr));
        if (document.fonts?.status === "loading") {
          const initial = this.ink;
          document.fonts.ready.then(() => {
            if (this.ink !== initial || tabs.dead) return;
            this.clearInk();
            tabs.paint();
          });
        }
      }
      if (this.inkIndex !== tabs.marked) this.syncInkColors();
      const gain2 = hdr ? clamp((Math.pow(1 + (tabs.peak - 1) * level, 1 / 2.4) - 1) / (Math.pow(8, 1 / 2.4) - 1), 0, 1) : 0;
      const folding = tabs.bar && parseFloat(tabs.lens.style.translate);
      this.ink.forEach(({ undo, spot }, i) => {
        const plane = undo.plane;
        if (!plane) return;
        const label = this.effects[i];
        const ax = label?.sx ?? 1, ay = label?.sy ?? 1;
        const lane = (i + 0.5 - tabs.buttons.length / 2) * (tabs.rtl ? -1 : 1);
        let x = offset - (label?.laneX ?? lane * tabs.pitch);
        let y = dy;
        if (folding) {
          const [tx, ty] = tabs.buttons[i].style.translate.split(" ").map(parseFloat);
          x += folding - tx + lane * (tabs.pitch - tabs.slot);
          y -= ty || 0;
        }
        spot.style.transform = "translate(-50%, -50%) translate(" + x / ax + "px," + y / ay + "px) scale(" + sx / ax + "," + sy / ay + ")";
        spot.style.borderRadius = tabs.lens.style.borderRadius;
        if (tabs.segment) spot.style.opacity = clamp(1.5 * level, 0, 1);
        if (hdr) {
          const cx = parseFloat(plane.style.width) / 2 + x / ax;
          const cy = parseFloat(plane.style.height) / 2 + y / ay;
          plane.style.setProperty(
            "--lg-ink-field",
            radial(lightPosition(214, cx, cy, ax, ay), gain2, true)
          );
        }
      });
    }
  };

  // src/droplet.js
  var liftTimeScale = 1.5;
  function sliderFill(position2, travel, cap2) {
    const t = clamp(position2, 0, 1);
    const span = Math.min(travel / 2, 3 * cap2);
    if (!span || t === 0 || t === 1) return t;
    const edge = Math.max(0, 1 - Math.min(t, 1 - t) * travel / span);
    const shift = Math.sign(t - 0.5) * cap2 * edge ** 2;
    return (cap2 + t * travel + shift) / (travel + 2 * cap2);
  }
  var SliderPull = class {
    spring = new Spring();
    target = 0;
    start(clientX, shell, travel, position2, direction) {
      this.clear();
      this.node = shell.parentElement?.matches(".lg-slider-row") ? shell.parentElement : shell;
      const r = shell.getBoundingClientRect();
      this.width = this.node.offsetWidth || 1;
      this.height = shell.offsetHeight || 1;
      this.scale = r.width / shell.offsetWidth || 1;
      const half = (r.width - travel * this.scale) / 2;
      const center2 = r.left + r.width / 2 + (position2 - 0.5) * travel * direction * this.scale;
      const grab = Math.abs(clientX - center2) <= half ? clientX - center2 : 0;
      this.left = Math.min(clientX, r.left + half + grab);
      this.right = Math.max(clientX, r.right - half + grab);
    }
    move(clientX) {
      const dx = (clientX - clamp(clientX, this.left, this.right)) / this.scale;
      this.target = 0.29 * this.height * pullVector(dx, 0, this.height)[0];
    }
    step(held, dt) {
      if (!held) this.target = 0;
      if (!this.target && !this.animation) return false;
      const extra = this.spring.step(this.target, dt, ...held ? contactTiming.follow : [19, 0.68]);
      if (!this.target && extra === 0 && !this.spring.v) {
        this.clear();
        return false;
      }
      const side = Math.sign(this.target ? extra || this.target : this.side || extra);
      this.side = side;
      const stretch = extra * side;
      const sx = 1 + stretch / this.width;
      const sy = 1 - 0.12 * Math.tanh(stretch / this.height);
      const frame2 = { transform: "matrix(" + [sx, 0, 0, sy, extra / 2, 0].join(",") + ")" };
      if (!this.animation) {
        this.animation = this.node.animate([frame2, frame2], {
          duration: 1,
          fill: "both",
          composite: "add"
        });
        this.animation.pause();
      } else this.animation.effect.setKeyframes([frame2, frame2]);
      return extra !== this.target || !!this.spring.v;
    }
    clear() {
      this.animation?.cancel();
      this.animation = null;
      this.target = this.side = 0;
      this.spring.reset();
    }
  };
  var Droplet = class {
    constructor(wide = false, gain2 = 1) {
      this.gain = gain2;
      this.fast = new Spring();
      this.slow = new Spring();
      this.wide = wide;
    }
    reset(strain = 0, velocity = 0) {
      this.fast.reset(strain);
      this.fast.v = velocity;
      this.slow.reset();
    }
    move(delta, dt, held) {
      if (dt <= 0) return;
      const speed = delta / dt;
      if (!held) {
        const omega = this.wide ? 17.5 : 25;
        const damping = this.wide ? 0.41 : 0.76;
        this.fast.step(this.wide ? 45e-6 * speed : 0, dt, omega, damping);
        this.slow.step(0, dt, omega, damping);
      } else if (this.wide) {
        this.fast.step(259e-6 * speed, dt, 12.45, 0.405);
        this.slow.step(-283e-6 * speed, dt, 5.68, 0.755);
      } else {
        this.fast.step(17e-5 * speed, dt, 12.78, 0.386);
        this.slow.step(-13e-5 * speed, dt, 5.54, 0.663);
      }
    }
    get x() {
      return this.fast.x + this.slow.x;
    }
    get velocity() {
      return this.fast.v + this.slow.v;
    }
    get moving() {
      return !!(this.fast.x || this.fast.v || this.slow.x || this.slow.v);
    }
    get strain() {
      const x = this.x * this.gain;
      const speed = this.velocity * this.gain;
      const amplitude = Math.hypot(x, speed / (this.wide ? 12.45 : 12.78));
      const extra = amplitude - 0.05;
      if (extra <= 0) return x;
      return x / amplitude * (0.05 + extra / (1 + extra / 0.072));
    }
  };
  var SwitchTint = class extends Spring {
    constructor(on) {
      super(+on);
      this.target = +on;
    }
    preview(position2) {
      if (position2 <= 0 || position2 >= 1) this.target = +(position2 >= 1);
    }
    advance(dt) {
      this.step(this.target, dt, 44, 0.84);
    }
    get pulse() {
      return Math.min(1, Math.abs(this.v) / 17);
    }
    get moving() {
      return this.x !== this.target || this.v !== 0;
    }
  };

  // src/tabs.js
  var selectorGeometry = Object.freeze({ bar: 64, rest: 56, held: 78 });
  function tabGeometry(w, h, count, bar = false) {
    const slot = w / count;
    const inset = bar ? Math.min(10 * h / 62, 0.04 * w) : 0;
    const pitch = Math.min(
      (w - 2 * inset) / count,
      count > 1 ? Math.max(slot / 2, (w - h) / (count - 1)) : w
    );
    const height = selectorGeometry.rest * h / selectorGeometry.bar;
    const width = Math.max(1, w - (count - 1) * pitch - (h - height));
    return { pitch, width, height };
  }
  var GlassTabs = class {
    constructor(host, { selected = 0, peak = 2.4, activateOnSelect = false, glass = true } = {}) {
      const children = Array.from(host.children).filter(
        (el) => !el.matches("[data-liquid-glass],[data-glass-light]")
      );
      const buttons2 = this.buttons = children.filter((el) => el.matches("button"));
      if (!buttons2.length || buttons2.length !== children.length)
        throw TypeError("Use equally spaced button children");
      if (!Number.isInteger(selected) || !buttons2[selected]) throw RangeError("Invalid selection");
      this.host = host;
      this.clock = clockFor(host);
      this.panes = buttons2.map((b) => {
        const id2 = b.getAttribute("aria-controls");
        return id2 ? host.getRootNode().getElementById?.(id2) : null;
      });
      this.selected = selected;
      this.peak = clamp(peak, 1, 4);
      this.rate = 1;
      this.position = new Spring(selected);
      this.vertical = new Spring();
      this.pressure = new Spring();
      this.bar = host.hasAttribute("data-lg-rail");
      this.droplet = new Droplet(true, this.bar ? 1.68 : 1);
      this.flex = new TabFlex(this);
      this.contrast = matchMedia("(prefers-contrast: more), (forced-colors: active)");
      this.holdUntil = 0;
      this.sliding = false;
      this.events = new AbortController();
      const { signal } = this.events;
      this.segment = host.classList.contains("lg-segment");
      if (!this.segment) bindControlLight(host, signal, host, peak);
      this.media = matchMedia("(dynamic-range: high)");
      this.motion = matchMedia("(prefers-reduced-motion: reduce)");
      this.restore = [];
      this.hadStyle = host.hasAttribute("style");
      const padding = host.style.getPropertyValue("--lg-tab-padding");
      this.restore.push(() => {
        if (this.padding && host.style.getPropertyValue("--lg-tab-padding") === this.padding)
          host.style.setProperty("--lg-tab-padding", padding);
      });
      if (glass && !glassFor(host)) {
        this.plate = new LiquidGlass(host, {
          variant: "regular",
          bezel: 14,
          blur: 13,
          saturation: 1.38,
          refraction: 19,
          shine: 0.61,
          peak,
          ...glass === true ? {} : glass,
          interactive: false
        });
        this.plate.root.style.zIndex = "-2";
      }
      for (const pane of this.panes) if (pane) this.restore.push(restoreAttr(pane, "hidden"));
      this.showPane(selected);
      const set = (el, key, value) => {
        const old = el.style[key];
        el.style[key] = value;
        this.restore.push(() => {
          if (el.style[key] === value) el.style[key] = old;
        });
      };
      if (getComputedStyle(host).position === "static") set(host, "position", "relative");
      if (getComputedStyle(host).zIndex === "auto") set(host, "zIndex", "0");
      set(host, "touchAction", "pan-y");
      const make = (css) => {
        const s = document.createElement("span");
        s.style.cssText = "display:block;pointer-events:none;position:absolute;left:0;top:50%;border-radius:999px;" + css;
        s.setAttribute("aria-hidden", "true");
        host.append(s);
        return s;
      };
      this.inset = make("z-index:-1;background:#0508129e;");
      this.inset.dataset.glassInset = "";
      this.lens = make("z-index:3;opacity:0;box-shadow:0 4px 12px #05051130;");
      this.lens.dataset.glassSelector = "";
      this.backdrop = makeBackdrop(this.lens, true);
      this.backdrop.pane.style.background = "linear-gradient(#ffffff26,#ffffff0b,#ffffff20)";
      this.rim = make("z-index:4;opacity:0;mask-size:100% 100%");
      if (!this.segment) this.light = illumination(this.lens);
      const lift = (index) => {
        this.holdUntil = this.clock.now() + 76;
        this.needsLift = true;
        this.sliding = !this.position.settled(index);
      };
      let forwarded;
      const activate = (index) => {
        this.select(index);
        if (!activateOnSelect || disabled(buttons2[index])) return;
        forwarded = buttons2[index];
        try {
          forwarded.click();
        } finally {
          forwarded = void 0;
        }
      };
      buttons2.forEach((button, i) => {
        const old = button.getAttribute("aria-pressed");
        this.restore.push(
          () => old === null ? button.removeAttribute("aria-pressed") : button.setAttribute("aria-pressed", old)
        );
        button.addEventListener(
          "click",
          (e) => {
            if (e.detail === 0 && button !== forwarded && !disabled(button)) {
              lift(i);
              this.select(i);
            }
          },
          { signal }
        );
      });
      this.mark(selected);
      const nearest = (e, elastic = false) => {
        const anchored = this.anchorIndex?.(e);
        if (anchored != null) return anchored;
        const r = host.getBoundingClientRect();
        const [a, , , , x] = this.segment || !this.flex.size ? [1, 0, 0, 1, 0] : this.flex.matrix;
        const local = ((e.clientX - r.left) / r.width - 0.5) * host.clientWidth;
        const sign = this.rtl ? -1 : 1;
        let raw = (buttons2.length - 1) * 0.5 + sign * (local - x) / (a * this.pitch);
        if (this.pointer !== void 0) {
          const dx = e.clientX - this.startX;
          if (Math.abs(dx) <= 3) return this.startIndex;
          const travel = dx - Math.sign(dx) * 3;
          const offset = sign * travel * host.clientWidth / (r.width * a * this.pitch);
          const t = Math.min(1, 2 * Math.abs(offset));
          const origin = this.startIndex + offset;
          raw = origin + (raw - origin) * t * t * (3 - 2 * t);
        }
        const goal = clamp(raw, 0, buttons2.length - 1);
        if ((this.segment || this.bar) && elastic && !this.motion.matches) {
          const extra = Math.min(0.25, (this.bar ? 5.5 : 10) / Math.max(1, this.pitch));
          return goal + extra * Math.tanh(7 * (raw - goal));
        }
        return goal;
      };
      host.addEventListener(
        "pointerdown",
        (e) => {
          if (e.button !== 0 || !e.isPrimary || this.pointer !== void 0) return;
          const hit = buttons2.indexOf(e.target.closest("button"));
          const index = this.anchorIndex?.(e) ?? (hit < 0 ? Math.round(nearest(e)) : hit);
          if (disabled(buttons2[index])) return;
          host.setPointerCapture(e.pointerId);
          this.pointer = e.pointerId;
          this.flex.pull = [0, 0];
          this.startX = e.clientX;
          this.startY = e.clientY;
          this.startIndex = index;
          this.pullY = 0;
          lift(index);
          this.dragTo = index;
          this.mark(index);
          this.paint();
          this.wake();
        },
        { signal }
      );
      host.addEventListener(
        "pointermove",
        (e) => {
          if (e.pointerId !== this.pointer) return;
          if (Math.abs(e.clientX - this.startX) > 3) this.sliding = false;
          this.dragTo = nearest(e, true);
          if (!this.segment) this.flex.move(e);
          if (this.segment) this.pullY = Math.tanh((e.clientY - this.startY) / 72);
          this.mark(Math.round(this.dragTo));
          this.wake();
        },
        { signal }
      );
      host.addEventListener(
        "pointerup",
        (e) => {
          if (e.pointerId !== this.pointer) return;
          const next = Math.round(nearest(e));
          this.pointer = void 0;
          if (next !== this.startIndex) this.sliding = false;
          activate(next);
        },
        { signal }
      );
      const cancel = (e) => {
        if (this.pointer === void 0 || e.pointerId !== void 0 && e.pointerId !== this.pointer)
          return;
        this.pointer = void 0;
        this.holdUntil = 0;
        this.sliding = false;
        this.needsLift = false;
        this.mark(this.selected);
        this.wake();
      };
      host.addEventListener("pointercancel", cancel, { signal });
      host.addEventListener("lostpointercapture", cancel, { signal });
      window.addEventListener("blur", cancel, { signal });
      document.addEventListener(
        "visibilitychange",
        () => {
          if (document.hidden) cancel({});
        },
        { signal }
      );
      host.addEventListener(
        "keydown",
        (e) => {
          const i = buttons2.indexOf(e.target);
          if (i < 0) return;
          const dx = this.rtl ? -1 : 1;
          const next = { ArrowLeft: i - dx, ArrowRight: i + dx, Home: 0, End: buttons2.length - 1 }[e.key];
          if (next === void 0) return;
          e.preventDefault();
          let index = clamp(next, 0, buttons2.length - 1);
          const step = e.key === "Home" ? 1 : e.key === "End" ? -1 : next < i ? -1 : 1;
          while (buttons2[index] && disabled(buttons2[index])) index += step;
          if (!buttons2[index]) return;
          buttons2[index].focus();
          lift(index);
          activate(index);
        },
        { signal }
      );
      this.motion.addEventListener("change", () => this.wake(), { signal });
      this.media.addEventListener("change", () => this.refresh(), { signal });
      this.contrast.addEventListener("change", () => this.paint(), { signal });
      this.observer = new ResizeObserver(() => this.refresh());
      this.observer.observe(host);
      this.refresh();
    }
    mark(index) {
      if (disabled(this.buttons[index])) index = this.selected;
      if (this.marked === index) return;
      this.marked = index;
      this.buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(i === index)));
    }
    showPane(index) {
      this.panes.forEach((pane, i) => {
        if (pane) pane.hidden = index !== i;
      });
    }
    select(index, { silent = false } = {}) {
      if (this.dead) return;
      if (!Number.isInteger(index) || !this.buttons[index]) throw RangeError("Invalid selection");
      if (disabled(this.buttons[index])) index = this.selected;
      const changed = this.selected !== index;
      this.mark(index);
      this.selected = index;
      this.showPane(index);
      this.wake();
      if (changed && !silent)
        this.host.dispatchEvent(new CustomEvent("glassselect", { detail: { index }, bubbles: true }));
    }
    refresh() {
      const { clientWidth, clientHeight } = this.host;
      if (!clientWidth || !clientHeight || this.dead) return;
      const css = getComputedStyle(this.host);
      const w = pressLength(clientWidth, parseFloat(css.width));
      const h = pressLength(clientHeight, parseFloat(css.height));
      const { segment } = this;
      const u = h / selectorGeometry.bar;
      this.rtl = css.direction === "rtl";
      this.slot = w / this.buttons.length;
      this.flex.resize(w, h);
      const unit = h / 62;
      const caps = tabGeometry(w, h, this.buttons.length, this.bar);
      this.pitch = segment ? this.slot : caps.pitch;
      if (!segment && !this.bar && this.host.classList.contains("lg-tabs")) {
        const pad2 = Math.max(0, (w - this.buttons.length * this.pitch) / 2);
        if (pad2 > 0 || this.padding) {
          this.padding = pad2 + "px";
          this.host.style.setProperty("--lg-tab-padding", this.padding);
        }
      }
      const segmentUnit = h / 32;
      this.segmentUnit = segmentUnit;
      this.h = segment ? 48 * segmentUnit : this.bar ? 221 / 3 * unit : selectorGeometry.held * u;
      this.w = segment ? Math.round(this.slot + Math.min(24 * segmentUnit, this.slot * 0.48)) : this.flex.heldWidth(this.h, (this.buttons.length - 1) * this.pitch);
      this.restW = segment ? Math.max(1, this.slot - 4 * segmentUnit) : caps.width;
      this.restH = segment ? Math.max(1, h - 4 * segmentUnit) : caps.height;
      this.backdrop.pane.style.background = "transparent";
      this.rim.dataset.glassRim = "";
      const mapKey = [
        segment,
        this.w,
        this.h,
        this.restW,
        this.restH,
        h,
        this.flex.heldHeight,
        devicePixelRatio
      ].join("/");
      if (this.mapKey !== mapKey) {
        this.refract = dropletLens(
          this.backdrop,
          this.lens,
          this.rim,
          segment ? "segment" : "tab",
          this.w,
          this.h,
          this.restW,
          this.restH,
          segment ? segmentUnit : u,
          segment ? h : this.flex.heldHeight,
          h
        );
        this.mapKey = mapKey;
      }
      for (const el of [this.lens, this.rim]) {
        el.style.width = this.w + "px";
        el.style.height = this.h + "px";
      }
      this.rim.style.background = !segment && this.media.matches ? 'url("' + white4x + '") center/cover' : "white";
      this.inset.style.width = this.restW + "px";
      this.inset.style.height = this.restH + "px";
      this.paint();
    }
    paint() {
      if (!this.w) return;
      liftLayer(
        this.host,
        this.pointer !== void 0,
        this.needsLift || this.pressure.x || this.pressure.v
      );
      const p = clamp(this.pressure.x, 0, 1);
      const coverage = p * smooth(0.16, 0.45, p);
      const half = this.flex.size.width * 0.5;
      const relative = (this.position.x + 0.5 - this.buttons.length / 2) * this.pitch * (this.rtl ? -1 : 1);
      const [offset, shift] = this.flex.paint(p, relative);
      const x = half + offset;
      const stretch = this.motion.matches ? 0 : this.droplet.strain;
      const dy = this.segment ? this.vertical.x * p : 0;
      const wide = 1 + 0.82 * stretch - 0.077 * Math.abs(dy);
      const tall = 1 - stretch + 0.16 * Math.abs(dy);
      const sx = wide * (1 - (1 - p) * (1 - this.restW / this.w));
      const sy = tall * (1 - (1 - p) * (1 - this.restH / this.h));
      const y = "px,calc(-50% + " + (dy * 4 + shift) + "px))";
      this.inset.style.transform = "translate(" + (x - this.restW / 2) + y + (wide === 1 && tall === 1 ? "" : " scale(" + wide + "," + tall + ")");
      this.inset.style.opacity = this.segment ? clamp(1 - 1.3 * coverage, 0, 1) : 1 - coverage;
      this.lens.style.transform = this.rim.style.transform = "translate(" + (x - this.w / 2) + y + " scale(" + sx + "," + sy + ")";
      this.lens.style.opacity = coverage > 0 ? 1 : 0;
      this.backdrop.pane.style.opacity = coverage;
      this.lens.style.boxShadow = "0 4px 12px rgb(5 5 17 / " + 0.19 * coverage + ")";
      const gap = (this.buttons.length - 1) * this.pitch / 2 - Math.abs(relative);
      this.refract(p, gap, this.flex.size.height * (this.flex.scaleY ?? 1) / (this.h * sy));
      this.rim.style.opacity = coverage * (this.segment ? 0.51 : this.media.matches ? this.peak / 4 : 1);
      this.light?.paint(0.055 * coverage, false, 1);
      this.onPaint?.(x, p);
      this.flex.paintInk(coverage, sx, sy, offset, dy * 4);
    }
    wake() {
      if (this.dead) return;
      if (!this.w || this.motion.matches) {
        cancelAnimationFrame(this.frame);
        this.frame = 0;
        this.vertical.reset(0);
        this.droplet.reset();
        this.flex.state.reset();
        this.position.reset(this.pointer === void 0 ? this.selected : this.dragTo);
        this.pressure.reset(this.pointer === void 0 ? 0 : 1);
        this.needsLift = false;
        this.sliding = false;
        this.holdUntil = 0;
        this.paint();
        return;
      }
      if (!this.frame) {
        this.time = this.clock.now();
        this.frame = this.clock.frame((t) => this.tick(t));
      }
    }
    tick(t) {
      this.frame = 0;
      const elapsed = Math.max(0, t - this.time) / 1e3 * clamp(this.rate, 0.1, 2);
      const sliding = this.sliding;
      const dt = sliding ? Math.min(elapsed, 1 / 30) : elapsed;
      this.time = t;
      const tracking = this.pointer !== void 0 || sliding;
      const held = tracking || t < this.holdUntil || !!this.needsLift;
      const goal = this.pointer !== void 0 ? this.dragTo : this.selected;
      const flexing = !this.segment && this.flex.step(held, dt);
      if (this.pointer === void 0) this.pullY = 0;
      const pull = this.pullY || 0;
      if (this.segment) this.vertical.step(pull, dt, held ? 42 : 22, 0.83);
      this.pressure.step(
        +held,
        dt / liftTimeScale,
        this.segment ? held ? 47 : 38 : held ? 102 : 18,
        this.segment ? 0.82 : 1
      );
      if (this.pressure.x > 0.9) this.needsLift = false;
      const previous = this.position.x;
      if (sliding) {
        this.position.step(goal, dt, 30, 0.91);
        if (Math.abs(this.position.x - goal) < 3e-3 && Math.abs(this.position.v) < 0.45) {
          this.position.reset(goal);
          this.sliding = false;
        }
      } else this.position.step(goal, dt, held ? 51 : 25, held ? 0.9 : 0.73);
      const pitch = this.slot / (this.segment ? this.segmentUnit : 1);
      const dx = (this.position.x - previous) * pitch * (this.rtl ? -1 : 1);
      this.droplet.move(tracking ? dx : dx * clamp(this.pressure.x, 0, 1), dt, tracking);
      this.paint();
      if (flexing || this.droplet.moving || this.position.x !== goal || this.position.v || this.segment && (this.vertical.v || this.vertical.x !== pull) || this.pressure.x !== +held || this.pressure.v || held && this.pointer === void 0)
        this.frame = this.clock.frame((now) => this.tick(now));
    }
    destroy() {
      if (this.dead) return;
      this.dead = true;
      if (this.pointer !== void 0 && this.host.hasPointerCapture(this.pointer))
        this.host.releasePointerCapture(this.pointer);
      this.events.abort();
      cancelAnimationFrame(this.frame);
      this.observer.disconnect();
      liftLayer(this.host, false);
      this.flex.clear();
      this.lens.remove();
      this.rim.remove();
      this.inset.remove();
      this.restore.forEach((fn) => fn());
      this.plate?.destroy();
      if (!this.hadStyle && !this.host.style.length && this.host.hasAttribute("style"))
        this.host.removeAttribute("style");
    }
  };

  // src/tab-material.js
  function tabNeck(width, unit, [sx, , , sy, tx, ty], rtl = false) {
    const dir = rtl ? -1 : 1;
    const a = 32 * unit * sy, b = 32 * unit;
    const left = width * (1 + sx) / 2 + tx * dir - a;
    const right = width + 8 * unit + b;
    const span = Math.hypot(right - left, ty);
    const radius = 1.42 * unit;
    if (span >= a + b + 2 * radius || span <= Math.abs(a - b)) return null;
    const along = (span ** 2 + (a - b) * (a + b + 2 * radius)) / (2 * span);
    const rise = Math.sqrt(Math.max(0, (a + radius) ** 2 - along ** 2));
    const half = rise - radius;
    if (half <= 0) return null;
    const x0 = along * a / (a + radius), y0 = rise * a / (a + radius);
    const x1 = span - (span - along) * b / (b + radius), y1 = rise * b / (b + radius);
    const pad2 = 2.5 * unit, w = x1 - x0 + 2 * pad2;
    const h = Math.max(y0, y1);
    const origin = x0 - pad2, cos = (right - left) / span, sin = -ty / span;
    const arc = `A${radius} ${radius} 0 0 0 `;
    return {
      half,
      w,
      h,
      matrix: [
        dir * cos,
        sin,
        -dir * sin,
        cos,
        rtl ? width - left - origin * cos : left + origin * cos,
        ty + origin * sin
      ],
      path: `M0 ${h - y0} H${pad2} ${arc}${w - pad2} ${h - y1} H${w} V${h + y1} H${w - pad2} ${arc}${pad2} ${h + y0} H0 Z`
    };
  }
  var TabMaterial = class {
    constructor(bar, glass) {
      this.bar = bar;
      this.glass = glass;
      if (bar.field) {
        const neck = document.createElement("span");
        neck.className = "lg-tab-neck";
        neck.setAttribute("aria-hidden", "true");
        neck.hidden = true;
        bar.rail.append(neck);
        this.neck = neck;
        bar.undo.push(() => neck.remove());
      }
    }
    clear() {
      if (this.neck) this.neck.hidden = true;
      this.bar.plate.style.removeProperty("--lg-rail-light");
      this.bar.plate.style.removeProperty("--lg-rail-x");
      this.pose = null;
    }
    paint(center2, level) {
      const { tabs, unit, railWidth, plate } = this.bar;
      if (!level || tabs.contrast.matches || tabs.motion.matches || !unit || this.bar.fold.x > 8e-3 || this.bar.searchLevel.x > 8e-3) {
        if (this.pose) this.clear();
        return;
      }
      const m = tabs.flex.matrix;
      const key = [...m, level, railWidth, unit, this.bar.rtl, this.glass.dark].join("/");
      const local = (center2 - railWidth / 2 - m[4]) / m[0] + railWidth / 2;
      plate.style.setProperty("--lg-rail-x", local + "px");
      plate.style.setProperty("--lg-rail-light", String(level * (this.glass.dark ? 1 : 1.65)));
      if (this.pose === key) return;
      this.pose = key;
      const n = this.neck;
      if (!n) return;
      const shape = tabNeck(railWidth, unit, m, this.bar.rtl);
      n.hidden = !shape;
      if (!shape) return;
      n.style.width = shape.w + "px";
      n.style.height = 2 * shape.h + "px";
      n.style.marginTop = -shape.h + "px";
      n.style.transform = "matrix(" + shape.matrix.join(",") + ")";
      n.style.clipPath = 'path("' + shape.path + '")';
      n.dataset.tone = this.glass.dark ? "dark" : "light";
    }
  };

  // src/clear-button.js
  function refreshClear(button, field, hasTokens = false) {
    const empty = !field.value && !hasTokens;
    const locked = field.matches(":disabled") || field.readOnly;
    const hidden = empty || locked;
    if (button.hidden !== hidden) button.hidden = hidden;
    if (button.disabled !== locked) button.disabled = locked;
    if (field.dir) {
      const dir = field.matches(":dir(rtl)") ? "rtl" : "ltr";
      if (button.dir !== dir) button.dir = dir;
    }
  }
  function bindClear(owner, field, clearTokens) {
    const button = action("", "lg-clear");
    button.setAttribute("aria-label", "清除");
    const mark = glyph(
      "M12 0a12 12 0 1 0 0 24 12 12 0 1 0 0-24ZM12 10.3 8.35 6.65a1.2 1.2 0 0 0-1.7 1.7L10.3 12l-3.65 3.65a1.2 1.2 0 0 0 1.7 1.7L12 13.7l3.65 3.65a1.2 1.2 0 0 0 1.7-1.7L13.7 12l3.65-3.65a1.2 1.2 0 0 0-1.7-1.7Z"
    );
    mark.setAttribute("fill-rule", "evenodd");
    button.append(mark);
    field.after(button);
    owner.undo.push(() => button.remove());
    owner.on(button, "mousedown", (e) => {
      if (e.button === 0) e.preventDefault();
    });
    owner.on(button, "click", () => {
      if (disabled(field) || field.readOnly) return;
      const event = new InputEvent("beforeinput", {
        inputType: "deleteContent",
        cancelable: true,
        bubbles: true
      });
      if (!field.dispatchEvent(event)) return;
      field.value = "";
      clearTokens?.();
      updateInput(field);
      field.focus({ preventScroll: true });
    });
    if (!clearTokens) {
      const refresh = () => refreshClear(button, field);
      owner.on(field, "input", refresh);
      if (field.form)
        owner.on(
          field.form,
          "reset",
          () => requestAnimationFrame(() => {
            if (!owner.dead) refresh();
          })
        );
      refresh();
    }
    return button;
  }

  // src/tab-bar.js
  var surface = {
    interactive: false,
    variant: "regular",
    bezel: 13,
    blur: 13,
    saturation: 1.45,
    refraction: 18,
    shine: 0.61
  };
  var GlassTabBar = class extends Enhancement {
    constructor(host, { scrollTarget, selected = 0, distance = 24, compact = false, activateOnSelect = false } = {}) {
      super(host);
      const rail = this.rail = host.querySelector(":scope > [data-lg-rail]");
      if (!rail || !rail.children.length || Array.from(rail.children).some((b) => !b.matches("button")))
        throw TypeError("Add [data-lg-rail] with button children");
      this.accessory = host.querySelector(":scope > [data-lg-accessory]");
      this.field = host.querySelector(":scope > input[type=search]");
      if (!Number.isInteger(selected) || !rail.children[selected]) throw RangeError("Invalid selection");
      for (const node of [host, rail]) {
        if (!node.hasAttribute("style"))
          this.undo.push(() => {
            if (!node.style.length && node.hasAttribute("style")) node.removeAttribute("style");
          });
      }
      this.cls(host, "lg-tab-bar");
      this.cls(rail, "lg-tabs");
      this.tabs = new GlassTabs(rail, { selected, activateOnSelect, glass: false });
      this.motion = reduceMotion();
      this.compact = compact;
      this.searching = false;
      this.fold = new Spring(+compact);
      this.searchLevel = new Spring();
      for (const name of ["data-compact", "data-searching", "data-accessory"])
        this.undo.push(restoreAttr(host, name));
      host.toggleAttribute("data-accessory", !!this.accessory);
      host.toggleAttribute("data-compact", compact);
      host.toggleAttribute("data-searching", false);
      const preserve = (el, keys2) => {
        const style = el.style;
        const hadStyle = el.hasAttribute("style");
        const entries2 = keys2.map((k) => [k, style.getPropertyValue(k), style.getPropertyPriority(k)]);
        this.undo.push(() => {
          for (const [key, value, priority] of entries2)
            if (value) style.setProperty(key, value, priority);
            else style.removeProperty(key);
          if (!hadStyle && !style.length) el.removeAttribute("style");
        });
      };
      preserve(host, ["--lg-rail", "--lg-unit", "--lg-fold", "--lg-lookup", "--lg-expanded"]);
      preserve(rail, ["visibility", "overflow", "pointer-events"]);
      this.undo.push(restoreAttr(rail, "inert"));
      const plate = this.plate = element("span", "lg-tab-plate");
      plate.setAttribute("aria-hidden", "true");
      host.insertBefore(plate, rail);
      this.undo.push(() => plate.remove());
      const glass = this.ensureGlass(plate, surface);
      this.material = new TabMaterial(this, glass);
      this.tabs.underlay = plate;
      this.tabs.hasSearch = !!this.field;
      const accessory = this.accessory;
      if (accessory) {
        preserve(accessory, ["inset-inline-start", "width", "bottom"]);
        this.ensureGlass(accessory, surface);
      }
      for (const button of this.tabs.buttons) {
        preserve(button, ["translate", "opacity", "pointer-events", "visibility"]);
        this.undo.push(restoreAttr(button, "inert"));
      }
      this.tabs.anchorIndex = (e) => {
        if (!this.origin || this.origin.id !== e.pointerId) return;
        if (Math.hypot(e.clientX - this.origin.x, e.clientY - this.origin.y) < 10)
          return this.origin.index;
        this.origin = null;
      };
      this.tabs.onPaint = (x, level) => {
        this.syncLens(x);
        this.material.paint(x, level);
      };
      this.on(
        rail,
        "pointerdown",
        (e) => {
          if (!e.isPrimary || e.button || !this.compact) return;
          this.origin = { x: e.clientX, y: e.clientY, id: e.pointerId, index: this.tabs.selected };
          this.setCompact(false);
        },
        { capture: true }
      );
      this.on(rail, "keydown", () => this.setCompact(false), { capture: true });
      this.on(rail, "focusin", (e) => {
        if (e.target.matches(":focus-visible")) this.setCompact(false);
      });
      this.on(rail, "glassselect", () => {
        this.setCompact(false);
        this.paint();
      });
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
        this.on(rail, type, () => {
          this.origin = null;
        });
      if (this.field) this.installSearch();
      const scroll = scrollTarget || host.dataset.lgScroll && host.getRootNode().getElementById?.(host.dataset.lgScroll) || host.closest("[data-lg-scroll-root]");
      if (scroll) {
        let last = scroll.scrollTop, dy = 0;
        this.on(
          scroll,
          "scroll",
          () => {
            const y = Math.max(0, scroll.scrollTop), step = y - last;
            last = y;
            if (this.searching || this.tabs.pointer != null) {
              dy = 0;
              return;
            }
            if (step * dy < 0) dy = 0;
            dy += step;
            if (y < 12 || dy <= -distance) {
              this.setCompact(false);
              dy = 0;
            } else if (dy >= distance && !rail.querySelector(":focus-visible")) {
              this.setCompact(true);
              dy = 0;
            }
          },
          { passive: true }
        );
      }
      this.observer = new ResizeObserver(() => this.refresh());
      this.observer.observe(host);
      this.on(this.motion, "change", () => this.wake());
      this.refresh();
    }
    installSearch() {
      const input = this.field;
      this.undo.push(restoreAttr(input, "hidden"), restoreAttr(input, "inert"));
      if (!input.hasAttribute("aria-label") && !input.labels?.length)
        this.attr(input, "aria-label", input.placeholder || "搜索");
      const wrap2 = this.lookup = element("div", "lg-tab-search");
      const icon = this.find = action("", "lg-tab-find"), done2 = this.cancel = action("", "lg-tab-exit");
      icon.append(glyph("M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0"));
      icon.setAttribute("aria-label", "搜索");
      icon.setAttribute("aria-expanded", "false");
      done2.append(glyph(symbols.close));
      done2.setAttribute("aria-label", "关闭搜索");
      input.before(wrap2);
      searchContent(wrap2, icon, input);
      this.clear = bindClear(this, input);
      this.clear.inert = true;
      wrap2.after(done2);
      this.undo.push(() => {
        wrap2.replaceWith(input);
        done2.remove();
      });
      this.ensureGlass(wrap2, { ...surface, interactive: true });
      const button = new GlassButton(done2, {
        styled: false,
        bezel: 12,
        blur: 12,
        refraction: 16,
        shine: 0.62
      });
      this.undo.push(() => button.destroy());
      input.hidden = false;
      input.inert = true;
      done2.inert = true;
      this.on(icon, "click", () => this.search(true));
      this.on(done2, "click", () => this.search(false));
      this.on(wrap2, "keydown", (e) => {
        if (e.key === "Escape" && !e.isComposing && this.searching) {
          e.stopPropagation();
          e.preventDefault();
          this.search(false);
        }
      });
    }
    search(open) {
      const input = this.field;
      if (!input || this.dead || open && input.disabled) return;
      open = Boolean(open);
      if (this.searching === open) {
        if (open) input.focus({ preventScroll: true });
        return;
      }
      this.searching = open;
      if (open) this.setCompact(false);
      this.host.toggleAttribute("data-searching", open);
      this.find.setAttribute("aria-expanded", String(open));
      this.find.tabIndex = open ? -1 : 0;
      this.rail.inert = open;
      input.inert = !open;
      this.cancel.inert = !open;
      this.clear.inert = !open;
      refreshClear(this.clear, input);
      (open ? input : this.find).focus({ preventScroll: true });
      this.wake();
      emit(this.host, "glasssearch", { open, value: input.value });
    }
    setCompact(value) {
      const compact = Boolean(value);
      if (this.dead || compact === this.compact || compact && this.searching) return;
      this.compact = compact;
      this.host.toggleAttribute("data-compact", compact);
      this.paint();
      this.wake();
      emit(this.host, "glasscollapse", { compact });
    }
    select(index, options) {
      this.tabs.select(index, options);
      this.paint();
    }
    get selected() {
      return this.tabs.selected;
    }
    refresh() {
      if (this.dead) return;
      const width = this.host.clientWidth;
      if (!width) return;
      this.width = width;
      this.unit = clamp(width / 344, 0.73, scaleOf(this.host));
      this.railWidth = width - (this.field ? 72 * this.unit : 0);
      this.rtl = getComputedStyle(this.host).direction === "rtl";
      this.host.style.setProperty("--lg-rail", this.railWidth + "px");
      this.host.style.setProperty("--lg-unit", this.unit);
      if (this.field) {
        this.find.disabled = this.field.disabled;
        refreshClear(this.clear, this.field);
      }
      this.tabs.refresh();
      this.paint();
    }
    syncLens(center2) {
      if (!this.width) return;
      const amount = clamp(Math.max(this.fold.x, this.searchLevel.x), 0, 1);
      const side = (24 + 8 * clamp(this.searchLevel.x, 0, 1)) * this.unit;
      const offset = ((this.rtl ? this.railWidth - side : side) - center2) * amount;
      this.tabs.lens.style.translate = this.tabs.rim.style.translate = offset + "px";
      this.tabs.inset.style.filter = "opacity(" + (1 - amount) + ")";
    }
    paint() {
      if (!this.width) return;
      const { host, width: w, unit: u, railWidth, searchLevel, fold, tabs } = this;
      const f = clamp(fold.x, 0, 1.05), s = clamp(searchLevel.x, 0, 1);
      const k = clamp(Math.max(f, s), 0, 1);
      const h = 64 * u, small = 48 * u, gap = 8 * u;
      host.style.setProperty("--lg-fold", f);
      host.style.setProperty("--lg-lookup", s);
      host.style.setProperty("--lg-expanded", 1 - k);
      const rowHeight = h - (h - small) * Math.min(f, 1);
      const cap2 = small + (h - small) * s;
      const railSize = railWidth + (cap2 - railWidth) * k;
      if (k > 8e-3 && this.material.pose) this.material.clear();
      this.plate.style.width = railSize + "px";
      this.plate.style.height = rowHeight + "px";
      this.plate.style.visibility = this.rail.style.visibility = s === 1 ? "hidden" : "visible";
      this.rail.style.overflow = k > 0.5 ? "clip" : "visible";
      this.rail.style.pointerEvents = k > 0.5 ? "none" : "auto";
      this.plate.style.opacity = s >= 0.6 ? String((1 - s) * 2.5) : "1";
      const slot = railWidth / tabs.buttons.length;
      const dir = this.rtl ? -1 : 1;
      tabs.buttons.forEach((button, index2) => {
        const active4 = index2 === tabs.selected;
        const tuck = (index2 + 0.5 - tabs.buttons.length / 2) * (tabs.pitch - slot);
        const offset = ((cap2 / 2 - (index2 + 0.5) * slot) * k + tuck * (1 - k)) * dir;
        button.style.translate = offset + "px " + ((h - cap2) / 2 + 8 * u) * k + "px";
        button.style.opacity = (1 - s) * (active4 ? 1 : 1 - k);
        button.style.visibility = k === 1 && !active4 || s === 1 ? "hidden" : "visible";
        button.style.pointerEvents = this.searching || this.compact && !active4 ? "none" : "auto";
        button.inert = this.compact && !active4;
      });
      const index = this.rtl ? tabs.buttons.length - 1 - tabs.position.x : tabs.position.x;
      this.syncLens(railWidth / 2 + (index + 0.5 - tabs.buttons.length / 2) * tabs.pitch);
      if (this.accessory) {
        const left = (small + gap) * f;
        this.accessory.style.insetInlineStart = left + "px";
        this.accessory.style.width = w - left - (this.field ? left : 0) + "px";
        this.accessory.style.bottom = (h + gap) * (1 - f) + "px";
      }
      if (this.field) {
        this.lookup.style.width = rowHeight + (w - gap - 2 * rowHeight) * s + "px";
        this.lookup.style.height = this.plate.style.height;
        this.lookup.style.insetInlineEnd = (rowHeight + gap) * s + "px";
        this.cancel.style.width = this.cancel.style.height = this.plate.style.height;
        this.cancel.style.opacity = s;
        this.cancel.style.scale = 0.55 + 0.45 * s;
        this.cancel.style.visibility = s ? "visible" : "hidden";
      }
    }
    wake() {
      if (this.motion.matches) {
        cancelAnimationFrame(this.raf);
        this.raf = 0;
        this.fold.reset(+this.compact);
        this.searchLevel.reset(+this.searching);
        this.paint();
        return;
      }
      if (this.raf) return;
      let time = this.clock.now();
      const tick = (t) => {
        const dt = clamp((t - time) / 1e3, 0, 0.065);
        time = t;
        const a = this.fold.step(+this.compact, dt, 24, 0.85);
        const b = this.searchLevel.step(+this.searching, dt, 23, 0.86);
        this.paint();
        this.raf = a !== +this.compact || b !== +this.searching || this.fold.v || this.searchLevel.v ? this.clock.frame(tick) : 0;
      };
      this.raf = this.clock.frame(tick);
    }
    destroy() {
      if (this.dead) return;
      cancelAnimationFrame(this.raf);
      this.observer.disconnect();
      this.tabs.destroy();
      super.destroy();
    }
  };

  // src/edge.js
  function validateGradient(blur, dim) {
    if (blur != null && (!Number.isFinite(blur) || blur < 0))
      throw RangeError("Expected a non-negative blur radius in CSS pixels");
    if (dim != null && (!Number.isFinite(dim) || dim < 0 || dim > 1))
      throw RangeError("Expected a dimming amount between 0 and 1");
  }
  var GlassScrollEdge = class extends Enhancement {
    constructor(host, {
      scrollTarget,
      side = "top",
      style = host.dataset.lgEdge || "soft",
      distance = style === "gradient" ? 46 : 42,
      adaptive = false,
      blur,
      dim
    } = {}) {
      super(host);
      if (!["top", "bottom"].includes(side)) throw TypeError("Invalid scroll edge");
      if (!["soft", "hard", "gradient"].includes(style)) throw TypeError("Invalid edge style");
      validateGradient(blur, dim);
      if (!Number.isFinite(distance) || distance <= 0) throw RangeError("Invalid edge distance");
      const root = host.getRootNode();
      const scroll = this.scroll = scrollTarget || host.dataset.lgScroll && root.getElementById?.(host.dataset.lgScroll) || host.closest("[data-lg-scroll-root]") || document.scrollingElement;
      if (!(scroll instanceof Element)) throw TypeError("A scrolling element is required");
      this.side = side;
      this.distance = distance;
      const current2 = getComputedStyle(host);
      if (current2.position === "static") this.cls(host, "lg-edge-position");
      if (current2.zIndex === "auto") this.cls(host, "lg-edge-container");
      const veil2 = this.veil = element("span", "lg-scroll-edge");
      veil2.setAttribute("aria-hidden", "true");
      veil2.dataset.side = side;
      veil2.dataset.style = style;
      host.append(veil2);
      this.undo.push(() => veil2.remove());
      const invalidate = () => {
        this.frame ||= requestAnimationFrame(() => {
          this.frame = 0;
          this.paint();
        });
      };
      this.on(scroll === document.scrollingElement ? window : scroll, "scroll", invalidate, {
        passive: true
      });
      const resize = () => {
        this.syncKernel();
        invalidate();
      };
      this.on(window, "resize", resize);
      this.observer = new ResizeObserver(resize);
      this.observer.observe(scroll);
      this.observer.observe(host);
      if (adaptive)
        this.environment = watchBackdrop(
          host,
          () => resolveTheme(host),
          (value) => {
            veil2.dataset.tone = value.tone;
          }
        );
      watchTheme(host, "inherit", this.events.signal, (tone) => {
        if (!this.environment || !veil2.dataset.tone) veil2.dataset.tone = tone;
        this.environment?.refresh();
      });
      if (style === "gradient") this.setGradient({ blur, dim });
      else this.paint();
    }
    // Only the decoration changes. Keep the scroll source and its listeners.
    setGradient({ blur, dim } = {}) {
      if (this.dead) return;
      validateGradient(blur, dim);
      const veil2 = this.veil;
      if (veil2.dataset.style !== "gradient") {
        veil2.dataset.style = "gradient";
        veil2.style.removeProperty("opacity");
      }
      if (this.kernel === void 0) {
        this.kernel = autoLens() === "svg" && CSS.supports("opacity", "calc(exp(0) * 1px / 1px)");
        veil2.toggleAttribute("data-lg-kernel", this.kernel);
        if (this.kernel) this.observer.observe(veil2, { box: "device-pixel-content-box" });
        this.syncKernel();
      }
      if (blur != null) {
        this.blur = blur;
        veil2.style.setProperty("--lg-edge-blur", blur + "px");
      }
      if (dim != null) {
        this.dim = dim;
        veil2.style.setProperty("--lg-edge-dim", String(dim));
      }
      if (this.blur === 0) {
        if (veil2.childElementCount) veil2.replaceChildren();
      } else if (!veil2.childElementCount) {
        veil2.append(element("span"), element("span"), element("span"));
      }
      if (this.progress == null) this.paint();
      else this.render(this.progress);
    }
    syncKernel() {
      if (!this.kernel || this.dead) return;
      const density = devicePixelRatio * (this.host.currentCSSZoom || 1);
      this.veil.style.setProperty("--lg-edge-min", Math.SQRT1_2 / density + "px");
    }
    paint() {
      if (this.dead) return;
      const el = this.scroll;
      const distance = this.previewDistance ?? (this.side === "top" ? el.scrollTop : el.scrollHeight - el.clientHeight - el.scrollTop);
      const progress = clamp(distance / this.distance, 0, 1);
      if (progress === this.progress) return;
      this.progress = progress;
      this.render(progress);
    }
    render(progress) {
      this.veil.hidden = !progress || this.blur === 0 && this.dim === 0;
      const alpha = progress * progress * (3 - 2 * progress);
      if (this.veil.dataset.style === "gradient")
        this.veil.style.setProperty("--lg-edge-progress", String(alpha));
      else this.veil.style.opacity = alpha;
    }
    refresh() {
      this.syncKernel();
      this.paint();
      this.environment?.refresh();
    }
    destroy() {
      if (this.dead) return;
      cancelAnimationFrame(this.frame);
      this.observer.disconnect();
      this.environment?.dispose();
      super.destroy();
    }
  };
  function headerEdge(owner, header2, port, options) {
    const enabled = options ?? owner.host.dataset.lgEdge === "gradient";
    if (!enabled) return;
    if (header2 === void 0) {
      const id2 = port.dataset.lgHeader;
      header2 = id2 ? port.getRootNode().getElementById?.(id2) : port.querySelector(":scope > header");
      if (!header2) throw TypeError("Expected a header inside the scroller or a data-lg-header target");
    }
    if (!header2) return;
    const edge = new GlassScrollEdge(header2, {
      ...typeof options === "object" ? options : {},
      side: "top",
      style: "gradient",
      scrollTarget: port,
      adaptive: false
    });
    owner.undo.push(() => edge.destroy());
    if (header2.parentElement === port && header2.classList.contains("lg-edge-position"))
      owner.cls(header2, "lg-scroll-sticky");
    return edge;
  }
  var GlassScroll = class extends Enhancement {
    constructor(host, { header: header2, edge } = {}) {
      super(host);
      this.edge = headerEdge(this, header2, host, edge);
      this.cls(host, "lg-scroll-port");
    }
    refresh() {
      this.edge?.refresh();
    }
  };

  // src/photos.js
  function contained(width, height, iw, ih) {
    const scale = Math.min(width / Math.max(1, iw), height / Math.max(1, ih));
    return { x: (width - iw * scale) / 2, y: (height - ih * scale) / 2, w: iw * scale, h: ih * scale };
  }
  function zoomAround({ zoom, x, y }, next, anchorX, anchorY, frame2) {
    const w = frame2.w + 2 * frame2.x, h = frame2.h + 2 * frame2.y;
    const dx = Math.max(0, (frame2.w * next - w) / 2), dy = Math.max(0, (frame2.h * next - h) / 2);
    const scale = next / zoom;
    return {
      zoom: next,
      x: dx ? clamp(anchorX + (x - anchorX) * scale, -dx, dx) : 0,
      y: dy ? clamp(anchorY + (y - anchorY) * scale, -dy, dy) : 0
    };
  }
  function photoCommit(distance, extent, velocity, vertical) {
    if (Math.abs(distance) < (vertical ? 28 : 23)) return false;
    const projectedSpeed = clamp(velocity * Math.sign(distance), -2.4, 2.4);
    const cutoff = extent * (vertical ? 0.17 : 0.21);
    return Math.abs(distance) + projectedSpeed * 110 > cutoff || projectedSpeed > (vertical ? 0.68 : 0.6);
  }
  var average = (a, b) => ({
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    d: Math.hypot(a.x - b.x, a.y - b.y)
  });
  var lerp2 = (a, b, t) => a + (b - a) * t;
  var reset = () => ({ x: 0, y: 0, zoom: 1 });
  var paths = {
    close: symbols.close,
    previous: symbols.back,
    next: symbols.forward,
    zoom: "M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0 M7.5 10.5h6M10.5 7.5v6"
  };
  function command(kind, label) {
    const node = action("", "lg-photo-" + kind);
    node.setAttribute("aria-label", label);
    node.append(glyph(paths[kind]));
    return node;
  }
  var GlassPhotoViewer = class extends Enhancement {
    constructor(host, { maxZoom = 4, labels = {} } = {}) {
      super(host);
      this.limit = clamp(Number(maxZoom) || 4, 1, 8);
      this.motion = reduceMotion();
      this.points = /* @__PURE__ */ new Map();
      this.offset = reset();
      const dialog = this.dialog = element("dialog", "lg-photo-view");
      dialog.setAttribute("aria-label", labels.viewer || "图片预览");
      const curtain = this.curtain = element("div", "lg-photo-curtain");
      const stage = this.stage = element("div", "lg-photo-stage");
      const tools = this.tools = element("div", "lg-photo-tools");
      this.picture = element("img", "lg-photo-current");
      this.picture.draggable = false;
      this.picture.decoding = "async";
      this.peer = element("img", "lg-photo-peer");
      this.peer.alt = "";
      this.peer.draggable = false;
      this.peer.hidden = true;
      const count = this.count = element("div", "lg-photo-count");
      count.setAttribute("aria-live", "polite");
      this.previous = command("previous", labels.previous || "上一张");
      this.next = command("next", labels.next || "下一张");
      this.exit = command("close", labels.close || "关闭");
      this.magnify = command("zoom", labels.zoom || "切换缩放");
      this.magnify.hidden = this.limit === 1;
      tools.append(this.exit, count, this.magnify, this.previous, this.next);
      stage.append(this.picture, this.peer);
      dialog.append(curtain, stage, tools);
      const root = host.getRootNode();
      (root instanceof ShadowRoot ? root : document.body).append(dialog);
      this.undo.push(() => dialog.remove(), this.clock.attach(dialog));
      this.on(host, "click", (e) => {
        const trigger = e.target.closest("[data-lg-photo]");
        if (e.defaultPrevented || !trigger || !host.contains(trigger) || trigger.matches(":disabled,[aria-disabled=true]"))
          return;
        e.preventDefault();
        this.open(trigger);
      });
      this.on(dialog, "cancel", (e) => {
        e.preventDefault();
        this.close();
      });
      this.on(dialog, "close", () => {
        if (!dialog.open) this.finished();
      });
      this.on(this.exit, "click", () => this.close());
      this.on(this.next, "click", () => this.select(this.selected + 1));
      this.on(this.previous, "click", () => this.select(this.selected - 1));
      this.on(this.magnify, "click", () => this.toggleZoom());
      this.on(dialog, "keydown", (e) => {
        if (e.altKey || e.metaKey || e.ctrlKey) return;
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          this.select(this.selected + (e.key === "ArrowRight" ? 1 : -1));
        } else if (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "0") {
          e.preventDefault();
          this.zoomTo(e.key === "0" ? 1 : this.offset.zoom * (e.key === "-" ? 0.67 : 1.5));
        }
      });
      this.on(
        stage,
        "wheel",
        (e) => {
          if (!this.opened || e.ctrlKey || e.metaKey) return;
          e.preventDefault();
          this.zoomTo(
            this.offset.zoom * Math.exp(-clamp(e.deltaY, -300, 300) * 2e-3),
            e.clientX,
            e.clientY
          );
        },
        { passive: false }
      );
      this.on(window, "resize", () => this.refresh());
      this.on(this.motion, "change", () => this.refresh());
      this.on(this.picture, "load", () => {
        if (this.opened && !this.transition) this.layout();
      });
      this.on(
        stage,
        "touchstart",
        (e) => {
          if (e.cancelable) e.preventDefault();
        },
        { passive: false }
      );
      this.on(stage, "pointerdown", (e) => this.start(e));
      this.on(stage, "pointermove", (e) => this.move(e));
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
        this.on(stage, type, (e) => this.end(e));
      this.on(window, "blur", () => {
        if (this.points.size) this.refresh();
      });
    }
    collect() {
      const list = Array.from(this.host.querySelectorAll("[data-lg-photo]"));
      if (this.host.hasAttribute("data-lg-photo")) list.unshift(this.host);
      this.items = list.filter(
        (b) => b.querySelector("img") && !b.matches(":disabled,[aria-disabled=true]") && !b.closest("[hidden]") && b.getClientRects().length
      );
    }
    open(which = 0, preview = null) {
      if (this.dead || this.dialog.open) return;
      this.collect();
      const index = Number.isInteger(which) ? which : this.items.indexOf(which);
      if (!this.items[index]) return;
      if (!emit(this.host, "glassbeforeopen", { source: this.items[index] })) return;
      if (!this.buttons) {
        this.buttons = Array.from(
          this.tools.querySelectorAll("button"),
          (b) => new GlassButton(b, {
            styled: false,
            theme: "dark",
            bezel: 10,
            refraction: 15,
            blur: 9,
            shine: 0.62
          })
        );
      }
      this.opened = true;
      this.active = true;
      this.dialog.showModal();
      this.showImage(index);
      this.exit.focus({ preventScroll: true });
      this.travel(true, preview);
      emit(this.host, "glassopen", { source: this.items[index] });
    }
    showImage(index) {
      this.selected = index;
      const item = this.items[index];
      this.source = item.querySelector("img");
      this.picture.alt = this.source.alt;
      this.picture.referrerPolicy = this.source.referrerPolicy;
      this.picture.src = this.source.currentSrc || this.source.src;
      this.count.textContent = (this.source.alt ? this.source.alt + "  ·  " : "") + (index + 1) + " / " + this.items.length;
      this.previous.hidden = this.next.hidden = this.items.length < 2;
      this.previous.disabled = index === 0;
      this.next.disabled = index === this.items.length - 1;
      this.peer.hidden = true;
      this.peer.removeAttribute("src");
      this.offset = reset();
      this.layout();
      emit(this.host, "glassphoto", { index, source: item });
    }
    layout() {
      const { source, dialog } = this;
      this.w = dialog.clientWidth;
      this.h = dialog.clientHeight;
      this.frame = contained(
        this.w,
        this.h,
        source.naturalWidth || this.picture.naturalWidth || 1,
        source.naturalHeight || this.picture.naturalHeight || 1
      );
      this.paint();
    }
    showRect(rect, r = 0) {
      this.nominalRadius = r;
      const s = this.picture.style;
      s.width = rect.w + "px";
      s.height = rect.h + "px";
      s.transform = "translate3d(" + rect.x + "px," + rect.y + "px,0)";
      applyContour(this.picture, cssContour(rect.w, rect.h, r));
    }
    box() {
      const { w, h, frame: frame2, offset: o } = this;
      return {
        w: frame2.w * o.zoom,
        h: frame2.h * o.zoom,
        x: (w - frame2.w * o.zoom) / 2 + o.x,
        y: (h - frame2.h * o.zoom) / 2 + o.y
      };
    }
    paint() {
      this.showRect(this.box());
      this.tools.style.opacity = this.curtain.style.opacity = "1";
      this.magnify.setAttribute("aria-pressed", String(this.offset.zoom > 1.001));
    }
    stop() {
      cancelAnimationFrame(this.frameId);
      this.frameId = 0;
      this.transition = null;
    }
    animate(draw, end, omega = 24, zeta = 0.85) {
      this.stop();
      if (this.motion.matches) {
        draw(1);
        end();
        return;
      }
      const spring = new Spring();
      let last = this.clock.now();
      this.transition = spring;
      draw(0);
      const tick = (t) => {
        const p = spring.step(1, clamp((t - last) / 1e3, 0, 0.064), omega, zeta);
        last = t;
        draw(p);
        if (p === 1 && !spring.v) {
          this.stop();
          end();
        } else this.frameId = this.clock.frame(tick);
      };
      this.frameId = this.clock.frame(tick);
    }
    travel(opening, launch = null) {
      const { source, dialog } = this;
      const anchor = launch?.isConnected && launch.getClientRects().length ? launch : source;
      const rect = anchor.getBoundingClientRect();
      const valid2 = anchor.isConnected && rect.width && rect.height && rect.bottom > 0 && rect.y < this.h && rect.right > 0 && rect.x < this.w;
      const thumb = valid2 ? { x: rect.x, y: rect.y, w: rect.width, h: rect.height } : this.frame;
      const visible2 = this.picture.getBoundingClientRect();
      const start = opening ? thumb : { x: visible2.x, y: visible2.y, w: visible2.width, h: visible2.height };
      const end = opening ? this.frame : thumb;
      const r = valid2 ? radiusOf(anchor, rect.width, rect.height) : 0;
      const profile2 = valid2 ? getComputedStyle(anchor).cornerTopLeftShape : "round";
      const startRadius = opening ? r : parseFloat(this.picture.style.borderRadius) || 0;
      const startShape = this.picture.style.cornerShape;
      const initial = opening ? anchor === source ? 0 : 0.35 : Number(this.curtain.style.opacity);
      const shown = opening ? 0 : Number(this.tools.style.opacity);
      dialog.dataset.state = opening ? "opening" : "closing";
      this.animate(
        (p) => {
          const t = clamp(p, 0, 1);
          const round = lerp2(startRadius, opening ? 0 : r, t);
          const box = {};
          for (const k of ["x", "y", "w", "h"]) box[k] = lerp2(start[k], end[k], p);
          this.showRect(box, round);
          this.picture.style.borderRadius = round + "px";
          this.picture.style.cornerShape = (!opening && t === 0 ? startShape : profile2) || "round";
          this.tools.style.opacity = lerp2(shown, Number(opening), t);
          this.curtain.style.opacity = lerp2(initial, Number(opening), t);
          this.picture.style.opacity = valid2 ? 1 : opening ? t : 1 - t;
        },
        () => {
          if (opening) {
            dialog.dataset.state = "open";
            this.layout();
          } else this.finishClose();
        },
        opening ? 23 : 27,
        0.87
      );
    }
    zoomTo(next, x = this.w / 2, y = this.h / 2, animate = false) {
      if (!this.opened || this.points.size) return;
      this.stop();
      const start = this.offset;
      const target = zoomAround(
        start,
        clamp(next, 1, this.limit),
        x - this.w / 2,
        y - this.h / 2,
        this.frame
      );
      const settle = () => {
        this.offset = target;
        this.paint();
      };
      if (!animate || this.motion.matches) {
        settle();
        return;
      }
      this.animate(
        (t) => {
          this.offset = {
            x: lerp2(start.x, target.x, t),
            y: lerp2(start.y, target.y, t),
            zoom: lerp2(start.zoom, target.zoom, t)
          };
          this.paint();
        },
        settle,
        28,
        1
      );
    }
    toggleZoom(x, y) {
      this.zoomTo(this.offset.zoom > 1.01 ? 1 : 2.5, x, y, true);
    }
    adjacent(dx) {
      const dir = Math.sign(dx);
      const next = this.items[this.selected - dir];
      const gap = this.w + 16;
      const x = next ? dx : Math.tanh(dx / gap) * gap * 0.22;
      this.picture.style.transform = "translate3d(" + (this.frame.x + x) + "px," + this.frame.y + "px,0)";
      this.peer.hidden = !next || !dir;
      if (!this.peer.hidden) {
        const img = next.querySelector("img");
        const src = img.currentSrc || img.src;
        if (this.peer.src !== src) {
          this.peer.referrerPolicy = img.referrerPolicy;
          this.peer.src = src;
        }
        this.peer.style.transform = "translate3d(" + (x - dir * gap) + "px,0,0)";
      }
    }
    select(index, start = 0) {
      if (!this.opened || !Number.isInteger(index) || !this.items[index] || this.points.size) return;
      if (this.selected === index) return;
      this.stop();
      this.dialog.dataset.state = "open";
      const dir = this.selected - index;
      if (this.motion.matches || Math.abs(dir) !== 1 || this.offset.zoom !== 1) {
        this.showImage(index);
        return;
      }
      this.paint();
      this.animate(
        (t) => this.adjacent(lerp2(start, dir * (this.w + 16), t)),
        () => this.showImage(index),
        28,
        1
      );
    }
    start(e) {
      if (!this.opened || e.button !== 0 || this.points.size >= 2) return;
      this.stage.setPointerCapture(e.pointerId);
      this.stop();
      this.dialog.dataset.state = "open";
      this.peer.hidden = true;
      this.picture.style.opacity = 1;
      this.paint();
      const point = { x: e.clientX, y: e.clientY };
      this.points.set(e.pointerId, point);
      this.contact = { ...point, t: e.timeStamp, last: point, initial: this.offset };
      if (this.points.size === 2) {
        this.contact.kind = "pinch";
        this.contact.anchor = average(...this.points.values());
      }
    }
    move(e) {
      if (!this.points.has(e.pointerId) || !this.opened) return;
      const c = this.contact;
      this.points.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.points.size === 2) {
        const now = average(...this.points.values());
        const prev = c.anchor;
        const zoom = clamp(c.initial.zoom * now.d / Math.max(1, prev.d), 1, this.limit);
        const focus = zoomAround(c.initial, zoom, prev.x - this.w / 2, prev.y - this.h / 2, this.frame);
        this.offset = zoomAround(
          { ...focus, x: focus.x + now.x - prev.x, y: focus.y + now.y - prev.y },
          zoom,
          0,
          0,
          this.frame
        );
        this.paint();
        return;
      }
      const dx = e.clientX - c.x, dy = e.clientY - c.y;
      if (!c.kind && Math.hypot(dx, dy) < 5) return;
      c.kind ||= c.initial.zoom > 1 ? "pan" : Math.abs(dx) > Math.abs(dy) ? "swipe" : "dismiss";
      if (c.kind !== "pan") {
        const dt = e.timeStamp - c.t;
        const axis = c.kind === "swipe" ? "x" : "y";
        const current2 = this.points.get(e.pointerId);
        if (dt > 0) c.speed = (current2[axis] - c.last[axis]) / dt;
        c.last = current2;
        c.t = e.timeStamp;
      }
      if (c.kind === "pan") {
        this.offset = zoomAround(
          { ...c.initial, x: c.initial.x + dx, y: c.initial.y + dy },
          c.initial.zoom,
          0,
          0,
          this.frame
        );
        this.paint();
      } else if (c.kind === "swipe") {
        this.adjacent(dx);
      } else {
        const progress = clamp(Math.abs(dy) / this.h * 1.6, 0, 1);
        const scale = this.motion.matches ? 1 : 1 - progress * 0.32;
        const w = this.frame.w * scale, h = this.frame.h * scale;
        this.showRect({ w, h, x: (this.w - w) / 2 + dx, y: (this.h - h) / 2 + dy }, progress * 34);
        this.tools.style.opacity = Math.max(0, 1 - progress * 3);
        this.curtain.style.opacity = 1 - progress * 0.95;
      }
    }
    end(e) {
      if (!this.points.delete(e.pointerId) || !this.opened) return;
      const c = this.contact;
      if (this.points.size) {
        const rem = this.points.values().next().value;
        this.contact = { ...rem, kind: "pan", t: e.timeStamp, initial: this.offset };
        return;
      }
      const dx = (c.last || c).x - c.x, dy = (c.last || c).y - c.y;
      const speed = e.timeStamp - c.t < 90 ? c.speed || 0 : 0;
      const released = e.type === "pointerup";
      if (c.kind === "swipe") {
        const next = this.selected - Math.sign(dx);
        if (released && this.items[next] && photoCommit(dx, this.w, speed, false)) {
          this.select(next, dx);
        } else
          this.animate(
            (t) => this.adjacent(dx * (1 - t)),
            () => {
              this.peer.hidden = true;
              this.paint();
            },
            27,
            0.84
          );
      } else if (c.kind === "dismiss") {
        if (released && photoCommit(dy, this.h, speed, true)) {
          this.close();
          return;
        }
        const { x, y, width: w, height: h } = this.picture.getBoundingClientRect();
        const opacity = Number(this.curtain.style.opacity);
        const toolbar = Number(this.tools.style.opacity);
        const radius = this.nominalRadius;
        this.animate(
          (t) => {
            const box = {};
            for (const [key, value] of Object.entries({ x, y, w, h }))
              box[key] = lerp2(value, this.frame[key], t);
            const q = clamp(t, 0, 1);
            this.showRect(box, radius * (1 - q));
            this.curtain.style.opacity = lerp2(opacity, 1, q);
            this.tools.style.opacity = lerp2(toolbar, 1, q);
          },
          () => this.paint(),
          28,
          0.8
        );
      } else if (!c.kind && released) {
        const last = this.lastTap;
        if (last && e.timeStamp - last.t < 310 && Math.hypot(last.x - e.clientX, last.y - e.clientY) < 26) {
          this.lastTap = null;
          this.toggleZoom(e.clientX, e.clientY);
        } else this.lastTap = { t: e.timeStamp, x: e.clientX, y: e.clientY };
      }
    }
    refresh() {
      if (!this.opened) return;
      this.points.clear();
      this.stop();
      this.peer.hidden = true;
      this.offset = reset();
      this.dialog.dataset.state = "open";
      this.layout();
    }
    close(immediate = false) {
      if (!this.dialog.open || !this.opened && !immediate) return;
      if (!immediate && !emit(this.host, "glassbeforeclose", { index: this.selected })) {
        this.refresh();
        return;
      }
      this.opened = false;
      this.points.clear();
      this.peer.hidden = true;
      if (immediate) {
        this.stop();
        this.finishClose();
      } else this.travel(false);
    }
    finishClose() {
      this.dialog.close();
      this.finished();
    }
    finished() {
      if (!this.active) return;
      this.stop();
      this.active = this.opened = false;
      this.picture.removeAttribute("src");
      this.peer.removeAttribute("src");
      this.lastTap = null;
      const source = this.items[this.selected];
      if (source.isConnected) source.focus({ preventScroll: true });
      emit(this.host, "glassclose", { index: this.selected, source });
    }
    destroy() {
      if (this.dead) return;
      this.close(true);
      this.stop();
      this.buttons?.forEach((b) => b.destroy());
      super.destroy();
    }
  };

  // src/photo-transition.js
  var active2 = /* @__PURE__ */ new WeakMap();
  var keys = ["x", "y", "width", "height", "radius"];
  function bounds2(node) {
    const rect = node instanceof Element ? node.getBoundingClientRect() : node;
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return;
    const { x, y, width, height } = rect;
    if (width < 1 || height < 1 || x + width <= 0 || y + height <= 0 || x >= innerWidth || y >= innerHeight)
      return;
    const radius = node instanceof Element ? radiusOf(node, width, height) : Number(rect.radius) || 0;
    const shape = node instanceof Element ? getComputedStyle(node).cornerTopLeftShape : rect.shape;
    return { x, y, width, height, radius, shape: shape || "round" };
  }
  function transitionPhoto(image, target, options = {}) {
    const { from = image, closing = false, container = document.body } = options;
    if (!(image instanceof HTMLImageElement || image instanceof HTMLCanvasElement) || !(target instanceof HTMLElement))
      throw TypeError("Use an image or canvas and a target element");
    active2.get(target)?.cancel();
    const clock = clockFor(image);
    const motion = reduceMotion();
    if (motion.matches || !target.isConnected || !container?.isConnected) return null;
    const source = bounds2(from);
    const width = image instanceof HTMLImageElement ? image.naturalWidth : image.width;
    const height = image instanceof HTMLImageElement ? image.naturalHeight : image.height;
    if (!source || !width || !height || image instanceof HTMLImageElement && !image.complete)
      return null;
    const stage = element("div", "lg-photo-transfer");
    stage.inert = true;
    stage.setAttribute("aria-hidden", "true");
    const frame2 = element("canvas", "lg-photo-transfer-frame");
    const scale = Math.min(1, 1536 / Math.max(width, height));
    frame2.width = Math.max(1, Math.round(width * scale));
    frame2.height = Math.max(1, Math.round(height * scale));
    const ctx = frame2.getContext("2d");
    if (!ctx) return null;
    try {
      ctx.drawImage(image, 0, 0, frame2.width, frame2.height);
    } catch {
      return null;
    }
    const shade = closing && options.shade ? element("div", "lg-photo-transfer-shade") : null;
    if (shade) stage.append(shade);
    stage.append(frame2);
    const pending3 = () => target instanceof HTMLImageElement && !target.complete;
    const fit = bounds2(options.bounds);
    let fallback = source;
    if (fit) {
      const rect = contained(fit.width, fit.height, width, height);
      fallback = {
        x: fit.x + rect.x,
        y: fit.y + rect.y,
        width: rect.w,
        height: rect.h,
        radius: 0,
        shape: "round"
      };
    }
    const destination = () => pending3() ? fallback : target instanceof HTMLImageElement && !target.naturalWidth ? null : bounds2(target);
    if (!destination()) return null;
    let settle, raf, timer;
    const finished = new Promise((resolve) => {
      settle = resolve;
    });
    const abort = new AbortController();
    const undo = restoreAttr(target, "data-lg-transfer-covered");
    const src = target.getAttribute("src");
    const stop = (completed) => {
      if (abort.signal.aborted) return;
      abort.abort();
      clearTimeout(timer);
      cancelAnimationFrame(raf);
      stage.remove();
      frame2.width = frame2.height = 0;
      undo();
      active2.delete(target);
      settle(completed);
    };
    const cancel = () => stop(false);
    const handle = { cancel, finished, frame: frame2 };
    active2.set(target, handle);
    target.setAttribute("data-lg-transfer-covered", "");
    container.append(stage);
    const opts = { signal: abort.signal, passive: true, capture: true };
    for (const type of ["resize", "pagehide", "pointerdown", "keydown", "wheel"])
      window.addEventListener(type, cancel, opts);
    document.addEventListener("visibilitychange", cancel, opts);
    target.addEventListener("error", cancel, opts);
    motion.addEventListener("change", cancel, opts);
    const values = Object.fromEntries(keys.map((k) => [k, new Spring(source[k])]));
    const lift = new Spring();
    const paint = (to, dt) => {
      const omega = closing ? 27 : 23;
      const p = clamp(lift.step(1, dt, omega, 0.87), 0, 1);
      let done2 = true;
      for (const key of keys) {
        const point = values[key];
        point.step(to[key], dt, omega, 0.87);
        if (Math.abs(point.x - to[key]) > 0.12 || Math.abs(point.v) > 2) done2 = false;
      }
      const { x, y, width: width2, height: height2, radius } = values;
      const style = frame2.style;
      style.transform = `translate3d(${x.x}px,${y.x}px,0)`;
      style.width = Math.max(1, width2.x) + "px";
      style.height = Math.max(1, height2.x) + "px";
      style.borderRadius = Math.max(0, radius.x) + "px";
      style.cornerShape = (closing ? to : source).shape;
      if (shade) shade.style.opacity = 1 - p;
      return done2;
    };
    paint(source, 0);
    let last = clock.now();
    function tick(now) {
      if (!target.isConnected || !stage.isConnected || src !== target.getAttribute("src")) return cancel();
      const to = destination();
      if (!to) return cancel();
      const done2 = paint(to, clamp((now - last) / 1e3, 0, 0.064));
      last = now;
      if (done2 && !pending3()) stop(true);
      else raf = clock.frame(tick);
    }
    timer = setTimeout(cancel, 900 / clock.rate);
    raf = clock.frame(tick);
    return handle;
  }

  // src/prewarm.js
  var surfaces = ["menu", "sheet"];
  var veil = "linear-gradient(transparent, transparent)";
  function header(density, mask) {
    const port = element("div");
    port.style.cssText = "position:absolute;inset:0;overflow:hidden;will-change:opacity;background:#31415b";
    const mark = element("div");
    mark.style.cssText = "position:absolute;inset:6px 47% 6px 6px;border-radius:18px;background:radial-gradient(circle at 20% 30%, #fff8, #fff1 65%, transparent)";
    const clip = element("div");
    clip.style.cssText = "position:absolute;top:6px;left:79px;overflow:hidden;border-radius:24px;width:122px;height:77px";
    const thumb = element("div");
    thumb.style.cssText = "position:absolute;inset:2px -6px -3px 28px;border-radius:13px;background:#fab5";
    const icon = glyph("M1 1Q21 5 4 22L24 10Q1 23 22 1L0 10Z");
    icon.style.cssText = "position:absolute;left:-2px;top:-1px;width:57px;height:48px;fill:#fff8";
    clip.append(thumb, icon);
    if (density >= 2 && mask) {
      const image = element("img");
      image.style.cssText = "position:absolute;left:-2px;top:-1px;width:57.5px;height:48px;transform:rotate(3deg)";
      image.src = mask;
      clip.append(image);
    }
    const bar = element("div");
    bar.style.cssText = "position:relative;z-index:0;width:160px;height:102px";
    for (const [sigma, height] of [
      [0.71, 100],
      [1.82, 75],
      [3.87, 54]
    ]) {
      const band = element("span");
      band.style.cssText = "position:absolute;inset:0 0 auto;z-index:-2;mask-image:linear-gradient(black 60%, transparent)";
      band.style.height = height + "%";
      band.style.backdropFilter = "blur(" + sigma / density + "px)";
      if (height === 100) band.style.opacity = "0.98";
      bar.append(band);
    }
    port.append(mark, clip, bar);
    if (density < 2) return [port];
    const frame2 = element("div");
    frame2.style.cssText = "position:absolute;inset:0;transform:scale(1.05);transform-origin:75% 75%";
    Object.assign(port.style, { height: "100px", overflow: "auto", scrollbarWidth: "none" });
    bar.style.transform = "translateY(" + 0.5 / density + "px)";
    frame2.append(port);
    const still = bar.firstElementChild.cloneNode();
    Object.assign(still.style, { inset: "0 auto auto 0", width: "16px", height: "12px", zIndex: "1" });
    return [frame2, still];
  }
  function* transition(root, glass, theme, menu) {
    const layer2 = element("div");
    layer2.dataset.theme = theme;
    layer2.style.cssText = "position:absolute;inset:0;overflow:hidden";
    root.append(layer2);
    const panel = element("div");
    panel.style.cssText = "display:grid;position:relative;width:186px;height:256px;overflow:hidden;font:20px sans-serif";
    for (let i = 0; i < 4; i++) {
      const row = element("span", "", "•••");
      row.style.cssText = "position:relative;align-content:center;padding-left:16px;border-radius:99px";
      if (menu && i === 0) {
        const icon = glyph(symbols.done);
        icon.style.cssText = "display:block;width:20px;height:20px";
        row.prepend(icon);
      }
      panel.append(row);
    }
    const surface2 = new MorphSurface(layer2, panel);
    try {
      surface2.frame.style.cssText = "position:absolute;inset:0 auto auto 0;isolation:isolate;transform-origin:0 0";
      for (const node of [surface2.base, surface2.shine, surface2.viewport]) {
        Object.assign(node.style, {
          position: "absolute",
          inset: "0",
          borderRadius: "inherit",
          cornerShape: "inherit"
        });
      }
      surface2.viewport.style.overflow = "hidden";
      surface2.back.pane.style.background = theme === "dark" ? "linear-gradient(#0001, transparent), #191919cc" : "#f6f6f894";
      surface2.handoff = handoff(glass.host, glass);
      const rect = glass.root.getBoundingClientRect();
      const origin = layer2.getBoundingClientRect();
      const sx = layer2.offsetWidth / origin.width;
      const sy = layer2.offsetHeight / origin.height;
      surface2.configure(
        {
          x: (rect.x - origin.x) * sx,
          y: (rect.y - origin.y) * sy,
          width: rect.width * sx,
          height: rect.height * sy,
          radius: rect.width * sx / 2
        },
        { x: 16, y: 42, width: 186, height: 256, radius: 38.5, attached: true, pullDown: true },
        glass.host
      );
      surface2.goal = 1;
      for (const t of menu ? [16, 23, 32, 58, 96, 143, 217, 330, 460] : [23, 143]) {
        if (t === 460) panel.style.overflowY = "auto";
        surface2.motion.seek(true, t / 1e3);
        surface2.draw();
        if (theme === "light")
          surface2.base.style.boxShadow = "inset 0 1px 1px #fffc,inset 0 0 0 1px #8884";
        yield;
      }
    } finally {
      surface2.handoff?.restore();
      surface2.destroy();
      layer2.remove();
    }
  }
  function* sample2(root, theme, menu, sheet) {
    const half = element("div");
    half.style.cssText = "position:absolute;inset:0 0 0 47%;background:#e7bd8a";
    const target = action("•••");
    target.style.cssText = "margin:44px 24px;border-radius:50%;border:none;width:52px;height:52px;background:#ffffff50";
    root.append(half, target);
    const button = new GlassButton(target, {
      styled: false,
      light: "sdr",
      theme,
      blur: 2,
      bezel: 13,
      refraction: 21
    });
    try {
      const { glass } = button;
      if (sheet) {
        const density = devicePixelRatio * (root.host.currentCSSZoom || 1);
        const layers = header(density, glass.maps?.mask);
        root.append(...layers);
        half.style.willChange = "transform";
        half.style.transform = "translateX(" + 0.5 / density + "px)";
        yield;
        for (const layer2 of layers) layer2.remove();
      }
      const unit = scaleOf(target);
      const rect = target.getBoundingClientRect();
      const press = new PressMotion(buttonResponse);
      press.touch(unit, true);
      const field = new ContactField(rect.x + rect.width / 2, rect.y + rect.height / 2, unit, rect, {
        width: target.offsetWidth,
        height: target.offsetHeight
      });
      field.direct = true;
      field.advance(0);
      for (const t of menu ? [8, 19, 32, 58, 85, 135] : [8, 85]) {
        press.step(true, t / 1e3 - press.age, 0, 0, field.layout);
        glass.feedback.present(press, 0.5, 0.5, field);
        yield;
      }
      yield* transition(root, glass, theme, menu);
      if (sheet) {
        field.release(0, 0.88);
        field.advance(170);
        press.step(false, 0.027, 0, 0, field.layout);
        glass.feedback.present(press, 0.5, 0.5, field);
        yield;
      }
    } finally {
      button.destroy();
    }
  }
  var active3;
  var done = /* @__PURE__ */ new Set();
  var profile;
  function profileKey(container, appearance) {
    return [
      appearance,
      devicePixelRatio,
      container.currentCSSZoom,
      scaleOf(container),
      getComputedStyle(container).getPropertyValue("--lg-blur-scale")
    ].join("/");
  }
  function visible(node) {
    const bounds4 = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return bounds4.width > 0 && bounds4.height > 0 && bounds4.right > 0 && bounds4.bottom > 0 && bounds4.top < innerHeight && bounds4.left < innerWidth && style.visibility === "visible" && style.maskImage !== "none" && node.checkVisibility?.({ opacityProperty: true, contentVisibilityAuto: true }) !== false;
  }
  async function prewarmGlass({
    surfaces: wanted = surfaces,
    container = globalThis.document?.body,
    theme = "inherit",
    signal
  } = {}) {
    if (!Array.isArray(wanted) || !wanted.length || wanted.some((s) => !surfaces.includes(s)))
      throw RangeError("Expected menu or sheet surfaces");
    if (!["light", "dark", "auto", "inherit"].includes(theme)) throw RangeError("Invalid theme");
    if (signal?.aborted || !container?.isConnected || container.ownerDocument !== document || document.hidden || autoLens() !== "svg" || !CSS.supports("mask-image", veil) || matchMedia("print, (forced-colors: active)").matches)
      return false;
    const events2 = new AbortController();
    let stop, raf;
    const cancelled = new Promise((resolve) => stop = () => resolve(false));
    const listen = { signal: events2.signal, capture: true, passive: true };
    signal?.addEventListener("abort", stop, listen);
    document.addEventListener("visibilitychange", stop, listen);
    for (const event of ["pagehide", "pointerdown", "keydown", "wheel"])
      window.addEventListener(event, stop, listen);
    let finish, node;
    const paint = async () => {
      const painted = await Promise.race([
        cancelled,
        new Promise((resolve) => {
          const next = () => {
            raf = requestAnimationFrame(() => resolve(true));
          };
          raf = requestAnimationFrame(next);
        })
      ]);
      return painted && container.isConnected && (!node || node.parentNode === container && visible(node));
    };
    try {
      while (active3) if (!await Promise.race([cancelled, active3])) return false;
      const appearance = resolveTheme(container, theme);
      const key = profileKey(container, appearance);
      const missing = wanted.filter((s) => key !== profile || !done.has(s));
      if (!missing.length) return true;
      active3 = new Promise((resolve) => finish = () => resolve(true));
      if (!await paint()) return false;
      node = element("div");
      node.inert = true;
      node.setAttribute("aria-hidden", "true");
      node.style.cssText = "all:initial;visibility:inherit;direction:ltr;position:fixed;z-index:2147483647;left:0;top:0;width:288px;height:354px;max-width:100%;max-height:100%;contain:strict;isolation:isolate;pointer-events:none;overflow:hidden;background:#12345b";
      node.style.setProperty("mask-image", veil, "important");
      const root = node.attachShadow({ mode: "closed" });
      container.append(node);
      if (!visible(node)) return false;
      for (const _ of sample2(root, appearance, missing.includes("menu"), missing.includes("sheet"))) {
        if (!await paint()) return false;
      }
      if (!await paint() || key !== profileKey(container, resolveTheme(container, theme))) return false;
      if (key !== profile) {
        profile = key;
        done.clear();
      }
      for (const name of missing) done.add(name);
      return true;
    } finally {
      events2.abort();
      if (raf != null) cancelAnimationFrame(raf);
      node?.remove();
      if (finish) {
        active3 = null;
        finish();
      }
    }
  }

  // src/caret.js
  function bounds3(field, from, to = from) {
    const range = field.createValueRange(from, to);
    try {
      return range.getBoundingClientRect();
    } finally {
      range.disconnect();
    }
  }
  function blank(field, box, css, text, index) {
    let prev = index;
    while (prev && text[prev - 1] === "\n") prev--;
    const base = prev ? bounds3(field, prev) : null;
    if (css.textIndent !== "0px" || base && !base.height) return;
    const size = parseFloat(css.fontSize);
    const line = parseFloat(css.lineHeight) || size * 1.2;
    const left = field.clientLeft + parseFloat(css.paddingLeft);
    const right = field.clientLeft + field.clientWidth - parseFloat(css.paddingRight);
    const top = field.clientTop + parseFloat(css.paddingTop);
    const bottom = field.clientTop + field.clientHeight - parseFloat(css.paddingBottom);
    const align = css.textAlign;
    const rtl = css.direction === "rtl";
    const end = align === "right" || (rtl ? align === "start" : align === "end");
    const x = align === "center" ? (left + right) / 2 : end ? right : left;
    const h = field.offsetHeight;
    let y = (top + bottom) / 2;
    if (field.localName === "textarea") {
      y = base ? (base.y + base.height / 2 - box.y) / box.height * h : top + line / 2 - field.scrollTop;
      y += (index - prev) * line;
    }
    return {
      x: x / field.offsetWidth,
      y: y / h,
      height: base ? base.height / box.height : Math.min(size * 1.3, line) / h
    };
  }
  function position(field, index) {
    if (index === null || index !== field.selectionEnd || !field.matches(":read-write")) return;
    const box = field.getBoundingClientRect();
    const css = getComputedStyle(field);
    if (!box.width || !box.height || css.writingMode !== "horizontal-tb" || css.anchorName !== (field.dataset.lgClearAnchor || "--lg-editor"))
      return;
    const multiline = field.localName === "textarea";
    const text = field.value;
    if (!text || multiline && (!index || text[index - 1] === "\n") && (!text[index] || text[index] === "\n")) {
      return blank(field, box, css, text, index);
    }
    const rect = bounds3(field, index);
    if (!rect.height) return;
    if (multiline && index && index < text.length && text[index] !== "\n") {
      const next = bounds3(field, index, index + 1);
      if (next.height && Math.abs(next.y - rect.y) > rect.height / 2) return;
    }
    return {
      x: (rect.x - box.x) / box.width,
      y: (rect.y + rect.height / 2 - box.y) / box.height,
      height: rect.height / box.height
    };
  }
  var GlassCaret = class extends Enhancement {
    constructor(field, { clear = field.hasAttribute("data-lg-clear") } = {}) {
      super(field);
      if (!field.matches("input,textarea")) throw TypeError("Expected an input or textarea");
      if (!CSS.supports("width: anchor-size(width)")) return;
      if (clear && field.matches("input:is([type=text],[type=search],:not([type]),[type=tel],[type=url])") && !field.closest(".lg-search-content") && CSS.supports("anchor-name: attr(data-lg-clear-anchor type(<custom-ident>))")) {
        const anchor = "--" + uid("editor");
        this.attr(field, "data-lg-clear-anchor", anchor);
        this.clear = bindClear(this, field);
        this.clear.classList.add("lg-clear-field");
        this.clear.style.positionAnchor = anchor;
      }
      if (!field.createValueRange) return;
      this.on(field, "focus", () => this.start());
      this.on(field, "blur", () => this.stop());
      this.on(field, "compositionstart", () => {
        this.composing = true;
        this.hide();
      });
      this.on(field, "compositionend", () => {
        this.composing = false;
        this.refresh();
      });
      this.on(field, "input", () => {
        this.typed = true;
        this.refresh();
      });
      this.on(field, "selectionchange", () => this.refresh());
      this.on(field, "scroll", () => {
        this.slide?.cancel();
        this.refresh();
      });
      this.on(field, "pointerdown", () => {
        if (this.layer) {
          this.tap = true;
          this.refresh();
        }
      });
      if (field.form) this.on(field.form, "reset", () => this.refresh());
      this.undo.push(() => this.stop());
      if (activeIn(field) === field) this.start();
    }
    start() {
      const field = this.host;
      if (this.layer || !field.matches("textarea,input:is([type=search],[type=text],:not([type]),[type=url],[type=tel])"))
        return;
      const layer2 = this.layer = element("span", "lg-caret-layer");
      if (this.clear) layer2.style.positionAnchor = this.clear.style.positionAnchor;
      layer2.setAttribute("aria-hidden", "true");
      layer2.hidden = true;
      this.bar = element("span", "lg-caret");
      layer2.append(this.bar);
      field.after(layer2);
      this.observer = new ResizeObserver(() => this.refresh());
      this.observer.observe(field);
      this.fonts = () => this.refresh();
      field.ownerDocument.fonts.addEventListener("loadingdone", this.fonts);
      this.refresh();
    }
    stop() {
      if (!this.layer) return;
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.observer.disconnect();
      this.host.ownerDocument.fonts.removeEventListener("loadingdone", this.fonts);
      this.layer.remove();
      this.layer = this.bar = this.last = this.slide = null;
      this.composing = this.tap = this.typed = false;
    }
    hide() {
      this.slide?.cancel();
      if (this.layer) this.layer.hidden = true;
      this.last = null;
    }
    refresh() {
      if (this.clear && !this.dead) refreshClear(this.clear, this.host);
      if (!this.layer || this.frame) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        const { tap, typed } = this;
        this.tap = this.typed = false;
        const field = this.host;
        if (this.composing || activeIn(field) !== field || field.type === "password") return this.hide();
        const index = field.selectionStart;
        let pos;
        try {
          pos = position(field, index);
        } catch {
        }
        if (!pos || pos.x < -5e-3 || pos.x > 1.005 || pos.y < 0 || pos.y > 1) return this.hide();
        const bar = this.bar;
        const old = this.last;
        if (old && (typed || tap || old.index !== index)) {
          this.slide?.cancel();
          const blink = bar.getAnimations().find((a) => a.animationName === "lg-caret-blink");
          if (blink) blink.currentTime = 0;
        }
        if (tap && !typed && old && Math.abs(pos.y - old.y) < 0.01 && old.x !== pos.x && !reduceMotion().matches) {
          const dx = (old.x - pos.x) * field.offsetWidth;
          this.slide = bar.animate([{ transform: "translateX(" + dx + "px)" }, { transform: "none" }], {
            duration: 110,
            easing: "cubic-bezier(.2,.8,.3,1)"
          });
        }
        bar.style.left = Math.max(0, Math.min(1, pos.x)) * 100 + "%";
        bar.style.top = pos.y * 100 + "%";
        bar.style.height = pos.height * 100 + "%";
        this.layer.hidden = false;
        this.last = { x: pos.x, y: pos.y, index };
      });
    }
  };

  // src/controls.js
  function wrap(instance, cls) {
    const input = instance.host;
    const shell = element("span", "lg-control " + cls);
    input.before(shell);
    shell.append(input);
    instance.undo.push(() => {
      if (shell.contains(input)) shell.replaceWith(input);
      else shell.remove();
    });
    if (input.form) {
      let timer;
      instance.on(input.form, "reset", (event) => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (!instance.dead && !event.defaultPrevented) instance.refresh();
        }, 0);
      });
      instance.undo.push(() => clearTimeout(timer));
    }
    return shell;
  }
  var switchGloss = "linear-gradient(160deg,#17273e0f,transparent 48%,#ffffff0b 68%,#ffffff38)";
  var switchBacking = "#ffffff0f";
  var trackObservers = /* @__PURE__ */ new WeakMap();
  var trackOwners = /* @__PURE__ */ new WeakMap();
  function resizeTracks(entries2) {
    const sizes = entries2.map(({ target }) => trackOwners.get(target)?.measure());
    let failure;
    for (const size of sizes) {
      if (!size) continue;
      try {
        size.track.applyLayout(size);
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure) throw failure;
  }
  var GlassTrack = class extends Enhancement {
    constructor(input, isSwitch) {
      super(input);
      if (!input.matches(isSwitch ? "input[type=checkbox]" : "input[type=range]"))
        throw TypeError("Expected a native " + (isSwitch ? "checkbox" : "range"));
      this.isSwitch = isSwitch;
      if (isSwitch) this.attr(input, "role", "switch");
      this.shell = wrap(this, isSwitch ? "lg-switch" : "lg-range");
      this.track = element("span", "lg-track");
      this.fill = element("span", "lg-track-fill");
      this.track.append(this.fill);
      this.thumb = element("span", "lg-knob");
      this.thumb.setAttribute("aria-hidden", "true");
      this.shell.prepend(this.track, this.thumb);
      bindControlLight(this.shell, this.events.signal, this.track);
      this.lens = makeBackdrop(this.thumb, true);
      const pane = this.lens.pane.style;
      pane.background = isSwitch ? switchBacking : "linear-gradient(165deg,#ffffff0d,#ffffff1a 55%,#ffffff14)";
      pane.boxShadow = isSwitch ? "inset 1px 1px 1px #15305732,inset 1px 4px 9px #10234020,inset -1px -1px 1px #fff8" : "inset 0 -1px 1px #ffffff40,inset 0 1px 3px #17191c19";
      this.solid = element("span", "lg-knob-solid");
      this.rim = element("span", "lg-knob-rim");
      this.thumb.append(this.solid, this.rim);
      this.light = illumination(this.thumb);
      this.media = matchMedia("(dynamic-range: high)");
      this.motion = reduceMotion();
      this.lift = new Spring();
      this.droplet = new Droplet();
      if (isSwitch) {
        this.raised = false;
        this.tint = new SwitchTint(input.checked);
        this.pulse = element("span", "lg-switch-pulse");
        this.track.append(this.pulse);
      } else this.pull = new SliderPull();
      this.position = new Spring(this.fraction());
      this.target = this.position.x;
      this.down = false;
      this.travelling = false;
      this.on(input, "input", (event) => {
        const jump = isSwitch ? !this.down : this.point && !this.point.moved;
        if (jump && event.isTrusted && this.fraction() !== (isSwitch ? this.target : this.position.x)) {
          this.travelling = true;
          this.needsLift = true;
        }
        this.refresh();
      });
      this.on(input, "change", () => this.refresh());
      this.on(this.media, "change", () => this.layout());
      this.on(this.motion, "change", () => this.refresh());
      this.on(input, "pointerdown", (e) => {
        if (e.button !== 0 || !e.isPrimary || input.matches(":disabled") || e.defaultPrevented) return;
        input.setPointerCapture(e.pointerId);
        this.down = true;
        if (isSwitch) this.travelling = false;
        this.ignoreClick = false;
        this.holdUntil = this.clock.now() + 96;
        this.needsLift = true;
        this.point = { id: e.pointerId, x: e.clientX, initial: this.fraction(), moved: false };
        this.pull?.start(e.clientX, this.shell, this.distance, this.point.initial, this.direction);
        this.wake();
      });
      this.on(input, "pointermove", (e) => {
        const point = this.point;
        if (e.pointerId !== point?.id) return;
        const dx = e.clientX - point.x;
        if (Math.abs(dx) > 4) point.moved = true;
        if (!isSwitch) {
          if (point.moved) this.travelling = false;
          if (!this.motion.matches) {
            this.pull.move(e.clientX);
            if (this.pull.target || this.pull.animation) this.wake();
          }
          return;
        }
        if (point.moved) {
          this.target = clamp(point.initial + dx / (this.distance || 24) * this.direction, 0, 1);
          this.tint.preview(this.target);
          this.wake();
        }
      });
      const end = (e) => {
        const point = this.point;
        if (!point || e.pointerId !== void 0 && e.pointerId !== point.id) return;
        this.down = false;
        this.point = null;
        if (e.type !== "pointerup") {
          this.travelling = false;
          this.needsLift = false;
          this.holdUntil = 0;
        }
        if (isSwitch && point.moved && e.type === "pointerup" && !input.matches(":disabled")) {
          this.ignoreClick = true;
          clearTimeout(this.ignoreTimer);
          this.ignoreTimer = setTimeout(() => {
            this.ignoreClick = false;
          }, 350);
          const next = this.target >= 0.5;
          if (input.checked !== next) {
            input.checked = next;
            updateInput(input);
          }
        }
        this.refresh();
      };
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) this.on(input, type, end);
      this.on(window, "blur", end);
      this.on(
        input,
        "click",
        (e) => {
          if (this.ignoreClick && e.detail) {
            e.preventDefault();
            e.stopImmediatePropagation();
            this.ignoreClick = false;
          }
        },
        { capture: true }
      );
      this.on(input, "keydown", (e) => {
        if ([
          " ",
          "ArrowLeft",
          "ArrowRight",
          "ArrowUp",
          "ArrowDown",
          "PageUp",
          "PageDown",
          "Home",
          "End"
        ].includes(e.key)) {
          if (!isSwitch) this.travelling = false;
          this.needsLift = true;
          this.holdUntil = this.clock.now() + 96;
          this.down = true;
          this.wake();
        }
      });
      const release = () => {
        if (this.down && !this.point) {
          this.down = false;
          this.wake();
        }
      };
      this.on(input, "keyup", release);
      this.on(input, "blur", release);
      this.on(window, "blur", release);
      this.observeSize();
      this.layout();
    }
    observeSize() {
      const { shell } = this;
      const doc = shell.ownerDocument;
      let observer2 = trackObservers.get(doc);
      if (!observer2) {
        observer2 = new ResizeObserver(resizeTracks);
        trackObservers.set(doc, observer2);
      }
      trackOwners.set(shell, this);
      observer2.observe(shell);
      this.undo.push(() => {
        observer2.unobserve(shell);
        trackOwners.delete(shell);
      });
    }
    fraction() {
      const input = this.host;
      if (this.isSwitch) return +input.checked;
      const min = Number(input.min || 0), max = Number(input.max || 100);
      return max <= min ? 0 : clamp((input.valueAsNumber - min) / (max - min), 0, 1);
    }
    refresh() {
      this.target = this.fraction();
      this.tint?.preview(this.target);
      this.wake();
    }
    layout() {
      const size = this.measure();
      if (size) this.applyLayout(size);
    }
    measure() {
      if (this.dead) return;
      const clientWidth = this.shell.clientWidth;
      if (!clientWidth) return;
      const direction = getComputedStyle(this.host).direction === "rtl" ? -1 : 1;
      const style = getComputedStyle(this.thumb);
      const w = pressLength(this.thumb.clientWidth, parseFloat(style.width));
      const h = pressLength(this.thumb.clientHeight, parseFloat(style.height));
      if (!w || !h) return;
      const unit = scaleOf(this.shell);
      const width = pressLength(clientWidth, parseFloat(getComputedStyle(this.shell).width));
      const enclosedWidth = style.getPropertyValue("--lg-contain-thumb").trim() === "1" ? w : 0;
      return { track: this, direction, w, h, unit, width, enclosedWidth };
    }
    applyLayout({ direction, w, h, unit, width, enclosedWidth }) {
      if (this.dead) return;
      this.direction = direction;
      this.unit = unit;
      this.distance = Math.max(0, width - (this.isSwitch ? 42 : 36) * this.unit);
      if (!this.isSwitch) {
        this.cap = Math.max(0, (w - h) / 2);
        this.shell.style.setProperty("--lg-range-cap", this.cap + "px");
        this.track.style.direction = this.direction < 0 ? "rtl" : "ltr";
      }
      this.enclosedWidth = enclosedWidth;
      this.restSize = 36 * this.unit / w;
      this.restY = 24 * this.unit / h;
      const mapKey = [w, h, this.unit, devicePixelRatio].join("/");
      if (this.mapKey !== mapKey) {
        this.refract = dropletLens(
          this.lens,
          this.thumb,
          this.rim,
          this.isSwitch ? "switch" : "slider",
          w,
          h,
          36 * this.unit,
          24 * this.unit,
          this.unit
        );
        this.staticFilter = this.lens.pane.style.backdropFilter;
        this.mapKey = mapKey;
      }
      this.rim.style.background = this.isSwitch && this.media.matches ? 'url("' + white4x + '") center/cover' : "white";
      this.paint();
    }
    paint() {
      if (this.distance === void 0) return;
      liftLayer(this.shell, this.down, this.travelling || this.needsLift || this.lift.x || this.lift.v);
      const p = clamp(this.lift.x, 0, 1);
      const stretch = this.motion.matches ? 0 : this.droplet.strain * p;
      const size = this.restSize;
      const sx = (size + (1 - size) * this.lift.x) * (1 + 0.93 * stretch);
      const span = Math.max(0, this.distance - this.enclosedWidth * (sx - size));
      const x = (this.position.x - 0.5) * span * this.direction;
      const restY = this.restY;
      const sy = (restY + (1 - restY) * this.lift.x) * (1 - stretch);
      this.thumb.style.transform = "translate(calc(-50% + " + x + "px),-50%) scale(" + sx + "," + sy + ")";
      this.thumb.style.boxShadow = "0 " + (2 + 4 * p) + "px " + (8 + 8 * p) + "px rgb(19 26 65 / " + (0.22 - 0.065 * p) + ")";
      this.solid.style.opacity = 1 - p;
      this.rim.style.opacity = p * (this.isSwitch ? this.media.matches ? 0.55 : 0.95 : 0.24);
      this.refract(p);
      const blur = 2.65 * Math.sin(Math.PI * p);
      this.lens.pane.style.backdropFilter = !p ? "none" : blur > 0.05 ? "blur(" + blur.toFixed(2) + "px) " + this.staticFilter : this.staticFilter;
      this.light.paint(this.isSwitch ? p * 0.6 : 0, this.media.matches, 1.8);
      if (this.isSwitch) {
        if (this.raised !== !!p) {
          this.raised = !!p;
          this.lens.pane.style.background = p ? switchGloss : switchBacking;
        }
        this.fill.style.opacity = clamp(this.tint.x, 0, 1);
        this.pulse.style.opacity = 0.21 * this.tint.pulse;
      } else this.fill.style.width = 100 * sliderFill(this.position.x, this.distance, this.cap) + "%";
    }
    wake() {
      if (this.dead) return;
      if (this.motion.matches) {
        cancelAnimationFrame(this.raf);
        this.raf = 0;
        this.needsLift = false;
        this.holdUntil = 0;
        this.travelling = false;
        this.lift.reset(+this.down);
        this.position.reset(this.target);
        this.droplet.reset();
        this.pull?.clear();
        this.tint?.reset(this.tint.target);
        this.paint();
        return;
      }
      if (this.raf) return;
      this.time = this.clock.now();
      this.raf = this.clock.frame((t) => this.tick(t));
    }
    tick(t) {
      this.raf = 0;
      const elapsed = Math.max(0, t - this.time) / 1e3;
      const delta = this.travelling ? Math.min(elapsed, 1 / 30) : elapsed;
      this.time = t;
      const pressing = this.down || this.travelling || t < this.holdUntil || this.needsLift;
      this.lift.step(+!!pressing, delta / liftTimeScale, pressing ? 65 : 25, pressing ? 0.72 : 0.67);
      if (this.lift.x > 0.92) this.needsLift = false;
      const previous = this.position.x;
      if (this.travelling) {
        this.position.step(this.target, delta, this.isSwitch ? 32 : 23, 0.9);
        if (Math.abs(this.target - this.position.x) < 3e-3 && Math.abs(this.position.v) < 0.6) {
          this.position.reset(this.target);
          this.travelling = false;
          if (this.isSwitch) {
            this.lift.reset(1);
            this.holdUntil = t + 100;
          }
        }
      } else {
        this.position.step(this.target, delta, this.down ? 108 : 35, this.down ? 1 : 0.78);
      }
      const travel = this.isSwitch ? 86 : (this.distance || 0) / (this.unit || 1);
      const dx = (this.position.x - previous) * travel * (this.direction || 1);
      this.droplet.move(dx, delta, this.down || this.travelling);
      const pulling = this.pull?.step(!!this.point, delta);
      this.tint?.advance(delta);
      this.paint();
      if (pulling || this.tint?.moving || this.droplet.moving || this.lift.x !== +this.down || this.position.x !== this.target || this.lift.v || this.position.v || pressing && !this.down)
        this.raf = this.clock.frame((now) => this.tick(now));
    }
    destroy() {
      if (this.dead) return;
      cancelAnimationFrame(this.raf);
      clearTimeout(this.ignoreTimer);
      this.pull?.clear();
      super.destroy();
    }
  };
  var GlassSwitch = class extends GlassTrack {
    constructor(input) {
      super(input, true);
    }
  };
  var GlassSlider = class extends GlassTrack {
    constructor(input) {
      super(input, false);
    }
  };
  var GlassStepper = class extends Enhancement {
    constructor(input) {
      super(input);
      if (!input.matches("input[type=number]")) throw TypeError("Expected a number input");
      const shell = this.shell = wrap(this, "lg-stepper");
      bindControlLight(shell, this.events.signal);
      this.minus = action("−");
      this.plus = action("＋");
      shell.prepend(this.minus);
      shell.append(this.plus);
      for (const [el, increment] of [
        [this.minus, -1],
        [this.plus, 1]
      ]) {
        el.setAttribute("aria-label", increment > 0 ? "增加" : "减少");
        this.on(el, "click", () => {
          const old = input.value;
          if (input.disabled || input.readOnly) return;
          if (increment > 0) input.stepUp();
          else input.stepDown();
          if (input.value !== old) updateInput(input);
          this.refresh();
        });
      }
      this.on(input, "input", () => this.refresh());
      this.observer = new MutationObserver(() => this.refresh());
      this.observer.observe(input, {
        attributes: true,
        attributeFilter: ["disabled", "readonly", "min", "max", "step", "value"]
      });
      this.refresh();
    }
    refresh() {
      const input = this.host, locked = input.disabled || input.readOnly;
      this.minus.disabled = locked || input.min !== "" && input.valueAsNumber <= Number(input.min);
      this.plus.disabled = locked || input.max !== "" && input.valueAsNumber >= Number(input.max);
    }
    destroy() {
      this.observer.disconnect();
      super.destroy();
    }
  };
  var GlassSegment = class extends GlassTabs {
    constructor(host, options = {}) {
      const restore = host.classList.contains("lg-segment") ? null : addClass(host, "lg-segment");
      try {
        super(host, { glass: false, ...options });
      } catch (error) {
        restore?.();
        throw error;
      }
      if (restore) this.restore.push(restore);
    }
  };
  var GlassPicker = class extends Enhancement {
    constructor(select, options = {}) {
      super(select);
      if (!select.matches("select")) throw TypeError("Use an HTML select");
      this.shell = wrap(this, "lg-picker");
      this.attr(select, "hidden", "");
      this.button = action("", "lg-picker-button");
      this.panel = element("div");
      this.panel.hidden = true;
      this.label = element("span");
      this.label.dataset.glassContent = "";
      this.button.append(this.label);
      this.shell.append(this.button, this.panel);
      this.menu = new GlassMenu(
        this.button,
        this.panel,
        {
          ...options,
          onSelect: ({ item }) => {
            const option = select.options[Number(item.dataset.index)];
            if (!option || option.disabled) return;
            const changed = select.multiple || !option.selected;
            if (select.multiple) option.selected = !option.selected;
            else select.selectedIndex = option.index;
            this.refresh();
            if (changed) updateInput(select);
            return !select.multiple;
          }
        },
        // Keep the compact menu's glass transition and the form's natural type size.
        { width: 220, reveal: true }
      );
      this.on(select, "change", () => this.refresh());
      this.on(select, "invalid", (e) => {
        e.preventDefault();
        this.button.setAttribute("aria-invalid", "true");
        this.button.focus();
      });
      this.observer = new MutationObserver(() => this.refresh());
      this.observer.observe(select, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true
      });
      this.refresh();
    }
    refresh() {
      const input = this.host;
      this.button.disabled = input.matches(":disabled");
      if (input.validity.valid) this.button.removeAttribute("aria-invalid");
      this.label.textContent = Array.from(input.selectedOptions, (o) => o.label).join("、") || "选择";
      this.button.setAttribute(
        "aria-label",
        (input.getAttribute("aria-label") || input.title || "选择") + " " + this.label.textContent
      );
      const buttons2 = Array.from(input.options, (option, i) => {
        const button = this.panel.children[i] || action("");
        button.textContent = option.label;
        button.dataset.index = i;
        button.dataset.value = option.value;
        button.disabled = option.matches(":disabled");
        button.hidden = option.hidden;
        button.setAttribute("role", input.multiple ? "menuitemcheckbox" : "menuitemradio");
        button.setAttribute("aria-checked", String(option.selected));
        return button;
      });
      const old = this.panel.children;
      if (old.length !== buttons2.length) this.panel.replaceChildren(...buttons2);
      this.menu.refreshItems();
      this.menu.refresh();
    }
    destroy() {
      this.observer.disconnect();
      this.menu.destroy();
      super.destroy();
    }
  };
  var GlassSearch = class extends Enhancement {
    constructor(input, { tokens = false, caret = input.hasAttribute("data-lg-caret"), ...options } = {}) {
      super(input);
      this.shell = wrap(this, "lg-search");
      this.tokens = tokens ? [] : null;
      const row = searchContent(this.shell, input);
      this.clear = bindClear(this, input, () => this.setTokens([]));
      try {
        this.glass = this.ensureGlass(this.shell, {
          ...this.shell.closest(".lg-ui.lg-toolbar") ? buttonMaterial : {
            variant: "regular",
            bezel: 11,
            blur: 7,
            refraction: 17,
            shine: 0.58
          },
          ...options
        });
      } catch (error) {
        this.destroy();
        throw error;
      }
      if (caret) {
        this.caret = new GlassCaret(input);
        this.undo.push(() => this.caret.destroy());
      }
      this.on(row, "click", (e) => {
        if (e.target === row && !input.matches(":disabled")) input.focus();
      });
      this.on(input, "input", () => this.refresh());
      this.on(input, "keydown", (e) => {
        if (e.isComposing || !tokens || input.readOnly || input.matches(":disabled")) return;
        const value = input.value.trim();
        if (e.key === "Enter" && value) {
          e.preventDefault();
          this.setTokens([...this.tokens, value]);
          input.value = "";
          updateInput(input);
        } else if (e.key === "Backspace" && !value && this.tokens.length) {
          e.preventDefault();
          this.setTokens(this.tokens.slice(0, -1));
        }
      });
      this.refresh();
    }
    setTokens(values) {
      if (!this.tokens) return;
      this.tokens = [...new Set(values)];
      for (const old of this.shell.querySelectorAll(".lg-token")) old.remove();
      for (const value of this.tokens) {
        const chip = action(value + " ×", "lg-token");
        chip.setAttribute("aria-label", "移除 " + value);
        chip.onclick = () => {
          if (this.host.matches(":disabled") || this.host.readOnly) return;
          this.setTokens(this.tokens.filter((v) => v !== value));
          this.host.focus();
        };
        this.host.before(chip);
      }
      this.refresh();
      emit(this.host, "glasstokens", { values: this.tokens.slice() });
    }
    refresh() {
      refreshClear(this.clear, this.host, this.tokens?.length);
      this.caret?.refresh();
      const disabled2 = this.host.matches(":disabled");
      if (disabled2) this.glass.feedback.reset();
      for (const chip of this.shell.querySelectorAll(".lg-token")) chip.disabled = this.clear.disabled;
    }
  };

  // src/dialog-motion.js
  var alertDuration = 350;
  var fade = [
    [0, 0],
    [17, 0.072],
    [33, 0.21],
    [50, 0.366],
    [67, 0.506],
    [83, 0.6],
    [100, 0.686],
    [117, 0.761],
    [133, 0.819],
    [150, 0.867],
    [167, 0.899],
    [200, 0.95],
    [217, 0.965],
    [250, 0.98],
    [300, 0.996],
    [350, 1]
  ];
  function alertFrames(open, pose) {
    const start = pose ?? { opacity: open ? 0 : 1, scale: open ? 1.2 : 1 };
    return fade.map(([ms, f]) => ({
      offset: ms / alertDuration,
      scale: 1 + (start.scale - 1) * (1 - f),
      opacity: start.opacity + (+open - start.opacity) * f
    }));
  }
  function interruptDialog(owner) {
    let pose;
    const previous = owner.animation;
    if (previous) {
      if (owner.host.open && previous.playState !== "idle") {
        const style = getComputedStyle(owner.host);
        if (owner.alert) pose = { opacity: Number(style.opacity), scale: parseFloat(style.scale) || 1 };
        else if (owner.sheet) pose = { translate: style.translate };
      }
      previous.onfinish = null;
      previous.cancel();
      owner.animation = null;
    }
    owner.veil?.cancel();
    owner.veil = null;
    return pose;
  }
  function animateAlert(owner, open, pose) {
    const frames = alertFrames(open, pose);
    const timing = { duration: alertDuration, fill: open ? "none" : "forwards" };
    if (owner.modal) {
      owner.veil = owner.clock.animate(
        owner.host,
        frames.map(({ opacity, offset }) => ({ opacity, offset })),
        {
          ...timing,
          pseudoElement: "::backdrop"
        }
      );
    }
    owner.animation = owner.clock.animate(owner.host, frames, timing);
  }

  // src/presentation.js
  var openDialogs = /* @__PURE__ */ new Set();
  var belowScreen = (dialog) => "0 calc(100% + " + (48 + (parseFloat(getComputedStyle(dialog).marginBottom) || 0)) + "px)";
  var GlassDialog = class extends Enhancement {
    constructor(dialog, {
      kind = "sheet",
      theme = "inherit",
      dismissible = true,
      modal = true,
      detent = kind === "sheet" ? "large" : "medium",
      transition: transition2 = "slide",
      highlightRadius,
      dragHighlightRadius,
      edge
    } = {}) {
      super(dialog);
      if (!(dialog instanceof HTMLDialogElement)) throw TypeError("Expected a native dialog");
      if (!["medium", "large"].includes(detent)) throw RangeError("Unknown sheet height");
      this.kind = kind;
      this.alert = kind === "alert" || kind === "confirmation";
      this.modal = modal;
      this.dismissible = dismissible;
      this.transition = transition2;
      this.attr(dialog, "data-theme", theme);
      this.origin = dialog;
      this.syncTheme = watchTheme(
        dialog,
        () => theme === "inherit" ? this.origin?.closest?.("[data-lg-theme]")?.dataset.lgTheme || "inherit" : theme,
        this.events.signal,
        (value) => {
          dialog.dataset.theme = value;
          if (dialog.open) this.optics?.refresh();
          else if (!this.opened) this.sheet?.prepareWhenIdle();
        }
      );
      this.attr(dialog, "data-kind", kind);
      this.attr(dialog, "data-detent", detent);
      this.attr(dialog, "data-state", dialog.open ? "open" : "closed");
      this.cls(dialog, "lg-overlay");
      this.motion = reduceMotion();
      this.on(this.motion, "change", () => {
        if (this.motion.matches) {
          this.veil?.finish();
          this.animation?.finish();
        }
      });
      this.on(dialog, "cancel", (e) => {
        e.preventDefault();
        if (dismissible) this.close("cancel");
      });
      this.on(dialog, "close", () => {
        if (!dialog.open) this.done();
      });
      let backdropPress;
      const outside = (e) => {
        const b = dialog.getBoundingClientRect();
        return e.clientX < b.left || e.clientY < b.top || e.clientX > b.right || e.clientY > b.bottom;
      };
      this.on(
        dialog,
        "pointerdown",
        (e) => {
          if (e.isPrimary)
            backdropPress = dismissible && e.button === 0 && e.target === dialog && outside(e) ? e.pointerId : void 0;
        },
        { capture: true }
      );
      this.on(dialog, "pointercancel", (e) => {
        if (e.pointerId === backdropPress) backdropPress = void 0;
      });
      this.on(dialog, "click", (e) => {
        const dismiss = backdropPress !== void 0 && (!e.pointerId || backdropPress === e.pointerId);
        backdropPress = void 0;
        const close = e.target.closest("[data-lg-dismiss]");
        if (close) {
          this.close(close.dataset.lgDismiss);
          return;
        }
        if (dismiss && e.target === dialog && outside(e)) this.close("cancel");
      });
      this.on(dialog, "submit", (e) => {
        if (e.defaultPrevented || e.target.method !== "dialog") return;
        e.preventDefault();
        this.close(e.submitter?.value || "");
      });
      if (["sheet", "activity", "actions"].includes(kind)) {
        this.sheet = new SheetGesture(this);
        this.grip = this.sheet.grip;
      }
      this.optics = new PanelOptics(this, { highlightRadius, dragHighlightRadius });
      const port = this.sheet?.content ?? dialog;
      const heading = this.sheet && port.querySelector(".lg-sheet-header");
      this.edge = headerEdge(this, heading, port, edge);
      overlayScrollbar(this, port, dialog, () => {
        const radius = parseFloat(getComputedStyle(dialog).borderTopRightRadius) || 0;
        if (port === dialog) return [radius, radius];
        return [
          Math.max(radius, port.offsetTop, this.edge ? heading.offsetTop + heading.offsetHeight : 0),
          Math.max(radius, dialog.clientHeight - port.offsetTop - port.offsetHeight)
        ];
      });
      if (dialog.open) {
        this.opened = true;
        openDialogs.add(this);
        this.sheet?.reset();
        this.optics.refresh();
      }
    }
    detent(value) {
      if (!["medium", "large"].includes(value)) throw RangeError("Unknown sheet height");
      const change = this.host.dataset.detent !== value;
      this.host.dataset.detent = value;
      this.sheet?.snap();
      if (change) emit(this.host, "glassdetent", { value });
    }
    show(source = activeIn(this.host)) {
      const d = this.host;
      if (this.dead || this.opened) return;
      if (!emit(d, "glassbeforeopen", { source })) return;
      this.opened = true;
      this.source = source;
      this.origin = source;
      this.syncTheme();
      openDialogs.add(this);
      const pose = interruptDialog(this);
      if (this.kind === "sheet") this.sheet.reset();
      if (!d.open) {
        if (this.sheet) this.sheet.content.scrollTop = 0;
        if (this.modal) d.showModal();
        else d.show();
      }
      d.dataset.state = "open";
      if (this.kind !== "sheet") this.sheet?.reset();
      this.optics.refresh();
      const sheet = !!this.grip;
      if (!this.motion.matches) {
        if (this.transition === "zoom" && source?.isConnected && this.zoom(true)) {
          emit(d, "glassopen", { source });
          return;
        }
        if (this.alert) animateAlert(this, true, pose);
        else if (sheet) {
          this.animation = this.clock.animate(
            d,
            [{ translate: pose?.translate ?? belowScreen(d) }, { translate: "0 0" }],
            { duration: 800, easing: "cubic-bezier(.14,.92,.18,1)" }
          );
        } else
          this.animation = this.clock.animate(
            d,
            [
              { scale: 1.095, opacity: 0, filter: "blur(6px)" },
              { scale: 0.99, opacity: 1, filter: "blur(0)", offset: 0.76 },
              { scale: 1 }
            ],
            { duration: 210, easing: "cubic-bezier(.22,.75,.18,1)" }
          );
      }
      emit(d, "glassopen", { source });
    }
    zoom(opening) {
      const host = this.host, source = this.source;
      if (!source?.isConnected) return false;
      const from = source.getBoundingClientRect(), to = host.getBoundingClientRect();
      if (!from.width || !from.height || !to.width || !to.height || from.width > to.width || from.height > to.height)
        return false;
      const dx = from.x + from.width / 2 - to.x - to.width / 2, dy = from.y + from.height / 2 - to.y - to.height / 2;
      const start = {
        translate: dx + "px " + dy + "px",
        clipPath: "inset(" + (to.height - from.height) / 2 + "px " + (to.width - from.width) / 2 + "px round " + from.height / 2 + "px)",
        opacity: 0.48
      };
      const end = { translate: "0 0", clipPath: "inset(0px 0px round 34px)", opacity: 1 };
      this.animation = this.clock.animate(host, opening ? [start, end] : [end, start], {
        duration: opening ? 375 : 285,
        fill: opening ? "none" : "forwards",
        easing: opening ? "cubic-bezier(.16,.83,.24,1)" : "cubic-bezier(.42,.04,.23,1)"
      });
      return true;
    }
    close(value = "", immediate = false, from = "0 0") {
      const d = this.host;
      if (!d.open || !this.opened && !immediate && d.dataset.state === "closing") return;
      if (!immediate && !emit(d, "glassbeforeclose", { value })) return;
      this.opened = false;
      this.optics.contact.release();
      this.sheet?.stop();
      const pose = interruptDialog(this);
      d.dataset.state = "closing";
      const finish = () => {
        if (d.open) d.close(String(value));
        this.done();
      };
      if (immediate || this.motion.matches) {
        finish();
        return;
      }
      if (this.transition === "zoom" && from === "0 0" && this.zoom(false)) {
        this.animation.onfinish = finish;
        return;
      }
      if (this.alert) animateAlert(this, false, pose);
      else
        this.animation = this.clock.animate(
          d,
          this.grip ? [{ translate: pose?.translate ?? from }, { translate: belowScreen(d) }] : [
            { scale: 1, opacity: 1 },
            { scale: 0.91, opacity: 0 }
          ],
          { duration: this.grip ? 230 : 145, easing: "cubic-bezier(.42,0,.9,.45)", fill: "forwards" }
        );
      this.animation.onfinish = finish;
    }
    done() {
      if (!openDialogs.delete(this)) return;
      this.optics.contact.reset();
      this.sheet?.stop();
      interruptDialog(this);
      this.opened = false;
      this.host.dataset.state = "closed";
      if (this.source?.isConnected) this.source.focus?.({ preventScroll: true });
      emit(this.host, "glassclose", { value: this.host.returnValue });
    }
    destroy() {
      if (this.dead) return;
      if (this.host.open) this.close("cancel", true);
      interruptDialog(this);
      super.destroy();
    }
  };

  // src/calendar.js
  var day = 864e5;
  function isoDate(value) {
    return value.toISOString().slice(0, 10);
  }
  function nextMonth(date, step) {
    const result = new Date(date);
    result.setUTCDate(1);
    result.setUTCMonth(result.getUTCMonth() + step);
    const last = new Date(result);
    last.setUTCMonth(result.getUTCMonth() + 1, 0);
    result.setUTCDate(Math.min(last.getUTCDate(), date.getUTCDate()));
    return result;
  }
  function monthGrid(date, firstDay = 1) {
    const first = new Date(date);
    first.setUTCDate(1);
    const start = +first - (first.getUTCDay() + 7 - firstDay) % 7 * day;
    return Array.from({ length: 42 }, (_, i) => new Date(start + day * i));
  }
  function today() {
    const now = /* @__PURE__ */ new Date();
    return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  }
  var GlassCalendar = class extends Enhancement {
    constructor(input, { locale = document.documentElement.lang || "zh-CN", firstDay = 1, ...options } = {}) {
      super(input);
      if (!input.matches('input[type="date"]')) throw TypeError("Use a date input");
      this.titleFormat = new Intl.DateTimeFormat(locale, {
        timeZone: "UTC",
        year: "numeric",
        month: "long"
      });
      this.dayFormat = new Intl.DateTimeFormat(locale, { timeZone: "UTC", dateStyle: "long" });
      this.firstDay = firstDay;
      this.shell = wrap(this, "lg-picker lg-calendar-trigger");
      this.attr(input, "hidden", "");
      this.button = action("", "lg-picker-button");
      this.label = element("span");
      this.label.dataset.glassContent = "";
      this.button.append(this.label);
      const panel = this.panel = element("div", "lg-calendar");
      panel.hidden = true;
      panel.setAttribute("aria-label", input.getAttribute("aria-label") || "选取日期");
      this.shell.append(this.button, panel);
      const header2 = element("div", "lg-calendar-heading");
      this.title = element("strong");
      this.title.setAttribute("aria-live", "polite");
      header2.append(this.title);
      for (const [step, label] of [
        [-1, "上个月"],
        [1, "下个月"]
      ]) {
        const b = action(step === -1 ? "‹" : "›");
        b.setAttribute("aria-label", label);
        this.on(b, "click", () => this.go(nextMonth(this.date, step), false));
        header2.append(b);
      }
      const week = element("div", "lg-week");
      const format = new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "narrow" });
      for (let i = 0; i < 7; i++)
        week.append(element("span", "", format.format(new Date(Date.UTC(2025, 5, 1 + firstDay + i)))));
      this.days = element("div", "lg-days");
      this.days.setAttribute("role", "group");
      const footer = element("div", "lg-calendar-heading");
      const reset2 = action("清除"), now = action("今天");
      this.resetButton = reset2;
      this.todayButton = now;
      this.on(reset2, "click", () => this.choose(""));
      this.on(now, "click", () => this.choose(isoDate(today())));
      footer.append(reset2, now);
      panel.append(header2, week, this.days, footer);
      this.menu = new GlassMenu(this.button, panel, { ...options, mode: "popover" }, { width: 348 });
      this.on(this.button, "glassbeforeopen", () => this.refresh());
      this.on(this.days, "click", (e) => {
        const button = e.target.closest("button");
        if (button) this.choose(button.dataset.date);
      });
      this.on(this.days, "keydown", (e) => {
        const offset = (this.date.getUTCDay() + 7 - this.firstDay) % 7;
        const n = {
          ArrowRight: 1,
          ArrowLeft: -1,
          ArrowDown: 7,
          ArrowUp: -7,
          Home: -offset,
          End: 6 - offset
        }[e.key];
        if (n !== void 0) {
          e.preventDefault();
          this.go(new Date(+this.date + n * day));
        }
        if (e.key === "PageDown" || e.key === "PageUp") {
          e.preventDefault();
          this.go(nextMonth(this.date, (e.key === "PageDown" ? 1 : -1) * (e.shiftKey ? 12 : 1)));
        }
      });
      this.on(input, "change", () => this.refresh());
      this.on(input, "invalid", (e) => {
        e.preventDefault();
        this.button.focus();
      });
      this.observer = new MutationObserver(() => this.refresh());
      this.observer.observe(input, {
        attributes: true,
        attributeFilter: ["min", "max", "value", "step", "required", "readonly", "disabled"]
      });
      this.refresh();
    }
    allowed(value) {
      const { min, max, step, defaultValue } = this.host;
      if (value < "0001-01-01" || value > "9999-12-31" || min && value < min || max && value > max)
        return false;
      if (!step || step === "any" || Number(step) <= 1) return true;
      const d = (Date.parse(value) - Date.parse(min || defaultValue || "1970-01-01")) / day;
      return d % Number(step) === 0;
    }
    choose(value) {
      const input = this.host;
      if (input.disabled || input.readOnly || value && !this.allowed(value) || !value && input.required)
        return;
      if (input.value !== value) {
        input.value = value;
        updateInput(input);
      }
      this.menu.close();
    }
    go(date, focus = true) {
      const input = this.host;
      if (date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999) return;
      if (input.min && isoDate(date) < input.min) date = new Date(input.min);
      if (input.max && isoDate(date) > input.max) date = new Date(input.max);
      if (!this.allowed(isoDate(date))) {
        const step = date < this.date ? -1 : 1;
        const dist = Number(input.step) || 1;
        const base = Date.parse(input.min || input.defaultValue || "1970-01-01");
        const n = (+date - base) / (dist * day);
        date = new Date(base + (step < 0 ? Math.floor(n) : Math.ceil(n)) * dist * day);
        if (!this.allowed(isoDate(date))) return;
      }
      this.date = date;
      this.title.textContent = this.titleFormat.format(date);
      this.days.setAttribute("aria-label", this.title.textContent);
      const now = isoDate(today()), buttons2 = monthGrid(date, this.firstDay).map((stamp) => {
        const value = isoDate(stamp), item = action(String(stamp.getUTCDate()));
        item.dataset.date = value;
        item.tabIndex = +stamp === +date ? 0 : -1;
        if (item.tabIndex === 0) item.setAttribute("data-lg-autofocus", "");
        item.disabled = !this.allowed(value);
        item.toggleAttribute("data-outside", stamp.getUTCMonth() !== date.getUTCMonth());
        item.setAttribute("aria-label", this.dayFormat.format(stamp));
        if (value === now) item.setAttribute("aria-current", "date");
        item.setAttribute("aria-pressed", String(value === input.value));
        return item;
      });
      this.days.replaceChildren(...buttons2);
      if (focus) buttons2.find((b) => b.tabIndex === 0)?.focus({ preventScroll: true });
    }
    refresh() {
      const input = this.host;
      this.button.disabled = input.disabled || input.readOnly;
      this.resetButton.hidden = input.required;
      this.todayButton.disabled = !this.allowed(isoDate(today()));
      this.label.textContent = input.valueAsDate ? this.dayFormat.format(input.valueAsDate) : "选取日期";
      this.go(input.valueAsDate || today(), false);
    }
    destroy() {
      this.observer.disconnect();
      this.menu.destroy();
      super.destroy();
    }
  };

  // src/color-space.js
  function hexRGB(channels2) {
    return "#" + channels2.map(
      (n) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, "0")
    ).join("");
  }
  function parseHex(value) {
    let raw = value.trim().replace(/^#/, "");
    if (/^[a-f0-9]{3}$/i.test(raw)) raw = Array.from(raw, (c) => c + c).join("");
    if (!/^[a-f0-9]{6}$/i.test(raw)) return null;
    return [0, 2, 4].map((i) => Number.parseInt(raw.slice(i, i + 2), 16));
  }
  function spectrumAt(x, y) {
    const hue = 6 * clamp(x, 0, 1);
    const l = 1 - clamp(y, 0, 1);
    const a = Math.min(l, 1 - l);
    return [0, 8, 4].map((n) => {
      const k = (n + 2 * hue) % 12;
      return Math.round(255 * (l - a * clamp(Math.min(k - 3, 9 - k), -1, 1)));
    });
  }
  function spectrumPoint(channels2, previous = 0) {
    const [r, g, b] = channels2;
    const hi = Math.max(r, g, b), lo = Math.min(r, g, b), d = hi - lo;
    const h = !d ? previous * 6 : hi === r ? (g - b) / d + (g < b ? 6 : 0) : hi === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h === 0 && previous > 0.99 ? 1 : h / 6, 1 - (hi + lo) / 510];
  }
  var palette = [194, 214, 245, 277, 309, 346, 6, 24, 38, 51, 70, 112];
  function colorGrid() {
    const colors2 = Array.from({ length: 12 }, (_, i) => hexRGB(Array(3).fill(255 * (1 - i / 11))));
    for (const l of [0.17, 0.24, 0.325, 0.41, 0.51, 0.615, 0.71, 0.8, 0.9]) {
      for (const hue of palette) {
        const rgb = spectrumAt(hue / 360, 1 - l);
        const amount = l < 0.5 ? 0.85 : l > 0.82 ? 0.9 : 0.94;
        colors2.push(hexRGB(rgb.map((v) => v * amount + 255 * l * (1 - amount))));
      }
    }
    return colors2;
  }

  // src/color-well.js
  var colors = colorGrid();
  var names = ["红色", "绿色", "蓝色", "不透明度"];
  function iconButton(name, label, d) {
    const button = action("", "lg-color-" + name);
    button.setAttribute("aria-label", label);
    if (d) button.append(glyph(d));
    return button;
  }
  var swatch = (hex) => {
    const b = action("", "lg-color-tile");
    b.value = hex;
    b.style.backgroundColor = hex;
    b.setAttribute("aria-label", hex.toUpperCase());
    return b;
  };
  var GlassColorWell = class extends Enhancement {
    constructor(input, { opacity, eyedropper = true, edge, ...options } = {}) {
      super(input);
      if (!input.matches("input[type=color]") || !parseHex(input.value) || input.hasAttribute("alpha") || input.getAttribute("colorspace") === "display-p3")
        throw TypeError("Use a six-digit sRGB color input");
      const id2 = input.dataset.lgOpacity;
      if (id2 && !opacity) opacity = input.getRootNode().getElementById(id2);
      if ((id2 || opacity) && (!opacity?.matches("input[type=range]") || Number(opacity.min || 0) !== 0 || Number(opacity.max || 100) !== 100 || opacity.hasAttribute("data-lg") || opacity.form !== input.form))
        throw TypeError("Use a separate 0–100 range input in the same form for opacity");
      this.alpha = opacity;
      this.shell = wrap(this, "lg-picker lg-color-control");
      this.attr(input, "hidden", "");
      if (opacity) this.attr(opacity, "hidden", "");
      this.button = action("", "lg-picker-button lg-color-trigger");
      const disc = element("span", "lg-color-disc");
      disc.dataset.glassContent = "";
      disc.append(element("span", "lg-color-chip"));
      this.button.append(disc);
      this.name = input.getAttribute("aria-label") || input.labels?.[0]?.textContent.trim() || "选择颜色";
      const p = this.panel = element("div", "lg-colors");
      p.hidden = true;
      p.setAttribute("aria-label", this.name);
      this.shell.append(this.button, p);
      this.dirty = /* @__PURE__ */ new Set();
      this.sliders = [];
      this.entries = [];
      const bar = element("div", "lg-color-heading");
      const done2 = iconButton("done", "完成");
      done2.dataset.lgDismiss = "";
      done2.dataset.primary = "";
      const drop = iconButton(
        "drop",
        "吸取屏幕颜色",
        "M13 7 17 3Q19 1 21 3Q23 5 21 7L17 11ZM11 6 18 13M13 8 4 17 3 21 7 20 16 11"
      );
      drop.disabled = !eyedropper || !window.EyeDropper || !window.isSecureContext;
      if (drop.disabled) drop.style.visibility = "hidden";
      else this.on(drop, "click", () => this.pick());
      bar.append(drop, element("strong", "", "颜色"), done2);
      const modes3 = element("div", "lg-color-modes");
      const namesOfModes = ["网格", "光谱", "滑块"];
      modes3.setAttribute("aria-label", "选色方式");
      const panes = element("div", "lg-color-panes");
      this.views = namesOfModes.map((name, i) => {
        const b = action(name);
        const view = element("div", ["lg-color-grid", "lg-color-field", "lg-color-channels"][i]);
        view.id = uid("color");
        view.setAttribute("aria-label", name);
        b.setAttribute("aria-controls", view.id);
        modes3.append(b);
        panes.append(view);
        return view;
      });
      const body = element("div", "lg-color-body");
      body.append(modes3, panes);
      p.append(bar, body);
      for (const button of [drop, done2]) {
        button.dataset.lgIcon = button === done2 ? "done" : "";
        const control = new GlassButton(button);
        this.undo.push(() => control.destroy());
      }
      this.segment = new GlassSegment(modes3);
      this.grid();
      this.spectrum();
      for (let i = 0; i < 3; i++) this.channel(i, this.views[2]);
      this.hex = element("input");
      this.hex.setAttribute("aria-label", "十六进制 sRGB");
      this.hex.spellcheck = false;
      this.hex.maxLength = 7;
      this.hex.autocomplete = "off";
      const line = element("label", "lg-color-hex", "十六进制 sRGB");
      line.append(this.hex);
      this.views[2].append(line);
      this.on(this.hex, "input", () => {
        const rgb = parseHex(this.hex.value);
        const valid2 = !!rgb;
        this.hex.setAttribute("aria-invalid", String(!valid2));
        if (valid2 && this.hex.value.replace(/^#/, "").length === 6) this.apply(rgb, false);
      });
      this.on(this.hex, "change", () => this.finishHex());
      this.on(this.hex, "blur", () => this.finishHex());
      this.on(p, "keydown", (e) => {
        if (e.target.matches("input") && e.key === "Enter") {
          e.preventDefault();
          e.target.blur();
        }
      });
      if (opacity) this.channel(3, body);
      this.preview = element("div", "lg-color-chip");
      const bottom = element("div", "lg-color-bottom");
      this.saved = element("div", "lg-color-saved");
      const add = iconButton("add", "存入当前色板", "M5 12h14M12 5v14");
      this.on(add, "click", () => {
        const list = [...this.saved.children];
        const alpha = this.alpha?.value ?? "100";
        const found = list.find((b) => b.value === this.host.value && b.dataset.opacity === alpha);
        if (found) found.remove();
        if (this.saved.children.length >= 5) this.saved.lastElementChild.remove();
        const tile = swatch(this.host.value);
        tile.dataset.opacity = alpha;
        if (this.alpha) {
          tile.setAttribute("aria-label", this.preview.title);
          tile.style.setProperty("--lg-swatch", tile.value);
          tile.style.setProperty("--lg-alpha", Number(alpha) / 100);
          tile.classList.add("lg-color-chip");
        }
        this.saved.prepend(tile);
        this.paint();
      });
      this.on(this.saved, "click", (e) => {
        if (!e.target.matches("button") || disabled(input) || input.readOnly) return;
        if (this.alpha && !disabled(this.alpha)) this.send(this.alpha, e.target.dataset.opacity);
        this.apply(parseHex(e.target.value), true);
      });
      bottom.append(this.preview, this.saved, add);
      body.append(bottom);
      for (const type of ["input", "change"]) this.on(p, type, (e) => e.stopPropagation());
      this.menu = new GlassMenu(
        this.button,
        p,
        { ...options, mode: "popover" },
        { width: 358, radius: 34, scrollport: body }
      );
      this.edge = headerEdge(this, bar, body, edge);
      this.on(this.button, "glassbeforeopen", () => this.refresh());
      this.on(this.button, "glassclose", () => {
        this.request?.abort();
        this.commit();
      });
      this.on(input, "click", (e) => {
        if (e.defaultPrevented) return;
        e.preventDefault();
        if (!disabled(input)) this.menu.open({ keyboard: !e.detail });
      });
      this.observer = new MutationObserver(() => this.refresh());
      for (const control of [input, opacity].filter(Boolean)) {
        this.on(control, "input", () => {
          if (!this.sending) this.refresh();
        });
        this.on(control, "change", () => {
          if (!this.sending) this.refresh();
        });
        this.observer.observe(control, {
          attributes: true,
          attributeFilter: ["disabled", "value", "readonly"]
        });
      }
      this.refresh();
    }
    drag(node, select) {
      let pointer = null;
      const update2 = (e) => {
        const r = node.getBoundingClientRect();
        select(clamp((e.clientX - r.left) / r.width, 0, 1), clamp((e.clientY - r.top) / r.height, 0, 1));
      };
      this.on(node, "pointerdown", (e) => {
        if (!e.isPrimary || e.button !== 0 || pointer !== null) return;
        e.preventDefault();
        pointer = e.pointerId;
        node.setPointerCapture(pointer);
        node.dataset.picking = "";
        update2(e);
      });
      this.on(node, "pointermove", (e) => {
        if (e.pointerId === pointer) update2(e);
      });
      const end = (e) => {
        if (pointer !== e.pointerId) return;
        if (e.type === "pointerup") update2(e);
        delete node.dataset.picking;
        pointer = null;
        this.commit();
      };
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) this.on(node, type, end);
    }
    grid() {
      const grid = this.views[0];
      grid.setAttribute("role", "group");
      this.tiles = colors.map((hex) => {
        const tile = swatch(hex);
        tile.tabIndex = -1;
        tile.setAttribute("aria-pressed", "false");
        return tile;
      });
      grid.append(...this.tiles);
      this.drag(grid, (x, y) => {
        const index = Math.min(11, Math.floor(x * 12)) + 12 * Math.min(9, Math.floor(y * 10));
        this.apply(parseHex(colors[index]), false);
      });
      this.on(grid, "click", (e) => {
        if (!e.detail && e.target.matches("button")) this.apply(parseHex(e.target.value), true);
      });
      this.on(grid, "keydown", (e) => {
        const i = this.tiles.indexOf(e.target);
        if (i < 0) return;
        const offset = {
          ArrowLeft: -1,
          ArrowRight: 1,
          ArrowUp: -12,
          ArrowDown: 12,
          Home: -i,
          End: 119 - i
        }[e.key];
        if (offset === void 0) return;
        e.preventDefault();
        const item = this.tiles[clamp(i + offset, 0, 119)];
        this.apply(parseHex(item.value), true);
        item.focus({ preventScroll: true });
      });
    }
    spectrum() {
      const field = this.views[1];
      this.dot = element("span", "lg-color-dot");
      field.append(this.dot);
      field.tabIndex = 0;
      field.setAttribute("role", "group");
      field.setAttribute("aria-description", "左右调整色相，上下调整明度。按住 Shift 加快调整。");
      const pick = (x, y, end) => {
        this.point = [x, y];
        this.apply(spectrumAt(x, y), end, true);
      };
      this.drag(field, (x, y) => pick(x, y, false));
      this.on(field, "keydown", (e) => {
        const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!delta) return;
        e.preventDefault();
        const [x, y] = this.point, step = e.shiftKey ? 0.1 : 0.01;
        pick(clamp(x + delta[0] * step, 0, 1), clamp(y + delta[1] * step, 0, 1), true);
      });
    }
    channel(i, parent) {
      const row = element("div", "lg-color-row");
      const label = element("label", "", names[i]);
      const range = element("input");
      range.type = "range";
      range.id = uid("channel");
      range.min = "0";
      range.max = i === 3 ? "100" : "255";
      range.step = i === 3 ? this.alpha.step || "1" : "1";
      label.htmlFor = range.id;
      const number = element("input");
      number.inputMode = "numeric";
      number.autocomplete = "off";
      number.maxLength = 3;
      number.setAttribute("aria-label", names[i] + (i === 3 ? "百分比" : "数值"));
      row.append(label, range, number);
      parent.append(row);
      const slider = new GlassSlider(range);
      this.sliders.push(slider);
      this.entries.push(number);
      const apply = (v) => {
        if (i === 3) {
          if (!disabled(this.alpha)) {
            this.send(this.alpha, String(v));
            this.paint();
          }
        } else {
          const next = parseHex(this.host.value);
          next[i] = v;
          this.apply(next, false);
        }
      };
      this.on(range, "input", () => apply(range.valueAsNumber));
      this.on(range, "change", () => this.commit());
      this.on(number, "input", () => {
        const valid2 = /^\d{1,3}$/.test(number.value) && Number(number.value) <= Number(range.max);
        number.setAttribute("aria-invalid", String(!valid2));
        if (valid2) apply(Number(number.value));
      });
      const finish = () => {
        number.removeAttribute("aria-invalid");
        number.value = range.value;
        this.commit();
      };
      this.on(number, "change", finish);
      this.on(number, "blur", finish);
    }
    async pick() {
      if (!this.menu.opened || this.dead) return;
      this.request?.abort();
      const controller = this.request = new AbortController();
      try {
        const result = await new window.EyeDropper().open({ signal: controller.signal });
        if (!controller.signal.aborted && this.menu.opened && !this.dead)
          this.apply(parseHex(result.sRGBHex), true);
      } catch (error) {
        if (error.name !== "AbortError" && !controller.signal.aborted)
          emit(this.host, "glasserror", { error });
      }
    }
    finishHex() {
      const next = parseHex(this.hex.value);
      if (next) this.apply(next, true);
      this.hex.value = this.host.value.slice(1).toUpperCase();
      this.hex.removeAttribute("aria-invalid");
    }
    send(input, value) {
      if (input.value === value) return;
      const before = input.value;
      input.value = value;
      if (before === input.value) return;
      this.dirty.add(input);
      this.sending = true;
      try {
        input.dispatchEvent(new Event("input", { bubbles: true }));
      } finally {
        this.sending = false;
      }
    }
    commit() {
      const changed = Array.from(this.dirty);
      this.dirty.clear();
      for (const input of changed) input.dispatchEvent(new Event("change", { bubbles: true }));
    }
    apply(rgb, final, keepPoint = false) {
      if (!rgb || this.dead || disabled(this.host) || this.host.readOnly) return;
      this.send(this.host, hexRGB(rgb));
      if (!this.dead) this.paint(keepPoint);
      if (final) this.commit();
    }
    paint(keepPoint = false) {
      const input = this.host, hex = input.value;
      const rgb = parseHex(hex);
      if (!rgb) return;
      const opacity = this.alpha ? this.alpha.valueAsNumber : 100;
      for (const el of [this.button, this.panel]) {
        el.style.setProperty("--lg-swatch", hex);
        el.style.setProperty("--lg-alpha", opacity / 100);
      }
      const description = hex.toUpperCase() + (this.alpha ? " " + opacity + "%" : "");
      this.button.setAttribute("aria-label", this.name + " " + description);
      this.preview.title = description;
      const selected = colors.indexOf(hex);
      if (this.index !== selected) {
        const old = this.tiles[Math.max(0, this.index ?? 0)];
        old.tabIndex = -1;
        old.setAttribute("aria-pressed", "false");
        const current2 = this.tiles[Math.max(0, selected)];
        current2.tabIndex = 0;
        current2.setAttribute("aria-pressed", String(selected >= 0));
        this.index = selected;
      }
      for (const b of this.saved.children)
        b.setAttribute("aria-pressed", String(b.value === hex && Number(b.dataset.opacity) === opacity));
      if (!keepPoint) this.point = spectrumPoint(rgb, this.point?.[0]);
      this.dot.style.left = this.point[0] * 100 + "%";
      this.dot.style.top = this.point[1] * 100 + "%";
      this.views[1].setAttribute("aria-label", "光谱 " + hex.toUpperCase());
      const focused = this.panel.getRootNode().activeElement;
      if (this.hex !== focused) {
        this.hex.value = hex.slice(1).toUpperCase();
        this.hex.removeAttribute("aria-invalid");
      }
      for (const [i, slider] of this.sliders.entries()) {
        const entry = this.entries[i], range = slider.host;
        range.disabled = entry.disabled = i === 3 && disabled(this.alpha);
        const value = String(i === 3 ? opacity : rgb[i]);
        if (entry !== focused) {
          entry.value = value;
          entry.removeAttribute("aria-invalid");
        }
        if (range.value !== value) {
          range.value = value;
          slider.refresh();
        }
        const color = (limit2) => i === 3 ? hex + (limit2 ? "ff" : "00") : hexRGB(rgb.map((n, k) => k === i ? limit2 : n));
        slider.track.style.setProperty("--lg-low", color(0));
        slider.track.style.setProperty("--lg-high", color(255));
      }
    }
    refresh() {
      this.button.disabled = disabled(this.host) || this.host.readOnly;
      if (this.button.disabled && this.menu.opened) this.menu.close({ immediate: true });
      this.paint();
    }
    destroy() {
      if (this.dead) return;
      this.request?.abort();
      this.observer.disconnect();
      this.menu.destroy();
      this.segment.destroy();
      for (const slider of this.sliders) slider.destroy();
      super.destroy();
    }
  };

  // src/nav-motion.js
  var pushMotion = { velocity: 8.74, omega: 21.04, damping: 1 };
  var toolbarTarget = (distance) => Math.min(1, Math.max(0, distance / 0.9485));
  function toolbarFollow(value, from, to, elapsedMs) {
    if (elapsedMs <= 0) return value;
    const a = toolbarTarget(from);
    const b = toolbarTarget(to);
    const t = elapsedMs / 47.2;
    const amount = -Math.expm1(-t);
    return value + (a - value) * amount + (b - a) * (1 - amount / t);
  }

  // src/nav-stack.js
  var GlassNavigation = class extends Enhancement {
    constructor(host, { initial, swipe = true, edge } = {}) {
      super(host);
      this.scenes = Array.from(host.querySelectorAll(":scope > [data-lg-scene]"));
      if (!this.scenes.length) throw TypeError("Add at least one [data-lg-scene] child");
      this.stack = [];
      this.swipe = swipe;
      this.motion = reduceMotion();
      this.slide = new Spring(1);
      this.hadStyle = host.hasAttribute("style");
      this.undo.push(restoreAttr(host, "data-lg-moving"), restoreAttr(host, "data-lg-swipe"));
      this.cssKeys = [
        "--lg-nav-front",
        "--lg-nav-back",
        "--lg-nav-shade",
        "--lg-nav-front-top",
        "--lg-nav-back-top"
      ];
      for (const key of this.cssKeys) {
        const value = host.style.getPropertyValue(key);
        this.undo.push(
          () => value ? host.style.setProperty(key, value) : host.style.removeProperty(key)
        );
      }
      this.cls(host, "lg-navigation");
      this.back = action("", "lg-back");
      this.back.setAttribute("aria-label", "返回");
      this.back.dataset.lgIcon = "back";
      this.bar = element("div", "lg-nav-bar");
      this.title = element("strong");
      this.title.setAttribute("aria-live", "polite");
      this.bar.append(this.back, this.title);
      host.prepend(this.bar);
      this.undo.push(() => this.bar.remove());
      const back = new GlassButton(this.back, { variant: "regular" });
      this.undo.push(() => {
        this.backAnim?.cancel();
        back.destroy();
      });
      const tools = host.querySelector(":scope > [data-lg-toolbar]");
      if (tools) {
        const marker = document.createComment("toolbar");
        tools.before(marker);
        this.bar.append(tools);
        this.bar.dataset.hasTools = "";
        try {
          this.toolbar = new GlassToolbar(tools, { initial });
        } catch (e) {
          marker.replaceWith(tools);
          super.destroy();
          throw e;
        }
        this.undo.push(() => {
          this.toolbar.destroy();
          marker.replaceWith(tools);
        });
      }
      for (const el of this.scenes) {
        for (const name of ["hidden", "tabindex", "inert", "data-lg-layer"])
          this.undo.push(restoreAttr(el, name));
        el.tabIndex = -1;
      }
      this.on(host, "click", (e) => {
        if (e.defaultPrevented || e.target.closest(".lg-navigation") !== host || e.target.closest(".lg-menu-layer"))
          return;
        const target = e.target.closest("[data-lg-push]");
        if (target) {
          e.preventDefault();
          this.push(target.dataset.lgPush, target);
        }
        if (e.target.closest("[data-lg-back]") || this.back.contains(e.target)) {
          e.preventDefault();
          this.pop();
        }
      });
      this.on(host, "keydown", (e) => {
        if (e.key === "Escape" && !e.defaultPrevented && this.depth > 1) {
          e.stopPropagation();
          e.preventDefault();
          this.pop();
        }
      });
      if (swipe) {
        this.on(host, "pointerdown", (e) => this.begin(e));
        this.on(host, "pointermove", (e) => this.move(e));
        for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
          this.on(host, type, (e) => this.end(e));
        this.on(window, "blur", () => this.end());
      }
      this.edge = headerEdge(this, this.bar, host, edge);
      if (this.edge) {
        if (getComputedStyle(host).position === "static") this.cls(host, "lg-edge-position");
        this.layoutScroll = overlayScrollbar(this, host, host, () => [this.bar.offsetHeight, 8]);
      }
      this.on(this.motion, "change", () => {
        this.backAnim?.finish();
        this.finish();
      });
      this.push(
        this.scenes.some((s) => s.dataset.lgScene === initial) ? initial : this.scenes[0].dataset.lgScene
      );
    }
    get depth() {
      return this.stack.length;
    }
    get current() {
      return this.stack.at(-1)?.scene;
    }
    showBack(visible2) {
      const button = this.back;
      if (visible2 === (!button.hidden && !button.inert)) return;
      const hidden = { opacity: 0, scale: 0.75, filter: "blur(5px)" };
      const shown = { opacity: 1, scale: 1, filter: "none" };
      let from = visible2 ? hidden : shown;
      if (this.backAnim || button.style.scale) {
        const { opacity, scale, filter } = getComputedStyle(button);
        from = { opacity, scale, filter };
      }
      if (this.backAnim) {
        this.backAnim.onfinish = null;
        this.backAnim.cancel();
      }
      button.style.removeProperty("scale");
      const finish = () => {
        button.hidden = !visible2;
        button.inert = false;
        this.backAnim?.cancel();
        this.backAnim = null;
      };
      if (!this.front || this.motion.matches) return finish();
      button.hidden = false;
      button.inert = !visible2;
      this.backAnim = this.clock.animate(button, [from, visible2 ? shown : hidden], {
        duration: visible2 ? 380 : 185,
        easing: "ease-out",
        fill: "both"
      });
      this.backAnim.onfinish = finish;
    }
    activate(source) {
      const scene = this.current;
      this.title.textContent = scene.dataset.title || scene.dataset.lgScene;
      this.showBack(this.depth > 1);
      this.toolbar?.show(scene.dataset.lgScene, { immediate: !this.front });
      this.host.toggleAttribute("data-lg-swipe", this.swipe && this.depth > 1);
      for (const el of this.scenes) {
        el.inert = el !== scene;
        el.hidden = el !== scene && el !== this.front && el !== this.behind;
      }
      if (this.edge && !this.front && source !== void 0) this.restoreScroll();
      if (source !== void 0) {
        (source?.isConnected && scene.contains(source) ? source : scene).focus({ preventScroll: true });
      }
      emit(this.host, "glassnavigate", { scene, depth: this.depth });
    }
    push(name, source = activeIn(this.host)) {
      if (this.dead) return;
      const scene = this.scenes.find((n) => n.dataset.lgScene === name);
      if (!scene || scene === this.current) return;
      const old = this.current;
      this.finish();
      if (old && this.edge) this.stack.at(-1).top = this.host.scrollTop;
      this.stack.push({ scene, source, top: 0 });
      if (old && !this.motion.matches) this.prepare(old, scene, 0);
      this.activate(old ? null : void 0);
      if (this.front === scene) this.settle(1, true);
    }
    pop() {
      if (this.dead || this.depth < 2) return;
      const front = this.current, behind = this.stack.at(-2).scene;
      this.release();
      if (this.front !== front || this.behind !== behind) {
        this.finish();
        if (!this.motion.matches) this.prepare(behind, front, 1);
      }
      const { source } = this.stack.pop();
      this.activate(source);
      if (this.front === front) this.settle(0);
    }
    prepare(behind, front, amount) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.dir = getComputedStyle(this.host).direction === "rtl" ? -1 : 1;
      this.front = front;
      this.behind = behind;
      if (this.edge) {
        if (amount) this.stack.at(-1).top = this.host.scrollTop;
        const a = this.stack.at(-2).top, b = this.stack.at(-1).top;
        this.host.style.setProperty("--lg-nav-back-top", -a + "px");
        this.host.style.setProperty("--lg-nav-front-top", -b + "px");
        this.backDistance = Math.min(a, this.edge.distance);
        this.frontDistance = Math.min(b, this.edge.distance);
      }
      this.host.toggleAttribute("data-lg-moving", true);
      front.dataset.lgLayer = "front";
      behind.dataset.lgLayer = "behind";
      front.hidden = behind.hidden = false;
      behind.inert = true;
      this.slide.reset(amount);
      this.paint();
    }
    paint() {
      const t = clamp(this.slide.x, 0, 1), css = this.host.style;
      css.setProperty("--lg-nav-front", this.dir * (1 - t) * 100 + "%");
      css.setProperty("--lg-nav-back", -this.dir * t * 28 + "%");
      css.setProperty("--lg-nav-shade", 0.16 * t);
      if (this.edge) {
        this.edge.previewDistance = this.backDistance * (1 - t) + this.frontDistance * t;
        this.edge.paint();
      }
      if (this.toolbar && this.contact?.started) this.followToolbar(this.contact, 1 - t);
      if ((this.contact?.started || this.back.style.scale) && !this.back.inert)
        this.back.style.scale = String(1 - 0.136 * (1 - t));
    }
    followToolbar(contact, distance) {
      cancelAnimationFrame(contact.frame);
      const now = contact.time;
      const delta = Math.max(0, now - contact.pullTime);
      const hold = Math.max(0, delta - 34);
      const previous = toolbarFollow(contact.pull, contact.distance, contact.distance, hold);
      const pull = toolbarFollow(previous, contact.distance, distance, delta - hold);
      contact.pull = pull;
      contact.distance = distance;
      contact.pullTime = now;
      const target = toolbarTarget(distance);
      const frame2 = (stamp) => {
        if (this.contact !== contact || !this.behind) return;
        const p = toolbarFollow(pull, distance, distance, stamp - now);
        const done2 = Math.abs(p - target) < 5e-4;
        this.toolbar.pull(this.behind.dataset.lgScene, done2 ? target : p);
        if (!done2) contact.frame = requestAnimationFrame(frame2);
      };
      frame2(now);
    }
    settle(target, push = false) {
      cancelAnimationFrame(this.frame);
      if (this.motion.matches) {
        this.finish();
        return;
      }
      if (push) this.slide.v = pushMotion.velocity;
      let prev = this.clock.now();
      const draw = (now) => {
        const p = this.slide.step(
          target,
          clamp((now - prev) / 1e3, 0, 0.065),
          push ? pushMotion.omega : 22,
          push ? pushMotion.damping : 0.92
        );
        prev = now;
        this.paint();
        if (p === target && !this.slide.v) this.finish();
        else this.frame = this.clock.frame(draw);
      };
      this.frame = this.clock.frame(draw);
    }
    release() {
      const c = this.contact;
      this.contact = null;
      if (c) cancelAnimationFrame(c.frame);
      if (c && this.host.hasPointerCapture(c.id)) this.host.releasePointerCapture(c.id);
    }
    finish() {
      this.release();
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      if (!this.front) return;
      for (const scene of [this.front, this.behind]) {
        scene.removeAttribute("data-lg-layer");
        scene.hidden = scene.inert = scene !== this.current;
      }
      this.front = this.behind = null;
      this.back.style.removeProperty("scale");
      this.toolbar?.cancelPull();
      this.host.removeAttribute("data-lg-moving");
      for (const prop of this.cssKeys) this.host.style.removeProperty(prop);
      if (this.edge) this.restoreScroll();
    }
    restoreScroll() {
      this.host.scrollTop = this.stack.at(-1).top;
      this.edge.previewDistance = void 0;
      this.edge.refresh();
      this.layoutScroll();
    }
    begin(e) {
      if (this.contact || this.depth < 2 || e.button !== 0 || !e.isPrimary || e.defaultPrevented || !this.current.contains(e.target))
        return;
      if (e.target.closest(".lg-navigation") !== this.host || e.target.closest(
        "button,a,input,textarea,select,[contenteditable],[role=slider],[data-lg-no-swipe],.lg-control,.lg-tabs,.lg-segment"
      ))
        return;
      for (let el = e.target; el && el !== this.host; el = el.parentElement) {
        if (el.scrollWidth > el.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(el).overflowX))
          return;
      }
      const width = this.current.getBoundingClientRect().width;
      if (!width) return;
      this.contact = {
        x: e.clientX,
        y: e.clientY,
        id: e.pointerId,
        width,
        time: e.timeStamp,
        pullTime: e.timeStamp,
        value: 1,
        pull: 0,
        distance: 0,
        dir: getComputedStyle(this.host).direction === "rtl" ? -1 : 1
      };
    }
    move(e) {
      const c = this.contact;
      if (!c || e.pointerId !== c.id) return;
      const dx = (e.clientX - c.x) * c.dir, dy = Math.abs(e.clientY - c.y);
      if (!c.started) {
        if (Math.abs(dx) + dy < 9) return;
        if (dx <= dy * 1.24) {
          this.release();
          return;
        }
        this.finish();
        this.contact = c;
        c.started = true;
        this.host.setPointerCapture(e.pointerId);
        if (!this.motion.matches) this.prepare(this.stack.at(-2).scene, this.current, 1);
      }
      if (e.cancelable) e.preventDefault();
      const value = clamp(1 - dx / c.width, 0, 1);
      const dt = e.timeStamp - c.time;
      if (dt > 0) c.velocity = clamp((value - c.value) * 1e3 / dt, -4, 4);
      c.time = e.timeStamp;
      c.value = value;
      if (this.front) {
        this.slide.reset(value);
        this.paint();
      }
    }
    end(e) {
      const c = this.contact;
      if (!c || e && e.pointerId !== c.id) return;
      if (e?.type === "lostpointercapture" && e.target !== this.host && this.host.hasPointerCapture(c.id))
        return;
      this.release();
      if (!c.started) return;
      const v = e && e.timeStamp - c.time < 85 ? c.velocity || 0 : 0;
      this.slide.v = v;
      if (e?.type === "pointerup" && c.value + v * 0.11 < 0.56) this.pop();
      else if (this.front) {
        this.toolbar?.cancelPull();
        this.settle(1);
      }
    }
    destroy() {
      this.finish();
      super.destroy();
      if (!this.hadStyle && !this.host.style.length && this.host.hasAttribute("style"))
        this.host.removeAttribute("style");
    }
  };

  // src/navigation.js
  var GlassCollapse = class extends Enhancement {
    constructor(host, { bar = host.querySelector("[data-lg-bar]"), distance = 22, edge } = {}) {
      super(host);
      if (!bar) throw TypeError("Expected [data-lg-bar]");
      this.bar = bar;
      this.edge = headerEdge(this, bar, host, edge);
      this.cls(host, "lg-collapsing");
      overlayScrollbar(this, host, host, () => {
        const style = getComputedStyle(host);
        return [
          Math.max(
            6,
            parseFloat(style.scrollPaddingTop) || 0,
            parseFloat(style.borderTopRightRadius) || 0
          ),
          Math.max(
            6,
            parseFloat(style.scrollPaddingBottom) || 0,
            parseFloat(style.borderBottomRightRadius) || 0
          )
        ];
      });
      this.undo.push(restoreAttr(bar, "data-compact"));
      let previous = host.scrollTop, travel = 0;
      this.on(
        host,
        "scroll",
        () => {
          const now = Math.max(0, host.scrollTop), diff = now - previous;
          previous = now;
          if (travel * diff < 0) travel = 0;
          travel += diff;
          if (now <= 12 || travel <= -distance) {
            this.set(false);
            travel = 0;
          } else if (travel >= distance && !bar.contains(activeIn(bar))) {
            this.set(true);
            travel = 0;
          }
        },
        { passive: true }
      );
      this.on(bar, "focusin", () => this.set(false));
      this.on(bar, "click", () => this.set(false));
    }
    set(compact) {
      if (this.bar.hasAttribute("data-compact") === compact) return;
      this.bar.toggleAttribute("data-compact", compact);
      emit(this.host, "glasscollapse", { compact });
    }
  };
  var GlassEditMenu = class extends Enhancement {
    constructor(input, { caret = input.hasAttribute("data-lg-caret"), ...options } = {}) {
      super(input);
      if (!input.matches("textarea,input[type=text],input[type=search]"))
        throw TypeError("Select a plain text field");
      if (caret) {
        this.caret = new GlassCaret(input);
        this.undo.push(() => this.caret.destroy());
      }
      this.options = options;
    }
    // Even a closed GlassMenu sets aria-haspopup and aria-expanded. Leave
    // legacy data-lg="edit" fields untouched until an explicit API request.
    get menu() {
      if (this.explicitMenu || this.dead) return this.explicitMenu;
      const input = this.host;
      const panel = element("div", "lg-edit");
      panel.hidden = true;
      this.host.after(panel);
      this.undo.push(() => panel.remove());
      const copy = action("复制"), select = action("全选"), remove = action("删除");
      for (const [item, value] of [
        [copy, "copy"],
        [select, "all"],
        [remove, "delete"]
      ]) {
        item.dataset.value = value;
        panel.append(item);
      }
      this.explicitMenu = new GlassMenu(
        input,
        panel,
        {
          ...this.options,
          glass: false,
          activation: "manual",
          side: "top",
          align: "center",
          onSelect: ({ value }) => {
            const { start, end } = this;
            if (value === "all") this.after = [0, input.value.length];
            else if (value === "copy" && navigator.clipboard?.writeText) {
              navigator.clipboard.writeText(input.value.slice(start, end)).then(() => {
                if (!this.dead) emit(input, "glasscopy", { length: end - start });
              }).catch((error) => emit(input, "glasserror", { error }));
            } else if (value === "delete" && !input.readOnly) {
              const event = new InputEvent("beforeinput", {
                inputType: "deleteContentBackward",
                bubbles: true,
                cancelable: true
              });
              if (input.dispatchEvent(event)) {
                input.setRangeText("", start, end, "start");
                this.after = [start, start];
                input.dispatchEvent(
                  new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" })
                );
              }
            }
          }
        },
        { width: 236, radius: 24 }
      );
      this.on(input, "glassbeforeopen", () => {
        this.start = input.selectionStart;
        this.end = input.selectionEnd;
        copy.disabled = !navigator.clipboard?.writeText || this.start === this.end;
        remove.disabled = input.readOnly || this.start === this.end;
        this.after = [this.start, this.end];
      });
      this.on(input, "glassclose", () => {
        if (this.dead || !input.isConnected) return;
        const focus = activeIn(input);
        if (!focus || focus === document.body || focus === input) {
          input.focus({ preventScroll: true });
          input.setSelectionRange(...this.after);
        }
      });
      return this.explicitMenu;
    }
    show(x, y) {
      if (this.dead) return;
      const r = this.host.getBoundingClientRect();
      this.menu.open({ point: { x: x ?? r.left + r.width / 2, y: (y ?? r.top + 12) - 18 } });
    }
    destroy() {
      this.explicitMenu?.destroy();
      super.destroy();
    }
  };

  // src/selection.js
  function enabledIndex(options, index, direction = 1) {
    const n = options.length;
    const start = clamp(index, 0, n - 1);
    for (let i = 0; i < n; i++) {
      for (const k of [start + i * direction, start - i * direction]) {
        if (options[k] && !options[k].hidden && !disabled(options[k])) return k;
      }
    }
    return -1;
  }
  function paintWheelRows(rows, center2, previous, reduced) {
    if (center2 === previous) return;
    const start = previous == null ? 0 : Math.max(0, Math.ceil(Math.min(previous, center2) - 3));
    const end = previous == null ? rows.length : Math.min(rows.length, Math.ceil(Math.max(previous, center2) + 3));
    for (let i = start; i < end; i++) {
      const a = clamp(i - center2, -3, 3);
      const style = rows[i].style;
      style.transform = reduced ? "none" : "perspective(320px) rotateX(" + -a * 20 + "deg) scale(" + (1 - Math.abs(a) * 0.055) + ")";
      style.opacity = clamp(1 - Math.abs(a) * 0.265, 0.14, 1);
    }
  }
  var GlassWheel = class extends Enhancement {
    constructor(select, { rowHeight } = {}) {
      super(select);
      if (!select.matches("select:not([multiple])")) throw TypeError("Use a single-selection HTML select");
      this.rowHeight = rowHeight;
      this.attr(select, "hidden", "");
      this.shell = wrap(this, "lg-wheel");
      bindControlLight(this.shell, this.events.signal);
      const list = this.list = element("div", "lg-wheel-roll");
      list.setAttribute("role", "listbox");
      list.setAttribute(
        "aria-label",
        select.getAttribute("aria-label") || select.labels?.[0]?.textContent.trim() || "选择"
      );
      this.shell.append(list);
      this.motion = reduceMotion();
      this.on(this.motion, "change", () => {
        this.center = void 0;
        this.paint();
      });
      this.on(list, "scroll", () => {
        if (!this.scrolling) {
          this.scrolling = requestAnimationFrame(() => {
            this.scrolling = 0;
            this.paint();
          });
        }
        if (!this.programmatic) {
          const index = this.nearest();
          if (index !== -1 && index !== select.selectedIndex) {
            select.selectedIndex = index;
            this.stepping = true;
            select.dispatchEvent(new Event("input", { bubbles: true }));
          }
        }
      });
      this.on(list, "scrollend", () => {
        if (this.programmatic) {
          this.programmatic = false;
          return;
        }
        const i = this.nearest();
        if (i >= 0) this.scroll(i, true);
        if (this.stepping) {
          this.stepping = false;
          select.dispatchEvent(new Event("change", { bubbles: true }));
        }
      });
      for (const type of ["pointerdown", "wheel", "touchstart"])
        this.on(
          list,
          type,
          () => {
            this.programmatic = false;
          },
          { passive: true }
        );
      this.on(list, "click", (e) => {
        const item = e.target.closest("[data-index]");
        if (item && !disabled(item)) this.choose(Number(item.dataset.index));
      });
      this.on(list, "keydown", (e) => {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        const old = select.selectedIndex;
        const next = {
          ArrowUp: old - 1,
          ArrowDown: old + 1,
          Home: 0,
          End: select.options.length - 1,
          PageDown: old + 4,
          PageUp: old - 4
        }[e.key];
        if (next === void 0) return;
        e.preventDefault();
        this.choose(enabledIndex(select.options, next, next < old ? -1 : 1));
      });
      this.on(select, "change", () => {
        if (!this.updating) this.refresh();
      });
      this.observer = new MutationObserver(() => this.rebuild());
      this.observer.observe(select, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["disabled", "selected", "label", "hidden"]
      });
      this.resize = new ResizeObserver(() => this.refresh());
      this.resize.observe(list);
      this.rebuild();
    }
    rebuild() {
      this.rows = [];
      this.positions = [];
      this.center = this.active = void 0;
      this.list.removeAttribute("aria-activedescendant");
      this.list.replaceChildren(
        ...Array.from(this.host.options, (option, i) => {
          const item = element("div", "", option.label);
          item.dataset.index = i;
          item.setAttribute("role", "option");
          item.setAttribute("aria-disabled", String(disabled(option)));
          item.hidden = option.hidden;
          item.id = uid("option");
          this.positions.push(item.hidden ? -1 : this.rows.length);
          if (!item.hidden) {
            item.setAttribute("aria-selected", "false");
            this.rows.push(item);
          }
          return item;
        })
      );
      this.refresh();
    }
    nearest() {
      const center2 = this.list.scrollTop / this.height;
      const row = this.rows[clamp(Math.round(center2), 0, this.rows.length - 1)];
      if (!row) return -1;
      return enabledIndex(this.host.options, +row.dataset.index, center2 < this.center ? -1 : 1);
    }
    paint() {
      if (this.dead) return;
      const center2 = this.list.scrollTop / this.height;
      paintWheelRows(this.rows, center2, this.center, this.motion.matches);
      this.center = center2;
      const active4 = this.rows[this.positions[this.host.selectedIndex]];
      if (active4 === this.active) return;
      this.active?.setAttribute("aria-selected", "false");
      this.active = active4;
      if (active4) {
        active4.setAttribute("aria-selected", "true");
        this.list.setAttribute("aria-activedescendant", active4.id);
      } else this.list.removeAttribute("aria-activedescendant");
    }
    scroll(index, immediate) {
      if (!this.list.clientHeight) return;
      const position2 = this.positions[index];
      if (position2 == null) return this.paint();
      const top = Math.max(0, position2) * this.height;
      if (Math.abs(this.list.scrollTop - top) > 0.5) {
        this.programmatic = true;
        this.list.scrollTo({ top, behavior: immediate || this.motion.matches ? "instant" : "smooth" });
      }
      this.paint();
    }
    refresh() {
      this.height = this.rowHeight === void 0 ? 38 * scaleOf(this.shell) : clamp(this.rowHeight, 28, 64);
      if (this.rowHeight !== void 0) this.shell.style.setProperty("--lg-wheel-row", this.height + "px");
      const inert = disabled(this.host);
      this.list.tabIndex = inert ? -1 : 0;
      this.list.inert = inert;
      this.list.setAttribute("aria-disabled", String(inert));
      this.scroll(this.host.selectedIndex, true);
    }
    choose(i) {
      if (i < 0 || disabled(this.host) || !this.host.options[i] || disabled(this.host.options[i])) return;
      const previous = this.host.selectedIndex;
      this.host.selectedIndex = i;
      this.stepping = false;
      this.scroll(i, false);
      if (previous !== i) {
        this.updating = true;
        try {
          updateInput(this.host);
        } finally {
          this.updating = false;
        }
      }
    }
    destroy() {
      this.resize.disconnect();
      this.observer.disconnect();
      cancelAnimationFrame(this.scrolling);
      super.destroy();
    }
  };
  var GlassList = class extends Enhancement {
    constructor(host, { selected, columns = 1, multiple = false, header: header2, edge } = {}) {
      super(host);
      this.columns = columns;
      this.multiple = multiple;
      this.items = Array.from(host.children).filter((b) => b.matches("button,[data-lg-item]"));
      if (!this.items.length) throw TypeError("List needs button children");
      this.edge = headerEdge(this, header2, host, edge);
      bindControlLight(host, this.events.signal, (el) => this.items.find((row) => row.contains(el)));
      this.values = /* @__PURE__ */ new Set();
      if (!host.hasAttribute("role")) this.attr(host, "role", "group");
      for (const [i, item] of this.items.entries()) {
        if (item.getAttribute("aria-pressed") === "true") this.values.add(i);
        this.undo.push(restoreAttr(item, "aria-pressed"), restoreAttr(item, "tabindex"));
        if (!item.matches("button")) this.attr(item, "role", "button");
        const pane = this.pane(i);
        if (pane) this.undo.push(restoreAttr(pane, "hidden"));
        this.on(item, "click", () => this.select(i));
        this.on(item, "keydown", (e) => {
          if (!item.matches("button") && [" ", "Enter"].includes(e.key)) {
            e.preventDefault();
            item.click();
            return;
          }
          const dx = getComputedStyle(host).direction === "rtl" ? -1 : 1;
          const count = typeof columns === "function" ? columns(host) : columns;
          const next = {
            ArrowLeft: i - dx,
            ArrowRight: i + dx,
            ArrowUp: i - count,
            ArrowDown: i + count,
            Home: 0,
            End: this.items.length - 1
          }[e.key];
          if (next === void 0) return;
          e.preventDefault();
          const index = enabledIndex(this.items, next, next < i ? -1 : 1);
          if (index < 0) return;
          this.items[index].focus();
          if (!multiple) this.select(index);
          else this.mark(index);
        });
      }
      this.selected = enabledIndex(this.items, selected ?? this.values.keys().next().value ?? 0);
      if (!multiple) this.values = /* @__PURE__ */ new Set([this.selected]);
      this.mark(this.selected);
    }
    pane(i) {
      const id2 = this.items[i]?.getAttribute("aria-controls");
      return id2 && this.host.getRootNode().getElementById?.(id2);
    }
    mark(index) {
      this.items.forEach((item, i) => {
        item.tabIndex = i === index ? 0 : -1;
        item.setAttribute("aria-pressed", String(this.values.has(i)));
        const panel = this.pane(i);
        if (panel) panel.hidden = !this.values.has(i);
      });
    }
    select(index) {
      if (this.dead || !this.items[index] || disabled(this.items[index])) return;
      if (!this.multiple && index === this.selected) return;
      this.selected = index;
      if (!this.multiple) this.values.clear();
      if (this.values.has(index)) this.values.delete(index);
      else this.values.add(index);
      this.mark(index);
      emit(this.host, "glassselect", { index, indices: Array.from(this.values), item: this.items[index] });
    }
  };

  // src/kit.js
  var registry = /* @__PURE__ */ new WeakMap();
  var controlFor = (host) => {
    const widget = registry.get(host);
    return widget?.dead ? void 0 : widget;
  };
  var constructors = {
    glass: LiquidGlass,
    button: GlassButton,
    group: GlassGroup,
    toolbar: GlassToolbar,
    sidebar: GlassSidebar,
    tabs: GlassTabs,
    tabbar: GlassTabBar,
    scroll: GlassScroll,
    edge: GlassScrollEdge,
    photos: GlassPhotoViewer,
    switch: GlassSwitch,
    slider: GlassSlider,
    stepper: GlassStepper,
    segment: GlassSegment,
    picker: GlassPicker,
    search: GlassSearch,
    caret: GlassCaret,
    wheel: GlassWheel,
    list: GlassList,
    date: GlassCalendar,
    color: GlassColorWell,
    navigation: GlassNavigation,
    edit: GlassEditMenu,
    collapse: GlassCollapse
  };
  function behavior(el, options) {
    const type = el.dataset.lg;
    if (type === "group" && (el.hasAttribute("data-lg-connect") || el.querySelector("[data-lg],[data-liquid-glass]")))
      return GlassGroup.connect(el, { contactOnly: true, ...options });
    if (Object.hasOwn(constructors, type)) return new constructors[type](el, options);
    if (type === "tokens") return new GlassSearch(el, { tokens: true, ...options });
    if (type === "panel" && !(el instanceof HTMLDialogElement)) return new GlassPanel(el, options);
    if (["sheet", "alert", "actions", "confirmation", "activity", "window", "panel"].includes(type))
      return new GlassDialog(el, { kind: type, ...options });
    if (["context", "menu", "popover"].includes(type)) {
      const id2 = el.dataset.lgTarget || el.getAttribute("aria-controls");
      const panel = el.getRootNode().getElementById(id2);
      if (!panel) throw TypeError("Missing menu target: " + id2);
      const previewId = el.dataset.lgPreview;
      const preview = previewId ? el.getRootNode().getElementById(previewId) : void 0;
      if (previewId && !preview) throw TypeError("Missing preview: " + previewId);
      return new GlassMenu(el, panel, {
        preview,
        activation: type === "context" ? "context" : "click",
        mode: type === "popover" ? "popover" : "menu",
        ...options
      });
    }
    throw TypeError("Unknown component: " + type);
  }
  function enhance(root = document, options = {}) {
    const instances = /* @__PURE__ */ new Map();
    const openers = /* @__PURE__ */ new Map();
    const suspended = /* @__PURE__ */ new WeakSet();
    const contacts = new AbortController();
    let observer2, dead = false;
    const owns = (container, el) => container === el || container.contains(el);
    function release(el, widget) {
      if (registry.get(el) === widget) registry.delete(el);
      instances.delete(el);
      widget.destroy();
    }
    function detach(el) {
      el.removeEventListener("click", openers.get(el));
      openers.delete(el);
    }
    function unmount(container = root) {
      const everything = container === root;
      const remove = Array.from(instances).filter(([el]) => everything || owns(container, el));
      for (const el of openers.keys())
        if (everything || owns(container, el)) {
          suspended.add(el);
          detach(el);
        }
      for (const [el, widget] of remove.reverse()) {
        suspended.add(el);
        release(el, widget);
      }
    }
    function destroy() {
      if (dead) return;
      dead = true;
      observer2?.disconnect();
      contacts.abort();
      unmount();
    }
    function scan(container = root, automatic = false) {
      if (dead) return;
      const selector = "[data-lg],[data-lg-open]";
      const nodes = Array.from(container.querySelectorAll(selector));
      if (container.matches?.(selector)) nodes.unshift(container);
      const added = [], attached = [];
      try {
        for (const el of nodes) {
          if (automatic && suspended.has(el)) continue;
          suspended.delete(el);
          const existing = controlFor(el);
          if (existing instanceof GlassPanel) existing.refresh();
          if (el.hasAttribute("data-lg") && !existing) {
            const type = el.dataset.lg;
            const params = { ...options[type], ...options.byId?.[el.id] };
            const widget = behavior(el, params);
            instances.set(el, widget);
            registry.set(el, widget);
            added.push([el, widget]);
          }
          if (el.dataset.lgOpen && !openers.has(el)) {
            const open = (e) => {
              const panel = el.getRootNode().getElementById(el.dataset.lgOpen);
              const target = controlFor(panel);
              if (!target?.show || e.defaultPrevented) return;
              e.preventDefault();
              target.show(el);
            };
            el.addEventListener("click", open);
            openers.set(el, open);
            attached.push(el);
          }
        }
      } catch (error) {
        for (const el of attached) detach(el);
        for (const [el, widget] of added.reverse()) release(el, widget);
        throw error;
      }
    }
    function refresh() {
      for (const [el, widget] of instances) if (controlFor(el) === widget) widget.refresh?.();
    }
    scan();
    bindControlLight(root, contacts.signal, (el) => {
      const item = el.closest(".lg-action,.lg-text,.lg-select,[data-lg-open],[data-lg-sidebar-toggle]");
      if (!item || !owns(root, item) || item.closest(".lg-control,.lg-tabs,.lg-segment,.lg-button,.lg-menu-layer"))
        return;
      if (item.matches("button") && item.closest(".lg-overlay")) return;
      return item;
    });
    if (options.observe) {
      observer2 = new MutationObserver((changes) => {
        if (dead) return;
        const added = /* @__PURE__ */ new Set();
        let removed = false;
        for (const change of changes) {
          for (const node of change.addedNodes) if (node.nodeType === 1) added.add(node);
          if (!removed) {
            for (const node of change.removedNodes)
              if (node.nodeType === 1) {
                removed = true;
                break;
              }
          }
        }
        if (removed) {
          for (const el of openers.keys()) if (!owns(root, el)) detach(el);
          for (const [el, widget] of Array.from(instances).reverse())
            if (!owns(root, el)) release(el, widget);
        }
        for (const el of added) {
          if (!owns(root, el) || added.has(el.parentNode)) continue;
          try {
            scan(el, true);
          } catch (error) {
            el.dispatchEvent(new CustomEvent("glasserror", { bubbles: true, detail: { error } }));
          }
        }
      });
      observer2.observe(root, { childList: true, subtree: true });
    }
    return { scan, destroy, unmount, get: controlFor, refresh };
  }
  return __toCommonJS(liquid_glass_exports);
})();
