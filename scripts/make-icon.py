#!/usr/bin/env python3
"""pages/egg.svg と同じ卵を build/icon.png (512x512) に描く。

インストーラーのアイコン用。SVG変換ツールが無い環境でも
Pillow だけで生成できるように、卵の輪郭をベジェ曲線で描いている。
"""
import math
import os

from PIL import Image, ImageDraw

SIZE = 512
SS = 4  # スーパーサンプリング倍率


def bezier(p0, p1, p2, p3, steps=64):
    pts = []
    for i in range(steps + 1):
        t = i / steps
        u = 1 - t
        x = u**3 * p0[0] + 3 * u**2 * t * p1[0] + 3 * u * t**2 * p2[0] + t**3 * p3[0]
        y = u**3 * p0[1] + 3 * u**2 * t * p1[1] + 3 * u * t**2 * p2[1] + t**3 * p3[1]
        pts.append((x, y))
    return pts


def egg_outline():
    # egg.svg の viewBox 72x88 のパスを再現する
    # M36 3 C50 3 66 34 66 55 A30 30 0 1 1 6 55 C6 34 22 3 36 3 Z
    pts = bezier((36, 3), (50, 3), (66, 34), (66, 55))
    # 下半分は中心(36,55)半径30の円弧（右から左へ下回り）
    for i in range(1, 65):
        a = math.pi * i / 64  # 0..pi
        pts.append((36 + 30 * math.cos(a), 55 + 30 * math.sin(a)))
    pts += bezier((6, 55), (6, 34), (22, 3), (36, 3))
    return pts


def main():
    s = SIZE * SS
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # 72x88 を 512x512 に収める（余白あり、中央寄せ）
    scale = (SIZE * 0.82) / 88 * SS
    ox = (s - 72 * scale) / 2
    oy = (s - 88 * scale) / 2

    def tx(p):
        return (ox + p[0] * scale, oy + p[1] * scale)

    outline = [tx(p) for p in egg_outline()]
    d.polygon(outline, fill=(255, 255, 255, 255))
    d.line(outline + [outline[0]], fill=(34, 34, 34, 255),
           width=max(1, round(3 * scale)), joint="curve")
    # 黄身: 中心(36,56) 半径15
    cx, cy = tx((36, 56))
    r = 15 * scale
    d.ellipse([cx - r, cy - r, cx + r, cy + r],
              fill=(246, 196, 83, 255), outline=(34, 34, 34, 255),
              width=max(1, round(2.5 * scale)))

    img = img.resize((SIZE, SIZE), Image.LANCZOS)
    out = os.path.join(os.path.dirname(__file__), "..", "build", "icon.png")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    img.save(out)
    print(f"wrote {os.path.normpath(out)} ({SIZE}x{SIZE})")


if __name__ == "__main__":
    main()
