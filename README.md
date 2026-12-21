# Airling

**Files move naturally.**

Airling is a local-first file transfer experience designed to move files between Windows and Android devices over the same network — without routing files through cloud storage.

The project combines a lightweight transfer service, native device discovery, secure pairing, and a desktop client. Its longer-term direction is gesture-driven interaction: making sending and receiving feel as natural as moving a file from one device to another.

> **Project status:** Active development. The local transfer service and Windows client foundation are implemented, including live byte-level transfer progress. Android support, gesture recognition, and real device-to-device validation are still in progress. Airling is not yet a production-ready release.

## What Airling is building

- **Direct local transfers** — move files over a shared LAN instead of uploading them to a third-party cloud.
- **Large-file streaming** — stream file contents rather than buffering an entire transfer in memory. The server's default maximum file size is 2 GiB.
- **Device discovery** — find Airling hosts on the local network using mDNS.
- **Explicit pairing** — authorize a device with a short-lived, single-use code.
- **Encrypted transport** — use HTTPS/WSS for LAN connections, with explicit certificate trust and normal hostname/IP validation.
- **Live updates** — receive authenticated WebSocket events when transfers become available.
- **Gesture-first interaction (planned)** — explore camera-based gesture recognition, synchronized motion feedback, and haptics across devices.

## Current implementation

| Component | Implemented |
| --- | --- |
| Local server | Streaming upload/download, transfer metadata, SHA-256 verification, pairing, bearer-token authorization |
| LAN discovery | mDNS advertisement by the server and native discovery in the Windows client |
| Transport security | HTTPS/WSS on LAN bindings, persistent self-signed certificate provisioning, optional operator-supplied TLS certificate |
| Windows desktop | Tauri 2 + React UI, device discovery, embedded Node.js host runtime, host pairing-code generation, public certificate display, authenticated transfer listing |
| Windows transfers | Native file dialogs, streaming upload/download, live byte-level progress, size and SHA-256 verification |
| Live events | Authenticated WebSocket client, reconnect handling, live transfer-list updates |
| Android client | Planned |
| Gesture recognition and synchronized feedback | Planned |

The Windows client keeps its pairing token in application memory; it is not persisted. The transfer service stores received files and transfer metadata on the host.

## How it works

1. The Windows desktop app starts and manages its bundled local server runtime; the standalone Node.js server remains available for development and other hosts.
2. The server advertises its service on the LAN through mDNS.
3. The host generates a short-lived pairing session and shares the one-time code and public TLS certificate with the client through a trusted channel. The Windows host panel exposes both and the certificate fingerprint.
4. The Windows client discovers the host, validates the supplied certificate, and claims the one-time code over HTTPS.
5. Once paired, the client can list, upload, and download files. Authenticated WebSocket events keep the transfer list up to date.

mDNS is used for discovery only; it does not establish trust or authenticate a device. Pairing and certificate validation remain mandatory for the Windows secure connection.

## Architecture

- **Windows app:** Tauri 2, React, TypeScript, and a Rust native layer for mDNS, TLS, file I/O, WebSocket connectivity, and lifecycle management of the bundled local server.
- **Local server:** Node.js HTTP(S), streaming transfer endpoints, pairing and authorization, persistent metadata, WebSocket events, and mDNS advertisement.
- **Shared protocol:** versioned protocol definitions used across project components.
- **Android app:** planned native client and device interaction layer.

A browser-only implementation is not sufficient for the intended experience: native platform integration is needed for local-network discovery, secure file access, and a polished device-to-device workflow.

## Repository layout

```text
apps/
  server/       Local transfer service and pairing flow
  windows/      Tauri desktop client
packages/
  protocol/     Shared protocol definitions
```

## Getting started

### Requirements

- Node.js 22 or newer
- pnpm 10
- Rust toolchain
- Windows development environment for building and running the desktop app

### Install dependencies

```sh
pnpm install
```

### Run the local server

From the repository root:

```sh
pnpm --filter @airling/server start
```

By default, the server listens on `127.0.0.1:4318`. To make it discoverable by other devices on the local network:

```sh
AIRLING_HOST=0.0.0.0 pnpm --filter @airling/server start
```

On a LAN binding, the server provisions and reuses a self-signed TLS certificate by default. The startup output includes its certificate fingerprint and location. The public certificate must be transferred to the Windows client through a trusted out-of-band channel; never share the private key.

To start a pairing session locally on the host:

```sh
pnpm --filter @airling/server pairing:start
```

The helper prints a six-digit code and its expiry. Pairing codes are single-use and valid for two minutes.

### Run the Windows client

```sh
pnpm --filter @airling/windows dev
pnpm --filter @airling/windows tauri dev
```

Build the frontend:

```sh
pnpm --filter @airling/windows build
```

Build the desktop application:

```sh
pnpm --filter @airling/windows tauri build
```

See the component documentation for platform-specific setup and security details.

## Security model

- Pairing codes are short-lived, single-use, and rate-limited.
- Transfer APIs and WebSocket events require a bearer token issued after pairing.
- Tokens are held in memory and are invalidated when the server restarts.
- LAN bindings use HTTPS/WSS by default. TLS 1.2 is the minimum.
- The Windows client requires the host's public certificate as an explicit trust anchor and still validates the certificate SAN against the discovered host address.
- Bearer tokens are not placed in URLs.
- mDNS advertisements are untrusted discovery metadata, not proof of device identity.
- The TLS private key must remain on the host and must never be committed or shared.

For a custom certificate, configure both `AIRLING_TLS_CERT` and `AIRLING_TLS_KEY`. See the [server documentation](apps/server/README.md) for configuration and certificate setup.

## Validation and known limitations

- The server test suite, Windows frontend build, and native Windows Rust tests passed in [GitHub Actions run #16](https://github.com/neocarvajal/airling/actions/runs/50696400869). This validates the automated checks, not a live Windows-to-host or Windows-to-Android transfer.
- The Windows host runtime and in-app pairing-code/certificate panel are implemented; full live network validation still requires a Windows host and a second physical device.
- Live Windows-to-host transfer validation is not yet complete.
- Android discovery, pairing, and transfer support are not implemented yet.
- Gesture recognition, synchronized animations, and haptic feedback are planned.
- Device revocation, storage quotas, and transfer expiry policies are not implemented yet.
- Self-signed certificate renewal and rotation do not yet have a dedicated user-facing workflow.

## Documentation

- [Local server](apps/server/README.md)
- [Windows client](apps/windows/README.md)

## Project direction

Airling is being developed in stages:

1. Establish a secure and reliable local transfer foundation.
2. Complete the Windows experience and validate real device-to-device transfers.
3. Build the Android client and complete cross-platform pairing.
4. Add synchronized feedback and gesture recognition.
5. Refine and validate the complete experience for everyday use.

---

**Airling — Files move naturally.**
