# Airling Windows Client

The Windows desktop application is built with Tauri 2, React, TypeScript and Rust. It is both the Airling desktop experience and the local host for transfers: it manages an embedded Node.js service, advertises the host on the LAN, generates Android pairing QR codes, stores received files, and presents transfer activity.

Normal users install the Windows app and use its interface. They do not need to install Node.js, open a terminal, configure TLS certificates, or run the server separately.

## Current capabilities

- Native mDNS discovery for `_airling._tcp.local.`, with protocol TXT validation and service selection.
- Embedded local server lifecycle management, including startup, graceful shutdown and reconnect/status handling.
- Host controls for **Share files from this PC** and **Visible on local network**.
- Automatic HTTPS certificate provisioning and persistent reuse for LAN connections.
- Two-minute, single-use Android pairing QR with public certificate data and SHA-256 fingerprint.
- Native file selection and save dialogs.
- Streaming transfer operations with byte-level progress and SHA-256/size validation.
- Authenticated WebSocket connectivity and live transfer-list updates.
- Loopback-only host event listener for animated arrival notifications when a paired Android device uploads a file to this PC.
- Persistent host storage under the Windows application data directory.
- NSIS installer configuration with current-user installation, English/Spanish resources, Airling branding and WebView2 bootstrapper support.

## Embedded host server

The Windows app starts the bundled Airling server as a managed child process and stops it when the app exits. The service listens on port `4318`, advertises through mDNS when visibility is enabled, and provisions HTTPS for LAN connections.

The build preparation script stages:
- A pinned Node.js 24.23.0 Windows x64 runtime.
- The Airling server entry point and production dependencies.
- A SHA-256 verification of the official Node.js archive before extracting `node.exe`.

The staged runtime is included in the Tauri bundle. End users do not need to install Node.js or pnpm.

### Host controls

- **Share files from this PC** starts or gracefully pauses the embedded transfer service. Files already received remain stored when sharing is paused.
- **Visible on local network** enables or disables the mDNS advertisement without restarting the server. Devices that already know the host address may still be able to connect while discovery is hidden.

The app starts the host service automatically and manages its TLS certificate, storage, logs and discovery. Live status indicators report when the host is starting, ready, paused or needs attention.

### Persistent host data

Host data is stored under the Tauri application data directory in `transfers/`. This includes transfer payloads, metadata, paired-token digests and TLS material. The embedded service log is stored as `server.log` in the application data directory.

The server stores only SHA-256 digests of Android bearer tokens in `sessions.json`; it does not persist raw bearer tokens. The TLS private key remains on the Windows host. These files survive normal application restarts and updates. Do not manually delete the application data directory while Airling is running.

## Android pairing: scan once

The Windows host generates a two-minute, single-use pairing QR. It contains:
- The short-lived pairing code.
- Public TLS certificate material and its SHA-256 fingerprint.
- The Airling service identity, protocol version and API paths.

The QR never contains the TLS private key. The six-digit code is also shown as a fallback, and advanced pairing details retain a manual certificate-copy path.

Android scans the QR, discovers the matching mDNS service, checks its metadata, validates the certificate fingerprint and claims the code over HTTPS. The Android app then encrypts its token, pinned certificate and host identity using AES-GCM backed by a non-exportable Android Keystore key.

After the first successful pairing, Android restores the saved session automatically. It tries the last known host address first and rediscovers the same mDNS service if the address changes. Scanning again is normally required only if the pairing is revoked, app data is cleared, or the Android app is reinstalled.

The Windows host's loopback-only management requests may trust the app-owned local self-signed certificate for that fixed local endpoint. This exception is limited to local host management. Remote clients continue to validate the explicit certificate and its SAN; remote TLS validation is never bypassed.

## File transfer and live events

The Windows host stores transfers locally and exposes them through the authenticated server API. Transfers are streamed instead of buffering entire files in memory. Uploads include the file name, declared size and SHA-256; the server verifies the payload before making it available. Downloads are written to a temporary file and verified before being finalized.

When Android uploads a file, the Windows host receives a `transfer.created` event through a loopback-only WebSocket and displays an arrival animation. The loopback event endpoint is not available to LAN clients.

The Windows client also supports authenticated WebSocket events using the `airling` and `bearer.<token>` subprotocols. It reconnects with bounded backoff, refreshes the transfer list after reconnecting and displays connection status.

On Android, the **Available to receive** switch controls the live event connection. Turning it off pauses automatic arrival detection without deleting the pairing or preventing manual refresh/download. Its selection persists across app restarts.

The Android client includes a velocity-based gesture to launch a selected file toward the paired Windows host, with a conventional send action as an accessible alternative. The broader gesture-driven Windows-to-Android experience is still being refined; use the regular file and transfer controls for dependable testing.

## Windows installer

GitHub Actions builds a Windows NSIS `.exe` installer. The installer configuration aims for a familiar, low-friction first run:

- **Current-user installation:** installs for the signed-in Windows user by default and normally does not require administrator privileges.
- **Airling branding:** uses the application icon for the installer, installed app and uninstaller.
- **Language:** English and Spanish installer resources are available; the operating-system language is selected automatically without an extra language-selection screen.
- **Start Menu:** creates an Airling folder.
- **Compression:** uses LZMA to reduce installer size.
- **WebView2:** downloads and silently runs the Microsoft Edge WebView2 bootstrapper when required; an existing runtime is reused.

The desktop application and embedded transfer server are packaged together. The installer does not require a separate Node.js installation or manual server configuration.

The current installer is not code-signed. Windows SmartScreen may therefore show a reputation warning when installing it. Production code signing is still pending.

## Build and development

### Requirements

- Windows 10/11 development environment
- Node.js 22 or newer
- pnpm 10
- Rust stable toolchain
- Tauri 2 build prerequisites, including Microsoft C++ Build Tools and WebView2 runtime

Install dependencies from the repository root:

```sh
pnpm install
```

Run the Vite frontend:

```sh
pnpm --filter @airling/windows dev
```

Run the desktop app:

```sh
pnpm --filter @airling/windows tauri dev
```

Build the frontend and native desktop app:

```sh
pnpm --filter @airling/windows build
pnpm --filter @airling/windows tauri build
```

Run native Rust tests:

```sh
pnpm --filter @airling/windows test:native
```

Tauri's development and build hooks run `prepare:runtime` automatically. To stage the embedded runtime manually:

```powershell
pnpm --filter @airling/windows prepare:runtime
```

The preparation script downloads the pinned Node.js archive, verifies its SHA-256 checksum, extracts `node.exe`, and installs only production dependencies for the local server.

To build only the NSIS installer:

```sh
pnpm --filter @airling/windows tauri build --bundles nsis
```

The installer is generated under:

```text
apps/windows/src-tauri/target/release/bundle/nsis/
```

## GitHub Actions and releases

The repository provides:
- **CI:** Windows frontend/native tests, server tests and Android build checks.
- **Windows Installer:** builds the NSIS installer on Windows and uploads the `airling-windows-installer` artifact.
- **Android APK:** builds the Android debug APK and uploads the `airling-android-debug-apk` artifact.
- **Release:** when a tag matching `v*` is pushed, builds Android and Windows in parallel and publishes both files to a GitHub Pre-release if both builds succeed.

To trigger a version release after the code is ready and tested:

```sh
git tag v0.1.0
git push origin v0.1.0
```

The release assets are:
- `Airling-Windows-Setup.exe`
- `Airling-Android.apk`

Useful links:
- [GitHub Actions](https://github.com/neocarvajal/airling/actions)
- [GitHub Releases](https://github.com/neocarvajal/airling/releases)

The current Android release artifact is a debug APK, not a production-signed Play Store build. The Windows installer is also unsigned. Both are intended for controlled testing until signing and release validation are completed.

## TLS and security

- LAN connections use HTTPS/WSS with TLS 1.2 minimum.
- The server automatically provisions a persistent self-signed certificate for LAN bindings unless automatic TLS is disabled or a custom certificate is supplied.
- The Windows host QR exposes only public certificate material and its SHA-256 fingerprint.
- Android validates the fingerprint from the QR, pins the certificate and retains normal hostname/IP SAN validation.
- mDNS metadata is untrusted discovery information and never replaces certificate validation.
- Pairing codes expire after two minutes, are single-use and are rate-limited.
- Remote transfer APIs and WebSocket events require bearer-token authorization.
- Bearer tokens are not placed in URLs.
- Only token SHA-256 digests are persisted server-side.
- The host's TLS private key must never be copied to a client or committed to the repository.

See the [server documentation](../server/README.md) for endpoint, storage and TLS configuration details.

## Validation and known limitations

Automated CI validates compilation and tests, but it does not replace real-device testing. Windows firewall rules, Wi-Fi client isolation, network changes, sleep/resume, large transfers and multiple simultaneous devices need continued validation.

- Android live events are active while the transfer activity is running; background delivery after the app is fully stopped is not implemented.
- Certificate renewal/rotation has no dedicated user-facing workflow.
- A user-facing paired-device management/revocation screen is not implemented.
- Storage quotas and transfer expiry policies are not implemented.
- The wider cross-device gesture experience remains under development.
- Production signing for the Windows installer and Android app is pending.
