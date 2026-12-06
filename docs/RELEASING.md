# Releasing Piston for macOS (signed + notarized)

A notarized Piston.app opens with a normal double-click: no right-click → Open, no "unidentified developer" warning.
That needs three things: a **Developer ID Application** certificate to sign with, the **hardened runtime** on every
executable in the app, and Apple's **notary service** approving the upload. `bundle.sh` and
`Tools/release/notarize.sh` do the last two; the certificate and credentials are yours.

## One-time setup (needs a paid Apple Developer Program membership)

1. **Developer ID Application certificate.** In Xcode → Settings → Accounts → Manage Certificates → **+** →
   *Developer ID Application* (or developer.apple.com → Certificates). It lands in your login keychain.
   Export it from Keychain Access (right-click the certificate → Export → `.p12`, set a password).
2. **App Store Connect API key** for notarization. appstoreconnect.apple.com → Users and Access → Integrations →
   App Store Connect API → **+**, role *Developer*. Download the `.p8` file (Apple lets you download it once) and note
   the **Key ID** and the **Issuer ID** shown on that page.

## GitHub secrets (for the release workflow)

Add these yourself under the repository's **Settings → Secrets and variables → Actions → New repository secret**.
Never paste them into an issue, a PR, a chat, or a file in the repo.

| Secret | Value |
|---|---|
| `MACOS_CERTIFICATE_P12` | the exported `.p12`, base64: `base64 -i DeveloperID.p12 \| pbcopy` |
| `MACOS_CERTIFICATE_PASSWORD` | the password you set when exporting the `.p12` |
| `APPLE_API_KEY_P8` | contents of `AuthKey_XXXXXXXXXX.p8` (plain text or base64) |
| `APPLE_API_KEY_ID` | the key's Key ID, e.g. `ABC123DEFG` |
| `APPLE_API_ISSUER_ID` | the Issuer ID (a UUID) |

Delete the local `.p12` and `.p8` copies once they're stored somewhere safe (a password manager).

## Cutting a release with GitHub Actions

1. Push a version tag: `git tag v1.0.1 && git push origin v1.0.1`
   (or Actions → **Release (macOS)** → *Run workflow* and type the version).
2. The workflow (`.github/workflows/release-macos.yml`, Apple Silicon runner) runs the engine tests, builds with
   `APP_VERSION` taken from the tag, signs with your Developer ID, notarizes, staples, and attaches
   `Piston-<version>-macOS.zip` to a **draft** release. It never edits a release that's already published.
3. Open the draft on the Releases page, write the notes, and press **Publish**.

## Doing it on your own Mac instead

```sh
# once: store notarization credentials in your keychain (prompts for an app-specific password from appleid.apple.com)
xcrun notarytool store-credentials piston-notary --apple-id you@example.com --team-id TEAMID

# each release
security find-identity -v -p codesigning           # copy the "Developer ID Application: …" name
APP_VERSION=1.0.1 SIGN_IDENTITY="Developer ID Application: Your Name (TEAMID)" ./bundle.sh
NOTARY_PROFILE=piston-notary Tools/release/notarize.sh   # writes Piston-1.0.1-macOS.zip
```

`./bundle.sh` with no `SIGN_IDENTITY` still makes an ad-hoc build for local use, exactly as before.

## What gets signed

`bundle.sh` signs inside-out: every Mach-O executable under `Contents/Resources` (today the vendored `esbuild`, plus any
native binary a bundled plugin ships), then the app with `Resources/Piston.entitlements`. The only hardened-runtime
exception is `com.apple.security.cs.allow-jit`, because plugins and the release obfuscator run in JavaScriptCore.
If you add a native binary anywhere in the app, it's picked up automatically; if it needs more entitlements, notarization
will say so in the log that `notarize.sh` prints on failure.

## Checking a build

```sh
codesign -dv --verbose=4 Piston.app        # Authority=Developer ID Application…, flags=0x10000(runtime)
spctl --assess --type execute -vv Piston.app   # "accepted, source=Notarized Developer ID"
xcrun stapler validate Piston.app
```
