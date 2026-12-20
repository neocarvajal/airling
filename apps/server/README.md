# Airling Local Server

The local server provides an HTTP streaming transport, one-time device pairing, authenticated WebSocket events, and a persistent transfer index. The HTTP server uses Node.js built-ins; WebSocket support is provided by the `ws` package.

## Requirements

- Node.js 22 or newer

## Run

```sh
pnpm --filter @airling/server start
```

The server listens on `127.0.0.1:4318` by default. To expose it on a trusted local network, set `AIRLING_HOST=0.0.0.0`. Pairing tokens are bearer credentials. HTTP traffic is not encrypted in this milestone, so do not use this over untrusted networks.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `AIRLING_HOST` | `127.0.0.1` | Interface to bind |
| `AIRLING_PORT` | `4318` | HTTP port |
| `AIRLING_STORAGE_DIR` | OS temporary directory + `airling-transfers` | Transfer and index storage |
| `AIRLING_MAX_FILE_SIZE` | `2147483648` | Maximum file size in bytes |
| `AIRLING_MDNS` | `true` | Enable mDNS advertisement when bound to a non-loopback interface |
| `AIRLING_DEVICE_NAME` | `Airling Device` | Name shown during local network discovery |

## Pairing

1. The host application calls `POST /api/pairing/start` from the same machine as the server (loopback requests only).
2. The server returns a six-digit code that expires after two minutes.
3. The second device sends it to `POST /api/pairing/claim` as JSON: `{"code":"123456"}`.
4. The response contains a random bearer token. Send it as `Authorization: Bearer <token>` for transfer requests.

Pairing codes are single-use and expire after two minutes. Pairing initiation is restricted to the host machine, and claim attempts are limited to five per source address per minute. Tokens are held in memory and become invalid when the server restarts. A production pairing flow still needs a user-confirmed device identity and device revocation.

## HTTP API

### Health

`GET /health` returns the server status and protocol version. It does not require authentication.

### Upload

`POST /api/transfers` requires a bearer token. Send raw file bytes as the request body with:

- `x-airling-file-name`: file name (1–255 characters; path separators are rejected)
- `x-airling-file-size`: expected byte count
- `x-airling-sha256`: expected SHA-256 hex digest
- `content-length`: recommended; when present it must match the declared size

The server streams the request to disk, calculates SHA-256 while receiving it, and only publishes the transfer after size and digest verification.

### Download

`GET /api/transfers/:id` requires a bearer token and streams the file to the client.

## Local network discovery

When the server is bound to a non-loopback interface, it advertises an mDNS service named `_airling._tcp.local`. Devices on the same multicast-enabled LAN can discover the host and port without entering an IP address. The service TXT record includes the protocol version and the HTTP and WebSocket endpoint paths; it does not include pairing codes or bearer tokens.

Set `AIRLING_MDNS=false` to disable advertising, or set `AIRLING_DEVICE_NAME` to choose the visible device name. The default loopback-only server does not advertise itself.

## Real-time events

Connect to `ws://<host>:4318/api/events` using the WebSocket subprotocols `airling` and `bearer.<token>`. The token is sent during the WebSocket handshake and is not placed in the URL.

The server emits JSON events:

- `connection.ready` when the authenticated socket is accepted.
- `transfer.created` after an upload has passed size and SHA-256 checks and its metadata has been persisted.

The shared TypeScript package defines the `ServerEvent` union. The WebSocket connection is currently server-to-client; no client commands are accepted over it.

## Persistence and limitations

Transfer metadata is stored in `transfers.json` inside the storage directory and reloaded on startup. The file content and index are kept separate; incomplete uploads are not registered. Orphaned files and old transfers are not automatically removed yet.

- No TLS: bearer tokens and file contents are unencrypted on the network.
- No device revocation UI.
- Pairing tokens are in-memory and expire on server restart.
- Discovery depends on multicast being available on the local network; some guest Wi-Fi networks isolate devices.
- No storage quota or transfer expiry policy.

Run tests with `pnpm --filter @airling/server test`.
