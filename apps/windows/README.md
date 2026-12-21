# Windows Client

The Windows client is a Tauri 2 application with a React frontend and Rust native layer.

## Current capabilities

- Bounded mDNS discovery for `_airling._tcp.local.`.
- Protocol TXT validation and device selection.
- Six-digit pairing claim through native Rust HTTPS.
- Authenticated transfer listing through the native Rust client.
- Streaming upload and download through native file dialogs, with live byte-level progress and SHA-256 verification.
- Explicit host-certificate trust for pairing and subsequent API requests; certificate hostname/IP validation remains enabled.
- Session bearer token held in React memory only.
- Authenticated WSS client using the `airling` and `bearer.<token>` subprotocols.
- Explicit host-certificate trust for WebSocket connections, with normal TLS hostname/IP validation.
- Reconnecting event listener with bounded exponential backoff.
- Live transfer-list updates from `transfer.created` events and a full refresh after each successful reconnect.
- Connection state displayed in the paired-device panel.
- A separate loopback-only host event stream drives the Windows arrival animation when Android uploads directly to the embedded PC server; this local channel does not expose host events to LAN clients.

## Embedded host server

The Windows desktop app now starts its local Airling transfer server as a managed child process and stops it when the app exits. The bundled service binds to the local network on port `4318`, advertises through mDNS, and provisions HTTPS for LAN connections.

The build preparation script stages a pinned Node.js 24.23.0 Windows x64 runtime and the server's production dependencies under `src-tauri/resources/`. The Node.js archive SHA-256 is checked before extraction. These generated resources are ignored by Git and included in the Tauri bundle. End users do not need to install Node.js separately.

Host data is stored under the Tauri application data directory in `transfers/`; the embedded service log is `server.log` in the application data directory. The host panel exposes two controls:
- **Share files from this PC** starts or gracefully pauses the embedded transfer service. Received files remain stored when sharing is paused.
- **Visible on local network** enables or disables the mDNS advertisement without restarting the server. Existing paired devices can continue to connect when automatic discovery is hidden.

Live status indicators show when the host is starting, ready, paused, or needs attention. The app starts the host service automatically on launch and manages HTTPS, its persistent TLS certificate, storage, and discovery internally. Users do not need to run server commands or configure environment variables.

The host panel also listens to a loopback-only WebSocket event endpoint using the embedded server's pinned local certificate. It displays an arrival notification when an Android device uploads a file directly to this PC; the endpoint accepts only loopback connections and does not use the remote paired-device event route.

The host panel generates a two-minute, single-use pairing QR. The QR contains the pairing code, the public TLS certificate, its SHA-256 fingerprint, the service identity, and protocol paths. It never contains the private key. The six-digit code remains visible as a fallback, and manual certificate copying is available under the advanced pairing details. The Android client matches the advertised service identity, verifies the certificate fingerprint from the scanned payload, and retains normal TLS SAN validation.

## Development

```sh
pnpm install
pnpm --filter @airling/windows dev
pnpm --filter @airling/windows tauri dev
pnpm --filter @airling/windows tauri build
pnpm --filter @airling/windows test:native
```

Tauri's development and build hooks automatically run `prepare:runtime`. To stage the resources manually:

```powershell
pnpm --filter @airling/windows prepare:runtime
```

The preparation step downloads the pinned Node.js archive, verifies its SHA-256 checksum, extracts `node.exe`, and installs only production dependencies for the local server.

## TLS trust

For HTTPS pairing, obtain `server-cert.pem` directly from the host device over a trusted out-of-band channel. Paste its PEM contents into the pairing form. The native client adds that exact certificate as a temporary trust anchor for the pairing request and validates its subject alternative name against the discovered IP. This is explicit certificate pinning for the pairing session; mDNS metadata alone is never trusted. Do not transfer or paste the private key. Do not disable certificate validation.

The Windows pairing command refuses HTTP-advertised hosts. HTTPS is required for pairing in the desktop client. The server can still run in HTTP mode for isolated server/API development, but the Windows client will not submit pairing codes or bearer tokens over that connection.

## Pairing

1. In the Windows host panel, generate a short-lived pairing QR.
2. The mobile client scans the QR and discovers the matching host service over mDNS.
3. The client validates that the certificate fingerprint matches the scanned payload and validates the TLS subject alternative name for the discovered host address.
4. The client claims the six-digit code over HTTPS. The code is single-use and expires after two minutes.
5. The returned bearer token remains in memory. The client then requests the authenticated transfer listing over HTTPS.

The Windows host now generates the QR payload and SVG locally. The Android client now implements QR scanning, mDNS matching, certificate pinning, and the HTTPS pairing claim. The existing Windows manual pairing path remains available as a fallback.

The Windows client can send a selected file through a native open dialog. It calculates SHA-256 in a bounded-memory pass, then streams the file to the host with declared size and checksum metadata; the server verifies both before accepting it. The client can also download through a native save dialog, streaming to a temporary file and verifying size and SHA-256 before finalizing the destination. The Windows client also opens an authenticated WSS connection after pairing. It listens for `connection.ready` and `transfer.created`, updates the transfer list in real time, and refreshes the listing after reconnecting. Connection status is shown in the paired-device panel. The local pairing-code request is made only to the fixed loopback HTTPS endpoint; certificate validation is bypassed only for this local host-management request. Remote client connections continue to validate the supplied certificate and its SAN.

## Security status

TLS transport is configured on the server with `AIRLING_TLS_CERT` and `AIRLING_TLS_KEY`, or automatically provisioned for LAN bindings unless disabled. The Windows host panel exposes the public certificate and SHA-256 fingerprint for out-of-band verification. The local management request uses the embedded server's loopback endpoint only; remote pairing, transfer, and WebSocket clients still validate the explicit host certificate. mDNS advertisements are not trusted certificate authorities.

## Validation

The server test suite, Windows frontend build, native Windows Rust tests, and embedded runtime preparation are validated by the current CI workflow when its latest run succeeds. Real Windows-to-host and Windows-to-Android transfers still require manual device testing. Upload currently accepts ASCII file names to keep HTTP metadata headers unambiguous.

## Windows installer experience

The Windows NSIS installer is configured for a straightforward first-run experience:

- Uses the Airling application icon for the installer, installed app, and uninstaller.
- Installs for the current Windows user by default, so it does not request administrator access for a normal installation.
- Uses the operating system language automatically, with English and Spanish translations available.
- Creates the Airling Start Menu folder.
- Uses LZMA compression to keep the installer smaller.
- Downloads the Microsoft Edge WebView2 bootstrapper when the required runtime is missing; existing installations are reused.

The installer keeps the standard Windows setup flow familiar: welcome, installation, and completion. The app and its embedded transfer server are installed together; users do not need to install Node.js or configure the server separately.
