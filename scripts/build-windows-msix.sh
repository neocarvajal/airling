#!/usr/bin/env bash
set -Eeuo pipefail
REPO_ROOT="$(git rev-parse --show-toplevel)"
REPO_ROOT="$(cd "$REPO_ROOT" && pwd)"
BUILD_DIR="/mnt/c/Users/neoca/airling-build"
OUTPUT_DIR="$REPO_ROOT/artifacts/msix"

[[ "$(git -C "$REPO_ROOT" branch --show-current)" == "main" ]] || { echo "ERROR: Run from main."; exit 1; }
command -v node >/dev/null 2>&1 || { echo "ERROR: Node.js is required."; exit 1; }
command -v powershell.exe >/dev/null 2>&1 && command -v wslpath >/dev/null 2>&1 || { echo "ERROR: WSL PowerShell interop and wslpath are required."; exit 1; }
[[ -d "$BUILD_DIR/.git" || -f "$BUILD_DIR/.git" ]] || { echo "ERROR: Build worktree missing. Run pnpm windows:installer first."; exit 1; }
git -C "$REPO_ROOT" worktree list --porcelain | grep -Fqx "worktree $BUILD_DIR" || { echo "ERROR: Build directory is not the managed worktree."; exit 1; }

node "$REPO_ROOT/scripts/validate-version.mjs"
VERSION="$(node -p "require('$REPO_ROOT/package.json').version")"
SOURCE_COMMIT="$(git -C "$REPO_ROOT" rev-parse HEAD)"
BUILD_COMMIT="$(git -C "$BUILD_DIR" rev-parse HEAD)"
[[ "$BUILD_COMMIT" == "$SOURCE_COMMIT" ]] || { echo "ERROR: Build worktree is stale. Run pnpm windows:installer first."; exit 1; }
git -C "$REPO_ROOT" diff --quiet HEAD -- || { echo "ERROR: Commit tracked source changes before packaging."; exit 1; }

mkdir -p "$OUTPUT_DIR"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(wslpath -w "$BUILD_DIR/apps/windows/scripts/build-msix.ps1")" \
  -RepositoryRoot "$(wslpath -w "$BUILD_DIR")" \
  -OutputDirectory "$(wslpath -w "$OUTPUT_DIR")"
