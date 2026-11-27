"""Generate the extension icons (rounded blue tile with a download glyph)."""
from PIL import Image, ImageDraw, ImageFilter

SIZE = 512
SCALE = 4
S = SIZE * SCALE


def rounded_mask(size, radius):
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    return mask


def gradient(size, top, bottom):
    image = Image.new("RGB", (size, size))
    draw = ImageDraw.Draw(image)
    for y in range(size):
        t = y / (size - 1)
        # ease-out curve keeps the top brighter
        t = t ** 0.85
        color = tuple(round(top[i] + (bottom[i] - top[i]) * t) for i in range(3))
        draw.line([(0, y), (size, y)], fill=color)
    return image


def build():
    top = (63, 132, 255)
    bottom = (13, 63, 175)
    base = gradient(S, top, bottom).convert("RGBA")

    # soft radial highlight in the upper-left corner
    glow = Image.new("L", (S, S), 0)
    gd = ImageDraw.Draw(glow)
    gd.ellipse((-S * 0.35, -S * 0.45, S * 0.75, S * 0.55), fill=90)
    glow = glow.filter(ImageFilter.GaussianBlur(S * 0.18))
    highlight = Image.new("RGBA", (S, S), (255, 255, 255, 0))
    highlight.putalpha(glow)
    base = Image.alpha_composite(base, highlight)

    draw = ImageDraw.Draw(base)
    white = (255, 255, 255, 255)

    # download arrow: shaft + head
    shaft_w = int(S * 0.13)
    shaft_top = int(S * 0.24)
    shaft_bottom = int(S * 0.55)
    cx = S / 2
    draw.rounded_rectangle(
        (cx - shaft_w / 2, shaft_top, cx + shaft_w / 2, shaft_bottom),
        radius=shaft_w / 2,
        fill=white,
    )
    head_w = int(S * 0.36)
    head_h = int(S * 0.20)
    draw.polygon(
        [
            (cx - head_w / 2, shaft_bottom - S * 0.015),
            (cx + head_w / 2, shaft_bottom - S * 0.015),
            (cx, shaft_bottom + head_h),
        ],
        fill=white,
    )

    # tray
    tray_y = int(S * 0.735)
    tray_h = int(S * 0.055)
    tray_w = int(S * 0.46)
    draw.rounded_rectangle(
        (cx - tray_w / 2, tray_y, cx + tray_w / 2, tray_y + tray_h),
        radius=tray_h / 2,
        fill=white,
    )

    mask = rounded_mask(S, int(S * 0.225))
    base.putalpha(mask)
    return base.resize((SIZE, SIZE), Image.LANCZOS)


def main():
    master = build()
    for size in (16, 32, 48, 128):
        master.resize((size, size), Image.LANCZOS).save(f"icons/icon{size}.png")
    print("icons written")


if __name__ == "__main__":
    main()
