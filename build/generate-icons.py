#!/usr/bin/env python3
"""アプリアイコンを生成する（要 Pillow）。

形状を変えるときはここを直して `python3 build/generate-icons.py` を実行し、
生成物（build/, public/, android/app/src/main/res/）をまとめてコミットする。
public/favicon.svg と Android の ic_launcher_foreground.xml は同じ形状を手書きしているので合わせて直す。
"""

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
TOP = (0x92, 0x9F, 0xEF)  # --accent（ライト）
BOTTOM = (0x5F, 0x70, 0xD6)
CHECK = (255, 255, 255)
# 100x100 の座標系でのチェックマーク
CHECK_POINTS = [(29, 52), (43.5, 66), (71, 37)]
CHECK_WIDTH = 10
SS = 4  # スーパーサンプリング倍率


def draw_icon(size, margin=0.0, radius=0.22, round_shape=False):
    s = size * SS
    inset = s * margin
    box = (inset, inset, s - inset, s - inset)
    side = box[2] - box[0]

    gradient = Image.new('RGB', (1, 256))
    for y in range(256):
        t = y / 255
        gradient.putpixel((0, y), tuple(round(a + (b - a) * t) for a, b in zip(TOP, BOTTOM)))
    gradient = gradient.resize((s, s))

    mask = Image.new('L', (s, s), 0)
    shape = ImageDraw.Draw(mask)
    if round_shape:
        shape.ellipse(box, fill=255)
    else:
        shape.rounded_rectangle(box, radius=side * radius, fill=255)

    image = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    image.paste(gradient, (0, 0), mask)

    def at(p):
        return (box[0] + side * p[0] / 100, box[1] + side * p[1] / 100)

    draw = ImageDraw.Draw(image)
    points = [at(p) for p in CHECK_POINTS]
    width = side * CHECK_WIDTH / 100
    draw.line(points, fill=CHECK, width=round(width), joint='curve')
    for x, y in (points[0], points[-1]):
        draw.ellipse((x - width / 2, y - width / 2, x + width / 2, y + width / 2), fill=CHECK)

    return image.resize((size, size), Image.LANCZOS)


def save(image, relative):
    path = ROOT / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path, optimize=True)


def main():
    # Electron（electron-builder の buildResources と、実行時のウィンドウアイコン）
    desktop = draw_icon(1024, margin=0.06)
    save(desktop, 'build/icon.png')
    desktop.save(ROOT / 'build/icon.ico', sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    save(draw_icon(512, margin=0.06), 'electron/icon.png')

    # Web
    favicon = draw_icon(256)
    favicon.save(ROOT / 'public/favicon.ico', sizes=[(16, 16), (32, 32), (48, 48)])
    save(draw_icon(180, radius=0), 'public/apple-touch-icon.png')
    save(draw_icon(192), 'public/icon-192.png')
    save(draw_icon(512), 'public/icon-512.png')

    # Android（API 26 未満向けの PNG。26 以上は mipmap-anydpi-v26 のアダプティブアイコン）
    for density, size in {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}.items():
        res = f'android/app/src/main/res/mipmap-{density}'
        save(draw_icon(size, margin=0.04), f'{res}/ic_launcher.png')
        save(draw_icon(size, margin=0.04, round_shape=True), f'{res}/ic_launcher_round.png')


if __name__ == '__main__':
    main()
