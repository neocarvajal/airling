# Airling Local Server

The first server milestone provides a small HTTP streaming transport using only Node.js built-ins.

## Requirements

- Node.js 22 or newer

## Run

```sh
pnpm --filter @airling/server start
```

The server listens on `127.0.0.1:4318` by default. To expose it on a local network, set `AIRLING_HOST=0.0.0.0`. Do this only on a trusted network: device pairing, request authentication, and encrypted transport have not been implemented yet.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `AIRLING_HOST` | `127.0.0.1` | Interface to bind |
| `AIRLING_PORT` | `4318` | HTTP port |
| `AIRLING_STORAGE_DIR` | OS temporary directory + `airling-transfers` | Transfer storage |
| `AIRLING_MAX_FILE_SIZE` | `2147483648` | Maximum file size in bytes |

## HTTP API

### Health

`GET /health`

Returns the server status and protocol version.

### Upload

`POST /api/transfers`

Send the raw file bytes as the request body with these headers:

- `x-airling-file-name`: file name (1–255 characters; path separators are rejected)
- `x-airling-file-size`: expected byte count
- `x-airling-sha256`: expected lowercase or uppercase SHA-256 hex digest
- `content-length`: recommended; when present it must match the declared size

The server streams the request to disk, calculates SHA-256 while receiving it, and only publishes the transfer after size and digest verification. The response contains the transfer ID and metadata.

### Download

`GET /api/transfers/:id`

Streams a previously uploaded file back to the client. Transfer metadata is currently held in memory, so IDs stop resolving when the server restarts. Files are stored on disk and are not automatically cleaned up yet.

## Current limitations

- No pairing, authentication, TLS, or authorization.
- No discovery (mDNS) or WebSocket events.
- Transfer metadata is not persistent across restarts.
- No expiry or storage quota management.
- The server is not yet safe to expose to untrusted networks.

Run tests with `pnpm --filter @airling/server test`.
