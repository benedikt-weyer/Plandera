#!/usr/bin/env bash
# Builds a signed APK in apps/mobile/dist/. The version comes from app.json.
# Run inside the mobile dev shell: nix develop .#mobile --command apps/mobile/scripts/build-release-apk.sh
#
# ANDROID_ARCHITECTURES  comma-separated (default: arm64-v8a, which every current phone runs)
# KEYSTORE_PROPERTIES    storeFile/storePassword/keyAlias/keyPassword
#                        (default: ~/.local/share/plandera/keystore.properties, kept outside git)
# GitLab CI supplies ANDROID_KEYSTORE_BASE64, ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS and
# ANDROID_KEY_PASSWORD instead. Every version needs the same key, or phones refuse the update.
set -euo pipefail

# SHA-256 of the release certificate. Not a secret: every APK contains it.
certificate=95c4f901807907b767ed975f7c5cb5f46c741fda978d74ac937798a59394173a

architectures=${ANDROID_ARCHITECTURES:-arm64-v8a}
properties=${KEYSTORE_PROPERTIES:-$HOME/.local/share/plandera/keystore.properties}
mobile=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

: "${ANDROID_HOME:?ANDROID_HOME is required; run inside nix develop .#mobile}"
build_tools="$ANDROID_HOME/build-tools/36.0.0"

work_dir=$(mktemp -d)
trap 'rm -rf -- "$work_dir"' EXIT

if [[ -n "${ANDROID_KEYSTORE_BASE64:-}" ]]; then
  keystore="$work_dir/release.keystore"
  (umask 077; printf '%s' "$ANDROID_KEYSTORE_BASE64" | base64 --decode > "$keystore")
  store_password=${ANDROID_KEYSTORE_PASSWORD:?ANDROID_KEYSTORE_PASSWORD is required}
  key_alias=${ANDROID_KEY_ALIAS:?ANDROID_KEY_ALIAS is required}
  key_password=${ANDROID_KEY_PASSWORD:?ANDROID_KEY_PASSWORD is required}
else
  if [[ ! -f "$properties" ]]; then
    echo "Keystore properties not found: $properties" >&2
    exit 1
  fi
  property() { sed -n "s/^$1=//p" "$properties"; }
  keystore=$(property storeFile)
  [[ "$keystore" == /* ]] || keystore="$(dirname "$properties")/$keystore"
  store_password=$(property storePassword)
  key_alias=$(property keyAlias)
  key_password=$(property keyPassword)
fi
# The build itself runs code of many packages, which have no business with the key.
unset ANDROID_KEYSTORE_BASE64 ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_ALIAS ANDROID_KEY_PASSWORD
if [[ ! -f "$keystore" || -z "$store_password" || -z "$key_alias" || -z "$key_password" ]]; then
  echo "The release keystore, both passwords and the key alias are required." >&2
  exit 1
fi

cd "$mobile"
package_name=$(node -p "require('./app.json').expo.android.package")
version_code=$(node -p "require('./app.json').expo.android.versionCode")
version_name=$(node -p "require('./app.json').expo.version")

export NODE_ENV=production
node_modules/.bin/expo prebuild --platform android --no-install --clean
(cd android && ./gradlew --no-daemon assembleRelease "-PreactNativeArchitectures=$architectures")

ANDROID_KEYSTORE_PASSWORD="$store_password" ANDROID_KEY_PASSWORD="$key_password" \
  "$build_tools/apksigner" sign \
    --ks "$keystore" --ks-key-alias "$key_alias" \
    --ks-pass env:ANDROID_KEYSTORE_PASSWORD --key-pass env:ANDROID_KEY_PASSWORD \
    --out "$work_dir/app-release.apk" android/app/build/outputs/apk/release/app-release.apk
signer=$("$build_tools/apksigner" verify --print-certs "$work_dir/app-release.apk")
if [[ "$signer" != *"certificate SHA-256 digest: $certificate"* ]]; then
  echo "The APK is signed with a different key than Plandera's release key." >&2
  exit 1
fi

badging=$("$build_tools/aapt2" dump badging "$work_dir/app-release.apk")
if [[ "$badging" != "package: name='$package_name' versionCode='$version_code' versionName='$version_name'"* ]]; then
  echo "The APK's package or version differs from app.json." >&2
  exit 1
fi

mkdir -p dist
out="dist/plandera-${version_name}-${version_code}.apk"
mv -- "$work_dir/app-release.apk" "$out"
echo "$mobile/$out"
