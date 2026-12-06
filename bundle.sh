#!/bin/bash
# Builds Piston.app. The engine, bridge, project template and samples ship INSIDE the app; a game project never
# contains them.
#
# By default the app is ad-hoc signed (runs on this Mac only). To sign for distribution, set SIGN_IDENTITY to a
# "Developer ID Application" identity in your keychain; the app and every executable inside it are then signed with the
# hardened runtime and a secure timestamp, which is what notarization needs. See docs/RELEASING.md.
#   SIGN_IDENTITY="Developer ID Application: Your Name (TEAMID)" ./bundle.sh
set -euo pipefail
cd "$(dirname "$0")"
APP_VERSION="${APP_VERSION:-1.0.0}"   # the one place the default app version is set; shows up as CFBundleShortVersionString (Hub footer reads it from there). The release workflow overrides it from the tag.
BUILD_NUMBER="${BUILD_NUMBER:-1}"     # CFBundleVersion
SIGN_IDENTITY="${SIGN_IDENTITY:--}"   # "-" = ad-hoc
swift build -c release
APP=Piston.app
RES="$APP/Contents/Resources"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$RES"
cp .build/release/Piston "$APP/Contents/MacOS/Piston"
mkdir -p "$RES/Engine" "$RES/Bridge"
cp -R Engine/web "$RES/Engine/web"
cp -R Bridge/web "$RES/Bridge/web"
cp -R Templates "$RES/Templates"
cp -R EditorDocs "$RES/EditorDocs"
cp -R EditorWeb "$RES/EditorWeb"
cp -R Plugins "$RES/Plugins"
cp -R Samples "$RES/Samples"
rm -rf "$RES"/Samples/*/dist   # a sample's local build output (git-ignored) is never shipped or copied into a user's project
cp Resources/Piston.icns "$RES/Piston.icns"
cp LICENSE "$RES/LICENSE"                   # shown by the Hub footer (MIT License)
cp -R Resources/branding "$RES/branding"   # mark SVG/PNGs for in-app use (icon: python3 Tools/branding/make_icon.py)
# Release-build tools (esbuild binary + obfuscator). The binary must stay executable and signed.
cp -R Toolchain "$RES/Toolchain"
chmod +x "$RES/Toolchain/esbuild"
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Piston</string>
  <key>CFBundleDisplayName</key><string>Piston</string>
  <key>CFBundleIdentifier</key><string>com.jurikiin.Piston</string>
  <key>CFBundleExecutable</key><string>Piston</string>
  <key>CFBundleIconFile</key><string>Piston</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>@APP_VERSION@</string>
  <key>CFBundleVersion</key><string>@BUILD_NUMBER@</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <!-- The embedded web runtime is served from 127.0.0.1 over plain HTTP. -->
  <key>NSAppTransportSecurity</key>
  <dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
sed -i '' -e "s/@APP_VERSION@/$APP_VERSION/" -e "s/@BUILD_NUMBER@/$BUILD_NUMBER/" "$APP/Contents/Info.plist"
xattr -cr "$APP" 2>/dev/null || true

# Signing. Nested executables (esbuild, and any native binary a bundled plugin ships) are signed first, inside-out,
# then the app itself. Notarization rejects any Mach-O that isn't signed with the hardened runtime and a timestamp.
if [ "$SIGN_IDENTITY" = "-" ]; then
  SIGN_ARGS=(--force --sign -)
else
  SIGN_ARGS=(--force --sign "$SIGN_IDENTITY" --options runtime --timestamp)
fi
while IFS= read -r -d '' f; do
  if file -b "$f" | grep -q 'Mach-O'; then
    codesign "${SIGN_ARGS[@]}" "$f"
  fi
done < <(find "$RES" -type f -perm -u+x -print0)
# Entitlements: JavaScriptCore (plugins, the obfuscator) needs JIT under the hardened runtime.
codesign "${SIGN_ARGS[@]}" --entitlements Resources/Piston.entitlements "$APP"
codesign --verify --deep --strict "$APP"
echo "Built $(pwd)/$APP (version $APP_VERSION, signed with: $SIGN_IDENTITY)"
