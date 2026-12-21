#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(git rev-parse --show-toplevel)"
cd "$ROOT_DIR"

REPO_SLUG="neocarvajal/airling"
ANDROID_DIR="$ROOT_DIR/artifacts/android"
WINDOWS_DIR="$ROOT_DIR/artifacts/windows"
VERSION_FILES=(
  "package.json"
  "apps/server/package.json"
  "apps/windows/package.json"
  "apps/windows/src-tauri/tauri.conf.json"
  "apps/android/app/build.gradle.kts"
)

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

echo "=== AIRLING MANUAL RELEASE PUBLISHER ==="

command -v git >/dev/null 2>&1 || fail "Git is required."
command -v gh >/dev/null 2>&1 || fail "GitHub CLI (gh) is required. Install it and run 'gh auth login'."
command -v sha256sum >/dev/null 2>&1 || fail "sha256sum is required."
gh auth status >/dev/null 2>&1 || fail "GitHub CLI is not authenticated. Run 'gh auth login'."

BRANCH="$(git branch --show-current)"
[[ "$BRANCH" == "main" ]] || fail "Publish releases from main only (current branch: $BRANCH)."

ORIGIN="$(git remote get-url origin)"
[[ "$ORIGIN" == *"github.com:$REPO_SLUG.git" || "$ORIGIN" == *"github.com/$REPO_SLUG.git" ]] ||
  fail "The origin remote is not $REPO_SLUG (found: $ORIGIN)."

git fetch origin main --tags
LOCAL_HEAD="$(git rev-parse HEAD)"
REMOTE_HEAD="$(git rev-parse origin/main)"
[[ "$LOCAL_HEAD" == "$REMOTE_HEAD" ]] ||
  fail "Local main must match origin/main before publishing. Commit/push source changes and pull the latest main."

VERSION="$(node -p "JSON.parse(require('fs').readFileSync('package.json', 'utf8')).version")"
[[ "$VERSION" =~ ^(0|[1-9][0-9]*)\.([0-9]+)\.([0-9]+)$ ]] || fail "Invalid stable version in package.json: $VERSION"
TAG="v$VERSION"

node --input-type=module - "$VERSION" <<'NODE'
import fs from "node:fs";
const expected = process.argv[2];
const jsonPaths = [
  "apps/server/package.json",
  "apps/windows/package.json",
  "apps/windows/src-tauri/tauri.conf.json",
];
for (const path of jsonPaths) {
  const data = JSON.parse(fs.readFileSync(path, "utf8"));
  if (data.version !== expected) throw new Error(`${path} has version ${data.version}; expected ${expected}`);
}
const gradle = fs.readFileSync("apps/android/app/build.gradle.kts", "utf8");
if (!new RegExp(`versionName\\s*=\\s*"${expected.replaceAll(".", "\\\\.")}"`).test(gradle)) {
  throw new Error("Android versionName does not match package.json.");
}
NODE

# The only permitted tracked edits are the version metadata changed by local builds.
if [[ -n "$(git diff --cached --name-only)" ]]; then
  fail "The Git index contains staged changes. Commit or unstage them deliberately before publishing."
fi
while IFS= read -r changed; do
  [[ -z "$changed" ]] && continue
  allowed=0
  for version_file in "${VERSION_FILES[@]}"; do
    [[ "$changed" == "$version_file" ]] && allowed=1 && break
  done
  [[ "$allowed" -eq 1 ]] || fail "Uncommitted source change detected: $changed. Keep the tested source immutable and resolve it before release."
done < <(git diff --name-only)

[[ -d "$ANDROID_DIR" ]] || fail "Android artifacts directory not found: $ANDROID_DIR"
[[ -d "$WINDOWS_DIR" ]] || fail "Windows artifacts directory not found: $WINDOWS_DIR"

ASSETS=()
APK="$ANDROID_DIR/Airling_$VERSION.apk"
[[ -f "$APK" ]] || fail "Expected tested Android APK not found: $APK"
ASSETS+=("$APK")

shopt -s nullglob
WINDOWS_ASSETS=("$WINDOWS_DIR"/*.exe "$WINDOWS_DIR"/*.msi)
shopt -u nullglob
(("${#WINDOWS_ASSETS[@]}" > 0)) || fail "No Windows EXE/MSI installers found in $WINDOWS_DIR."
for asset in "${WINDOWS_ASSETS[@]}"; do
  [[ "$(basename "$asset")" == *"$VERSION"* ]] ||
    fail "Windows artifact does not include release version $VERSION: $asset"
  ASSETS+=("$asset")
done

if git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  fail "Tag $TAG already exists locally. Releases are immutable; choose a new version."
fi
if gh release view "$TAG" --repo "$REPO_SLUG" >/dev/null 2>&1; then
  fail "GitHub release $TAG already exists."
fi

echo
echo "Release candidate: Airling $VERSION"
echo "Source commit:     $LOCAL_HEAD"
echo "Assets to publish:"
for asset in "${ASSETS[@]}"; do
  ls -lh "$asset"
done
echo
echo "This will commit only the version metadata, push main, create tag $TAG, and publish a GitHub Release."
echo "The tested installers/APK will be attached. No GitHub Actions will be used."
read -r -p "Type PUBLISH to continue: " confirmation
[[ "$confirmation" == "PUBLISH" ]] || fail "Cancelled. No release was published."

# Commit only the version files. Artifacts and all unrelated files remain untouched.
git add -- "${VERSION_FILES[@]}"
git commit -m "chore(release): prepare Airling $VERSION"
RELEASE_COMMIT="$(git rev-parse HEAD)"

git push origin main
git tag -a "$TAG" -m "Airling $VERSION"
git push origin "$TAG"

CHECKSUM_FILE="$ROOT_DIR/artifacts/SHA256SUMS-$VERSION.txt"
mkdir -p "$ROOT_DIR/artifacts"
(
  cd "$ROOT_DIR"
  sha256sum "${ASSETS[@]/#$ROOT_DIR\//}" > "$CHECKSUM_FILE"
)

gh release create "$TAG" "${ASSETS[@]}" "$CHECKSUM_FILE" \
  --repo "$REPO_SLUG" \
  --title "Airling $VERSION" \
  --generate-notes

echo
echo "Published: https://github.com/$REPO_SLUG/releases/tag/$TAG"
echo "Release commit: $RELEASE_COMMIT"
