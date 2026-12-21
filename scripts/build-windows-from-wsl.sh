#!/usr/bin/env bash
set -Eeuo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
REPO_ROOT="$(cd "$REPO_ROOT" && pwd)"
WINDOWS_REPO_RAW='C:\Users\neoca\airling'

if ! command -v powershell.exe >/dev/null 2>&1; then
  echo "ERROR: powershell.exe was not found. Enable WSL interop with Windows."
  exit 1
fi
if ! command -v wslpath >/dev/null 2>&1; then
  echo "ERROR: wslpath is required."
  exit 1
fi

echo "=== AIRLING WINDOWS BUILD FROM WSL ==="
echo "Windows repository: $WINDOWS_REPO_RAW"

WIN_BUILD_DIR="$(wslpath -u "$WINDOWS_REPO_RAW")"
if [[ ! -d "$WIN_BUILD_DIR/.git" ]]; then
  echo "ERROR: The Windows repository was not found at $WIN_BUILD_DIR."
  exit 1
fi
if [[ ! -d "$WIN_BUILD_DIR/node_modules" ]]; then
  echo "ERROR: Windows node_modules is missing. Install dependencies manually in the Windows repository first."
  exit 1
fi

OUTPUT_DIR="$REPO_ROOT/artifacts/windows"
mkdir -p "$OUTPUT_DIR"

WIN_BUILD_DIR="$(wslpath -w "$WIN_BUILD_DIR")"
WIN_OUTPUT_DIR="$(wslpath -w "$OUTPUT_DIR")"
WIN_SCRIPT="$(wslpath -w "$REPO_ROOT/apps/windows/scripts/build-from-wsl.ps1")"

echo
echo "=== USING EXISTING WINDOWS CHECKOUT (NO COPY / NO INSTALL) ==="
echo "Repository: $WIN_BUILD_DIR"
echo "Output: $WIN_OUTPUT_DIR"

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$WIN_SCRIPT" \
  -RepositoryRoot "$WIN_BUILD_DIR" \
  -OutputDirectory "$WIN_OUTPUT_DIR"

echo
echo "=== WINDOWS INSTALLERS ==="
find "$OUTPUT_DIR" -maxdepth 1 -type f \( -iname '*.exe' -o -iname '*.msi' \) -printf '%f  %k KB\n' | sort
