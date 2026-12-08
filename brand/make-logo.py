# -*- coding: utf-8 -*-
"""色廊 / PERView 品牌图形生成器。

设计：教堂彩色玻璃。低多边形（low-poly）拼片当玻璃，铅条当缝，
白色的「廊」压在中间，带投影。字形取自思源宋体（Noto Serif SC，
与 Source Han Serif 同源）Heavy，用 fontTools 直接取轮廓转成路径，
所以任意尺寸都干净。

用法：
    python brand/make-logo.py
输出到 brand/ 下：
    icon.svg            1024 圆角方形图标（彩色玻璃底 + 白廊）
    mark-color.svg      透明底字标：玻璃填充的廊
    mark-white.svg      透明底字标：纯白廊
"""

import math
import os
import random

from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.pens.svgPathPen import SVGPathPen
import pathops
from fontTools.pens.boundsPen import BoundsPen

HERE = os.path.dirname(os.path.abspath(__file__))
FONT = r"C:\Windows\Fonts\NotoSerifSC-VF.ttf"
CHAR = "廊"

# ---------------------------------------------------------------- 配色

# 按色相排好的一圈宝石色，相邻拼片取邻近颜色，才有玻璃那种成片的观感
PALETTE = [
    (198, 46, 56),    # 绯
    (222, 96, 38),    # 橘红
    (226, 150, 34),   # 琥珀
    (188, 172, 42),   # 芥黄
    (96, 160, 56),    # 草绿
    (28, 138, 96),    # 翡翠
    (26, 122, 148),   # 青
    (32, 96, 168),    # 钴蓝
    (56, 62, 158),    # 靛
    (104, 56, 160),   # 紫罗兰
    (154, 44, 132),   # 紫
    (192, 44, 104),   # 品红
]

SEAM = "#0b0d12"


def shade(rgb, k):
    """k>1 提亮，k<1 压暗，保持色相。"""
    r, g, b = (min(255, max(0, int(c * k))) for c in rgb)
    return "#%02x%02x%02x" % (r, g, b)


# ---------------------------------------------------------------- 字形

def glyph_path(weight=900, char=None):
    """返回 (path_d, bounds)。

    思源宋体里同一个字的笔画是会互相重叠的（横画压在竖画上）。
    直接拿去填半透明的白，重叠处会被叠两次，屏幕上就出现深浅不一的补丁。
    所以先用 skia-pathops 求并集，得到一个没有自交、没有重叠的单一轮廓。
    """
    font = TTFont(FONT)
    if "fvar" in font:
        font = instantiateVariableFont(font, {"wght": weight}, inplace=False)
    gs = font.getGlyphSet()
    name = font.getBestCmap()[ord(char or CHAR)]

    path = pathops.Path()
    gs[name].draw(path.getPen())
    path.simplify(fix_winding=True, keep_starting_points=False)

    pen = SVGPathPen(None, ntos=lambda v: ("%.2f" % v).rstrip("0").rstrip("."))
    path.draw(pen)
    return pen.getCommands(), path.bounds


# ---------------------------------------------------------------- low-poly 网格

def build_mesh(size, n, seed=20261203, jitter=0.34):
    """在 size×size 上铺 n×n 个抖动过的四边形，再各切两个三角形。"""
    rng = random.Random(seed)
    cell = size / n
    pts = [[None] * (n + 1) for _ in range(n + 1)]

    for j in range(n + 1):
        for i in range(n + 1):
            x, y = i * cell, j * cell
            dx = 0.0 if i in (0, n) else rng.uniform(-jitter, jitter) * cell
            dy = 0.0 if j in (0, n) else rng.uniform(-jitter, jitter) * cell
            # 贴着边框的点只沿边滑动，边线才不会豁口
            if i in (0, n) and j not in (0, n):
                dy = rng.uniform(-jitter, jitter) * cell
            if j in (0, n) and i not in (0, n):
                dx = rng.uniform(-jitter, jitter) * cell
            pts[j][i] = (x + dx, y + dy)

    tris = []
    for j in range(n):
        for i in range(n):
            a, b = pts[j][i], pts[j][i + 1]
            d, c = pts[j + 1][i], pts[j + 1][i + 1]
            if (i + j) % 2 == 0:
                tris.append((a, b, c))
                tris.append((a, c, d))
            else:
                tris.append((a, b, d))
                tris.append((b, c, d))
    return tris


def value_noise(size, seed, cells):
    """一块平滑的随机场：控制点随机、双线性+smoothstep 插值。"""
    rng = random.Random(seed)
    g = [[rng.random() for _ in range(cells + 1)] for _ in range(cells + 1)]

    def f(x, y):
        fx, fy = x / size * cells, y / size * cells
        ix, iy = min(int(fx), cells - 1), min(int(fy), cells - 1)
        tx, ty = fx - ix, fy - iy
        tx, ty = tx * tx * (3 - 2 * tx), ty * ty * (3 - 2 * ty)
        a = g[iy][ix] + (g[iy][ix + 1] - g[iy][ix]) * tx
        b = g[iy + 1][ix] + (g[iy + 1][ix + 1] - g[iy + 1][ix]) * tx
        return a + (b - a) * ty

    return f


def colorize(tris, size, rng, sat=1.0, light=1.0, seed=5):
    """绕中心的色相环 + 半径推进。

    这就是用户认可的那版配色：拼片密、明度高、色相沿环走，
    远看有整体的虹彩感，近看每片都不一样。
    """
    cx = cy = size / 2.0
    n = len(PALETTE)
    out = []
    for a, b, c in tris:
        mx = (a[0] + b[0] + c[0]) / 3.0
        my = (a[1] + b[1] + c[1]) / 3.0
        ang = math.atan2(my - cy, mx - cx) / (2 * math.pi) + 0.5
        r = math.hypot(mx - cx, my - cy) / (size * 0.72)
        f = (ang * 1.6 + r * 0.9 + 0.06 * math.sin(mx / size * 6.0)) % 1.0
        idx = int(f * n) % n
        if rng.random() < 0.34:
            idx = (idx + rng.choice((-1, 1))) % n
        base = PALETTE[idx]
        m = sum(base) / 3.0
        col = tuple(m + (ch - m) * sat for ch in base)
        k = light * rng.uniform(0.90, 1.10)
        out.append((a, b, c, shade(col, k)))
    return out


def mesh_svg(tris, stroke, bevel=True):
    parts = []
    for a, b, c, col in tris:
        pts = "%.1f,%.1f %.1f,%.1f %.1f,%.1f" % (a[0], a[1], b[0], b[1], c[0], c[1])
        if stroke[0]:
            parts.append(
                '<polygon points="%s" fill="%s" stroke="%s" stroke-width="%s" stroke-linejoin="round"/>'
                % (pts, col, stroke[0], stroke[1])
            )
        else:
            parts.append('<polygon points="%s" fill="%s"/>' % (pts, col))
        if bevel:
            # 每条铅条上方错开一像素的亮线：玻璃边缘吃光的斜面
            parts.append(
                '<polygon points="%s" fill="none" stroke="#ffffff" stroke-opacity=".13" '
                'stroke-width="1.2" stroke-linejoin="round" transform="translate(-1.1 -1.1)"/>' % pts
            )
    return "\n    ".join(parts)


# ---------------------------------------------------------------- 图标

def squircle(size, n=4.5, pad=0.0, samples=240):
    """超椭圆（squircle）：|x|^n + |y|^n = 1。

    iOS 那类图标的转角，圆角矩形在四个角上曲率是跳变的，
    squircle 从直边到转角是连续过渡，看起来更「一块东西」。
    采样成点列后用 Catmull-Rom 转三次贝塞尔，曲线是光滑的。
    """
    a = (size - 2 * pad) / 2.0
    cx = cy = size / 2.0
    e = 2.0 / n
    pts = []
    for i in range(samples):
        t = 2 * math.pi * i / samples
        ct, st = math.cos(t), math.sin(t)
        pts.append((
            cx + a * math.copysign(abs(ct) ** e, ct),
            cy + a * math.copysign(abs(st) ** e, st),
        ))

    def f(v):
        return ("%.2f" % v).rstrip("0").rstrip(".")

    m = len(pts)
    d = ["M%s %s" % (f(pts[0][0]), f(pts[0][1]))]
    for i in range(m):
        p0, p1, p2, p3 = pts[(i - 1) % m], pts[i], pts[(i + 1) % m], pts[(i + 2) % m]
        c1 = (p1[0] + (p2[0] - p0[0]) / 6.0, p1[1] + (p2[1] - p0[1]) / 6.0)
        c2 = (p2[0] - (p3[0] - p1[0]) / 6.0, p2[1] - (p3[1] - p1[1]) / 6.0)
        d.append("C%s %s %s %s %s %s" % (f(c1[0]), f(c1[1]), f(c2[0]), f(c2[1]), f(p2[0]), f(p2[1])))
    return "".join(d) + "Z"


def build_icon(size=1024, radius=224, n=7, glyph_h=0.655, weight=900, seed=77,
               sat=1.06, light=1.10, clear=False, edge_scale=1.035, tint=0.0, edge_rot=-1.6,
               milk=0.0, seam=5.5, char=None, label="色廊"):
    rng = random.Random(seed)
    tris = colorize(build_mesh(size, n, seed=seed, jitter=0.34), size, rng,
                    sat=sat, light=light, seed=seed + 3)
    body = mesh_svg(tris, (SEAM, seam))
    # 边缘那条窄带里不能出现铅条缝，否则成了沿边一圈黑色虚线
    body_flat = mesh_svg(tris, (None, 0), bevel=False)

    d, (x0, y0, x1, y1) = glyph_path(weight, char)
    gw, gh = x1 - x0, y1 - y0
    s = glyph_h * size / gh
    tx = size / 2.0 - s * (x0 + x1) / 2.0
    ty = size / 2.0 + s * (y0 + y1) / 2.0 - size * 0.012
    cx = cy = size / 2.0
    sq = squircle(size)
    sq_in = squircle(size, pad=1.0)
    tg = f"translate({tx:.2f} {ty:.2f}) scale({s:.4f} {-s:.4f})"

    # 字里那层：拼片放大、转一点、错开一点 —— 隔着玻璃看东西的位移
    zoom = edge_scale if clear else 1.11
    rot = 0.0 if clear else -1.0
    mag = (f"translate({cx:.1f} {cy:.1f}) scale({zoom}) rotate({rot} {cx:.1f} {cy:.1f}) "
           f"translate({-cx + size * 0.012:.1f} {-cy:.1f})")
    # 边缘那层折得更狠：越靠边，玻璃越厚，折射越夸张
    mag_edge = (f"translate({cx:.1f} {cy:.1f}) scale({edge_scale}) rotate({edge_rot} {cx:.1f} {cy:.1f}) "
                f"translate({-cx + size * 0.003:.1f} {-cy:.1f})")

    # 环形遮罩：字形减去缩小的字形，只留贴边的一圈
    gcx, gcy = (x0 + x1) / 2.0, (y0 + y1) / 2.0
    # 内边缘带宽度。0 = 不要这层；clear 模式给一个盖满字形的值，等于「整块都是边缘」
    band_px = size * 0.0
    k = max(0.2, 1.0 - 2.0 * (band_px / s) / gh)

    # 影子只定义一次：既画在背景上，也参与玻璃的折射取样
    shadow = (
        '<g transform="%s" filter="url(#blur)" opacity="%.2f">'
        '<path d="%s" fill="#000000" transform="translate(%s %s) scale(1.07) '
        'translate(%s %s)"/></g>' % (tg, milk if milk > 0 else 0.5, d, gcx, gcy, -gcx, -gcy)
    )

    milk_layer = ""
    if milk > 0:
        milk_layer = (
            '      <rect width="%d" height="%d" fill="#ffffff" opacity="%.2f"/>\n'
            % (size, size, milk)
        )

    tint_layer = ""
    if tint > 0:
        tint_layer = (
            '      <rect width="%d" height="%d" fill="#0a0714" opacity="%.2f"/>\n'
            % (size, size, tint)
        )

    frost_layer = "" if clear else (
        '      <rect width="%d" height="%d" fill="url(#frost)"/>\n' % (size, size)
    )

    edge_layer = ""
    if band_px > 0:
        edge_layer = (
            '    <g mask="url(#ring)">\n'
            '      <g transform="%s">%s</g>\n'
            '      <rect width="%d" height="%d" fill="url(#rimlight)"/>\n'
            "    </g>\n" % (mag_edge, body if clear else body_flat, size, size)
        )

    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 {size} {size}" role="img" aria-label="{label}">
  <defs>
    <clipPath id="card"><path d="{sq}"/></clipPath>
    <clipPath id="cut"><path d="{d}" transform="{tg}"/></clipPath>

    <!-- 字外才落影：整块白底，把字形挖掉（挖口软化，免得出现硬边） -->
    <filter id="cutsoft" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="{size * 0.008:.1f}"/>
    </filter>
    <mask id="outOfGlyph" maskUnits="userSpaceOnUse" x="0" y="0" width="{size}" height="{size}">
      <rect width="{size}" height="{size}" fill="#ffffff"/>
      <g transform="{tg}"><path d="{d}" fill="#000000" filter="url(#cutsoft)"/></g>
    </mask>

    <!-- 贴边的一圈：字形减掉被腐蚀掉一圈的字形，厚度处处均匀 -->
    <filter id="erode" x="-20%" y="-20%" width="140%" height="140%">
      <feMorphology operator="erode" radius="{band_px / s:.1f}"/>
      <feGaussianBlur stdDeviation="{size * 0.0015 / s:.2f}"/>
    </filter>
    <mask id="ring" maskUnits="userSpaceOnUse" x="0" y="0" width="{size}" height="{size}">
      <g transform="{tg}">
        <path d="{d}" fill="#ffffff"/>
        <path d="{d}" fill="#000000" filter="url(#erode)"/>
      </g>
    </mask>

    <linearGradient id="sheen" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0"/>
      <stop offset=".30" stop-color="#ffffff" stop-opacity=".04"/>
      <stop offset=".42" stop-color="#ffffff" stop-opacity=".16"/>
      <stop offset=".50" stop-color="#ffffff" stop-opacity=".04"/>
      <stop offset=".60" stop-color="#ffffff" stop-opacity=".07"/>
      <stop offset=".70" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="vig" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#08060f" stop-opacity=".06"/>
      <stop offset="1" stop-color="#08060f" stop-opacity=".28"/>
    </linearGradient>

    <!-- 字身：几乎透明的白，只压一点点奶 -->
    <linearGradient id="frost" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity=".72"/>
      <stop offset=".5" stop-color="#ffffff" stop-opacity=".63"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity=".54"/>
    </linearGradient>

    <!-- 边缘高光：左上最亮，往右下退掉 -->
    <linearGradient id="rim" x1=".12" y1="0" x2=".88" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity=".98"/>
      <stop offset=".38" stop-color="#ffffff" stop-opacity=".72"/>
      <stop offset=".72" stop-color="#ffffff" stop-opacity=".34"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity=".20"/>
    </linearGradient>
    <linearGradient id="rimlight" x1=".1" y1="0" x2=".9" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity=".34"/>
      <stop offset=".45" stop-color="#ffffff" stop-opacity=".12"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity=".03"/>
    </linearGradient>
    <!-- 内壁的暗边：右下那侧，读出玻璃的厚度 -->
    <linearGradient id="innerdark" x1=".1" y1="0" x2=".9" y2="1">
      <stop offset="0" stop-color="#1a1124" stop-opacity="0"/>
      <stop offset=".55" stop-color="#1a1124" stop-opacity=".10"/>
      <stop offset="1" stop-color="#1a1124" stop-opacity=".34"/>
    </linearGradient>

    <filter id="blur" x="-40%" y="-40%" width="180%" height="180%">
      <feGaussianBlur stdDeviation="{size * 0.022:.0f}"/>
    </filter>
    <filter id="blur1" x="-40%" y="-40%" width="180%" height="180%">
      <feGaussianBlur stdDeviation="{size * 0.011:.0f}"/>
    </filter>
    <filter id="blurdeep" x="-50%" y="-50%" width="200%" height="200%">
      <feGaussianBlur stdDeviation="{size * 0.042:.0f}"/>
    </filter>
    <filter id="rimsoft" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="{size * 0.0022:.1f}"/>
    </filter>
    <filter id="blur2" x="-40%" y="-40%" width="180%" height="180%">
      <feGaussianBlur stdDeviation="{size * 0.004:.0f}"/>
    </filter>
  </defs>

  <g clip-path="url(#card)">
    <path d="{sq}" fill="#141020"/>
    {body}
    <rect width="{size}" height="{size}" fill="url(#sheen)"/>
    <rect width="{size}" height="{size}" fill="url(#vig)"/>

    <!-- 落在玻璃上的影：不偏移，居中放大一圈，颜色浅 —— 玻璃的影子不是墨，是压暗一点的空气 -->
    {shadow}


    <!-- 字身：透进来的拼片，只放大一点点、糊开，像隔着厚玻璃 -->
    <g clip-path="url(#cut)">
      <g transform="{mag}" filter="url(#blur1)">{body}{shadow}</g>
{tint_layer}{milk_layer}{frost_layer}
    </g>

{edge_layer}
    <!-- 一道很细的高光，只认左上那一侧 -->
    <g clip-path="url(#cut)">
      <path d="{d}" transform="{tg}" fill="none" stroke="url(#rim)" stroke-width="{2.6 / s:.1f}"
            stroke-linejoin="round" filter="url(#rimsoft)"/>
    </g>
  </g>

  <path d="{sq_in}" fill="none" stroke="#ffffff" stroke-opacity=".14" stroke-width="2"/>
</svg>
"""


EDGE = r"C://Program Files (x86)//Microsoft//Edge//Application//msedge.exe"
SIZES = (1024, 512, 256, 128, 64, 48)
RENDER = 3072  # 先按 3 倍渲染，再 Lancezos 降采样，小图标才不会发虚


def render_png(svg_path, px, out_path):
    """用无头 Edge 渲染：直接打开 .svg 是裁切不是缩放，必须套一层 HTML 指定尺寸。"""
    import subprocess
    import tempfile

    html = (
        '<!DOCTYPE html><html><head><meta charset="utf-8"><style>'
        "html,body{margin:0;background:transparent;overflow:hidden}"
        f"img{{display:block;width:{px}px;height:{px}px}}"
        "</style></head><body>"
        f'<img src="{os.path.basename(svg_path)}"></body></html>'
    )
    tmp = tempfile.NamedTemporaryFile("w", suffix=".html", dir=HERE, delete=False, encoding="utf-8")
    tmp.write(html)
    tmp.close()
    try:
        subprocess.run(
            [EDGE, "--headless=new", "--disable-gpu", "--hide-scrollbars",
             "--default-background-color=00000000", f"--window-size={px},{px}",
             f"--screenshot={out_path}", "file:///" + tmp.name.replace("\\", "/")],
            check=True, capture_output=True,
        )
    finally:
        os.unlink(tmp.name)


def _bmp_frame(path):
    """把 PNG 转成 ICO 里的 BMP 条目（32bpp + 全零 AND 掩码）。

    小尺寸用 PNG 压缩条目在 Win10 上没问题，但老的 LoadImage / ExtractIcon
    接口只认 BMP，exe 图标、窗口角标都走这条路 —— 这里稳妥些。
    """
    import struct

    from PIL import Image

    im = Image.open(path).convert("RGBA")
    w, h = im.size
    px = im.load()
    rows = []
    for y in range(h - 1, -1, -1):  # BMP 是自下而上
        row = bytearray()
        for x in range(w):
            r, g, b, a = px[x, y]
            row += bytes((b, g, r, a))
        rows.append(bytes(row))
    xor = b"".join(rows)
    and_row = b"\x00" * (((w + 31) // 32) * 4)
    and_mask = and_row * h
    header = struct.pack("<IiiHHIIiiII", 40, w, h * 2, 1, 32, 0, len(xor), 0, 0, 0, 0)
    return header + xor + and_mask


def make_ico():
    """手写 ICO：16～64 用 BMP 条目，128/256 用 PNG 条目。"""
    import struct

    frames = {}
    for px in (16, 24, 32):
        frames[px] = os.path.join(HERE, f"icon-small-{px}.png")
    for px in (48, 64, 128, 256):
        frames[px] = os.path.join(HERE, f"icon-{px}.png")

    blobs = {}
    for px, path in frames.items():
        blobs[px] = open(path, "rb").read() if px >= 128 else _bmp_frame(path)

    out = bytearray(struct.pack("<HHH", 0, 1, len(blobs)))
    offset = 6 + 16 * len(blobs)
    for px in sorted(blobs):
        w = 0 if px == 256 else px
        out += struct.pack("<BBBBHHII", w, w, 0, 0, 1, 32, len(blobs[px]), offset)
        offset += len(blobs[px])
    for px in sorted(blobs):
        out += blobs[px]
    with open(os.path.join(HERE, "icon.ico"), "wb") as f:
        f.write(out)
    print("wrote brand/icon.ico (%d sizes)" % len(blobs))


def export_pngs():
    from PIL import Image

    svg = os.path.join(HERE, "icon.svg")
    big = os.path.join(HERE, "_render.png")
    render_png(svg, RENDER, big)
    im = Image.open(big).convert("RGBA")
    for px in SIZES:
        im.resize((px, px), Image.LANCZOS).save(os.path.join(HERE, f"icon-{px}.png"))
        print("wrote", f"brand/icon-{px}.png")
    os.unlink(big)

    # 小尺寸：除白色浓度外，一切参数与大图一致
    # 16px 那档把字放到顶边：16px 上留 1px 边，换算到 1024 视框就是 64 单位
    smalls = {32: (0.50, 0.655), 24: (0.65, 0.655), 16: (0.85, (1024 - 2 * 64) / 1024.0)}
    for px, (milk, gh) in smalls.items():
        svg = build_icon(clear=True, edge_scale=1.08, milk=milk, glyph_h=gh)
        tmp_svg = os.path.join(HERE, f"_small-{px}.svg")
        with open(tmp_svg, "w", encoding="utf-8") as f:
            f.write(svg)
        tmp_png = os.path.join(HERE, f"_small-{px}.png")
        render_png(tmp_svg, px * 4, tmp_png)
        Image.open(tmp_png).convert("RGBA").resize((px, px), Image.LANCZOS).save(
            os.path.join(HERE, f"icon-small-{px}.png"))
        print("wrote", f"brand/icon-small-{px}.png")
        os.unlink(tmp_svg)
        os.unlink(tmp_png)

    make_ico()


def main():
    import sys

    # 主版：清玻璃（无磨砂渐变）、折射 1.08、白色 30%
    files = {"icon.svg": build_icon(clear=True, edge_scale=1.08, milk=0.30)}
    for name, svg in files.items():
        path = os.path.join(HERE, name)
        with open(path, "w", encoding="utf-8") as f:
            f.write(svg)
        print("wrote", os.path.relpath(path, os.path.dirname(HERE)), len(svg), "bytes")
    if "--png" in sys.argv:
        export_pngs()


if __name__ == "__main__":
    main()
