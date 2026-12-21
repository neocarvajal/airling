# Airling

**Files move naturally.**

Airling is a local-first file transfer app for Windows and Android. It moves files directly across a shared local network instead of routing them through cloud storage. The project combines a Windows desktop host, an embedded local transfer server, a native Android client, secure one-time pairing, and gesture-driven interactions.

> **Project status:** Active development. The Windows desktop host and embedded server are implemented. Android supports QR pairing, persistent secure sessions, file upload/download, and live transfer notifications. Automated build workflows are in place for Android APKs, Windows installers, and tagged GitHub Releases. Real-world device testing, release signing, and some gesture/background scenarios remain before a stable public release.

## Product goals

- **Local-first transfers:** keep file contents on the local network.
- **Large-file streaming:** stream rather than buffer complete files in memory; the server default maximum is 2 GiB.
- **Automatic discovery:** discover Airling hosts over mDNS.
- **One-time pairing:** scan a short-lived QR once; securely restore the paired session on later launches.
- **Encrypted connections:** use HTTPS/WSS on LAN connections with explicit certificate trust and hostname/IP validation.
- **Live delivery feedback:** update both clients when a transfer arrives.
- **Natural interaction:** use gesture-based file launch and arrival animations, with conventional controls as accessible alternatives.

## Current capabilities

| Area | Current implementation |
| --- | --- |
| Local server | Streaming upload/download, persistent transfer metadata, SHA-256 integrity checks, pairing and token authorization |
| LAN security | Automatic persistent self-signed TLS certificate for LAN binding; HTTPS/WSS; TLS 1.2 minimum |
| Discovery | mDNS advertisement and native discovery; visibility can be toggled without restarting the host |
| Windows desktop | Tauri 2, React, TypeScript and Rust; manages the embedded server, runtime, storage, TLS and discovery |
| Windows host UX | Share and network-visibility switches, pairing QR, native file dialogs, transfer progress and incoming-file animation |
| Android | Native Kotlin app, QR scanner, mDNS matching, certificate pinning, encrypted session persistence, automatic reconnection |
| Android transfers | Authenticated transfer listing, streaming uploads, verified downloads and live incoming-transfer notifications |
| Gesture interaction | Android file-launch gesture and arrival feedback; broader cross-device gesture workflow is still being refined |
| Build and distribution | GitHub Actions workflows for debug APKs and Windows NSIS installers; tagged builds publish both assets to a GitHub Pre-release |

Android encrypts its bearer token, pinned certificate, and host identity with AES-GCM using a non-exportable Android Keystore key. The server stores only SHA-256 digests of paired tokens, never raw bearer tokens.

## How it works

1. The Windows app starts and manages its embedded Airling server automatically.
2. The server advertises its service on the local network through mDNS.
3. The Windows host generates a short-lived, single-use pairing QR containing the pairing code and public TLS certificate information.
4. Android scans the QR, finds the matching mDNS service, verifies the certificate fingerprint, and claims the code over HTTPS.
5. Android encrypts the returned session credentials in Android Keystore-backed storage. On later launches it first tries the last known host address and then rediscovers the same service if the address changed. A new QR is not needed unless the pairing is revoked, app data is cleared, or the app is reinstalled.
6. Paired clients exchange files over authenticated HTTPS and receive transfer updates over authenticated WebSockets.

The Android **Available to receive** switch controls its live event connection. Turning it off pauses live arrival detection; it does not erase pairing credentials or prevent manual refresh and downloads. The selection persists across app restarts.

mDNS is discovery only. It does not authenticate a device or replace TLS certificate verification and pairing.

## Architecture

- **Windows app:** Tauri 2, React, TypeScript and Rust. Native responsibilities include mDNS, TLS, file I/O, WebSocket connectivity and lifecycle management of the embedded server.
- **Local server:** Node.js HTTP(S), streaming transfer endpoints, pairing and authorization, persistent metadata, WebSocket events and mDNS advertisement.
- **Android app:** native Kotlin, CameraX/ML Kit QR scanning, Android NSD discovery, OkHttp networking, pinned TLS, Android Keystore session storage and file pickers.
- **Shared protocol:** versioned protocol definitions shared across components.

## Repository layout

```text
apps/
  server/       Local transfer service, pairing, storage and events
  windows/      Tauri desktop host and Windows installer configuration
  android/      Native Android client
packages/
  protocol/     Shared protocol definitions
.github/
  workflows/    CI, APK, Windows installer and release automation
```

## Development setup

### Requirements

- Node.js 22 or newer
- pnpm 10
- Rust stable toolchain
- Windows for running and packaging the desktop app
- JDK 17 and Android SDK Platform 35 for Android development

Install workspace dependencies:

```sh
pnpm install
```

Run the Windows desktop app:

```sh
pnpm --filter @airling/windows tauri dev
```

The desktop app starts and manages its local transfer server automatically. Use **Share files from this PC** and **Visible on local network** in the UI to control host availability and mDNS advertisement. Normal desktop use does not require a separate server terminal, Node.js installation, environment variables, or pairing CLI.

Run the standalone server only for development and testing:

```sh
pnpm --filter @airling/server start
pnpm --filter @airling/server test
```

Run the Android debug build from `apps/android` with JDK 17 and Gradle 8.11.1:

```sh
gradle --no-daemon :app:assembleDebug
```

See the component guides for detailed setup and configuration:
- [Local server](apps/server/README.md)
- [Windows client and installer](apps/windows/README.md)
- [Android client](apps/android/README.md)

## GitHub Actions and downloads

The repository includes these automated workflows:

| Workflow | Trigger | Output |
| --- | --- | --- |
| CI | Push to `main`, pull request, or manual run | Server tests, Windows frontend/native checks and Android build checks |
| Android APK | Android changes on `main` or manual run | `airling-android-debug-apk` artifact |
| Windows Installer | Windows/server/workspace changes on `main` or manual run | `airling-windows-installer` artifact |
| Release | Push a version tag matching `v*` | GitHub Pre-release with Android APK and Windows NSIS installer |

Prepare a version consistently across all components with:

```sh
pnpm version:set 0.1.1
```

Commit and push the version bump to `main`, then create and push an annotated tag for that exact version:

```sh
git add package.json apps/server/package.json apps/windows/package.json apps/windows/src-tauri/tauri.conf.json apps/android/app/build.gradle.kts
git commit -m "chore(release): prepare v0.1.1"
git push origin main
git tag -a v0.1.1 -m "Airling v0.1.1"
git push origin v0.1.1
```

The Release workflow validates that the tag matches every component version, builds both platforms in parallel, and publishes only if both builds succeed. Each Pre-release includes `Airling-Android.apk`, `Airling-Windows-Setup.exe`, and `SHA256SUMS.txt`. See [RELEASING.md](RELEASING.md) for the complete release procedure and signing requirements.

- [GitHub Actions](https://github.com/neocarvajal/airling/actions)
- [Airling Releases](https://github.com/neocarvajal/airling/releases)

**Signing status:** the current Android artifact is a debug APK and the Windows installer is not yet code-signed. These are suitable for controlled testing, not a final trusted public distribution. Production signing and release validation remain future work. Workflow artifacts are temporary; tagged GitHub Releases are the persistent download location.

## Security model

- Pairing codes are six-digit, short-lived (two minutes), single-use and rate-limited.
- Pairing initiation is loopback-only.
- Transfer APIs and remote WebSocket events require a bearer token issued after pairing.
- The server persists only SHA-256 token digests in `sessions.json`; raw bearer tokens are never stored server-side.
- Paired sessions survive server restarts and can be revoked through the authenticated revoke endpoint.
- Android stores its token and pinned certificate encrypted using an Android Keystore-backed AES-GCM key.
- LAN bindings use HTTPS/WSS by default, with TLS 1.2 minimum.
- Clients explicitly trust the paired host certificate and continue validating its SAN against the host address.
- Bearer tokens are never placed in URLs.
- mDNS metadata is untrusted discovery information, not proof of identity.
- The host TLS private key must remain on the host and must never be committed or shared.

See [server security and configuration](apps/server/README.md) for details.

## Known limitations and validation

- Real Windows-to-Android transfers and sustained multi-device behavior still require broader hands-on testing.
- Android live events run while the transfer screen/activity is active; background delivery after the app is fully stopped is not implemented.
- The cross-device gesture experience is still being refined; conventional file actions remain available.
- Self-signed certificate rotation and renewal do not yet have a dedicated user-facing workflow.
- A user-facing paired-device management screen and storage quotas/transfer expiry policies are not implemented.
- Windows installers are currently unsigned, and Android release builds are not yet production-signed.
- A successful CI build validates compilation and automated tests, not all real-device network, firewall, sleep/resume, or UX scenarios.

---

**Airling — Files move naturally.**
