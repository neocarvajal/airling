#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ANDROID_DIR="$ROOT_DIR/artifacts/android"
WINDOWS_DIR="$ROOT_DIR/artifacts/windows"

MODE="preview"
case "${1:-}" in
  "")
    ;;
  --apply)
    MODE="apply"
    ;;
  -h|--help)
    cat <<'HELP'
Usage: pnpm artifacts:clean [-- --apply]

Preview is the default and never deletes files.
Pass --apply to review and confirm deletion of older Airling APK/Windows
installer versions. The newest version is kept independently per platform.
HELP
    exit 0
    ;;
  *)
    echo "ERROR: Unknown option: $1" >&2
    echo "Usage: pnpm artifacts:clean [-- --apply]" >&2
    exit 2
    ;;
esac

command -v sort >/dev/null 2>&1 || {
  echo "ERROR: sort is required." >&2
  exit 1
}

OLD_FILES=()

clean_platform() {
  local label="$1"
  local directory="$2"
  local kind="$3"
  local file base version latest
  local -a candidates=()
  local -a versions=()
  local -a unique_versions=()

  echo
  echo "=== $label ==="

  if [[ ! -d "$directory" ]]; then
    echo "No artifact directory found: $directory"
    return
  fi

  if [[ "$kind" == "android" ]]; then
    for file in "$directory"/Airling_*.apk; do
      [[ -f "$file" ]] || continue
      base="$(basename "$file")"
      if [[ "$base" =~ ^Airling_([0-9]+\.[0-9]+\.[0-9]+)\.apk$ ]]; then
        version="${BASH_REMATCH[1]}"
        candidates+=("$file")
        versions+=("$version")
      else
        echo "Leaving unrecognized APK untouched: $base"
      fi
    done
  else
    for file in "$directory"/Airling_*.exe "$directory"/Airling_*.msi; do
      [[ -f "$file" ]] || continue
      base="$(basename "$file")"
      if [[ "$base" =~ ^Airling_([0-9]+\.[0-9]+\.[0-9]+)(_|\.).+\.(exe|msi)$ ]]; then
        version="${BASH_REMATCH[1]}"
        candidates+=("$file")
        versions+=("$version")
      else
        echo "Leaving unrecognized Windows installer untouched: $base"
      fi
    done
  fi

  if (( ${#candidates[@]} == 0 )); then
    echo "No recognized Airling artifacts found."
    return
  fi

  mapfile -t unique_versions < <(printf '%s\n' "${versions[@]}" | sort -Vu)
  latest="${unique_versions[${#unique_versions[@]}-1]}"
  echo "Newest version: $latest"

  for ((i = 0; i < ${#candidates[@]}; i++)); do
    file="${candidates[$i]}"
    version="${versions[$i]}"
    if [[ "$version" == "$latest" ]]; then
      echo "KEEP   $file"
    else
      echo "DELETE $file (version $version)"
      OLD_FILES+=("$file")
    fi
  done
}

clean_platform "ANDROID APK" "$ANDROID_DIR" "android"
clean_platform "WINDOWS INSTALLERS" "$WINDOWS_DIR" "windows"

echo
if (( ${#OLD_FILES[@]} == 0 )); then
  echo "Nothing to clean. The newest available artifact versions are already the only recognized versions."
  exit 0
fi

if [[ "$MODE" == "preview" ]]; then
  echo "Preview only: ${#OLD_FILES[@]} older artifact(s) would be deleted."
  echo "Run 'pnpm artifacts:clean -- --apply' to perform the cleanup."
  exit 0
fi

echo "The following ${#OLD_FILES[@]} older artifact(s) will be permanently deleted:"
printf '  %s\n' "${OLD_FILES[@]}"
read -r -p "Type DELETE to confirm: " confirmation
if [[ "$confirmation" != "DELETE" ]]; then
  echo "Cancelled. No files were deleted."
  exit 0
fi

rm -- "${OLD_FILES[@]}"
echo "Cleanup complete. Newest APK and Windows installer versions were preserved."
