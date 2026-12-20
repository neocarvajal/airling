# Airling

**Files move naturally.**

Airling is a gesture-powered file transfer project for moving files between Windows and Android devices over a local network.

The goal is to make nearby file sharing feel direct and intuitive while keeping transfers local, observable, and memory-efficient.

## Project goals

- Transfer files directly over the local network without relying on cloud storage.
- Support large files through streaming rather than buffering entire files in memory.
- Pair devices with a clear, deliberate flow.
- Coordinate transfer state and UI feedback across connected devices.
- Explore hand-gesture interaction on the Windows client.
- Keep the transport and shared protocol independent from the user interfaces.

## Architecture

The repository is organized as a pnpm workspace:

- **Windows desktop client** — Tauri 2, React, native mDNS discovery, pairing client, and future gesture input.
- **Local server** — mDNS advertisement, pairing, transfer orchestration, authenticated realtime events, and local file streaming.
- **Android client** — Android-facing experience with native network discovery and file transfer.
- **Shared package** — protocol types and contracts used across clients and server.

Browser-based clients cannot rely on a portable standard API for browsing mDNS services. Windows and Android discovery will therefore be implemented through native platform adapters, with QR/manual connection details retained as a fallback.

## Development principles

- Local-first: file contents should remain on the local network.
- Stream large files; do not load entire transfers into memory.
- Make pairing and transfer authorization explicit.
- Treat discovery results as untrusted; discovery does not authenticate a device.
- Verify file integrity and handle interrupted transfers safely.
- Keep shared contracts typed and versionable.
- Document tested behavior separately from planned behavior.

## Current status

The local server supports streaming uploads and downloads, SHA-256 verification, host-initiated one-time pairing, bearer-token authorization, persistent transfer metadata, authenticated WebSocket events, and optional mDNS service advertisement.

The Windows client has a Tauri 2 / React shell, native mDNS discovery, device selection, and a native pairing-claim request. It validates service metadata and restricts pairing requests to private/local IP addresses. The returned bearer token remains in memory only.

The Android host interface that starts pairing and displays the one-time code is not implemented yet. The Windows pairing flow therefore cannot complete against a ready-to-use Android client today. Plain HTTP also remains unencrypted; use only trusted private networks until encrypted transport is implemented.

The Windows client has not yet been built or tested on a Windows machine. Do not treat the current scaffold as a test-ready release.

## Project documentation

- [Server API and configuration](apps/server/README.md)
- [Windows client development and pairing](apps/windows/README.md)
