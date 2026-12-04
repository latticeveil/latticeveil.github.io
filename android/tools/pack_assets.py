"""Append assets/ to an APK with portable paths.

aapt2's -A flag records asset names with Windows separators when it runs on
Windows (assets/www\\index.html), so AssetManager.open("www/index.html") fails
and the WebView shows an error page. Zipping the tree here keeps the names in
the canonical assets/... form on every platform.
"""
import os
import sys
import zipfile

SKIP = {".DS_Store", "Thumbs.db"}


def main():
    if len(sys.argv) != 3:
        raise SystemExit("usage: pack_assets.py <base.apk> <assets dir>")

    apk_path = sys.argv[1]
    assets_dir = sys.argv[2]
    if not os.path.isdir(assets_dir):
        raise SystemExit(f"missing assets dir: {assets_dir}")

    added = 0
    with zipfile.ZipFile(apk_path, "a", zipfile.ZIP_DEFLATED) as apk:
        existing = set(apk.namelist())
        for root, _dirs, files in os.walk(assets_dir):
            for name in sorted(files):
                if name in SKIP:
                    continue
                full = os.path.join(root, name)
                rel = os.path.relpath(full, assets_dir).replace(os.sep, "/")
                entry = "assets/" + rel
                if entry in existing:
                    continue
                apk.write(full, entry)
                added += 1

    print(f"packed {added} asset files into {os.path.basename(apk_path)}")


if __name__ == "__main__":
    main()
