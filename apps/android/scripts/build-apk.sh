#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ANDROID_DIR="$ROOT_DIR/apps/android"
APK_PATH="$ANDROID_DIR/app/build/outputs/apk/debug/app-debug.apk"
ARTIFACT_DIR="$ROOT_DIR/artifacts/android"
GRADLE_VERSION="8.11.1"
BUILD_SUCCEEDED=0
VERSION_BUMPED=0
PREVIOUS_VERSION=""
NEXT_VERSION=""

cd "$ANDROID_DIR"

if ! command -v node >/dev/null 2>&1; then
    echo "ERROR: Node.js is required to update the local Airling version."
    exit 1
fi

node "$ROOT_DIR/scripts/validate-version.mjs"

if [[ -z "${JAVA_HOME:-}" && -d "/usr/lib/jvm/java-17-openjdk-amd64" ]]; then
    export JAVA_HOME="/usr/lib/jvm/java-17-openjdk-amd64"
fi

if [[ -n "${JAVA_HOME:-}" && -x "$JAVA_HOME/bin/java" ]]; then
    export PATH="$JAVA_HOME/bin:$PATH"
fi

if ! command -v java >/dev/null 2>&1; then
    echo "ERROR: Java is not installed or JAVA_HOME is not configured. Airling Android requires JDK 17."
    exit 1
fi

JAVA_MAJOR="$(java -version 2>&1 | awk -F '"' '/version/ { split($2, v, "."); if (v[1] == "1") print v[2]; else print v[1]; exit }')"
if [[ "$JAVA_MAJOR" != "17" ]]; then
    echo "ERROR: JDK 17 is required. Detected Java major version: ${JAVA_MAJOR:-unknown}"
    exit 1
fi

if [[ -n "${ANDROID_HOME:-}" ]]; then
    SDK_DIR="$ANDROID_HOME"
elif [[ -n "${ANDROID_SDK_ROOT:-}" ]]; then
    SDK_DIR="$ANDROID_SDK_ROOT"
elif [[ -d "$HOME/Android/Sdk" ]]; then
    SDK_DIR="$HOME/Android/Sdk"
else
    SDK_DIR=""
fi

if [[ -z "$SDK_DIR" || ! -d "$SDK_DIR/platforms/android-35" || ! -d "$SDK_DIR/build-tools/35.0.0" ]]; then
    echo "ERROR: Android SDK Platform 35 and Build Tools 35.0.0 were not found."
    echo "Set ANDROID_HOME or ANDROID_SDK_ROOT to your Android SDK directory."
    exit 1
fi

export ANDROID_HOME="$SDK_DIR"
export ANDROID_SDK_ROOT="$SDK_DIR"

if command -v gradle >/dev/null 2>&1; then
    GRADLE_BIN="$(command -v gradle)"
elif [[ -x "$HOME/.local/gradle/gradle-$GRADLE_VERSION/bin/gradle" ]]; then
    GRADLE_BIN="$HOME/.local/gradle/gradle-$GRADLE_VERSION/bin/gradle"
else
    echo "ERROR: Gradle $GRADLE_VERSION was not found."
    echo "Install Gradle $GRADLE_VERSION or add it to PATH."
    exit 1
fi

PREVIOUS_VERSION="$(node -p "JSON.parse(require('fs').readFileSync('$ROOT_DIR/package.json', 'utf8')).version")"
if [[ ! "$PREVIOUS_VERSION" =~ ^(0|[1-9][0-9]*)\.([0-9]+)\.([0-9]+)$ ]]; then
    echo "ERROR: Unsupported current version '$PREVIOUS_VERSION'. Expected MAJOR.MINOR.PATCH."
    exit 1
fi
if [[ "${AIRLING_BUILD_VERSION_PREPARED:-0}" == "1" ]]; then
    NEXT_VERSION="$PREVIOUS_VERSION"
    if [[ -n "${AIRLING_BUILD_VERSION:-}" && "$AIRLING_BUILD_VERSION" != "$NEXT_VERSION" ]]; then
        echo "ERROR: Prepared build version does not match the current project version."
        exit 1
    fi
else
    IFS='.' read -r VERSION_MAJOR VERSION_MINOR VERSION_PATCH <<< "$PREVIOUS_VERSION"
    NEXT_VERSION="$VERSION_MAJOR.$VERSION_MINOR.$((VERSION_PATCH + 1))"
fi

restore_version_on_failure() {
    local status=$?
    if [[ "$BUILD_SUCCEEDED" -ne 1 && "$VERSION_BUMPED" -eq 1 ]]; then
        echo "Build failed; restoring only Airling version fields to $PREVIOUS_VERSION."
        if ! node "$ROOT_DIR/scripts/set-version.mjs" "$PREVIOUS_VERSION"; then
            echo "WARNING: Automatic version restoration failed. Restore version fields manually."
        fi
    fi
    trap - EXIT
    exit "$status"
}
trap restore_version_on_failure EXIT

echo "=== PREPARING LOCAL AIRLING ANDROID BUILD ==="
echo "Previous version: $PREVIOUS_VERSION"
echo "Build version:    $NEXT_VERSION"
echo "Java: $(java -version 2>&1 | head -n 1)"
echo "Gradle: $("$GRADLE_BIN" --version | awk '/^Gradle / { print $2; exit }')"
echo "Android SDK: $SDK_DIR"
echo ""

if [[ "${AIRLING_BUILD_VERSION_PREPARED:-0}" != "1" ]]; then
    VERSION_BUMPED=1
    node "$ROOT_DIR/scripts/set-version.mjs" "$NEXT_VERSION"
fi

"$GRADLE_BIN" --no-daemon assembleDebug

if [[ ! -f "$APK_PATH" ]]; then
    echo "ERROR: Gradle finished but the debug APK was not found."
    exit 1
fi

AAPT="$SDK_DIR/build-tools/35.0.0/aapt"
if [[ ! -x "$AAPT" ]]; then
    echo "ERROR: Android aapt was not found at $AAPT; cannot verify APK version metadata."
    exit 1
fi
APK_VERSION="$("$AAPT" dump badging "$APK_PATH" | sed -n "s/.*versionName='\([^']*\)'.*/\1/p" | head -n 1)"
if [[ "$APK_VERSION" != "$NEXT_VERSION" ]]; then
    echo "ERROR: APK version metadata '$APK_VERSION' does not match expected '$NEXT_VERSION'."
    exit 1
fi

mkdir -p "$ARTIFACT_DIR"
VERSIONED_APK="$ARTIFACT_DIR/Airling_$NEXT_VERSION.apk"
cp "$APK_PATH" "$VERSIONED_APK"

echo ""
echo "=== ANDROID APK GENERATED ==="
ls -lh "$VERSIONED_APK"
echo "Artifact: $VERSIONED_APK"
echo "Version metadata: $APK_VERSION"
echo "Local version files remain updated; no Git commit or push was created."
BUILD_SUCCEEDED=1
