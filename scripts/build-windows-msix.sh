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
git -C "$REPO_ROOT" diff --quiet HEAD -- || { echo "ERROR: Commit tracked source changes before packaging."; exit 1; }
node "$REPO_ROOT/scripts/validate-version.mjs"
VERSION="$(node -p "require('$REPO_ROOT/package.json').version")"
SOURCE_COMMIT="$(git -C "$REPO_ROOT" rev-parse HEAD)"
BUILD_COMMIT="$(git -C "$BUILD_DIR" rev-parse HEAD)"
git -C "$REPO_ROOT" merge-base --is-ancestor "$BUILD_COMMIT" "$SOURCE_COMMIT" || {
  echo "ERROR: The dedicated build worktree is not an ancestor of current main."
  echo "Run pnpm windows:installer to synchronize and rebuild."
  exit 1
}
mapfile -t CHANGED_PATHS < <(git -C "$REPO_ROOT" diff --name-only "$BUILD_COMMIT..$SOURCE_COMMIT")
while IFS= read -r path; do
  case "$path" in
    package.json|scripts/build-windows-msix.sh|apps/windows/scripts/build-msix.ps1|.github/*|.gitignore|AGENTS.md|*.md|**/*.md|docs/airling-banner-app.jpg|docs/airling-logo-ms.png) ;;
    *)
      echo "ERROR: Windows build inputs changed since the existing EXE was compiled: $path"
      echo "Run pnpm windows:installer before creating the MSIX."
      exit 1
      ;;
  esac
done < <(git -C "$REPO_ROOT" diff --name-only "$BUILD_COMMIT..$SOURCE_COMMIT")
node - "$REPO_ROOT/package.json" "$BUILD_DIR/package.json" <<'NODE'
const fs = require("node:fs");
const assert = require("node:assert/strict");
const current = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const built = JSON.parse(fs.readFileSync(process.argv[3], "utf8"));
delete current.scripts["windows:msix"];
delete built.scripts["windows:msix"];
assert.deepEqual(current, built, "Root package.json changed beyond the additional windows:msix script.");
NODE
mkdir -p "$OUTPUT_DIR"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(wslpath -w "$REPO_ROOT/apps/windows/scripts/build-msix.ps1")" \
  -SourceRepositoryRoot "$(wslpath -w "$REPO_ROOT")" \
  -BuildRoot "$(wslpath -w "$BUILD_DIR")" \
  -OutputDirectory "$(wslpath -w "$OUTPUT_DIR")"
