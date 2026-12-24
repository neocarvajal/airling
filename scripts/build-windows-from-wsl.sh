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

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js is required for local version management."
  exit 1
fi
if [[ "$(git -C "$REPO_ROOT" branch --show-current)" != "main" ]]; then
  echo "ERROR: Local release builds must run from main."
  exit 1
fi
if ! command -v powershell.exe >/dev/null 2>&1 || ! command -v wslpath >/dev/null 2>&1; then
  echo "ERROR: WSL PowerShell interop and wslpath are required."
  exit 1
fi

PREVIOUS_VERSION="$(node -p "require('$REPO_ROOT/package.json').version")"
BUILD_SUCCEEDED=0
VERSION_BUMPED=0
PATCH_FILE="$(mktemp)"
BUILD_PATCH_FILE="$(mktemp)"
cleanup_build_patch() { rm -f "$PATCH_FILE" "$BUILD_PATCH_FILE"; }
restore_version_on_failure() {
  local status=$?
  cleanup_build_patch
  if [[ "$BUILD_SUCCEEDED" -ne 1 && "$VERSION_BUMPED" -eq 1 ]]; then
    echo "Build failed; restoring only Airling version metadata to $PREVIOUS_VERSION."
    node "$REPO_ROOT/scripts/set-version.mjs" "$PREVIOUS_VERSION" || \
      echo "WARNING: Restore version metadata manually before the next build."
  fi
  trap - EXIT
  exit "$status"
}
trap restore_version_on_failure EXIT

node "$REPO_ROOT/scripts/validate-version.mjs"
NEXT_VERSION="$(node -p "require('$REPO_ROOT/package.json').version")"
if [[ "${AIRLING_BUILD_VERSION_PREPARED:-0}" == "1" && -n "${AIRLING_BUILD_VERSION:-}" && "${AIRLING_BUILD_VERSION}" != "$NEXT_VERSION" ]]; then
  echo "ERROR: Prepared build version does not match the current project version."
  exit 1
fi
SOURCE_COMMIT="$(git -C "$REPO_ROOT" rev-parse HEAD)"
# Include staged and unstaged tracked edits in the isolated build source.
git -C "$REPO_ROOT" diff --binary HEAD > "$PATCH_FILE"
mapfile -t UNTRACKED_FILES < <(git -C "$REPO_ROOT" ls-files --others --exclude-standard | grep -v '^artifacts/' || true)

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

  # A successful previous build leaves only its local version fields changed.
  # Restore those fields to the worktree's own HEAD version before synchronizing.
  BASE_VERSION="$(git -C "$BUILD_DIR" show HEAD:package.json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write(JSON.parse(s).version))")"
  node "$BUILD_DIR/scripts/set-version.mjs" "$BASE_VERSION"
  # NTFS mounted through WSL may report every file as executable when the
  # shared repository config has core.filemode=true. Ignore mode-only noise
  # for this dedicated Windows worktree without changing the source repo config.
  BUILD_HEAD="$(git -C "$BUILD_DIR" rev-parse HEAD)"
  if [[ "$BUILD_HEAD" == "$SOURCE_COMMIT" ]]; then
    # A previous interrupted build can leave the exact same tracked patch in
    # both worktrees. Compare the complete binary patches before synchronizing.
    # Only when they match byte-for-byte is it safe to reset tracked files here;
    # untracked Cargo/Tauri build outputs are deliberately left untouched.
    git -c core.filemode=false -C "$BUILD_DIR" diff --binary HEAD > "$BUILD_PATCH_FILE"
    if cmp -s "$PATCH_FILE" "$BUILD_PATCH_FILE"; then
      if [[ -s "$BUILD_PATCH_FILE" ]]; then
        echo "Dedicated worktree contains the exact source patch; preserving it during synchronization."
        git -c core.filemode=false -C "$BUILD_DIR" reset --hard "$SOURCE_COMMIT"
      fi
    elif [[ -n "$(git -c core.filemode=false -C "$BUILD_DIR" status --porcelain --untracked-files=no)" ]]; then
      echo "ERROR: The dedicated Windows build worktree contains tracked changes that differ from the source repository."
      echo "Review them manually; nothing was reset or cleaned."
      exit 1
    fi
  elif [[ -n "$(git -c core.filemode=false -C "$BUILD_DIR" status --porcelain --untracked-files=no)" ]]; then
    echo "ERROR: The dedicated Windows build worktree has tracked changes and is not at the source commit."
    echo "Review them manually; nothing was reset or cleaned."
    exit 1
  fi
  echo "=== UPDATING DEDICATED BUILD WORKTREE ==="
  git -c core.filemode=false -C "$BUILD_DIR" checkout --detach "$SOURCE_COMMIT"
else
  echo "=== CREATING DEDICATED WINDOWS BUILD WORKTREE ==="
  git -C "$REPO_ROOT" worktree add --detach "$BUILD_DIR" "$SOURCE_COMMIT"
fi

if [[ -s "$PATCH_FILE" ]]; then
  git -C "$BUILD_DIR" apply --check "$PATCH_FILE"
  git -C "$BUILD_DIR" apply "$PATCH_FILE"
fi

# Bring across new, non-ignored source files without overwriting anything in
# the dedicated worktree. Generated artifacts are deliberately excluded.
for relative_path in "${UNTRACKED_FILES[@]}"; do
  destination="$BUILD_DIR/$relative_path"
  if [[ -e "$destination" ]]; then
    if [[ -f "$destination" ]] && cmp -s "$REPO_ROOT/$relative_path" "$destination"; then
      continue
    fi
    echo "ERROR: Untracked source file already exists with different content in build worktree: $relative_path"
    echo "Nothing was overwritten."
    exit 1
  fi
  mkdir -p "$(dirname "$destination")"
  cp -p "$REPO_ROOT/$relative_path" "$destination"
done

mkdir -p "$OUTPUT_DIR"
WIN_BUILD_DIR="$(wslpath -w "$BUILD_DIR")"
WIN_OUTPUT_DIR="$(wslpath -w "$OUTPUT_DIR")"
WIN_SCRIPT="$(wslpath -w "$BUILD_DIR/apps/windows/scripts/build-from-wsl.ps1")"

echo "=== BUILDING WINDOWS INSTALLERS ==="
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$WIN_SCRIPT" \
  -RepositoryRoot "$WIN_BUILD_DIR" \
  -OutputDirectory "$WIN_OUTPUT_DIR"

shopt -s nullglob
all_installers=("$OUTPUT_DIR"/*.exe "$OUTPUT_DIR"/*.msi)
installers=()
for installer in "${all_installers[@]}"; do
  if [[ "$(basename "$installer")" == *"_${NEXT_VERSION}_"* ]]; then
    installers+=("$installer")
  fi
done
if (( ${#installers[@]} == 0 )); then
  echo "ERROR: No EXE or MSI installer for version $NEXT_VERSION was copied to $OUTPUT_DIR."
  exit 1
fi

# Keep only the current Airling version in the published artifact directory.
# Unrecognized filenames and all build-cache files remain untouched.
old_installers=()
for installer in "${all_installers[@]}"; do
  base="$(basename "$installer")"
  if [[ "$base" =~ ^Airling_([0-9]+\.[0-9]+\.[0-9]+)(_|\.).+\.(exe|msi)$ ]]; then
    version="${BASH_REMATCH[1]}"
    if [[ "$version" != "$NEXT_VERSION" ]]; then
      old_installers+=("$installer")
    fi
  fi
done

if (( ${#old_installers[@]} > 0 )); then
  echo "=== REMOVING OLDER WINDOWS INSTALLERS ==="
  printf 'Removing: %s\n' "${old_installers[@]##*/}"
  rm -- "${old_installers[@]}"
fi

echo "=== WINDOWS INSTALLERS (VERSION $NEXT_VERSION) ==="
printf '%s\n' "${installers[@]##*/}"
echo "Version metadata remains updated locally; no Git commit or push was created."
BUILD_SUCCEEDED=1
