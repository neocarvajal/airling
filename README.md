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

## Planned architecture

The repository is organized as a pnpm workspace:

- **Windows desktop client** — Tauri 2, React, native mDNS discovery, and future gesture input.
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

The workspace foundation and shared protocol are in place. The local server supports streaming uploads and downloads, SHA-256 verification, host-initiated one-time pairing, bearer-token authorization, persistent transfer metadata, authenticated WebSocket events, and optional mDNS service advertisement.

The Windows client now has a Tauri 2 / React shell and a Rust mDNS discovery command. Its UI can request a bounded scan and display services that advertise the supported Airling protocol metadata. The Windows client has not yet been built or tested on Windows.

The Android client, Android native discovery adapter, pairing UI, encrypted transport, gesture recognition, and end-to-end device testing remain pending.

See [apps/server/README.md](apps/server/README.md) and [apps/windows/README.md](apps/windows/README.md) for implementation details.
