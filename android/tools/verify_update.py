"""Check downloads/android.json against the APK it describes.

PUSH.bat runs this before staging so a mismatch can never be published: the
reader trusts the manifest's size and SHA-256 when it force-updates, and a bad
pair would leave every reader on a blocking update screen. The APK's signing
certificate must also match android/signer.sha256: a build signed with a new
key can never install over an existing reader, even when the hashes agree.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def find_apksigner_jar():
    roots = []
    for name in ("ANDROID_SDK_ROOT", "ANDROID_HOME"):
        value = os.environ.get(name)
        if value:
            roots.append(Path(value))
    local = os.environ.get("LOCALAPPDATA")
    if local:
        roots.append(Path(local) / "Android" / "Sdk")
    roots.append(Path.home() / "AppData" / "Local" / "Android" / "Sdk")

    for sdk in roots:
        jars = sorted((sdk / "build-tools").glob("*/lib/apksigner.jar"), reverse=True)
        if jars:
            return jars[0]
    return None


def apk_signer(apk):
    jar = find_apksigner_jar()
    java = shutil.which("java")
    if not jar or not java:
        raise SystemExit("cannot verify the APK signer: apksigner.jar or java not found")
    result = subprocess.run(
        [java, "-jar", str(jar), "verify", "--print-certs", str(apk)],
        capture_output=True,
        text=True,
        timeout=60,
    )
    match = re.search(r"Signer #1 certificate SHA-256 digest:\s*([0-9a-fA-F:]+)", result.stdout)
    if result.returncode != 0 or not match:
        detail = (result.stderr or result.stdout).strip().splitlines()
        raise SystemExit("cannot verify the APK signer" + (": " + detail[-1] if detail else ""))
    return match.group(1).replace(":", "").lower()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", default=str(ROOT / "downloads" / "android.json"))
    parser.add_argument("--apk", default=str(ROOT / "downloads" / "LatticeVeilReader.apk"))
    parser.add_argument("--signer", default=str(ROOT / "android" / "signer.sha256"))
    args = parser.parse_args()

    manifest_path = Path(args.manifest)
    apk_path = Path(args.apk)
    signer_path = Path(args.signer)
    if not manifest_path.is_file():
        raise SystemExit(f"missing manifest: {manifest_path}")
    if not apk_path.is_file():
        raise SystemExit(f"missing APK: {apk_path}")
    if not signer_path.is_file():
        raise SystemExit(f"missing expected signer: {signer_path}")

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    data = apk_path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    expected_signer = signer_path.read_text(encoding="utf-8").strip().replace(":", "").lower()

    problems = []
    if not isinstance(manifest.get("versionCode"), int) or manifest["versionCode"] <= 0:
        problems.append("versionCode must be a positive integer")
    if manifest.get("size") != len(data):
        problems.append(f"size: manifest {manifest.get('size')} != APK {len(data)}")
    if str(manifest.get("sha256", "")).lower() != digest:
        problems.append(f"sha256: manifest {manifest.get('sha256')} != APK {digest}")
    if len(expected_signer) != 64 or not re.fullmatch(r"[0-9a-f]{64}", expected_signer):
        problems.append("android/signer.sha256 must contain one SHA-256 certificate digest")

    actual_signer = ""
    if not problems:
        actual_signer = apk_signer(apk_path)
        if actual_signer != expected_signer:
            problems.append(f"signer: APK {actual_signer} != expected {expected_signer}")

    if problems:
        print("android.json does not match the APK:", file=sys.stderr)
        for problem in problems:
            print("  - " + problem, file=sys.stderr)
        return 1

    print(f"update manifest OK: {manifest.get('versionName', '')} "
          f"({manifest['versionCode']}), {len(data)} bytes, sha256 {digest[:16]}..., "
          f"signer {actual_signer[:16]}...")
    return 0


if __name__ == "__main__":
    sys.exit(main())
