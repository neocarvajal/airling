#!/usr/bin/env bash
set -Eeuo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel)"
REPO_ROOT="$(cd "$REPO_ROOT" && pwd)"

BUILD_DIR="/mnt/c/Users/neoca/airling-build"
OUTPUT_DIR="$REPO_ROOT/artifacts/windows"

if ! command -v powershell.exe >/dev/null 2>&1; then
  echo "ERROR: powershell.exe was not found. Enable WSL interop with Windows."
  exit 1
fi
if ! command -v wslpath >/dev/null 2>&1; then
  echo "ERROR: wslpath is required."
  exit 1
fi

# A release version is committed for the build and rolled back if compilation fails.
PREVIOUS_COMMIT="$(git -C "$REPO_ROOT" rev-parse HEAD)"
bash "$REPO_ROOT/scripts/bump-version-before-build.sh"
RELEASE_COMMIT="$(git -C "$REPO_ROOT" rev-parse HEAD)"
BUILD_SUCCEEDED=0
rollback_version_on_failure() {
  local status=$?
  if [[ "$BUILD_SUCCEEDED" -ne 1 && "$(git -C "$REPO_ROOT" rev-parse HEAD)" == "$RELEASE_COMMIT" ]]; then
    echo "Build failed; rolling back the unshipped version bump."
    git -C "$REPO_ROOT" reset --hard "$PREVIOUS_COMMIT"
  fi
  trap - EXIT
  exit "$status"
}
trap rollback_version_on_failure EXIT

CURRENT_COMMIT="$RELEASE_COMMIT"

echo "=== AIRLING WINDOWS BUILD FROM WSL ==="
echo "Source repository: $REPO_ROOT"
echo "Source commit: $CURRENT_COMMIT"
echo "Windows build directory: $BUILD_DIR"

mkdir -p "$(dirname "$BUILD_DIR")"

if [[ -e "$BUILD_DIR" ]]; then
  if ! git -C "$REPO_ROOT" worktree list --porcelain | grep -Fqx "worktree $BUILD_DIR"; then
    echo "ERROR: $BUILD_DIR already exists but is not a managed Git worktree."
    echo "Move or rename that directory manually; this script will not overwrite it."
    exit 1
  fi

  if [[ -n "$(git -C "$BUILD_DIR" status --porcelain --untracked-files=no)" ]]; then
    echo "ERROR: The managed build worktree has local tracked changes."
    echo "Review or commit those changes before rebuilding. Nothing was overwritten."
    exit 1
  fi

  echo
  echo "=== SYNCHRONIZING BUILD WORKTREE TO WSL HEAD ==="
  git -C "$BUILD_DIR" reset --hard "$CURRENT_COMMIT"
else
  echo
  echo "=== CREATING CLEAN WINDOWS BUILD WORKTREE ==="
  git -C "$REPO_ROOT" worktree add --detach "$BUILD_DIR" "$CURRENT_COMMIT"
fi

if [[ "$(git -C "$BUILD_DIR" rev-parse HEAD)" != "$CURRENT_COMMIT" ]]; then
  echo "ERROR: Windows build worktree does not match the WSL source commit."
  exit 1
fi

mkdir -p "$OUTPUT_DIR"

WIN_BUILD_DIR="$(wslpath -w "$BUILD_DIR")"
WIN_OUTPUT_DIR="$(wslpath -w "$OUTPUT_DIR")"
WIN_SCRIPT="$(wslpath -w "$BUILD_DIR/apps/windows/scripts/build-from-wsl.ps1")"

echo
echo "=== BUILDING SYNCHRONIZED SOURCE ON WINDOWS ==="
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$WIN_SCRIPT" \
  -RepositoryRoot "$WIN_BUILD_DIR" \
  -OutputDirectory "$WIN_OUTPUT_DIR"

echo
echo "=== WINDOWS INSTALLERS ==="
find "$OUTPUT_DIR" -maxdepth 1 -type f \( -iname '*.exe' -o -iname '*.msi' \) -printf '%f  %k KB\n' | sort
BUILD_SUCCEEDED=1
