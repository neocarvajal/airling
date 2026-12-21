#!/usr/bin/env bash
set -Eeuo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
REPO_ROOT="$(cd "$REPO_ROOT" && pwd)"

if ! command -v powershell.exe >/dev/null 2>&1; then
  echo "ERROR: powershell.exe was not found. Enable WSL interop with Windows."
  exit 1
fi
if ! command -v wslpath >/dev/null 2>&1; then
  echo "ERROR: wslpath is required."
  exit 1
fi

echo "=== AIRLING WINDOWS BUILD FROM WSL ==="
echo "Repository: $REPO_ROOT"

CURRENT_BRANCH="$(git -C "$REPO_ROOT" branch --show-current)"
if [[ "$CURRENT_BRANCH" != "main" ]]; then
  echo "ERROR: Windows builds must be started from the main branch (current: $CURRENT_BRANCH)."
  exit 1
fi
if [[ -n "$(git -C "$REPO_ROOT" status --porcelain)" ]]; then
  echo "ERROR: Commit or stash local changes before building; the script will not pull over a modified working tree."
  exit 1
fi

echo
echo "=== UPDATING MAIN ==="
git -C "$REPO_ROOT" pull --ff-only origin main

WIN_TEMP_RAW="$(powershell.exe -NoProfile -NonInteractive -Command '[System.IO.Path]::GetTempPath()' | tr -d '\r')"
WIN_TEMP="$(wslpath -u "$WIN_TEMP_RAW")"
BUILD_DIR="$(mktemp -d "$WIN_TEMP/airling-windows.XXXXXX")"
OUTPUT_DIR="$REPO_ROOT/artifacts/windows"
mkdir -p "$OUTPUT_DIR"

cleanup() {
  rm -rf "$BUILD_DIR"
}
trap cleanup EXIT

echo
echo "=== COPYING SOURCE TO WINDOWS TEMPORARY DIRECTORY ==="
tar \
  --exclude='./.git' \
  --exclude='./node_modules' \
  --exclude='*/node_modules' \
  --exclude='./.pnpm-store' \
  --exclude='./artifacts' \
  --exclude='*/target' \
  --exclude='*/dist' \
  --exclude='*/build' \
  --exclude='*/.gradle' \
  -C "$REPO_ROOT" -cf - . | tar -C "$BUILD_DIR" -xf -

WIN_BUILD_DIR="$(wslpath -w "$BUILD_DIR")"
WIN_OUTPUT_DIR="$(wslpath -w "$OUTPUT_DIR")"
WIN_SCRIPT="$WIN_BUILD_DIR\\apps\\windows\\scripts\\build-from-wsl.ps1"

echo
echo "=== RUNNING WINDOWS BUILD ==="
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$WIN_SCRIPT" \
  -RepositoryRoot "$WIN_BUILD_DIR" \
  -OutputDirectory "$WIN_OUTPUT_DIR"

echo
echo "=== WINDOWS INSTALLERS ==="
find "$OUTPUT_DIR" -maxdepth 1 -type f \\( -iname '*.exe' -o -iname '*.msi' \\) -printf '%f  %k KB\\n' | sort
