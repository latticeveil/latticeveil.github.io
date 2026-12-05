"""Copy the signed reader APK into downloads/ and write downloads/android.json.

The reader checks that manifest on launch and while it is open. When the
published SHA-256 differs from the installed APK, the app blocks reading,
downloads this exact file automatically and opens Android's installer, so the
APK in downloads/ must always be the one described by the manifest.

Run automatically by android/build.sh after signing; running it by hand is fine
too. Nothing is uploaded - PUSH.bat does that.
"""
import hashlib
import json
import os
import re
import shutil
import sys
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
ANDROID = os.path.dirname(HERE)
ROOT = os.path.dirname(ANDROID)
APK = os.path.join(ANDROID, "build", "LatticeVeilReader.apk")
MANIFEST = os.path.join(ANDROID, "app", "AndroidManifest.xml")
DOWNLOADS = os.path.join(ROOT, "downloads")
TARGET = os.path.join(DOWNLOADS, "LatticeVeilReader.apk")
INDEX = os.path.join(DOWNLOADS, "android.json")
URL = "https://latticeveil.github.io/downloads/LatticeVeilReader.apk"
PACKAGE = "com.latticeveil.novels"


def main():
    if not os.path.isfile(APK):
        raise SystemExit(f"missing APK: {APK}")
    manifest = open(MANIFEST, "r", encoding="utf-8").read()
    version_code = re.search(r'android:versionCode="(\d+)"', manifest)
    version_name = re.search(r'android:versionName="([^"]+)"', manifest)
    if not version_code or not version_name:
        raise SystemExit("could not read the version from AndroidManifest.xml")

    data = open(APK, "rb").read()
    os.makedirs(DOWNLOADS, exist_ok=True)
    shutil.copy2(APK, TARGET)

    info = {
        "package": PACKAGE,
        "versionCode": int(version_code.group(1)),
        "versionName": version_name.group(1),
        "size": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "url": URL,
        "built": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    with open(INDEX, "w", encoding="utf-8") as handle:
        json.dump(info, handle, indent=2)
        handle.write("\n")

    print(f"published {info['versionName']} ({info['versionCode']}), "
          f"{len(data)} bytes, sha256 {info['sha256'][:16]}...")
    print(f"  {TARGET}")
    print(f"  {INDEX}")


if __name__ == "__main__":
    sys.exit(main())
