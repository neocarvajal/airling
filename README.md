# Airling

**Files move naturally.**

Airling is a gesture-powered local file transfer project for Windows and Android.

## Goals

- Direct LAN transfers without cloud storage.
- Stream large files without buffering entire transfers in memory.
- Explicit device pairing and authorization.
- Synchronized transfer feedback and gesture-driven interaction.
- Shared, versioned protocol contracts.

## Architecture

- **Windows:** Tauri 2, React, Rust mDNS discovery, and pairing client.
- **Local server:** streaming transfer API, pairing, WebSocket events, persistence, mDNS advertisement, and optional TLS.
- **Android:** planned native discovery, host pairing UI, and transfer client.
- **Shared protocol:** cross-client/server types.

Browser clients cannot rely on a portable API for browsing mDNS, so native platform adapters are required.

## Current status

The server supports streaming upload/download, SHA-256 verification, host-initiated one-time pairing, bearer authorization, persistent transfer metadata, authenticated WebSocket events, mDNS discovery, and HTTPS/WSS with automatic persistent self-signed certificate provisioning on LAN bindings, or an operator-supplied PEM certificate and private key.

The Windows client has a Tauri/React shell, native mDNS discovery, device selection, HTTPS pairing with an explicitly supplied host certificate, authenticated transfer listing, streaming uploads/downloads with SHA-256 verification, and an authenticated WSS event listener with bounded reconnection. New transfers update the UI in real time, and the listing is refreshed after reconnecting. The bearer token remains in app memory. Certificate and IP/SAN validation are not bypassed.

## Security and limitations

- LAN server bindings automatically provision a persistent self-signed certificate. Windows pairing requires the certificate PEM obtained directly from the host and pins it for the pairing request. Certificate renewal/rotation UI is not implemented yet.
- HTTP remains available for isolated development networks and is not encrypted.
- Android host UI and discovery, gesture recognition, and end-to-end testing remain pending. The Windows WebSocket implementation has been added but has not yet been compiled or exercised against a live host. Windows streaming upload/download are implemented but have not yet been validated on a Windows machine.
- The Windows client has not yet been built or validated on Windows.

See [server documentation](apps/server/README.md) and [Windows client documentation](apps/windows/README.md).
