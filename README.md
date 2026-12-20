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

- **Desktop client** — Windows-facing interface and gesture input.
- **Local server** — device discovery, pairing, transfer orchestration, and local file streaming.
- **Mobile client** — Android-facing receiving and sending experience.
- **Shared package** — protocol types and contracts used across clients and server.

Implementation details and dependencies will be introduced incrementally as each milestone is validated.

## Development principles

- Local-first: file contents should remain on the local network.
- Stream large files; do not load entire transfers into memory.
- Make pairing and transfer authorization explicit.
- Verify file integrity and handle interrupted transfers safely.
- Keep shared contracts typed and versionable.
- Document tested behavior separately from planned behavior.

## Current status

The workspace foundation, shared protocol types, and first local HTTP streaming server are in place. The server supports upload, SHA-256 verification, and download. Pairing, authentication, encrypted transport, persistent transfer metadata, discovery, and client applications are not implemented yet.

See [apps/server/README.md](apps/server/README.md) for the server API and configuration.
