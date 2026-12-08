"""生成「色」字备用 Logo。

品牌主版是「廊」，这套只是备着，**不要接进 viewer/ 或 exe**。
参数与主版完全一致（同一套几何、折射、浓度），只换字和安全标签，
输出到 brand/alt-se/，不覆盖 brand/ 下的任何现有文件。

用法：python brand/make-alt-logo.py
"""

import importlib.util
import os
import struct
import subprocess

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "alt-se")

spec = importlib.util.spec_from_file_location("ml", os.path.join(HERE, "make-logo.py"))
ml = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ml)

CHAR = "色"
LABEL = "色"

# 与主版逐项对齐
BIG_SIZES = (1024, 512, 256, 128, 64, 48)
SMALL_TIERS = {32: (0.50, 0.655), 24: (0.65, 0.655), 16: (0.85, (1024 - 2 * 64) / 1024.0)}
FAVICON_TIER = dict(milk=0.75, glyph_h=(1024 - 2 * 64) / 1024.0)
RENDER = 3072


def render_png(svg_path, px, out_path):
    """make-logo 的 render_png 把 HTML 写在 brand/，而这里 SVG 在 alt-se/，
    直接复用会静默抓到 brand/icon.svg（「廊」那版）。所以自己写一份同目录的。"""
    html = (
        '<!DOCTYPE html><html><head><meta charset="utf-8"><style>'
        "html,body{margin:0;background:transparent;overflow:hidden}"
        f"img{{display:block;width:{px}px;height:{px}px}}"
        "</style></head><body>"
        f'<img src="{os.path.basename(svg_path)}"></body></html>'
    )
    tmp = os.path.join(os.path.dirname(svg_path), "_wrap.html")
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(html)
    try:
        subprocess.run(
            [ml.EDGE, "--headless=new", "--disable-gpu", "--hide-scrollbars",
             "--default-background-color=00000000", f"--window-size={px},{px}",
             f"--screenshot={out_path}", "file:///" + tmp.replace("\\", "/")],
            check=True, capture_output=True,
        )
    finally:
        os.unlink(tmp)


def write_svg(name, text):
    path = os.path.join(OUT, name)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    return path


def build_ico():
    frames = {}
    for px in (16, 24, 32):
        frames[px] = os.path.join(OUT, f"icon-small-{px}.png")
    for px in (48, 64, 128, 256):
        frames[px] = os.path.join(OUT, f"icon-{px}.png")

    blobs = {px: (open(p, "rb").read() if px >= 128 else ml._bmp_frame(p))
             for px, p in frames.items()}

    out = bytearray(struct.pack("<HHH", 0, 1, len(blobs)))
    offset = 6 + 16 * len(blobs)
    for px in sorted(blobs):
        w = 0 if px == 256 else px
        out += struct.pack("<BBBBHHII", w, w, 0, 0, 1, 32, len(blobs[px]), offset)
        offset += len(blobs[px])
    for px in sorted(blobs):
        out += blobs[px]
    with open(os.path.join(OUT, "icon.ico"), "wb") as f:
        f.write(out)
    print(f"  alt-se/icon.ico ({len(out)} bytes, {sorted(blobs)})")


def main():
    os.makedirs(OUT, exist_ok=True)
    print("生成「色」备用 Logo：")

    # 大图源
    svg_big = ml.build_icon(clear=True, edge_scale=1.08, milk=0.30, char=CHAR, label=LABEL)
    write_svg("icon.svg", svg_big)
    print("  alt-se/icon.svg")

    big = os.path.join(OUT, "_render.png")
    render_png(os.path.join(OUT, "icon.svg"), RENDER, big)
    im = Image.open(big).convert("RGBA")
    for px in BIG_SIZES:
        im.resize((px, px), Image.LANCZOS).save(os.path.join(OUT, f"icon-{px}.png"))
        print(f"  alt-se/icon-{px}.png")
    os.unlink(big)

    # 小尺寸
    for px, (milk, gh) in sorted(SMALL_TIERS.items()):
        svg = ml.build_icon(clear=True, edge_scale=1.08, milk=milk,
                            glyph_h=gh, char=CHAR, label=LABEL)
        svg_path = write_svg(f"_s{px}.svg", svg)
        png = os.path.join(OUT, f"_s{px}.png")
        render_png(svg_path, px * 4, png)
        Image.open(png).convert("RGBA").resize((px, px), Image.LANCZOS).save(
            os.path.join(OUT, f"icon-small-{px}.png"))
        os.unlink(svg_path)
        os.unlink(png)
        print(f"  alt-se/icon-small-{px}.png")

    # 备用 favicon（跟当前定稿同一档参数）
    write_svg("favicon.svg", ml.build_icon(clear=True, edge_scale=1.08,
                                           char=CHAR, label=LABEL, **FAVICON_TIER))
    print("  alt-se/favicon.svg")

    build_ico()

    # 尺寸对照
    sheet = os.path.join(OUT, "_sheet.html")
    blocks = "".join(
        f'<figure><img src="icon-{p}.png" width="{w}"><figcaption>{p}</figcaption></figure>'
        for p, w in ((256, 256), (128, 128), (64, 64), (48, 48))
    )
    smalls = "".join(
        f'<figure><img src="icon-small-{p}.png" width="{p}"><figcaption>{p}</figcaption></figure>'
        for p in (32, 24, 16)
    )
    with open(sheet, "w", encoding="utf-8") as f:
        f.write(
            '<!DOCTYPE html><html><head><meta charset="utf-8"><style>'
            "html,body{margin:0;background:#14161a;color:#8b93a1;font:12px system-ui}"
            ".row{display:flex;align-items:flex-end;gap:24px;padding:24px 26px 28px}"
            "figure{margin:0;text-align:center}img{display:block}figcaption{padding-top:6px}"
            "</style></head><body><div class=\"row\">"
            + blocks + smalls + "</div></body></html>"
        )
    subprocess.run(
        [ml.EDGE, "--headless=new", "--disable-gpu", "--hide-scrollbars",
         "--window-size=820,340", f"--screenshot={os.path.join(OUT, 'sizes.png')}",
         "file:///" + sheet.replace("\\", "/")],
        check=True, capture_output=True,
    )
    os.unlink(sheet)
    print("  alt-se/sizes.png")


if __name__ == "__main__":
    main()
