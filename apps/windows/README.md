# Windows Client

The Windows client is a Tauri 2 application with a React frontend and a Rust native layer.

## Current capabilities

- Starts a bounded mDNS browse for `_airling._tcp.local.`.
- Resolves service records and reads the Airling protocol TXT properties.
- Returns only services advertising the supported protocol version and expected API paths.
- Displays discovered device names, addresses, ports, and protocol versions.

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

Run the native desktop application from this directory:

```sh
pnpm tauri dev
```

The Tauri CLI is not included as a dependency yet. Add it to the workspace when the native build toolchain is ready to be validated.

## Native prerequisites

- Rust stable toolchain.
- Windows C++ Build Tools and WebView2 runtime.
- Tauri 2 platform prerequisites.

Native discovery uses the `mdns-sd` Rust crate. Multicast DNS traffic must be allowed by the active network and Windows Firewall.

## Limitations

- Discovery is currently a bounded scan, not a continuous live device list.
- Pairing and file transfer are not yet wired into the frontend.
- The browser-only frontend cannot perform native mDNS discovery.
- The client has not yet been built or tested on Windows.
