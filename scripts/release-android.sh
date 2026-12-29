#!/usr/bin/env bash
# Builds release Android artifacts (APK + AAB) and copies them to dist-android/.
# Signing: gen/android/keystore.properties or AU_OUTLINE_KEYSTORE_PATH/_PASSWORD,
# AU_OUTLINE_KEY_ALIAS/_KEY_PASSWORD. Without them Gradle emits unsigned artifacts.
set -euo pipefail

cd "$(dirname "$0")/.."

version="$(node -p "require('./package.json').version")"
if [[ -n "${RELEASE_TAG:-}" ]]; then
  RELEASE_TAG="$RELEASE_TAG" node scripts/check-release-version.mjs
fi

if [[ -z "${AU_OUTLINE_KEYSTORE_PATH:-}" && ! -f src-tauri/gen/android/keystore.properties ]]; then
  echo "warning: no release keystore configured; artifacts will be unsigned" >&2
fi

pnpm tauri android build --apk
pnpm tauri android build --aab

out="dist-android"
rm -rf "$out"
mkdir -p "$out"

mapfile -t apks < <(find src-tauri/gen/android/app/build/outputs/apk -name '*.apk' -path '*elease*' 2>/dev/null)
mapfile -t aabs < <(find src-tauri/gen/android/app/build/outputs/bundle -name '*.aab' -path '*elease*' 2>/dev/null)
if [[ ${#apks[@]} -eq 0 || ${#aabs[@]} -eq 0 ]]; then
  echo "error: expected APK and AAB outputs were not found" >&2
  exit 1
fi

for f in "${apks[@]}"; do
  suffix="$(basename "$(dirname "$f")")"
  cp "$f" "$out/au-outline-${version}-${suffix}.apk"
done
cp "${aabs[0]}" "$out/au-outline-${version}.aab"

(cd "$out" && sha256sum ./* | sed 's# \./# #' > SHA256SUMS.txt)
echo "Android release artifacts in $out/:"
ls -1 "$out"
