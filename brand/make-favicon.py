"""生成 viewer/ 下的 favicon 资源。

为什么要单独一个脚本：品牌图标（brand/）是给 exe、PNG 全套用的，
favicon 是给浏览器用的，两者的尺寸表和参数不完全一样 ——
浏览器会自己按需缩放，还会缓存，所以这里只管「交给浏览器的这几份」。

用法：python brand/make-favicon.py
输出：viewer/favicon.svg、favicon-{16,24,32,64}.png、favicon.ico
"""

import importlib.util
import os
import struct

HERE = os.path.dirname(os.path.abspath(__file__))
_ROOT = os.path.dirname(HERE)
# 2026-12-06 起前端目录是 web/；旧的 viewer/ 仍认，免得脚本对着空目录写文件
VIEWER = os.path.join(_ROOT, "web")
if not os.path.isdir(VIEWER):
    VIEWER = os.path.join(_ROOT, "viewer")

spec = importlib.util.spec_from_file_location("ml", os.path.join(HERE, "make-logo.py"))
ml = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ml)

# 每档的白色浓度：越小越浓，跟 brand/ 里那套一致
# 16 那档字放到几乎顶边（留 1px），否则笔画挤成一团
PNG_TIERS = {
    16: dict(milk=0.85, glyph_h=(1024 - 2 * 64) / 1024.0),
    24: dict(milk=0.65, glyph_h=0.655),
    32: dict(milk=0.50, glyph_h=0.655),
    64: dict(milk=0.30, glyph_h=0.655),
}

# SVG 只有一份，而 Chrome 的应用窗口 / 任务栏图标就是拿它按需栅格化的。
# 参数沿用「小尺寸」那套（字顶到边、白色更浓）：Windows 任务栏上图标只有 32~48 px，
# 字不大就认不出。用 16px 那一档，是因为 Chrome 也可能拿它画标签页。
SVG_TIER = dict(milk=0.75, glyph_h=(1024 - 2 * 64) / 1024.0)

# 尺寸分档：小图标（标签页 16/24）白要浓，立得住；
# 大一点（任务栏 / 应用窗口 32+）就淡下去，让玻璃透出来。
# 用 SVG 内部的 @media 实现 —— Chromium 是按图标自身渲染尺寸求值的（实测过）。
MQ_THRESHOLD = 28
MQ_SMALL_MILK = 0.85
MQ_BIG_MILK = 0.52


def apply_size_media_query(svg, small, big, threshold=MQ_THRESHOLD):
    """把写死的白色浓度与阴影浓度改成按尺寸切换的 CSS 类。

    只动「字的白」和「影子」两处，几何一个都不碰。
    兜底思路：生成的 SVG 内联值仍写 small，CSS 只在 >= threshold 时降下去 ——
    万一某个浏览器不认 SVG 内部的媒体查询，拿到的就是现在这个已验证清晰的样子。
    """
    import re

    # 影子：<g ... filter="url(#blur)" opacity="0.85">
    # 内联 opacity 保留着：它是「不认 CSS」时的兜底，CSS 声明优先级更高会盖掉它
    svg = re.sub(
        r'(<g[^>]*filter="url\(#blur\)")(\s+opacity="[\d.]+")',
        r'\1 class="shade"\2',
        svg,
    )
    # 字的白：<rect width="1024" height="1024" fill="#ffffff" opacity="0.85"/>
    svg = re.sub(
        r'(<rect(?:\s+[a-z-]+="[^"]*")*?)(\s+fill="#ffffff"\s+opacity="[\d.]+"\s*/>)',
        r'\1 class="milk"\2',
        svg,
    )

    style = (
        "<style>\n"
        f"      .milk, .shade {{ opacity: {small:.2f} }}\n"
        f"      @media (min-width: {threshold}px) {{\n"
        f"        .milk, .shade {{ opacity: {big:.2f} }}\n"
        "      }\n"
        "    </style>\n    "
    )
    # 插到第一个 <defs> 里面
    svg = svg.replace("<defs>", "<defs>\n    " + style, 1)
    return svg


def icon(chunk, px):
    return ml.build_icon(clear=True, edge_scale=1.08, **chunk)


def build_png(px):
    """单档渲染：4 倍画布渲染再 Lanczos 降采样，跟 brand 那条流程一致。"""
    from PIL import Image

    chunk = PNG_TIERS[px]
    tmp_svg = os.path.join(HERE, f"_fav-{px}.svg")
    tmp_png = os.path.join(HERE, f"_fav-{px}.png")
    with open(tmp_svg, "w", encoding="utf-8") as f:
        f.write(icon(chunk, px))
    try:
        ml.render_png(tmp_svg, px * 4, tmp_png)
        im = Image.open(tmp_png).convert("RGBA")
        im.resize((px, px), Image.LANCZOS).save(os.path.join(VIEWER, f"favicon-{px}.png"))
    finally:
        for p in (tmp_svg, tmp_png):
            if os.path.exists(p):
                os.unlink(p)
    print(f"  viewer/favicon-{px}.png")


def build_ico():
    """浏览器的 .ico 只要 16/32/48 三种就够（标签页、HiDPI 标签页、桌面快捷方式）。"""
    frames = [(16, os.path.join(VIEWER, "favicon-16.png")),
              (32, os.path.join(VIEWER, "favicon-32.png")),
              (48, os.path.join(HERE, "icon-48.png"))]
    blobs = {px: ml._bmp_frame(p) for px, p in frames}
    out = bytearray(struct.pack("<HHH", 0, 1, len(blobs)))
    offset = 6 + 16 * len(blobs)
    for px in sorted(blobs):
        out += struct.pack("<BBBBHHII", px, px, 0, 0, 1, 32, len(blobs[px]), offset)
        offset += len(blobs[px])
    for px in sorted(blobs):
        out += blobs[px]
    path = os.path.join(VIEWER, "favicon.ico")
    with open(path, "wb") as f:
        f.write(out)
    print(f"  viewer/favicon.ico ({len(out)} bytes, {sorted(blobs)})")


def main():
    import sys

    print("生成 favicon：")

    # SVG：任务栏 / 应用窗口的首选，矢量，任何 DPI 都由浏览器自己栅格化。
    # 不套 apply_size_media_query：实测 Chrome 只把 favicon 栅格化到 32 一档，
    # 媒体查询求值时看到的就是这个 32，跟图标最终显示的 16/24 无关 ——
    # 所以「按尺寸切浓度」在 favicon 这条路上没有意义，直接写死浓度。
    svg = icon(SVG_TIER, 1024)
    with open(os.path.join(VIEWER, "favicon.svg"), "w", encoding="utf-8") as f:
        f.write(svg)
    print("  viewer/favicon.svg")

    # 位图只作为备用：默认不出，因为一旦挂进 HTML，Chrome 就会拿它而不是 SVG
    if "--all" not in sys.argv:
        print("  （位图备用集跳过，要用加 --all）")
        return

    for px in sorted(PNG_TIERS):
        build_png(px)

    build_ico()


if __name__ == "__main__":
    main()
