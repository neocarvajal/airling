#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"

ANDROID_DIR="$ROOT_DIR/apps/android"
APK_PATH="$ANDROID_DIR/app/build/outputs/apk/debug/app-debug.apk"
GRADLE_VERSION="8.11.1"

cd "$ANDROID_DIR"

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

# Bump only after environment checks pass; roll back the bump if Gradle fails.
PREVIOUS_COMMIT="$(git -C "$ROOT_DIR" rev-parse HEAD)"
bash "$ROOT_DIR/scripts/bump-version-before-build.sh"
RELEASE_COMMIT="$(git -C "$ROOT_DIR" rev-parse HEAD)"
BUILD_SUCCEEDED=0
rollback_version_on_failure() {
    local status=$?
    if [[ "$BUILD_SUCCEEDED" -ne 1 && "$(git -C "$ROOT_DIR" rev-parse HEAD)" == "$RELEASE_COMMIT" ]]; then
        echo "Build failed; rolling back the unshipped version bump."
        git -C "$ROOT_DIR" reset --hard "$PREVIOUS_COMMIT"
    fi
    trap - EXIT
    exit "$status"
}
trap rollback_version_on_failure EXIT

echo "=== AIRLING ANDROID BUILD ==="
echo "Java: $(java -version 2>&1 | head -n 1)"
echo "Gradle: $("$GRADLE_BIN" --version | awk '/^Gradle / { print $2; exit }')"
echo "Android SDK: $SDK_DIR"
echo ""

"$GRADLE_BIN" --no-daemon assembleDebug

if [[ ! -f "$APK_PATH" ]]; then
    echo "ERROR: Gradle finished but the debug APK was not found."
    exit 1
fi

echo ""
echo "=== APK GENERATED ==="
ls -lh "$APK_PATH"
echo "Path: $APK_PATH"
BUILD_SUCCEEDED=1
