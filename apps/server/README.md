# Airling Local Server

The Airling server is the local transfer and coordination service used by the Windows desktop host and Android client. It provides streaming file transfers, one-time pairing, persistent device authorization, HTTPS/WSS, authenticated live events, transfer metadata, and mDNS advertisement.

For normal Windows users, the service is bundled with the desktop app and managed automatically. Running it separately is intended for development, diagnostics, and automated tests.

## Requirements

- Node.js 22 or newer
- pnpm 10 when using the repository workspace commands

## Standalone development

Install workspace dependencies from the repository root:

```sh
pnpm install
```

Start the server:

```sh
pnpm --filter @airling/server start
```

By default, it listens on `127.0.0.1:4318`. To make it discoverable to other devices on the local network:

```sh
AIRLING_HOST=0.0.0.0 pnpm --filter @airling/server start
```

When binding to a LAN interface, automatic TLS provisioning is enabled by default. The server creates and reuses its self-signed certificate and private key under `<AIRLING_STORAGE_DIR>/tls/`. The startup output includes the certificate path and SHA-256 fingerprint.

The standalone server's default storage directory is the operating-system temporary directory plus `airling-transfers`. The Windows desktop app overrides this with a persistent directory inside the Tauri application data folder, so received files, metadata, paired-session digests, and TLS material survive application restarts and updates.

## Runtime configuration

| Variable | Default | Description |
| --- | --- | --- |
| `AIRLING_HOST` | `127.0.0.1` | Network interface/address to bind |
| `AIRLING_PORT` | `4318` | HTTP(S) server port |
| `AIRLING_STORAGE_DIR` | OS temp directory + `airling-transfers` | Persistent transfer, metadata, session and TLS storage |
| `AIRLING_MAX_FILE_SIZE` | `2147483648` | Maximum upload size in bytes (2 GiB) |
| `AIRLING_MDNS` | `true` on non-loopback bindings | Enable local service advertisement |
| `AIRLING_DEVICE_NAME` | `Airling Device` | Name shown during local discovery |
| `AIRLING_TLS_CERT` | unset | PEM certificate path for a supplied TLS certificate |
| `AIRLING_TLS_KEY` | unset | PEM private key path matching the certificate |
| `AIRLING_TLS_AUTO` | `true` on LAN bindings | Automatically provision persistent self-signed TLS; set `false` to disable |

## HTTPS and certificate trust

LAN bindings use HTTPS/WSS by default. The server automatically provisions a self-signed certificate and private key under:

```text
<AIRLING_STORAGE_DIR>/
  tls/
    server-cert.pem
    server-key.pem
```

The certificate is reused across restarts and includes the host's active network IP addresses as IP Subject Alternative Names (SANs). TLS 1.2 is the minimum. The private key must remain on the host and must never be committed, copied to clients, or shared.

For standalone diagnostics, the public certificate can be inspected with:

```sh
cat <AIRLING_STORAGE_DIR>/tls/server-cert.pem
```

To use an operator-supplied certificate, configure both `AIRLING_TLS_CERT` and `AIRLING_TLS_KEY`:

```sh
AIRLING_HOST=0.0.0.0 \
AIRLING_TLS_CERT=/secure/path/server-cert.pem \
AIRLING_TLS_KEY=/secure/path/server-key.pem \
pnpm --filter @airling/server start
```

The certificate must be trusted by each client and its SAN must match the exact IP address or hostname used by the client. A DNS SAN for a different hostname does not validate an IP connection. Do not disable certificate validation or use an insecure TLS mode.

Set `AIRLING_TLS_AUTO=false` to disable automatic TLS provisioning for isolated development. Without a supplied certificate or automatic LAN TLS, the server may use HTTP; HTTP is unencrypted and must not be used for pairing or bearer-token traffic over an untrusted network. The Windows secure pairing flow requires HTTPS.

The Windows desktop host manages certificate provisioning and QR generation internally. The Android app scans the host QR, verifies the advertised certificate fingerprint against the QR payload, and pins the exact certificate while retaining normal hostname/IP SAN validation. The QR contains public certificate material only; it never contains the private key.

## Pairing and session lifecycle

Pairing is designed to happen once per Android installation:

1. The host calls `POST /api/pairing/start` through loopback. Remote clients cannot initiate pairing.
2. The server creates a six-digit code valid for two minutes.
3. The client submits the code to `POST /api/pairing/claim` over HTTPS.
4. The server returns a random 256-bit bearer token. The code is single-use and claim attempts are rate-limited to five per source IP per minute.
5. The server stores only the token's SHA-256 digest in `sessions.json`; it never stores the raw bearer token.
6. Android encrypts the bearer token, pinned certificate, host identity and connection information using AES-GCM with a non-exportable Android Keystore key.

The server-side token digest survives server restarts. Android restores the saved session on subsequent launches, first trying the last known host address and then rediscovering the same mDNS service if the address changes. A new QR is normally needed only after pairing is revoked, app data is cleared, or the app is reinstalled.

A paired token can be revoked by sending `POST /api/pairing/revoke` with that token in the Authorization header. A revoked Android session is cleared when the app receives the unauthorized response and the user must pair again.

The standalone pairing helper is available for server development:

```sh
pnpm --filter @airling/server pairing:start
```

It requests a one-time code through the loopback-only host endpoint. In normal desktop use, the Windows host panel creates the QR and code automatically; users do not need this CLI command.

## HTTP and WebSocket API

| Endpoint | Access | Purpose |
| --- | --- | --- |
| `GET /health` | Local/server status | Health and protocol version |
| `POST /api/pairing/start` | Loopback only | Create a short-lived pairing code |
| `POST /api/pairing/claim` | Pairing code | Claim the one-time code and receive a bearer token |
| `POST /api/pairing/revoke` | Authenticated | Revoke the calling bearer token |
| `GET /api/transfers` | Authenticated | List available transfers and metadata |
| `POST /api/transfers` | Authenticated | Stream an upload and validate size and SHA-256 |
| `GET /api/transfers/:id` | Authenticated | Stream a stored transfer download |
| `POST /api/host/discovery` | Loopback only | Enable/disable mDNS advertisement; accepts `{ "enabled": boolean }` |
| `POST /api/host/shutdown` | Loopback only | Request graceful shutdown |
| `/api/events` | Authenticated WebSocket | Remote client event stream |
| `/api/host/events` | Loopback-only WebSocket | Local Windows host event stream |

Remote WebSocket clients must connect using `wss://` when TLS is enabled and offer the `airling` and `bearer.<token>` subprotocols. Bearer tokens must never be placed in URL query parameters.

The server emits:
- `connection.ready` after a successful authenticated WebSocket handshake.
- `transfer.created` after an uploaded file has been stored and verified.

Events include `protocolVersion` and `occurredAt`; transfer events also include transfer metadata. The loopback-only host event stream allows the Windows desktop UI to animate an arrival when Android uploads directly to the PC. It is not exposed as a remote LAN endpoint.

Upload requests include these headers:

- `x-airling-file-name`
- `x-airling-file-size`
- `x-airling-sha256`

The server streams request and response bodies instead of buffering complete files. The default maximum accepted file size is 2 GiB. The server verifies the declared size and SHA-256 before announcing a transfer as available.

## mDNS discovery

When enabled on a non-loopback interface, the server advertises `_airling._tcp.local`. The advertisement includes protocol version, transport scheme and API paths. The Windows desktop app can toggle visibility through the loopback-only host-control endpoint without restarting the server.

mDNS is a discovery mechanism only. TXT records and service names are not trusted as proof of identity. Clients must validate the scanned/pinned TLS certificate and complete pairing before using authenticated endpoints.

## Storage

The storage directory contains transfer files and server-managed metadata, including:

- Transfer metadata in `transfers.json`.
- SHA-256 digests for paired bearer tokens in `sessions.json`.
- TLS certificate and private key in `tls/` when automatic provisioning is enabled.
- Transfer payloads in the transfer storage area.

The Windows desktop app places this directory under its persistent Tauri application data directory. The embedded service log is maintained by the Windows host as `server.log` in that application data directory. Do not delete the storage directory while the app is running. Removing it deletes local transfer data and server-side pairing records and causes TLS material to be provisioned again.

## Development and tests

Run the server test suite:

```sh
pnpm --filter @airling/server test
```

The tests cover server-side behavior such as transfer validation, persistent paired-token authorization across server restarts, and token revocation. GitHub Actions also runs the server tests as part of repository CI.

## Current limitations

- Self-signed certificate renewal and rotation do not yet have a dedicated user-facing workflow.
- Token revocation is available through the API, but a user-facing paired-device management screen is not implemented.
- Storage quotas and transfer expiry/cleanup policies are not implemented.
- Android live event delivery requires the transfer screen/activity to be active; background delivery after the app is fully stopped is a future milestone.
- LAN behavior still needs broad real-device validation across Windows firewall profiles, Wi-Fi access points, sleep/resume and multiple devices.
