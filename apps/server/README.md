# Airling Local Server

The local server provides streaming file transfer, one-time pairing, authenticated WebSocket events, persistent transfer metadata, and optional mDNS advertisement.

## Requirements

- Node.js 22 or newer

## Run

```sh
pnpm --filter @airling/server start
```

The server listens on `127.0.0.1:4318` by default. To expose it on a trusted local network, set `AIRLING_HOST=0.0.0.0`.

## Transport encryption

TLS is enabled when both `AIRLING_TLS_CERT` and `AIRLING_TLS_KEY` point to a PEM certificate and private key. The server then uses HTTPS/WSS and advertises `scheme=https` through mDNS. TLS 1.2 is the minimum.

Example (paths are illustrative):

```sh
AIRLING_HOST=0.0.0.0 \
AIRLING_TLS_CERT=/secure/path/server-cert.pem \
AIRLING_TLS_KEY=/secure/path/server-key.pem \
pnpm --filter @airling/server start
```

Use a certificate whose issuing CA is trusted by every client and whose Subject Alternative Name (SAN) matches the exact IP address or hostname clients use. For example, if discovery returns 192.168.1.20 and the client connects to that IP, the certificate needs an IP SAN for 192.168.1.20. A DNS SAN for a different hostname is not sufficient. A self-signed certificate is not automatically trusted. Do not disable certificate validation or use an insecure TLS mode. Windows pairing refuses plain HTTP. Protect the private key and never commit it to the repository.

Without both TLS variables, the server falls back to HTTP. HTTP is not encrypted and must only be used on a trusted test network.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `AIRLING_HOST` | `127.0.0.1` | Interface to bind |
| `AIRLING_PORT` | `4318` | Server port |
| `AIRLING_STORAGE_DIR` | OS temporary directory + `airling-transfers` | Transfer storage |
| `AIRLING_MAX_FILE_SIZE` | `2147483648` | Maximum file size in bytes |
| `AIRLING_MDNS` | `true` | Enable mDNS on non-loopback bindings |
| `AIRLING_DEVICE_NAME` | `Airling Device` | Visible device name |
| `AIRLING_TLS_CERT` | unset | PEM certificate path |
| `AIRLING_TLS_KEY` | unset | PEM private key path |

## Pairing

1. The host invokes `POST /api/pairing/start` locally (loopback only).
2. The server returns a six-digit code valid for two minutes.
3. The client sends it to `POST /api/pairing/claim`.
4. The response contains a random bearer token.

Codes are single-use; claim attempts are limited to five per source IP per minute. Tokens are in-memory and expire when the server restarts.

## API

- `GET /health`: server status and protocol version.
- `POST /api/pairing/start`: host-only pairing initiation.
- `POST /api/pairing/claim`: one-time code claim.
- `POST /api/transfers`: authenticated streaming upload with size and SHA-256 validation.
- `GET /api/transfers/:id`: authenticated streaming download.
- `/api/events`: authenticated WebSocket events; use `wss://` when TLS is enabled.

Upload requests include `x-airling-file-name`, `x-airling-file-size`, and `x-airling-sha256` headers.

## Discovery

The server advertises `_airling._tcp.local` on non-loopback bindings. TXT metadata includes protocol version, transport scheme, and API paths. Discovery is not authentication; clients must still validate the server's TLS certificate and pair.

## Limitations

- No certificate provisioning or rotation workflow yet.
- The Windows client uses the operating system's trusted certificate roots; locally self-signed certificates need an explicit trusted CA installation.
- WebSocket client integration and Android native discovery are pending.
- No device revocation UI, storage quota, or transfer expiry policy.

Run server tests with `pnpm --filter @airling/server test`.
