#!/bin/bash
# Notarizes and staples a Developer ID-signed Piston.app, then writes the release zip.
#
#   Tools/release/notarize.sh [path/to/Piston.app] [output.zip]
#
# Credentials (pick one):
#   - App Store Connect API key (used by CI):  APPLE_API_KEY_PATH (the .p8 file), APPLE_API_KEY_ID, APPLE_API_ISSUER_ID
#   - A notarytool keychain profile (easiest locally): NOTARY_PROFILE=<name>, created once with
#       xcrun notarytool store-credentials <name> --apple-id you@example.com --team-id TEAMID
#     (it prompts for an app-specific password and keeps it in your keychain)
# See docs/RELEASING.md.
set -euo pipefail
cd "$(dirname "$0")/../.."

APP="${1:-Piston.app}"
VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Contents/Info.plist")"
OUT="${2:-Piston-$VERSION-macOS.zip}"

if [ -n "${APPLE_API_KEY_PATH:-}" ]; then
  : "${APPLE_API_KEY_ID:?APPLE_API_KEY_ID is required with APPLE_API_KEY_PATH}"
  : "${APPLE_API_ISSUER_ID:?APPLE_API_ISSUER_ID is required with APPLE_API_KEY_PATH}"
  AUTH=(--key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER_ID")
elif [ -n "${NOTARY_PROFILE:-}" ]; then
  AUTH=(--keychain-profile "$NOTARY_PROFILE")
else
  echo "error: set APPLE_API_KEY_PATH/APPLE_API_KEY_ID/APPLE_API_ISSUER_ID or NOTARY_PROFILE (see docs/RELEASING.md)" >&2
  exit 1
fi

# Refuse an ad-hoc build early: notarization would only fail minutes later.
if codesign -dv "$APP" 2>&1 | grep -q 'Signature=adhoc'; then
  echo "error: $APP is ad-hoc signed. Rebuild with SIGN_IDENTITY=\"Developer ID Application: …\" ./bundle.sh" >&2
  exit 1
fi
codesign --verify --deep --strict --verbose=2 "$APP"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
SUBMIT_ZIP="$TMP/Piston-submit.zip"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$SUBMIT_ZIP"

echo "Submitting $APP ($VERSION) to Apple's notary service; this usually takes a few minutes…"
RESULT="$TMP/result.json"
xcrun notarytool submit "$SUBMIT_ZIP" "${AUTH[@]}" --wait --timeout 30m --output-format json | tee "$RESULT"
STATUS="$(/usr/bin/plutil -extract status raw -o - "$RESULT" 2>/dev/null || echo unknown)"
if [ "$STATUS" != "Accepted" ]; then
  ID="$(/usr/bin/plutil -extract id raw -o - "$RESULT" 2>/dev/null || true)"
  echo "error: notarization status: $STATUS" >&2
  [ -n "$ID" ] && xcrun notarytool log "$ID" "${AUTH[@]}" >&2 || true
  exit 1
fi

# Staple the ticket so Gatekeeper accepts the app offline, then zip the stapled app for distribution.
xcrun stapler staple "$APP"
xcrun stapler validate "$APP"
spctl --assess --type execute --verbose=2 "$APP"
rm -f "$OUT"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$OUT"
echo "Notarized and stapled: $(pwd)/$OUT"
