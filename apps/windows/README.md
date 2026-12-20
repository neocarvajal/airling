# Windows Client

The Windows client is a Tauri 2 application with a React frontend and Rust native layer.

## Current capabilities

- Bounded mDNS discovery for `_airling._tcp.local.`.
- Protocol TXT validation and device selection.
- Six-digit pairing claim through native Rust HTTP.
- HTTPS selection when the server advertises TLS.
- Rustls certificate validation through the platform's configured trust roots; certificate validation is never disabled.

## Development

```sh
pnpm install
pnpm --filter @airling/windows dev
pnpm --filter @airling/windows tauri dev
pnpm --filter @airling/windows tauri build
pnpm --filter @airling/windows test:native
```

## TLS trust

For HTTPS pairing, the server certificate must chain to a CA trusted by Windows and its subject alternative name must match the IP address used by the client. For a private CA, install its root certificate in the Windows trust store using the organization's normal device-administration process. Do not accept arbitrary self-signed certificates or disable certificate validation.

The Windows pairing command refuses HTTP-advertised hosts. HTTPS is required for pairing in the desktop client. The server can still run in HTTP mode for isolated server/API development, but the Windows client will not submit pairing codes or bearer tokens over that connection.

## Pairing

1. Start pairing on the host and display its short-lived code.
2. Discover and select the host.
3. Enter the six-digit code.
4. The client claims the code over the advertised HTTP or HTTPS transport.
5. The returned bearer token remains in app memory.

The Android host UI is not implemented yet. Transfer UI and authenticated WebSocket client integration are also pending.

## Security status

TLS transport is optional and configured on the server with `AIRLING_TLS_CERT` and `AIRLING_TLS_KEY`. The current repository does not yet provision certificates, rotate them, or establish a trust relationship automatically. mDNS advertisements are not trusted certificate authorities.

## Validation

Native tests have been added but not executed. The Windows app has not been built or tested on a Windows machine.
