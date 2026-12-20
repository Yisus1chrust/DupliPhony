#!/usr/bin/env bash
# Modular Sound Technologies — macOS Developer ID signing, installer packaging and notarization.
#
# Usage: scripts/macos-sign-notarize.sh <staged_dir> "<Product Name>" <bundle.id.prefix> [version]
#
#   staged_dir        folder that contains the built .vst3 / .component / .app bundles (searched recursively)
#   Product Name      shown in the installer title and used for output file names
#   bundle.id.prefix  e.g. com.modularsoundtechnologies.earthquakeov (installer package identifiers)
#   version           optional; defaults to project(... VERSION x.y.z) from CMakeLists.txt, else 1.0.0
#
# Required environment (GitHub Actions secrets):
#   MACOS_CERTS_P12_BASE64        base64 of a .p12 holding BOTH "Developer ID Application" and
#                                 "Developer ID Installer" identities (with private keys)
#   MACOS_CERTS_PASSWORD          password of that .p12
#   APPLE_ID                      Apple ID e-mail of the developer account
#   APPLE_APP_SPECIFIC_PASSWORD   app-specific password from appleid.apple.com
#   APPLE_TEAM_ID                 10-character Team ID
#
# Output (in ./macos-signed):
#   <Product>-macOS-Installer.pkg       signed + notarized + stapled installer (recommended for buyers)
#   <Product>-macOS-Manual-Install.zip  signed + notarized + stapled bundles for drag-and-drop installs
#
set -euo pipefail

STAGED_DIR="${1:?staged dir required}"
PRODUCT="${2:-}"
ID_PREFIX="${3:-}"
VERSION="${4:-}"
OUT_DIR="${MST_SIGNED_OUT_DIR:-macos-signed}"

WORK="${RUNNER_TEMP:?Runner temporary directory required}/mst-sign"
KC="$WORK/mst-signing.keychain-db"
if [[ $STAGED_DIR == --cleanup ]]; then
  [[ -d $WORK ]] || exit 0
  rc=0
  if [[ -s $WORK/default ]]; then
    security default-keychain -d user -s "$(<"$WORK/default")" || rc=1
  fi
  if [[ -s $WORK/search ]]; then
    saved=()
    while IFS= read -r path; do saved+=("$path"); done < "$WORK/search"
    security list-keychains -d user -s "${saved[@]}" || rc=1
  fi
  if [[ -e $KC ]]; then security delete-keychain "$KC" || rc=1; fi
  rm -rf "$WORK"
  exit "$rc"
fi
[[ -n $PRODUCT && -n $ID_PREFIX ]] || exit 2
missing=""
for v in MACOS_CERTS_P12_BASE64 MACOS_CERTS_PASSWORD APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID; do
  if [ -z "${!v:-}" ]; then missing="$missing $v"; fi
done
if [ -n "$missing" ]; then
  echo "::error::Missing required macOS signing secrets:$missing"
  exit 1
fi
[[ $(uname -s) == Darwin ]] || exit 1
if [ ! -d "$STAGED_DIR" ]; then echo "::error::Staged dir '$STAGED_DIR' not found"; exit 1; fi

if [ -z "$VERSION" ]; then
  VERSION="$(find . -maxdepth 3 -name CMakeLists.txt -not -path '*/build/*' -not -path '*/_deps/*' -not -path '*/node_modules/*' -exec cat {} + 2>/dev/null \
    | tr '\n' ' ' | grep -oE 'project\([^)]*VERSION[[:space:]]+[0-9]+(\.[0-9]+){0,3}' | head -1 | grep -oE '[0-9]+(\.[0-9]+){0,3}$' || true)"
  VERSION="${VERSION:-1.0.0}"
fi
SLUG="$(echo "$PRODUCT" | tr -cs 'A-Za-z0-9' '-' | sed 's/^-//; s/-$//')"
KCPASS="$(uuidgen)"
mkdir -m 700 "$WORK"
mkdir "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
security default-keychain -d user | cut -d '"' -f2 > "$WORK/default"
security list-keychains -d user | cut -d '"' -f2 > "$WORK/search"
# The workflow restores these in an always() step, including after failure.
# ---------- 1. Temporary keychain with the Developer ID identities ----------
security create-keychain -p "$KCPASS" "$KC"
security set-keychain-settings -lut 21600 "$KC"
security unlock-keychain -p "$KCPASS" "$KC"
printf '%s' "$MACOS_CERTS_P12_BASE64" | base64 --decode > "$WORK/certs.p12"
security import "$WORK/certs.p12" -k "$KC" -P "$MACOS_CERTS_PASSWORD" -f pkcs12 \
  -T /usr/bin/codesign -T /usr/bin/productbuild -T /usr/bin/pkgbuild -T /usr/bin/productsign -T /usr/bin/security
rm -f "$WORK/certs.p12"
# Apple intermediates so the identities validate on any runner image
for ca in DeveloperIDG2CA DeveloperIDCA; do
  curl -fsSL "https://www.apple.com/certificateauthority/$ca.cer" -o "$WORK/$ca.cer" \
    && security import "$WORK/$ca.cer" -k "$KC" >/dev/null 2>&1 || true
done
security set-key-partition-list -S apple-tool:,apple:,codesign:,productbuild: -s -k "$KCPASS" "$KC" >/dev/null
saved=()
while IFS= read -r path; do saved+=("$path"); done < "$WORK/search"
security list-keychains -d user -s "$KC" "${saved[@]}"
security default-keychain -d user -s "$KC"
unset MACOS_CERTS_P12_BASE64 MACOS_CERTS_PASSWORD KCPASS

APP_ID="$(security find-identity -v -p codesigning "$KC" | grep -o '"Developer ID Application: [^"]*"' | head -1 | tr -d '"' || true)"
INST_ID="$(security find-identity -v "$KC" | grep -o '"Developer ID Installer: [^"]*"' | head -1 | tr -d '"' || true)"
[ -n "$INST_ID" ] || INST_ID="$(security find-identity "$KC" | grep -o '"Developer ID Installer: [^"]*"' | head -1 | tr -d '"' || true)"
if [ -z "$APP_ID" ]; then
  echo "::error::No 'Developer ID Application' identity in the .p12. Identities found:"; security find-identity "$KC"; exit 1
fi
if [ -z "$INST_ID" ]; then
  echo "::error::No 'Developer ID Installer' identity in the .p12. Export BOTH certificates (with keys) into one .p12."; security find-identity "$KC"; exit 1
fi
if [[ $APP_ID != *"($APPLE_TEAM_ID)" || $INST_ID != *"($APPLE_TEAM_ID)" ]]; then
  echo '::error::Both identities must belong to APPLE_TEAM_ID'; exit 1
fi

# ---------- 2. Collect top-level bundles (reject duplicates) ----------
SIGNED="$WORK/signed"; mkdir -p "$SIGNED/VST3" "$SIGNED/AU" "$SIGNED/Standalone"
count=0
while IFS= read -r -d '' b; do
  name="$(basename "$b")"
  case "$name" in
    *.vst3) dest="$SIGNED/VST3" ;;
    *.component) dest="$SIGNED/AU" ;;
    *.app) dest="$SIGNED/Standalone" ;;
    *) continue ;;
  esac
  if [ -e "$dest/$name" ]; then echo "::error::Duplicate bundle: $name"; exit 1; fi
  ditto "$b" "$dest/$name"
  count=$((count + 1))
done < <(find "$STAGED_DIR" \( -name '*.vst3' -o -name '*.component' -o -name '*.app' \) -type d -prune -print0)
if [ "$count" -eq 0 ]; then echo "::error::No plug-in bundles found under $STAGED_DIR"; exit 1; fi
echo "Found $count bundle(s):"; find "$SIGNED" -mindepth 2 -maxdepth 2

# ---------- 3. Sign with hardened runtime + secure timestamp ----------
ENT="$WORK/standalone.entitlements"
cat > "$ENT" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>com.apple.security.device.audio-input</key><true/>
</dict></plist>
PLIST

sign_one() {
  if [ "$2" = "app" ]; then
    codesign --deep --force --options runtime --timestamp --keychain "$KC" --entitlements "$ENT" --sign "$APP_ID" "$1"
  else
    codesign --deep --force --options runtime --timestamp --keychain "$KC" --sign "$APP_ID" "$1"
  fi
}

# Validate the expected products before submitting anything to Apple.
names=("$PRODUCT")
if [[ $PRODUCT == Reminisynth ]]; then names+=('Reminisynth FX'); fi
[[ $count -eq $((${#names[@]} * 3)) ]] || { echo '::error::Unexpected bundle count'; exit 1; }
for name in "${names[@]}"; do
  for b in "$SIGNED/VST3/$name.vst3" "$SIGNED/AU/$name.component" "$SIGNED/Standalone/$name.app"; do
    exe="$b/Contents/MacOS/$name"
    [[ -f $exe && -x $exe && ! -L $exe ]] || { echo "::error::Invalid executable: $exe"; exit 1; }
    lipo -archs "$exe"
    lipo "$exe" -verify_arch x86_64 arm64
    xattr -cr "$b"
  done
done
# Explicitly visit helper binaries and scripts before sealing their containers.
find "$SIGNED" -depth \( -type d -o -type f \) -print0 > "$WORK/tree"
while IFS= read -r -d '' n; do
  if [[ -d $n ]]; then
    case "$n" in
      "$SIGNED"/Standalone/*.app) if [[ ${n%/*} == "$SIGNED/Standalone" ]]; then sign_one "$n" app; else sign_one "$n" nested; fi ;;
      *.app|*.component|*.vst3|*.framework|*.bundle|*.xpc|*.appex) sign_one "$n" nested ;;
      *) continue ;;
    esac
  else
    kind=$(file -b "$n")
    case "$kind" in
      *Mach-O*|*script*executable*) sign_one "$n" nested ;;
      *) continue ;;
    esac
  fi
  codesign --verify --deep --strict --verbose=2 "$n"
done < "$WORK/tree"

# ---------- 4. Notarization helper ----------
json_field() {  # field  <json on stdin>
  /usr/bin/python3 -c 'import json,sys
try: print(json.load(sys.stdin).get(sys.argv[1],""))
except Exception: print("")' "$1"
}
NOTARY_AUTH=(--apple-id "$APPLE_ID" --password "$APPLE_APP_SPECIFIC_PASSWORD" --team-id "$APPLE_TEAM_ID")
notarize() {
  local file="$1" json status="" sub_id="" attempt errlog="$WORK/notary-err.log"
  echo "Submitting $(basename "$file") for notarization (this usually takes 2-15 minutes)..."
  # Retries cover transient runner network drops (e.g. NSURLErrorDomain -1009 "offline").
  for attempt in 1 2; do
    if [ -n "$sub_id" ]; then
      # Upload already reached Apple: wait on that submission instead of re-uploading
      json="$(xcrun notarytool wait "$sub_id" "${NOTARY_AUTH[@]}" --timeout 60m --output-format json 2>"$errlog")" || true
    else
      json="$(xcrun notarytool submit "$file" "${NOTARY_AUTH[@]}" --wait --timeout 60m --output-format json 2>"$errlog")" || true
    fi
    cat "$errlog" >&2; echo "$json"
    status="$(printf '%s' "$json" | json_field status)"
    [ -n "$sub_id" ] || sub_id="$(printf '%s' "$json" | json_field id)"
    [ -n "$sub_id" ] || sub_id="$(grep -oE 'submissions/[0-9a-f-]{36}' "$errlog" | head -1 | cut -d/ -f2 || true)"
    # A definitive answer from Apple (Accepted/Invalid/Rejected) ends the loop; only retry when unknown
    case "$status" in Accepted|Invalid|Rejected) break ;; esac
    [[ $attempt == 2 ]] && break
    echo "::warning::Notarization attempt $attempt for $(basename "$file") got no result (likely network); retrying in 30s..."
    sleep 30
  done
  if [ "$status" != "Accepted" ]; then
    echo "::error::Notarization of $(basename "$file") failed (status: ${status:-unknown})."
    if [ -n "$sub_id" ]; then
      xcrun notarytool log "$sub_id" "${NOTARY_AUTH[@]}" || true
    fi
    exit 1
  fi
}

# ---------- 5. Build the installer (.pkg) ----------
PKGS="$WORK/pkgs"; mkdir -p "$PKGS"
CHOICES=""; OUTLINE=""; REFS=""
add_component() {  # kind  install-location  title
  local kind="$1" loc="$2" title="$3" root="$SIGNED/$1" plist="$WORK/$1.plist" i
  [ -n "$(ls -A "$root")" ] || return 0
  pkgbuild --analyze --root "$root" "$plist" >/dev/null
  i=0
  while /usr/libexec/PlistBuddy -c "Print :$i" "$plist" >/dev/null 2>&1; do
    # Key may be absent (e.g. plug-in bundles): delete-if-present, then add
    /usr/libexec/PlistBuddy -c "Delete :$i:BundleIsRelocatable" "$plist" >/dev/null 2>&1 || true
    /usr/libexec/PlistBuddy -c "Add :$i:BundleIsRelocatable bool false" "$plist"
    i=$((i + 1))
  done
  pkgbuild --root "$root" --component-plist "$plist" --identifier "$ID_PREFIX.$kind" --version "$VERSION" \
    --install-location "$loc" "$PKGS/$kind.pkg"
  local lk; lk="$(echo "$kind" | tr 'A-Z' 'a-z')"
  OUTLINE="$OUTLINE<line choice=\"$lk\"/>"
  CHOICES="$CHOICES<choice id=\"$lk\" visible=\"true\" start_selected=\"true\" title=\"$title\"><pkg-ref id=\"$ID_PREFIX.$kind\"/></choice>"
  REFS="$REFS<pkg-ref id=\"$ID_PREFIX.$kind\" version=\"$VERSION\" onConclusion=\"none\">$kind.pkg</pkg-ref>"
}
add_component VST3 "/Library/Audio/Plug-Ins/VST3" "$PRODUCT VST3 Plug-in"
add_component AU "/Library/Audio/Plug-Ins/Components" "$PRODUCT Audio Unit (AU)"
add_component Standalone "/Applications" "$PRODUCT Standalone App"

cat > "$WORK/distribution.xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
  <title>$PRODUCT $VERSION — Modular Sound Technologies</title>
  <organization>com.modularsoundtechnologies</organization>
  <options customize="allow" require-scripts="false" hostArchitectures="arm64,x86_64"/>
  <domains enable_localSystem="true"/>
  <choices-outline>$OUTLINE</choices-outline>
  $CHOICES
  $REFS
</installer-gui-script>
XML

PKG_OUT="$OUT_DIR/$SLUG-macOS-Installer.pkg"
productbuild --distribution "$WORK/distribution.xml" --package-path "$PKGS" \
  --sign "$INST_ID" --keychain "$KC" --timestamp "$PKG_OUT"
pkgutil --check-signature "$PKG_OUT"
notarize "$PKG_OUT"
xcrun stapler staple "$PKG_OUT"
xcrun stapler validate "$PKG_OUT"
spctl -a -vv --type install "$PKG_OUT"

# ---------- 6. Manual-install zip (signed, notarized, stapled bundles) ----------
ZIP_TMP="$WORK/$SLUG-bundles.zip"
(cd "$SIGNED" && ditto -c -k --sequesterRsrc . "$ZIP_TMP")
notarize "$ZIP_TMP"
find "$SIGNED" -depth -type d \( -name '*.vst3' -o -name '*.component' -o -name '*.app' \) -print0 > "$WORK/bundles"
while IFS= read -r -d '' b; do
  xcrun stapler staple "$b"
  xcrun stapler validate "$b"
  codesign --verify --deep --strict --verbose=2 "$b"
  # Gatekeeper assesses applications and installers, not loadable audio plug-ins.
  if [[ $b == *.app ]]; then spctl -a -vv --type execute "$b"; fi
done < "$WORK/bundles"
ZIP_OUT="$OUT_DIR/$SLUG-macOS-Manual-Install.zip"
(cd "$SIGNED" && ditto -c -k --sequesterRsrc . "$ZIP_OUT")
