# Airling Local Server

The local server provides streaming file transfer, one-time pairing, authenticated WebSocket events, persistent transfer metadata, and controllable mDNS advertisement. Normal desktop users do not run this service manually: the Windows app bundles and manages it.

## Requirements

- Node.js 22 or newer

## Standalone development

The following commands are for developing or testing the server independently. They are not part of the normal desktop workflow; the Windows app starts and configures its bundled service automatically.

```sh
pnpm --filter @airling/server start
```

The standalone server listens on `127.0.0.1:4318` by default. To expose it on a trusted local network, set `AIRLING_HOST=0.0.0.0`.

## Transport encryption

When the server binds to a LAN interface (for example, `AIRLING_HOST=0.0.0.0`), Airling automatically creates and persists a self-signed TLS certificate and private key under `<AIRLING_STORAGE_DIR>/tls/`. The server then uses HTTPS/WSS and advertises `scheme=https` through mDNS. TLS 1.2 is the minimum. The certificate includes the host's active network IP addresses as IP SANs and is reused on restart.

The startup log prints the certificate path and SHA-256 fingerprint. To display the public certificate for a trusted transfer, run `cat <AIRLING_STORAGE_DIR>/tls/server-cert.pem` on the host (never copy `server-key.pem`). For standalone development only, `pnpm --filter @airling/server pairing:start` creates a one-time code through the loopback-only pairing endpoint. In the desktop app, the host panel creates this code internally. In the Windows pairing screen, paste the PEM contents; Windows then trusts that exact certificate for the pairing request and still verifies the certificate's SAN against the discovered IP. Never send the private key. The self-signed certificate is not trusted merely because mDNS advertises the device.

To disable automatic TLS provisioning for a LAN development server, set `AIRLING_TLS_AUTO=false`. To supply an existing certificate, set both `AIRLING_TLS_CERT` and `AIRLING_TLS_KEY`.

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
| `AIRLING_TLS_AUTO` | `true` on LAN bindings | Automatically provision a persistent self-signed certificate; set `false` to disable |

## Pairing

1. The host invokes `POST /api/pairing/start` locally (loopback only).
2. The server returns a six-digit code valid for two minutes.
3. The client sends it to `POST /api/pairing/claim`.
4. The response contains a random bearer token.

Codes are single-use; claim attempts are limited to five per source IP per minute. Bearer tokens are random 256-bit credentials. The server persists only their SHA-256 digests in `sessions.json`, never the raw tokens, so paired devices remain authorized after a server restart. `POST /api/pairing/revoke` revokes the token supplied in the Authorization header.

## API

- `GET /health`: server status and protocol version.
- `POST /api/pairing/start`: host-only pairing initiation.
- `POST /api/host/discovery`: loopback-only mDNS visibility control; accepts `{ "enabled": boolean }`.
- `POST /api/host/shutdown`: loopback-only graceful shutdown request.
- `POST /api/pairing/claim`: one-time code claim; returns a bearer token whose digest is persisted.
- `POST /api/pairing/revoke`: revoke the calling paired-device token.
- `GET /api/transfers`: authenticated list of available transfers and their metadata.
- `POST /api/transfers`: authenticated streaming upload with size and SHA-256 validation.
- `GET /api/transfers/:id`: authenticated streaming download.
- `/api/events`: authenticated WebSocket events; use `wss://` when TLS is enabled. The client must offer the `airling` and `bearer.<token>` WebSocket subprotocols; never put the bearer token in the URL.

The server emits `connection.ready` after a successful handshake and `transfer.created` after a file has been stored and verified. Both events include `protocolVersion` and `occurredAt`; transfer events also include transfer metadata.

Upload requests include `x-airling-file-name`, `x-airling-file-size`, and `x-airling-sha256` headers.

## Discovery

The server advertises `_airling._tcp.local` on non-loopback bindings when discovery is enabled. The desktop app can toggle this advertisement through the loopback-only host-control endpoint without restarting the service. TXT metadata includes protocol version, transport scheme, and API paths. Discovery is not authentication; clients must still validate the server's TLS certificate and pair.

## Limitations

- LAN hosts automatically provision and persist a self-signed certificate and private key. A user-facing certificate renewal and rotation workflow is not implemented yet.
- The Windows pairing flow accepts the host's public PEM certificate as an explicit trust anchor; the certificate must be transferred through a trusted out-of-band channel.
- The Windows authenticated WebSocket client compiles in CI, but its handshake and reconnect behavior still require validation against a live host. Android native discovery remains pending.
- Token revocation is available through the API, but a user-facing paired-device management/revocation screen is not implemented yet.
- No storage quota or transfer expiry policy.

Run server tests with `pnpm --filter @airling/server test`.
