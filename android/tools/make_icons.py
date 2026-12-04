"""Build the launcher icons from the project mark.

Legacy launchers get a full-bleed square icon per density; Android 8+ gets an
adaptive icon whose foreground is the lattice diamond, so the launch splash and
the home screen mask it correctly instead of showing a broken placeholder.
"""
import os

from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(os.path.dirname(HERE), "app")
REPO = os.path.dirname(os.path.dirname(APP))
SOURCE = os.path.join(REPO, "assets", "app", "icon-512.png")
RES = os.path.join(APP, "res")

LEGACY = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
ADAPTIVE = {"mdpi": 108, "hdpi": 162, "xhdpi": 216, "xxhdpi": 324, "xxxhdpi": 432}


def mark(size):
    """The diamond lattice alone, centred on transparent pixels."""
    art = Image.open(SOURCE).convert("RGBA")
    side = art.width
    # The rounded card border sits outside the mark; crop to the inner lattice.
    inner = art.crop((int(side * 0.17), int(side * 0.17), int(side * 0.83), int(side * 0.83)))
    inner = inner.resize((size, size), Image.LANCZOS)
    return inner


def legacy(size):
    art = Image.open(SOURCE).convert("RGBA")
    base = Image.new("RGBA", (size, size), (11, 13, 16, 255))
    scaled = art.resize((size, size), Image.LANCZOS)
    base.alpha_composite(scaled)
    return base.convert("RGB")


def adaptive(size):
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    glyph = mark(int(size * 0.62))
    offset = (size - glyph.width) // 2
    canvas.alpha_composite(glyph, (offset, offset))
    return canvas


def main():
    if not os.path.exists(SOURCE):
        raise SystemExit(f"missing mark: {SOURCE}")

    for bucket, size in LEGACY.items():
        out_dir = os.path.join(RES, "mipmap-" + bucket)
        os.makedirs(out_dir, exist_ok=True)
        legacy(size).save(os.path.join(out_dir, "ic_launcher.png"))
        print("legacy", bucket, size)

    for bucket, size in ADAPTIVE.items():
        out_dir = os.path.join(RES, "drawable-" + bucket)
        os.makedirs(out_dir, exist_ok=True)
        adaptive(size).save(os.path.join(out_dir, "ic_launcher_fg.png"))
        print("adaptive", bucket, size)

    anydpi = os.path.join(RES, "mipmap-anydpi-v26")
    os.makedirs(anydpi, exist_ok=True)
    with open(os.path.join(anydpi, "ic_launcher.xml"), "w", encoding="utf-8") as handle:
        handle.write(
            '<?xml version="1.0" encoding="utf-8"?>\n'
            '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
            '    <background android:drawable="@color/icon_bg" />\n'
            '    <foreground android:drawable="@drawable/ic_launcher_fg" />\n'
            '</adaptive-icon>\n'
        )
    print("wrote", os.path.join(anydpi, "ic_launcher.xml"))


if __name__ == "__main__":
    main()
