"""Check downloads/android.json against the APK it describes.

PUSH.bat runs this before staging so a mismatch can never be published: the
reader trusts the manifest's size and SHA-256 when it force-updates, and a bad
pair would leave every reader on a blocking update screen.
"""
import argparse
import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", default=str(ROOT / "downloads" / "android.json"))
    parser.add_argument("--apk", default=str(ROOT / "downloads" / "LatticeVeilReader.apk"))
    args = parser.parse_args()

    manifest_path = Path(args.manifest)
    apk_path = Path(args.apk)
    if not manifest_path.is_file():
        raise SystemExit(f"missing manifest: {manifest_path}")
    if not apk_path.is_file():
        raise SystemExit(f"missing APK: {apk_path}")

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    data = apk_path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()

    problems = []
    if not isinstance(manifest.get("versionCode"), int) or manifest["versionCode"] <= 0:
        problems.append("versionCode must be a positive integer")
    if manifest.get("size") != len(data):
        problems.append(f"size: manifest {manifest.get('size')} != APK {len(data)}")
    if str(manifest.get("sha256", "")).lower() != digest:
        problems.append(f"sha256: manifest {manifest.get('sha256')} != APK {digest}")

    if problems:
        print("android.json does not match the APK:", file=sys.stderr)
        for problem in problems:
            print("  - " + problem, file=sys.stderr)
        return 1

    print(f"update manifest OK: {manifest.get('versionName', '')} "
          f"({manifest['versionCode']}), {len(data)} bytes, sha256 {digest[:16]}...")
    return 0


if __name__ == "__main__":
    sys.exit(main())
