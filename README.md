# Airling

**Files move naturally.**

Airling is a local-first file transfer app for Windows and Android. It sends files directly between devices on the same local network, without routing file contents through cloud storage.

## About Airling

Airling explores a more natural way to move files between devices, combining edge-based handoffs, camera-based hand gestures and direct local-network transfers. The project is actively evolving, with Windows and Android as its supported platforms.

**Project website:** https://neocarvajal.github.io/airling/

<p align="center">
  <img src="docs/airling-banner-app.jpg" alt="Airling — Files move naturally" width="100%">
</p>

## Signature features

Airling turns nearby file sharing into a physical, gesture-driven experience.

### Edge Transfer

**Move a file from one screen edge to the other.** Edge Transfer makes the space between your Windows PC and Android device feel like a shared workspace: start the transfer at the edge of one device, and follow the animated handoff as the file travels toward its destination. Direction is reflected across devices, so the movement feels natural whether you're sending from Windows to Android or the other way around.

### Air Grab

**Grab a file with your hand.** Air Grab uses camera-based hand tracking to recognize a deliberate sequence: show an open hand, close it into a fist, then pull your hand away from the camera to grab and send. The pull-away motion is intentional—closing your hand alone is not enough to trigger a transfer. It gives file sharing a tactile, hands-free interaction while keeping conventional controls available.

### Local-first, private transfers

- **Direct device-to-device delivery:** file contents stay on your local network instead of passing through cloud storage.
- **Secure pairing:** connect devices with a short-lived QR code and verify the host certificate.
- **Encrypted sessions:** transfers use authenticated HTTPS/WSS connections.
- **Large-file streaming:** stream file data without buffering the entire payload in memory.
- **Live transfer feedback:** follow transfer progress and delivery notifications.

Airling is under active development. Features and platform behavior are still being refined, and public builds should be considered early-access software.

## How it works

1. The Windows app starts its embedded Airling transfer server.
2. The host advertises its availability on the local network through mDNS.
3. Windows displays a short-lived pairing QR code.
4. Android scans the QR code, discovers the matching host, verifies its TLS certificate, and completes pairing.
5. The paired devices exchange files over authenticated HTTPS and receive transfer updates over authenticated WebSockets.

Pairing is normally a one-time step. Android securely stores its session credentials and can reconnect to the paired host on later launches. mDNS is used for discovery only; it does not replace certificate verification or device authentication.

## Architecture

| Component | Technology |
| --- | --- |
| Windows desktop | Tauri 2, React, TypeScript and Rust |
| Local transfer server | Node.js, HTTPS, WebSockets and streaming I/O |
| Android client | Native Kotlin, Android NSD, OkHttp and Android Keystore |
| Shared protocol | TypeScript |

The Windows application manages its embedded server, runtime, storage, TLS identity and network discovery. The Android client handles QR scanning, device discovery, secure session storage, file selection and transfers.

## Repository layout

```text
apps/
  server/       Local transfer service, pairing, storage and events
  windows/      Tauri desktop host and Windows installer
  android/      Native Android client
packages/
  protocol/     Shared protocol definitions
scripts/        Local versioning, build and release tools
docs/           Project artwork and documentation
```

## Development setup

### Requirements

- Node.js 22 or newer
- pnpm 10
- Rust stable toolchain
- Windows 10/11 for running and packaging the desktop app
- JDK 17 and Android SDK Platform 35 for Android builds
- WSL 2 with Windows PowerShell interop for the documented Windows build command

Install workspace dependencies:

```sh
pnpm install
```

Run the Windows desktop app:

```sh
pnpm --filter @airling/windows tauri dev
```

Run the standalone server for development and testing:

```sh
pnpm --filter @airling/server start
pnpm --filter @airling/server test
```

Builds are performed locally. From WSL Ubuntu, use the commands in the next section to generate distributable artifacts.

Component guides:

- [Local server](apps/server/README.md)
- [Windows client and installer](apps/windows/README.md)
- [Android client](apps/android/README.md)

## Versioning and releases

All five application version declarations must match: the root workspace, server package, Windows package, Tauri bundle and Android app. Android's `versionCode` is derived from the semantic version and must increase monotonically.

Prepare the next patch version across all components:

```sh
pnpm release:prepare
```

To set an exact version instead:

```sh
pnpm version:set 0.2.0
```

Build both platforms with one shared version:

```sh
pnpm build:all
```

Or build each platform separately after preparing the version:

```sh
pnpm android:apk
pnpm windows:installer
```

The individual platform commands use the version already set in the project metadata. Prepare or set the version once, then build both platforms without changing it between builds. Artifacts are written to `artifacts/android` and `artifacts/windows`. Version changes remain local until you choose to publish.

After building and testing the matching artifacts, publish a GitHub Release with:

```sh
pnpm release:publish
```

The publisher checks the version metadata and versioned artifacts, creates a checksum manifest, asks for explicit confirmation, and publishes the release using the GitHub CLI. It does not use GitHub Actions. See [RELEASING.md](RELEASING.md) for the complete procedure and artifact cleanup instructions.

[Browse Airling releases](https://github.com/neocarvajal/airling/releases).

## Security

- Pairing codes are short-lived, single-use and rate-limited.
- Transfer APIs and remote WebSocket events require a bearer token issued after pairing.
- The server stores SHA-256 token digests rather than raw bearer tokens.
- Android encrypts its session token and pinned host certificate using an Android Keystore-backed key.
- LAN connections use HTTPS/WSS and validate the paired host certificate against the host address.
- mDNS metadata is discovery information, not proof of identity.
- The host TLS private key must remain on the host and must never be committed or shared.

See [server documentation](apps/server/README.md) for additional configuration and security details.

## Official website and privacy

- [Airling website](https://neocarvajal.github.io/airling/)
- [Privacy policy](https://neocarvajal.github.io/airling/privacy/)
- [Support](https://neocarvajal.github.io/airling/support/)

## Project status

Airling is an early-access project. The core Windows host, local server, Android pairing and file-transfer flows are implemented, while gesture interactions, background behavior and broader real-device validation continue to evolve.

Current distribution builds are not production-signed: the Android APK uses the debug signing configuration and the Windows installer is unsigned. Test the application on your own devices and network before relying on it for important transfers.

---

**Airling — Files move naturally.**
