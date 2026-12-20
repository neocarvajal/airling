import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

const protocolVersion = "1";
const host = process.env.AIRLING_HOST ?? "127.0.0.1";
const port = Number(process.env.AIRLING_PORT ?? 4318);
const storageDirectory = process.env.AIRLING_STORAGE_DIR ?? join(tmpdir(), "airling-transfers");
const maxFileSize = Number(process.env.AIRLING_MAX_FILE_SIZE ?? 2 * 1024 * 1024 * 1024);
const transfers = new Map();

function sendJson(response, status, body) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  response.end(JSON.stringify(body));
}

function safeFileName(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 255) return null;
  if (/[\\/\u0000-\u001f\u007f]/u.test(value) || value === "." || value === "..") return null;
  return value;
}

function parseSize(value) {
  if (!/^(0|[1-9]\d*)$/u.test(value ?? "")) return null;
  const size = Number(value);
  return Number.isSafeInteger(size) ? size : null;
}

async function receiveTransfer(request, response) {
  const fileName = safeFileName(request.headers["x-airling-file-name"]);
  const expectedSize = parseSize(request.headers["x-airling-file-size"]);
  const expectedHash = request.headers["x-airling-sha256"];

  if (!fileName || expectedSize === null || !/^[a-f\d]{64}$/iu.test(expectedHash ?? "")) {
    sendJson(response, 400, { error: { code: "INVALID_METADATA", message: "Valid file name, size, and SHA-256 headers are required." } });
    request.resume();
    return;
  }
  if (expectedSize > maxFileSize) {
    sendJson(response, 413, { error: { code: "FILE_TOO_LARGE", message: "The file exceeds the configured transfer limit." } });
    request.resume();
    return;
  }
  if (request.headers["content-length"] && Number(request.headers["content-length"]) !== expectedSize) {
    sendJson(response, 400, { error: { code: "SIZE_MISMATCH", message: "Content-Length does not match the declared file size." } });
    request.resume();
    return;
  }

  await mkdir(storageDirectory, { recursive: true });
  const id = randomUUID();
  const temporaryPath = join(storageDirectory, `${id}.part`);
  const finalPath = join(storageDirectory, id);
  const hash = createHash("sha256");
  let receivedSize = 0;

  const meter = new Transform({
    transform(chunk, encoding, callback) {
      receivedSize += chunk.length;
      if (receivedSize > expectedSize || receivedSize > maxFileSize) {
        callback(Object.assign(new Error("Upload exceeded declared size."), { code: "SIZE_MISMATCH" }));
        return;
      }
      hash.update(chunk);
      callback(null, chunk);
    }
  });

  try {
    await pipeline(request, meter, createWriteStream(temporaryPath, { flags: "wx" }));
    const actualHash = hash.digest("hex");
    if (receivedSize !== expectedSize) throw Object.assign(new Error("Upload size did not match metadata."), { code: "SIZE_MISMATCH" });
    if (actualHash !== expectedHash.toLowerCase()) throw Object.assign(new Error("SHA-256 verification failed."), { code: "HASH_MISMATCH" });

    await rename(temporaryPath, finalPath);
    const transfer = {
      id,
      fileName,
      size: receivedSize,
      sha256: actualHash,
      createdAt: new Date().toISOString(),
      path: finalPath
    };
    transfers.set(id, transfer);
    sendJson(response, 201, {
      protocolVersion,
      transfer: {
        id: transfer.id,
        fileName: transfer.fileName,
        size: transfer.size,
        sha256: transfer.sha256,
        createdAt: transfer.createdAt
      }
    });
  } catch (error) {
    await rm(temporaryPath, { force: true });
    const code = error.code === "HASH_MISMATCH" ? "HASH_MISMATCH" : error.code === "SIZE_MISMATCH" ? "SIZE_MISMATCH" : "UPLOAD_FAILED";
    if (!response.headersSent) {
      sendJson(response, code === "UPLOAD_FAILED" ? 500 : 400, { error: { code, message: error.message } });
    }
  }
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);

    if (request.method === "GET" && url.pathname === "/health") {
      sendJson(response, 200, { status: "ok", protocolVersion });
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/transfers") {
      await receiveTransfer(request, response);
      return;
    }

    const match = request.method === "GET" && url.pathname.match(/^\/api\/transfers\/([0-9a-f-]{36})$/iu);
    if (match) {
      const transfer = transfers.get(match[1]);
      if (!transfer) {
        sendJson(response, 404, { error: { code: "TRANSFER_NOT_FOUND", message: "Transfer not found in this server session." } });
        return;
      }
      const fileInfo = await stat(transfer.path);
      response.writeHead(200, {
        "content-length": fileInfo.size,
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(transfer.fileName)}`,
        "x-airling-sha256": transfer.sha256,
        "cache-control": "no-store"
      });
      const { createReadStream } = await import("node:fs");
      await pipeline(createReadStream(transfer.path), response);
      return;
    }

    sendJson(response, 404, { error: { code: "NOT_FOUND", message: "Route not found." } });
  } catch (error) {
    if (!response.headersSent) sendJson(response, 500, { error: { code: "INTERNAL_ERROR", message: "The server could not complete the request." } });
    else response.destroy(error);
  }
});

server.listen(port, host, () => {
  process.stdout.write(`Airling server listening on http://${host}:${port}\n`);
});

function shutdown() {
  server.close(() => process.exit(0));
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
