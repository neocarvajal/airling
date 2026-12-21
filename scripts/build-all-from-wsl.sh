#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(git rev-parse --show-toplevel)"
ROOT_DIR="$(cd "$ROOT_DIR" && pwd)"
cd "$ROOT_DIR"

if [[ "$(git branch --show-current)" != "main" ]]; then
  echo "ERROR: Combined local builds must run from main."
  exit 1
fi
if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js is required for local version management."
  exit 1
fi
if ! command -v powershell.exe >/dev/null 2>&1 || ! command -v wslpath >/dev/null 2>&1; then
  echo "ERROR: WSL PowerShell interop and wslpath are required for the Windows build."
  exit 1
fi

node "$ROOT_DIR/scripts/validate-version.mjs"
PREVIOUS_VERSION="$(node -p "require('./package.json').version")"
VERSION_BUMPED=0
BUILD_SUCCEEDED=0

restore_version_on_failure() {
  local status=$?
  if [[ "$BUILD_SUCCEEDED" -ne 1 && "$VERSION_BUMPED" -eq 1 ]]; then
    echo "Combined build failed; restoring only Airling version metadata to $PREVIOUS_VERSION."
    node "$ROOT_DIR/scripts/set-version.mjs" "$PREVIOUS_VERSION" || \
      echo "WARNING: Automatic version restoration failed. Restore version metadata manually."
  fi
  trap - EXIT
  exit "$status"
}
trap restore_version_on_failure EXIT

echo "=== PREPARING SHARED AIRLING BUILD VERSION ==="
VERSION_BUMPED=1
bash "$ROOT_DIR/scripts/bump-version-before-build.sh"
BUILD_VERSION="$(node -p "require('./package.json').version")"
export AIRLING_BUILD_VERSION_PREPARED=1
export AIRLING_BUILD_VERSION="$BUILD_VERSION"

echo
echo "=== BUILDING ANDROID APK ($BUILD_VERSION) ==="
bash "$ROOT_DIR/apps/android/scripts/build-apk.sh"

echo
echo "=== BUILDING WINDOWS INSTALLERS ($BUILD_VERSION) ==="
bash "$ROOT_DIR/scripts/build-windows-from-wsl.sh"

echo
echo "=== BOTH PLATFORM BUILDS COMPLETED ==="
echo "Shared version: $BUILD_VERSION"
echo "Android artifacts: $ROOT_DIR/artifacts/android"
echo "Windows artifacts: $ROOT_DIR/artifacts/windows"
echo "Version metadata remains updated locally; no Git commit or push was created."
BUILD_SUCCEEDED=1
