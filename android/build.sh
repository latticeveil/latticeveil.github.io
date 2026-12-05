#!/usr/bin/env bash
# Build the LatticeVeil reader APK with the Android SDK tools directly, so no
# Gradle download is needed. Chapter text is staged from ../chapters at build
# time; the repository keeps one copy of the novels.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
APP="$HERE/app"
OUT="$HERE/build"
SDK="${ANDROID_HOME:-${LOCALAPPDATA:-$HOME/AppData/Local}/Android/Sdk}"
SDK="${SDK//\\//}"
BUILD_TOOLS="$(ls -d "$SDK"/build-tools/* 2>/dev/null | sort -V | tail -1)"
PLATFORM="$(ls -d "$SDK"/platforms/android-* 2>/dev/null | sort -V | tail -1)"
ANDROID_JAR="$PLATFORM/android.jar"
JDK="${JAVA_HOME:-}"
JDK="${JDK//\\//}"

if [ ! -f "$ANDROID_JAR" ]; then
    echo "No android.jar found under $SDK/platforms" >&2
    exit 1
fi
if [ ! -x "$BUILD_TOOLS/aapt2.exe" ] && [ ! -x "$BUILD_TOOLS/aapt2" ]; then
    echo "No aapt2 found under $BUILD_TOOLS" >&2
    exit 1
fi

JAVAC="$JDK/bin/javac"
JAVA_BIN="$JDK/bin/java"
ZIP_TOOL="$JDK/bin/jar"
[ -x "$JAVAC" ] || JAVAC="javac"
[ -x "$JAVA_BIN" ] || JAVA_BIN="java"
[ -x "$ZIP_TOOL" ] || ZIP_TOOL="jar"
D8_JAR="$BUILD_TOOLS/lib/d8.jar"
APKSIGNER_JAR="$BUILD_TOOLS/lib/apksigner.jar"

# The SDK tools are Windows binaries, so hand them Windows-style paths.
winpath() {
    if command -v cygpath >/dev/null 2>&1; then
        cygpath -m "$1"
    else
        printf '%s' "$1"
    fi
}

WIN_APP="$(winpath "$APP")"
WIN_OUT="$(winpath "$OUT")"

 echo "SDK:         $SDK"
echo "Build tools: $BUILD_TOOLS"
echo "Platform:    $PLATFORM"

echo
echo "=== launcher icons ==="
python "$HERE/tools/make_icons.py"

echo
echo "=== clearing bundled chapters (the app syncs them from the site) ==="
# The reader no longer ships chapter text; every chapter is downloaded from
# chapters/index.json on first run, so an edit or removal on the site reaches
# the device without a new APK.
rm -rf "$APP/assets/www/chapters"

rm -rf "$OUT"
mkdir -p "$OUT/gen" "$OUT/classes" "$OUT/dex" "$OUT/res"

echo
echo "=== resources ==="
"$BUILD_TOOLS/aapt2" compile --dir "$WIN_APP/res" -o "$WIN_OUT/res.zip"
"$BUILD_TOOLS/aapt2" link \
    -o "$WIN_OUT/base.apk" \
    -I "$ANDROID_JAR" \
    --manifest "$WIN_APP/AndroidManifest.xml" \
    -R "$WIN_OUT/res.zip" \
    --java "$WIN_OUT/gen" \
    --min-sdk-version 24 \
    --target-sdk-version 34 \
    --auto-add-overlay

echo
echo "=== java ==="
# shellcheck disable=SC2046
"$JAVAC" -nowarn -source 8 -target 8 \
    -bootclasspath "$ANDROID_JAR" \
    -cp "$ANDROID_JAR" \
    -d "$OUT/classes" \
    $(find "$APP/java" "$OUT/gen" -name '*.java')

echo
 echo "=== dex ==="
# shellcheck disable=SC2046
"$JAVA_BIN" -cp "$D8_JAR" com.android.tools.r8.D8 --release --min-api 24 --lib "$ANDROID_JAR" \
    --output "$OUT/dex" \
    $(find "$OUT/classes" -name '*.class')

echo
echo "=== package ==="
cp "$OUT/base.apk" "$OUT/unsigned.apk"
( cd "$OUT/dex" && "$ZIP_TOOL" uf "$WIN_OUT/unsigned.apk" classes.dex >/dev/null )
# Assets are packed with forward-slash names; aapt2 -A records them with
# Windows separators, which the AssetManager cannot open.
python "$HERE/tools/pack_assets.py" "$OUT/unsigned.apk" "$APP/assets"
"$BUILD_TOOLS/zipalign" -f 4 "$WIN_OUT/unsigned.apk" "$WIN_OUT/aligned.apk"

KEYSTORE="$HERE/debug.keystore"
if [ ! -f "$KEYSTORE" ]; then
    echo "ERROR: signing key not found at $KEYSTORE" >&2
    echo "Restore the backed-up key: a newly generated key cannot install over" >&2
    echo "the published app, so every reader would have to uninstall once." >&2
    exit 1
fi

# The key password is never committed. Set LV_KEYSTORE_PASS for one build or
# keep it in android/keystore.pass (gitignored).
KEYSTORE_PASS="${LV_KEYSTORE_PASS:-}"
PASS_FILE=""
if [ -z "$KEYSTORE_PASS" ] && [ -f "$HERE/keystore.pass" ]; then
    PASS_FILE="$HERE/keystore.pass"
fi
if [ -z "$KEYSTORE_PASS" ] && [ -z "$PASS_FILE" ]; then
    echo "ERROR: set LV_KEYSTORE_PASS or put the password in android/keystore.pass" >&2
    exit 1
fi
# apksigner reads file: passwords itself, so the value never appears on the
# command line (and thus in the process list) during a build.
if [ -n "$KEYSTORE_PASS" ]; then
    PASS_SPEC="pass:$KEYSTORE_PASS"
else
    PASS_SPEC="file:$(winpath "$PASS_FILE")"
fi

"$JAVA_BIN" -jar "$APKSIGNER_JAR" sign \
    --ks "$KEYSTORE" \
    --ks-pass "$PASS_SPEC" \
    --key-pass "$PASS_SPEC" \
    --out "$WIN_OUT/LatticeVeilReader.apk" \
    "$WIN_OUT/aligned.apk"

"$JAVA_BIN" -jar "$APKSIGNER_JAR" verify --print-certs "$OUT/LatticeVeilReader.apk" | head -3

echo
echo "=== publishing the update manifest ==="
# downloads/android.json names this exact file (version + SHA-256). The reader
# checks it on launch and while open; if the installed APK no longer matches it
# downloads and opens this file automatically. The APK in downloads/ always has
# to be the one the manifest describes.
python "$HERE/tools/publish_update.py"

echo
echo "APK: $OUT/LatticeVeilReader.apk"
ls -lh "$OUT/LatticeVeilReader.apk"
