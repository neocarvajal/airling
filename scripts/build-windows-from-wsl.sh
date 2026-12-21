#!/usr/bin/env bash
set -Eeuo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel)"
REPO_ROOT="$(cd "$REPO_ROOT" && pwd)"
BUILD_DIR="/mnt/c/Users/neoca/airling-build"
OUTPUT_DIR="$REPO_ROOT/artifacts/windows"
VERSION_FILES=(
  "package.json"
  "apps/server/package.json"
  "apps/windows/package.json"
  "apps/windows/src-tauri/tauri.conf.json"
  "apps/android/app/build.gradle.kts"
)

if [[ "$(git -C "$REPO_ROOT" branch --show-current)" != "main" ]]; then
  echo "ERROR: Local release builds must run from main."
  exit 1
fi
if [[ -n "$(git -C "$REPO_ROOT" status --porcelain)" ]]; then
  echo "ERROR: The source working tree must be clean before a versioned build."
  echo "Commit or stash your own changes first. No files were changed."
  exit 1
fi
if ! command -v powershell.exe >/dev/null 2>&1 || ! command -v wslpath >/dev/null 2>&1; then
  echo "ERROR: WSL PowerShell interop and wslpath are required."
  exit 1
fi

PREVIOUS_VERSION="$(node -p "require('$REPO_ROOT/package.json').version")"
BUILD_SUCCEEDED=0
VERSION_BUMPED=0
restore_version_on_failure() {
  local status=$?
  if [[ "$BUILD_SUCCEEDED" -ne 1 && "$VERSION_BUMPED" -eq 1 ]]; then
    echo "Build failed; restoring only Airling version metadata to $PREVIOUS_VERSION."
    node "$REPO_ROOT/scripts/set-version.mjs" "$PREVIOUS_VERSION" || \
      echo "WARNING: Restore version metadata manually before the next build."
  fi
  trap - EXIT
  exit "$status"
}
trap restore_version_on_failure EXIT

bash "$REPO_ROOT/scripts/bump-version-before-build.sh"
VERSION_BUMPED=1
NEXT_VERSION="$(node -p "require('$REPO_ROOT/package.json').version")"
SOURCE_COMMIT="$(git -C "$REPO_ROOT" rev-parse HEAD)"

echo "=== AIRLING WINDOWS BUILD FROM WSL ==="
echo "Source commit: $SOURCE_COMMIT"
echo "Artifact version: $NEXT_VERSION"
echo "Windows build directory: $BUILD_DIR"

mkdir -p "$(dirname "$BUILD_DIR")"
if [[ -e "$BUILD_DIR" ]]; then
  if ! git -C "$REPO_ROOT" worktree list --porcelain | grep -Fqx "worktree $BUILD_DIR"; then
    echo "ERROR: $BUILD_DIR exists but is not a managed Git worktree."
    echo "Nothing was overwritten."
    exit 1
  fi
  if [[ -n "$(git -C "$BUILD_DIR" status --porcelain --untracked-files=no)" ]]; then
    echo "ERROR: The dedicated Windows build worktree has tracked changes."
    echo "Review them manually; nothing was reset or cleaned."
    exit 1
  fi
  echo "=== UPDATING DEDICATED BUILD WORKTREE ==="
  git -C "$BUILD_DIR" checkout --detach "$SOURCE_COMMIT"
else
  echo "=== CREATING DEDICATED WINDOWS BUILD WORKTREE ==="
  git -C "$REPO_ROOT" worktree add --detach "$BUILD_DIR" "$SOURCE_COMMIT"
fi

# The patch version is intentionally local and uncommitted. Copy only the
# five version metadata files into the isolated build worktree.
for relative_path in "${VERSION_FILES[@]}"; do
  install -D "$REPO_ROOT/$relative_path" "$BUILD_DIR/$relative_path"
done

if [[ "$(git -C "$BUILD_DIR" rev-parse HEAD)" != "$SOURCE_COMMIT" ]]; then
  echo "ERROR: Windows build worktree does not match the source commit."
  exit 1
fi

mkdir -p "$OUTPUT_DIR"
WIN_BUILD_DIR="$(wslpath -w "$BUILD_DIR")"
WIN_OUTPUT_DIR="$(wslpath -w "$OUTPUT_DIR")"
WIN_SCRIPT="$(wslpath -w "$BUILD_DIR/apps/windows/scripts/build-from-wsl.ps1")"

echo "=== BUILDING WINDOWS INSTALLERS ==="
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$WIN_SCRIPT" \
  -RepositoryRoot "$WIN_BUILD_DIR" \
  -OutputDirectory "$WIN_OUTPUT_DIR"

shopt -s nullglob
installers=("$OUTPUT_DIR"/*.exe "$OUTPUT_DIR"/*.msi)
if (( ${#installers[@]} == 0 )); then
  echo "ERROR: No EXE or MSI installer was copied to $OUTPUT_DIR."
  exit 1
fi
for installer in "${installers[@]}"; do
  if [[ "$(basename "$installer")" != *"$NEXT_VERSION"* ]]; then
    echo "ERROR: Installer filename does not include expected version $NEXT_VERSION: $installer"
    exit 1
  fi
done

echo "=== WINDOWS INSTALLERS ==="
printf '%s\n' "${installers[@]##*/}"
echo "Version metadata remains updated locally; no Git commit or push was created."
BUILD_SUCCEEDED=1
