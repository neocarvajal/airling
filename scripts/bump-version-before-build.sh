#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(git rev-parse --show-toplevel)"
cd "$ROOT_DIR"

BRANCH="$(git branch --show-current)"
if [[ "$BRANCH" != "main" ]]; then
  echo "ERROR: Release builds must run from main (current branch: $BRANCH)."
  exit 1
fi

if [[ -n "$(git status --porcelain)" ]]; then
  echo "ERROR: The working tree is not clean."
  echo "Commit or stash your changes before starting a release build."
  echo "No version files were modified."
  exit 1
fi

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

pnpm --dir "$ROOT_DIR" version:set "$NEXT_VERSION"

echo
echo "Local version metadata updated to: $NEXT_VERSION"
echo "No Git commit, push, or tag was created."
