# Windows Client

The Windows client is a Tauri 2 application with a React frontend and a Rust native layer.

## Current capabilities

- Performs a bounded mDNS browse for `_airling._tcp.local.`.
- Resolves service records and validates the Airling protocol TXT properties.
- Displays discovered device names, addresses, ports, and protocol versions.
- Accepts a six-digit one-time pairing code from a selected device.
- Claims pairing through the native Rust HTTP client and keeps the bearer token in application memory only.
- Restricts pairing requests to private, loopback, or link-local IP addresses advertised by the discovered service.

Discovery metadata is untrusted. Finding a device does not pair it or authorize transfers.

## Development

Install the workspace dependencies from the repository root:

```sh
pnpm install
```

Run the frontend in a browser for UI work:

```sh
pnpm --filter @airling/windows dev
```

Run the native desktop application from the repository root:

```sh
pnpm --filter @airling/windows tauri dev
```

Build the desktop bundle:

```sh
pnpm --filter @airling/windows tauri build
```

## Native prerequisites

- Rust stable toolchain.
- Windows C++ Build Tools and WebView2 runtime.
- Tauri 2 platform prerequisites.

Native discovery uses the `mdns-sd` Rust crate. Pairing requests use `reqwest` with Rustls. Multicast DNS traffic must be allowed by the active network and Windows Firewall.

## Pairing flow

1. The host device starts a pairing session locally and displays its short-lived six-digit code.
2. The Windows client discovers the host over mDNS.
3. Select the host and enter its code.
4. The Windows client submits the code to `POST /api/pairing/claim`.
5. The returned bearer token is kept in memory and is not written to disk.

The host-only `POST /api/pairing/start` endpoint must be invoked by the host itself. The Android host UI that displays this code is not implemented yet.

## Security limitations

- The current server uses plain HTTP. Pairing codes and bearer tokens are not encrypted in transit; use only a trusted private network until encrypted transport is implemented.
- The client validates that the selected service advertises the expected protocol and a private/local address. mDNS metadata is still untrusted input.
- The bearer token is currently held only in frontend memory and is lost when the app closes.
- Token revocation, session expiry, and transfer UI are not implemented.

## Validation status

The Rust module contains unit tests for protocol metadata and local address validation. They have not yet been run. The Windows application has not yet been built or tested on a Windows machine.
