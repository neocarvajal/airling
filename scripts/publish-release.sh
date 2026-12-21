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

echo "=== AIRLING MANUAL RELEASE PUBLISHER (NO GITHUB ACTIONS) ==="

command -v git >/dev/null 2>&1 || fail "Git is required."
command -v gh >/dev/null 2>&1 || fail "GitHub CLI (gh) is required. Install it and run 'gh auth login'."
command -v sha256sum >/dev/null 2>&1 || fail "sha256sum is required."
command -v node >/dev/null 2>&1 || fail "Node.js is required."
gh auth status >/dev/null 2>&1 || fail "GitHub CLI is not authenticated. Run 'gh auth login'."

BRANCH="$(git branch --show-current)"
[[ "$BRANCH" == "main" ]] || fail "Publish releases from main only (current branch: $BRANCH)."

ORIGIN="$(git remote get-url origin)"
[[ "$ORIGIN" == *"github.com:$REPO_SLUG.git" || "$ORIGIN" == *"github.com/$REPO_SLUG" || "$ORIGIN" == *"github.com/$REPO_SLUG.git" ]] ||
  fail "The origin remote is not $REPO_SLUG (found: $ORIGIN)."

git fetch origin main --tags
LOCAL_HEAD="$(git rev-parse HEAD)"
REMOTE_HEAD="$(git rev-parse origin/main)"
if [[ "$LOCAL_HEAD" != "$REMOTE_HEAD" ]]; then
  git merge-base --is-ancestor origin/main HEAD ||
    fail "Local main diverges from origin/main. Reconcile the branch before publishing."
  AHEAD_COUNT="$(git rev-list --count origin/main..HEAD)"
  [[ "$AHEAD_COUNT" == "1" ]] ||
    fail "Only one local version-bump commit may be ahead of origin/main. Review and push other source commits deliberately."
  AHEAD_MESSAGE="$(git log -1 --format=%s HEAD)"
  [[ "$AHEAD_MESSAGE" =~ ^chore\(release\):\ (bump\ version\ to\ [0-9]+\.[0-9]+\.[0-9]+|prepare\ Airling\ [0-9]+\.[0-9]+\.[0-9]+)$ ]] ||
    fail "The local commit ahead of origin/main is not the expected build version commit."
  while IFS= read -r changed; do
    allowed=0
    for version_file in "${VERSION_FILES[@]}"; do
      [[ "$changed" == "$version_file" ]] && allowed=1 && break
    done
    [[ "$allowed" -eq 1 ]] || fail "The local version commit contains a non-version file: $changed"
  done < <(git diff-tree --no-commit-id --name-only -r HEAD)
fi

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
const androidVersion = gradle.match(/versionName\s*=\s*"([^"]+)"/)?.[1];
if (androidVersion !== expected) {
  throw new Error(`Android versionName is ${androidVersion ?? "missing"}; expected ${expected}`);
}
const [major, minor, patch] = expected.split(".").map(Number);
const expectedVersionCode = major * 1_000_000 + minor * 1_000 + patch;
const androidVersionCode = Number(gradle.match(/versionCode\s*=\s*(\d+)/)?.[1]);
if (androidVersionCode !== expectedVersionCode) {
  throw new Error("Android versionCode is " + (androidVersionCode || "missing") + "; expected " + expectedVersionCode);
}
NODE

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

while IFS= read -r untracked; do
  [[ -z "$untracked" || "$untracked" == artifacts/* ]] && continue
  fail "Untracked source file detected: $untracked. Commit the tested source deliberately before publishing."
done < <(git ls-files --others --exclude-standard)

APK="$ANDROID_DIR/Airling_$VERSION.apk"
[[ -s "$APK" ]] || fail "The Android APK for $VERSION is missing or empty: $APK. Build it with 'pnpm android:apk'."

shopt -s nullglob
WINDOWS_CANDIDATES=("$WINDOWS_DIR"/*.exe "$WINDOWS_DIR"/*.msi)
shopt -u nullglob
WINDOWS_ASSETS=()
for asset in "${WINDOWS_CANDIDATES[@]}"; do
  base="$(basename "$asset")"
  if [[ "$base" == Airling_${VERSION}_* && "$base" =~ \\.(exe|msi)$ ]]; then
    WINDOWS_ASSETS+=("$asset")
  fi
done
(("${#WINDOWS_ASSETS[@]}" > 0)) || fail "A versioned Windows installer named Airling_${VERSION}_*.exe or .msi is missing. Build it with 'pnpm windows:installer'."

# GitHub Releases uploads each asset using its original basename. Never rename
# installers to generic names: the exact version must remain visible per tag.
[[ "$(basename "$APK")" == "Airling_${VERSION}.apk" ]] ||
  fail "The Android release asset must be named Airling_${VERSION}.apk."
for asset in "${WINDOWS_ASSETS[@]}"; do
  [[ "$(basename "$asset")" == Airling_${VERSION}_* ]] ||
    fail "The Windows release asset must retain version $VERSION in its filename: $(basename "$asset")"
done

if git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  fail "Tag $TAG already exists locally. Releases are immutable; choose a new version."
fi
if gh release view "$TAG" --repo "$REPO_SLUG" >/dev/null 2>&1; then
  fail "GitHub release $TAG already exists."
fi

ASSETS=("$APK" "${WINDOWS_ASSETS[@]}")
echo
echo "Release candidate: Airling $VERSION"
echo "Source commit:     $LOCAL_HEAD"
echo "Required assets (original versioned filenames are preserved in GitHub Releases):"
for asset in "${ASSETS[@]}"; do
  [[ -s "$asset" ]] || fail "Build artifact is empty: $asset"
  printf '  %s\n' "$(basename "$asset")"
  ls -lh "$asset"
done
echo
echo "This will commit only version metadata if needed, push main, create tag $TAG, and publish both installers directly with GitHub CLI."
echo "GitHub Actions are not used."
read -r -p "Type PUBLISH to continue: " confirmation
[[ "$confirmation" == "PUBLISH" ]] || fail "Cancelled. No release was published."

git add -- "${VERSION_FILES[@]}"
if ! git diff --cached --quiet; then
  git commit -m "chore(release): prepare Airling $VERSION"
fi
RELEASE_COMMIT="$(git rev-parse HEAD)"

git push origin main
git tag -a "$TAG" -m "Airling $VERSION"
git push origin "$TAG"

CHECKSUM_FILE="$ROOT_DIR/artifacts/SHA256SUMS-$VERSION.txt"
mkdir -p "$ROOT_DIR/artifacts"
: > "$CHECKSUM_FILE"
for asset in "${ASSETS[@]}"; do
  relative_asset="${asset#"$ROOT_DIR"/}"
  (cd "$ROOT_DIR" && sha256sum "$relative_asset") >> "$CHECKSUM_FILE"
done
gh release create "$TAG" "${ASSETS[@]}" "$CHECKSUM_FILE" \
  --repo "$REPO_SLUG" \
  --title "Airling $VERSION" \
  --generate-notes

echo
echo "Published: https://github.com/$REPO_SLUG/releases/tag/$TAG"
echo "Release commit: $RELEASE_COMMIT"
