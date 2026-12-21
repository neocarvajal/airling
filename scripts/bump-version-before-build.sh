#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(git rev-parse --show-toplevel)"
cd "$ROOT_DIR"

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js is required for local version management."
  exit 1
fi

BRANCH="$(git branch --show-current)"
if [[ "$BRANCH" != "main" ]]; then
  echo "ERROR: Release builds must run from main (current branch: $BRANCH)."
  exit 1
fi

# Preserve all unrelated working-tree changes. Only the version fields
# in the five metadata files below are updated by set-version.mjs.

node "$ROOT_DIR/scripts/validate-version.mjs"

CURRENT_VERSION="$(node -p "require('./package.json').version")"
if [[ ! "$CURRENT_VERSION" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  echo "ERROR: Current version '$CURRENT_VERSION' is not a stable MAJOR.MINOR.PATCH version."
  exit 1
fi

IFS='.' read -r MAJOR MINOR PATCH <<< "$CURRENT_VERSION"
NEXT_PATCH=$((PATCH + 1))
NEXT_VERSION="$MAJOR.$MINOR.$NEXT_PATCH"

echo "=== PREPARING AIRLING RELEASE ==="
echo "Previous version: $CURRENT_VERSION"
echo "Next version:     $NEXT_VERSION"

node "$ROOT_DIR/scripts/set-version.mjs" "$NEXT_VERSION"

echo
echo "Local version metadata updated to: $NEXT_VERSION"
echo "No Git commit, push, or tag was created."
