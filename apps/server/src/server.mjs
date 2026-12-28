import { createHash, createPrivateKey, randomBytes, randomInt, randomUUID, X509Certificate } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { tmpdir, networkInterfaces } from "node:os";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { WebSocketServer, WebSocket } from "ws";
import { Bonjour } from "bonjour-service";
import selfsigned from "selfsigned";

const protocolVersion = "1";
let tlsCertPath = process.env.AIRLING_TLS_CERT;
let tlsKeyPath = process.env.AIRLING_TLS_KEY;
if (Boolean(tlsCertPath) !== Boolean(tlsKeyPath)) {
  throw new Error("AIRLING_TLS_CERT and AIRLING_TLS_KEY must be configured together.");
}
const host = process.env.AIRLING_HOST ?? "127.0.0.1";
const port = Number(process.env.AIRLING_PORT ?? 4318);
const storageDirectory = process.env.AIRLING_STORAGE_DIR ?? join(tmpdir(), "airling-transfers");
const maxFileSize = Number(process.env.AIRLING_MAX_FILE_SIZE ?? 2 * 1024 * 1024 * 1024);
const pairingCodeTtlMs = 3 * 60 * 1000;
const transfers = new Map();
const sessions = new Set();
const pairingCodes = new Map();
const pairingAttempts = new Map();
const webSocketServer = new WebSocketServer({ noServer: true, maxPayload: 1024 });
const connectedSockets = new Set();
const hostSockets = new Set();
let pendingHostClipboardEvent = null;
let mdnsEnabled = process.env.AIRLING_MDNS !== "false";
const serviceName = process.env.AIRLING_DEVICE_NAME ?? "Airling Device";
const isLanBinding = host !== "127.0.0.1" && host !== "::1" && host !== "localhost";
const bonjour = isLanBinding ? new Bonjour({}, (error) => {
  process.stderr.write("Airling mDNS error: " + error.message + "\n");
}) : null;
let advertisedService = null;

function publishMdnsService() {
  if (!bonjour || advertisedService) return;
  advertisedService = bonjour.publish({
    name: serviceName, type: "airling", protocol: "tcp", port,
    txt: { protocolVersion, scheme: tlsCertPath ? "https" : "http", httpPath: "/api/transfers", eventsPath: "/api/events" }
  });
  process.stdout.write("Airling mDNS service advertised as _airling._tcp.local\n");
}

async function setMdnsEnabled(enabled) {
  if (!bonjour && enabled) throw new Error("Local network discovery is unavailable for this host.");
  if (enabled === mdnsEnabled) return;
  if (enabled) {
    mdnsEnabled = true;
    publishMdnsService();
    return;
  }
  mdnsEnabled = false;
  if (bonjour && advertisedService) {
    await new Promise((resolve) => bonjour.unpublishAll(resolve));
    advertisedService = null;
  }
}
const metadataPath = join(storageDirectory, "transfers.json");
const sessionsPath = join(storageDirectory, "sessions.json");

function currentTlsAddresses() {
  const addresses = new Set(["127.0.0.1", "::1"]);
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (!entry.internal) addresses.add(entry.address.split("%")[0]);
    }
  }
  return addresses;
}

function isTlsCertificateCurrent(certificatePem, privateKeyPem, addresses) {
  try {
    const certificate = new X509Certificate(certificatePem);
    const privateKey = createPrivateKey(privateKeyPem);
    if (!certificate.checkPrivateKey(privateKey)) return false;
    if (Date.parse(certificate.validTo) <= Date.now()) return false;
    if (!certificate.checkHost("localhost")) return false;
    return [...addresses].every((address) => Boolean(certificate.checkIP(address)));
  } catch {
    return false;
  }
}

async function provisionTlsCertificate() {
  if (tlsCertPath || tlsKeyPath || process.env.AIRLING_TLS_AUTO === "false") return;
  const isLanHost = host !== "127.0.0.1" && host !== "::1" && host !== "localhost";
  if (!isLanHost) return;

  const tlsDirectory = join(storageDirectory, "tls");
  await mkdir(tlsDirectory, { recursive: true, mode: 0o700 });
  tlsCertPath = join(tlsDirectory, "server-cert.pem");
  tlsKeyPath = join(tlsDirectory, "server-key.pem");

  const addresses = currentTlsAddresses();
  try {
    const [certificate, privateKey] = await Promise.all([
      readFile(tlsCertPath, "utf8"),
      readFile(tlsKeyPath, "utf8")
    ]);
    if (isTlsCertificateCurrent(certificate, privateKey, addresses)) {
      const parsed = new X509Certificate(certificate);
      const fingerprint = createHash("sha256").update(parsed.raw).digest("hex").match(/.{2}/gu).join(":").toUpperCase();
      process.stdout.write(`Airling TLS certificate: ${tlsCertPath}\n`);
      process.stdout.write(`Airling TLS SHA-256 fingerprint: ${fingerprint}\n`);
      return;
    }
    process.stdout.write("Airling TLS certificate is expired, mismatched, or missing a current network address; renewing it.\n");
  } catch (error) {
    if (error.code !== "ENOENT") {
      process.stderr.write(`Airling TLS certificate could not be reused; renewing it: ${error.message}\n`);
    }
  }

  const altNames = [...addresses].map((address) => ({ type: 7, ip: address }));
  altNames.push({ type: 2, value: "localhost" });
  const generated = await selfsigned.generate(
    [{ name: "commonName", value: "Airling Local Device" }],
    {
      keyType: "ec",
      curve: "P-256",
      algorithm: "sha256",
      notAfterDate: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      extensions: [
        { name: "basicConstraints", cA: true, pathLenConstraint: 0, critical: true },
        { name: "keyUsage", digitalSignature: true, keyEncipherment: true, keyCertSign: true, critical: true },
        { name: "extKeyUsage", serverAuth: true },
        { name: "subjectAltName", altNames }
      ]
    }
  );

  // Write both files to temporary paths first. If the process is interrupted,
  // the next startup detects the incomplete/mismatched pair and renews it.
  const temporaryCertPath = `${tlsCertPath}.${process.pid}.tmp`;
  const temporaryKeyPath = `${tlsKeyPath}.${process.pid}.tmp`;
  await writeFile(temporaryCertPath, generated.cert, { mode: 0o644 });
  await writeFile(temporaryKeyPath, generated.private, { mode: 0o600 });
  await rename(temporaryKeyPath, tlsKeyPath);
  await rename(temporaryCertPath, tlsCertPath);

  const parsed = new X509Certificate(generated.cert);
  const fingerprint = createHash("sha256").update(parsed.raw).digest("hex").match(/.{2}/gu).join(":").toUpperCase();
  process.stdout.write(`Airling TLS certificate: ${tlsCertPath}\n`);
  process.stdout.write(`Airling TLS SHA-256 fingerprint: ${fingerprint}\n`);
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  response.end(JSON.stringify(body));
}

function decodeFileName(request) {
  const encoded = request.headers["x-airling-file-name-utf8"];
  if (typeof encoded === "string") {
    if (!/^(?:[a-f\d]{2}){1,1020}$/iu.test(encoded)) return null;
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(encoded, "hex"));
    } catch {
      return null;
    }
  }
  return request.headers["x-airling-file-name"];
}

function safeFileName(value) {
  if (typeof value !== "string" || value.length === 0 || Buffer.byteLength(value, "utf8") > 255) return null;
  if (/[\\/\u0000-\u001f\u007f]/u.test(value) || value === "." || value === "..") return null;
  return value;
}

function parseSize(value) {
  if (!/^(0|[1-9]\d*)$/u.test(value ?? "")) return null;
  const size = Number(value);
  return Number.isSafeInteger(size) ? size : null;
}

function tokenDigest(token) {
  return createHash("sha256").update(token).digest("hex");
}

function isAuthorized(request) {
  const header = request.headers.authorization ?? "";
  if (!header.startsWith("Bearer ")) return false;
  const token = header.slice(7);
  if (!/^[A-Za-z0-9_-]{40,64}$/u.test(token)) return false;
  return sessions.has(tokenDigest(token));
}

async function persistSessions() {
  const temporaryPath = sessionsPath + ".tmp";
  await writeFile(temporaryPath, JSON.stringify([...sessions]), { mode: 0o600 });
  await rename(temporaryPath, sessionsPath);
}

async function loadSessions() {
  try {
    const records = JSON.parse(await readFile(sessionsPath, "utf8"));
    if (!Array.isArray(records)) throw new Error("Invalid session registry.");
    for (const digest of records) {
      if (typeof digest === "string" && /^[a-f0-9]{64}$/iu.test(digest)) sessions.add(digest);
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

let transferPersistenceQueue = Promise.resolve();

async function persistTransfers() {
  // Concurrent uploads must never write the same temporary index file at once.
  // Snapshot the map inside the queue so each commit includes prior successful
  // uploads as well as any transfers accepted while this write was waiting.
  const persist = async () => {
    const records = [...transfers.values()].map(({ id, fileName, size, sha256, createdAt }) => ({
      id, fileName, size, sha256, createdAt
    }));
    const temporaryPath = `${metadataPath}.tmp`;
    await writeFile(temporaryPath, JSON.stringify(records, null, 2), { mode: 0o600 });
    await rename(temporaryPath, metadataPath);
  };
  const operation = transferPersistenceQueue.then(persist, persist);
  transferPersistenceQueue = operation.catch(() => {});
  return operation;
}

async function loadTransfers() {
  await mkdir(storageDirectory, { recursive: true });
  // A forced shutdown can leave an incomplete upload behind. Only remove
  // UUID-named staging files; committed transfer blobs are never touched.
  for (const entry of await readdir(storageDirectory, { withFileTypes: true })) {
    if (entry.isFile() && /^[0-9a-f-]{36}\.part$/iu.test(entry.name)) {
      await rm(join(storageDirectory, entry.name), { force: true });
    }
  }
  try {
    const records = JSON.parse(await readFile(metadataPath, "utf8"));
    if (!Array.isArray(records)) throw new Error("Invalid transfer index.");
    for (const item of records) {
      if (
        typeof item.id !== "string" ||
        !/^[0-9a-f-]{36}$/iu.test(item.id) ||
        !safeFileName(item.fileName) ||
        !Number.isSafeInteger(item.size) ||
        item.size < 0 ||
        !/^[a-f\d]{64}$/iu.test(item.sha256) ||
        typeof item.createdAt !== "string"
      ) continue;
      const path = join(storageDirectory, item.id);
      try {
        const file = await stat(path);
        if (!file.isFile() || file.size !== item.size) continue;
      } catch {
        continue;
      }
      transfers.set(item.id, { ...item, path });
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  // A crash after moving a verified upload into place but before updating
  // transfers.json can leave an unreferenced UUID blob. Keep only blobs that
  // were successfully restored into the transfer index.
  for (const entry of await readdir(storageDirectory, { withFileTypes: true })) {
    if (entry.isFile() && /^[0-9a-f-]{36}$/iu.test(entry.name) && !transfers.has(entry.name)) {
      await rm(join(storageDirectory, entry.name), { force: true });
    }
  }
}

async function readJson(request, maxBytes = 4096) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body, "utf8") > maxBytes) throw Object.assign(new Error("Request body is too large."), { status: 413 });
  }
  try {
    return JSON.parse(body);
  } catch {
    throw Object.assign(new Error("A valid JSON body is required."), { status: 400 });
  }
}

function isLoopbackAddress(address = "") {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function startPairing(response) {
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const expiresAtUnixMs = Date.now() + pairingCodeTtlMs;
  pairingCodes.clear();
  pairingCodes.set(createHash("sha256").update(code).digest("hex"), expiresAtUnixMs);
  sendJson(response, 201, {
    code,
    expiresInSeconds: pairingCodeTtlMs / 1000,
    expiresAtUnixMs
  });
}

async function claimPairing(request, response) {
  const address = request.socket.remoteAddress ?? "unknown";
  // The Windows host creates a fresh one-use pairing session for each
  // local upload. Loopback requests are trusted app-to-own-service traffic;
  // keep the brute-force throttle for devices connecting over the LAN.
  if (!isLoopbackAddress(address)) {
    const now = Date.now();
    const recentAttempts = (pairingAttempts.get(address) ?? []).filter((timestamp) => now - timestamp < 60_000);
    if (recentAttempts.length >= 5) {
      sendJson(response, 429, { error: { code: "PAIRING_RATE_LIMITED", message: "Too many pairing attempts. Try again in one minute." } });
      request.resume();
      return;
    }
    recentAttempts.push(now);
    pairingAttempts.set(address, recentAttempts);
  }
  const body = await readJson(request);
  if (typeof body.code !== "string" || !/^\d{6}$/u.test(body.code)) {
    sendJson(response, 400, { error: { code: "INVALID_PAIRING_CODE", message: "A six-digit pairing code is required." } });
    return;
  }
  const codeDigest = createHash("sha256").update(body.code).digest("hex");
  const expiresAt = pairingCodes.get(codeDigest);
  if (!expiresAt || expiresAt < Date.now()) {
    pairingCodes.delete(codeDigest);
    sendJson(response, 401, { error: { code: "PAIRING_CODE_INVALID", message: "The pairing code is invalid or expired." } });
    return;
  }
  pairingCodes.delete(codeDigest);
  const token = randomBytes(32).toString("base64url");
  const digest = tokenDigest(token);
  sessions.add(digest);
  try {
    await persistSessions();
  } catch (error) {
    sessions.delete(digest);
    throw error;
  }
  publishHostEvent("pairing.completed");
  sendJson(response, 200, { token, tokenType: "Bearer" });
}

function publishHostEvent(type, payload = {}) {
  const event = {
    type, protocolVersion, occurredAt: new Date().toISOString(), ...payload
  };
  // Store clipboard delivery before broadcasting it. The host can acknowledge
  // immediately after receiving the WebSocket frame.
  if (type === "clipboard.updated") pendingHostClipboardEvent = event;
  const serialized = JSON.stringify(event);
  let delivered = false;
  for (const socket of hostSockets) {
    if (socket.readyState !== WebSocket.OPEN) continue;
    try {
      socket.send(serialized);
      delivered = true;
    } catch {}
  }
  return { delivered, event };
}

function publishEvent(type, transfer) {
  const event = JSON.stringify({
    type, protocolVersion, occurredAt: new Date().toISOString(),
    transfer: { id: transfer.id, fileName: transfer.fileName, size: transfer.size, sha256: transfer.sha256, createdAt: transfer.createdAt }
  });
  for (const socket of connectedSockets) {
    if (socket.readyState === WebSocket.OPEN) socket.send(event);
  }
  for (const socket of hostSockets) {
    if (socket.readyState === WebSocket.OPEN) socket.send(event);
  }
}

async function receiveTransfer(request, response) {
  const fileName = safeFileName(decodeFileName(request));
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

  const id = randomUUID();
  const temporaryPath = join(storageDirectory, `${id}.part`);
  const finalPath = join(storageDirectory, id);
  const hash = createHash("sha256");
  let receivedSize = 0;
  let lastProgressAt = 0;

  // Notify the desktop as soon as a valid incoming upload starts. The final
  // transfer.created event is intentionally delayed until the file is stored
  // and its SHA-256 has been verified.
  publishHostEvent("transfer.receiving", {
    transfer: { id, fileName, size: expectedSize, receivedBytes: 0 }
  });

  const meter = new Transform({
    transform(chunk, encoding, callback) {
      receivedSize += chunk.length;
      if (receivedSize > expectedSize || receivedSize > maxFileSize) {
        callback(Object.assign(new Error("Upload exceeded declared size."), { code: "SIZE_MISMATCH" }));
        return;
      }
      hash.update(chunk);
      const now = Date.now();
      if (now - lastProgressAt >= 120 || receivedSize === expectedSize) {
        lastProgressAt = now;
        publishHostEvent("transfer.progress", {
          transferId: id, receivedBytes: receivedSize, totalBytes: expectedSize
        });
      }
      callback(null, chunk);
    }
  });

  try {
    await pipeline(request, meter, createWriteStream(temporaryPath, { flags: "wx", mode: 0o600 }));
    const actualHash = hash.digest("hex");
    if (receivedSize !== expectedSize) throw Object.assign(new Error("Upload size did not match metadata."), { code: "SIZE_MISMATCH" });
    if (actualHash !== expectedHash.toLowerCase()) throw Object.assign(new Error("SHA-256 verification failed."), { code: "HASH_MISMATCH" });

    await rename(temporaryPath, finalPath);
    const transfer = {
      id, fileName, size: receivedSize, sha256: actualHash,
      createdAt: new Date().toISOString(), path: finalPath
    };
    transfers.set(id, transfer);
    try {
      await persistTransfers();
    } catch (error) {
      transfers.delete(id);
      await rm(finalPath, { force: true });
      throw error;
    }
    publishEvent("transfer.created", transfer);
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
    publishHostEvent("transfer.failed", { transferId: id, fileName });
    const code = error.code === "HASH_MISMATCH" ? "HASH_MISMATCH" : error.code === "SIZE_MISMATCH" ? "SIZE_MISMATCH" : "UPLOAD_FAILED";
    if (!response.destroyed && !response.writableEnded && !response.headersSent) {
      sendJson(response, code === "UPLOAD_FAILED" ? 500 : 400, { error: { code, message: error.message } });
    }
  }
}

const requestHandler = async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", `${transportScheme}://${request.headers.host ?? "localhost"}`);

    if (request.method === "GET" && url.pathname === "/health") {
      sendJson(response, 200, { status: "ok", protocolVersion });
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/pairing/start") {
      if (!isLoopbackAddress(request.socket.remoteAddress)) {
        sendJson(response, 403, { error: { code: "PAIRING_HOST_ONLY", message: "Pairing must be initiated from the host device." } });
        request.resume();
        return;
      }
      startPairing(response);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/host/shutdown") {
      if (!isLoopbackAddress(request.socket.remoteAddress)) {
        sendJson(response, 403, { error: { code: "HOST_CONTROL_LOCAL_ONLY", message: "Host control is only available on the host device." } });
        request.resume();
        return;
      }
      sendJson(response, 202, { status: "shutting-down" });
      setTimeout(shutdown, 100);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/host/discovery") {
      if (!isLoopbackAddress(request.socket.remoteAddress)) {
        sendJson(response, 403, { error: { code: "HOST_CONTROL_LOCAL_ONLY", message: "Host settings can only be changed on the host device." } });
        request.resume();
        return;
      }
      const body = await readJson(request);
      if (typeof body.enabled !== "boolean") {
        sendJson(response, 400, { error: { code: "INVALID_DISCOVERY_SETTING", message: "The enabled field must be a boolean." } });
        return;
      }
      await setMdnsEnabled(body.enabled);
      sendJson(response, 200, { discoverable: mdnsEnabled });
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/edge-transfer/start") {
      if (!isAuthorized(request)) {
        sendJson(response, 401, { error: { code: "UNAUTHORIZED", message: "A valid paired-device token is required." } });
        request.resume();
        return;
      }
      const body = await readJson(request);
      if (!safeFileName(body.fileName)) {
        sendJson(response, 400, { error: { code: "INVALID_FILE_NAME", message: "A valid file name is required." } });
        return;
      }
      publishHostEvent("edge.transfer.started");
      sendJson(response, 202, { status: "edge-transfer-started", protocolVersion });
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/edge-transfer/update") {
      if (!isAuthorized(request)) {
        sendJson(response, 401, { error: { code: "UNAUTHORIZED", message: "A valid paired-device token is required." } });
        request.resume();
        return;
      }
      const body = await readJson(request);
      const phase = body.phase;
      const side = body.side;
      const y = body.y;
      const progress = body.progress;
      if (!safeFileName(body.fileName) || !["drag", "drop", "cancel"].includes(phase) ||
          !["left", "right"].includes(side) ||
          !Number.isFinite(y) || y < 0 || y > 1 ||
          !Number.isFinite(progress) || progress < 0 || progress > 1) {
        sendJson(response, 400, { error: { code: "INVALID_EDGE_UPDATE", message: "A valid file name, phase, edge side, height, and edge progress are required." } });
        return;
      }
      publishHostEvent("edge.transfer.update", {
        fileName: body.fileName, phase, side, y, progress
      });
      sendJson(response, 202, { status: "edge-transfer-updated", protocolVersion });
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/pairing/claim") {
      await claimPairing(request, response);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/pairing/revoke") {
      if (!isAuthorized(request)) {
        sendJson(response, 401, { error: { code: "UNAUTHORIZED", message: "A valid paired-device token is required." } });
        request.resume();
        return;
      }
      const token = request.headers.authorization.slice(7);
      sessions.delete(tokenDigest(token));
      await persistSessions();
      sendJson(response, 200, { revoked: true });
      return;
    }

    if (url.pathname === "/api/clipboard") {
      if (!isAuthorized(request)) {
        sendJson(response, 401, { error: { code: "UNAUTHORIZED", message: "A valid paired-device token is required." } });
        request.resume();
        return;
      }
      if (request.method !== "POST") {
        sendJson(response, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "Only POST is supported." } });
        request.resume();
        return;
      }
      const body = await readJson(request, 40 * 1024);
      if (typeof body.text !== "string" || body.text.trim().length === 0 ||
          Buffer.byteLength(body.text, "utf8") > 32 * 1024 ||
          /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(body.text)) {
        sendJson(response, 400, { error: { code: "INVALID_CLIPBOARD", message: "Clipboard text must be plain text up to 32 KB." } });
        return;
      }
      const delivery = publishHostEvent("clipboard.updated", {
        text: body.text,
        deliveryId: randomBytes(16).toString("hex")
      });
      sendJson(response, 202, {
        status: delivery.delivered ? "clipboard-delivery-pending" : "clipboard-queued",
        protocolVersion
      });
      return;
    }

    if (url.pathname === "/api/notifications") {
      if (!isAuthorized(request)) {
        sendJson(response, 401, { error: { code: "UNAUTHORIZED", message: "A valid paired-device token is required." } });
        request.resume();
        return;
      }
      if (request.method !== "POST") {
        sendJson(response, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "Only POST is supported." } });
        request.resume();
        return;
      }
      const body = await readJson(request, 12 * 1024);
      const packageName = typeof body.packageName === "string" ? body.packageName.trim() : "";
      const appName = typeof body.appName === "string" ? body.appName.trim() : "";
      const title = typeof body.title === "string" ? body.title.trim() : "";
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!/^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+$/u.test(packageName) ||
          !appName || Buffer.byteLength(appName, "utf8") > 480 ||
          Buffer.byteLength(title, "utf8") > 1600 || Buffer.byteLength(text, "utf8") > 6000 ||
          (!title && !text) ||
          /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(appName + title + text)) {
        sendJson(response, 400, { error: { code: "INVALID_NOTIFICATION", message: "The notification payload is invalid or exceeds its sharing limits." } });
        return;
      }
      const postedAtUnixMs = Number.isSafeInteger(body.postedAtUnixMs) && body.postedAtUnixMs > 0 && body.postedAtUnixMs <= Date.now() + 60_000
        ? body.postedAtUnixMs : Date.now();
      const notification = {
        id: randomUUID(), packageName, appName, title, text, postedAtUnixMs
      };
      publishHostEvent("notification.received", { notification });
      sendJson(response, 202, { status: "notification-forwarded", protocolVersion });
      return;
    }

    if (url.pathname.startsWith("/api/transfers") && !isAuthorized(request)) {
      sendJson(response, 401, { error: { code: "UNAUTHORIZED", message: "A valid paired-device token is required." } });
      request.resume();
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/transfers") {
      const items = [...transfers.values()]
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
        .map(({ id, fileName, size, sha256, createdAt }) => ({
          id, fileName, size, sha256, createdAt
        }));
      sendJson(response, 200, { protocolVersion, transfers: items });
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
        sendJson(response, 404, { error: { code: "TRANSFER_NOT_FOUND", message: "Transfer not found." } });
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
      await pipeline(createReadStream(transfer.path), response);
      return;
    }

    sendJson(response, 404, { error: { code: "NOT_FOUND", message: "Route not found." } });
  } catch (error) {
    if (!response.headersSent) sendJson(response, error.status ?? 500, {
      error: { code: error.status ? "INVALID_REQUEST" : "INTERNAL_ERROR", message: error.status ? error.message : "The server could not complete the request." }
    });
    else response.destroy(error);
  }
};

await mkdir(storageDirectory, { recursive: true });
await provisionTlsCertificate();
const transportScheme = tlsCertPath ? "https" : "http";
const server = tlsCertPath
  ? createHttpsServer({ cert: await readFile(tlsCertPath), key: await readFile(tlsKeyPath), minVersion: "TLSv1.2" }, requestHandler)
  : createServer(requestHandler);

server.on("upgrade", (request, socket, head) => {
  const url = new URL(request.url ?? "/", `${transportScheme}://${request.headers.host ?? "localhost"}`);
  if (url.pathname === "/api/host/events") {
    if (!isLoopbackAddress(request.socket.remoteAddress)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
      hostSockets.add(webSocket);
      webSocket.send(JSON.stringify({ type: "connection.ready", protocolVersion, occurredAt: new Date().toISOString() }));
      if (pendingHostClipboardEvent) {
        try {
          webSocket.send(JSON.stringify(pendingHostClipboardEvent));
        } catch {}
      }
      webSocket.on("message", (raw) => {
        try {
          const acknowledgement = JSON.parse(raw.toString());
          if (acknowledgement.type === "clipboard.applied" &&
              acknowledgement.protocolVersion === protocolVersion &&
              typeof acknowledgement.deliveryId === "string" &&
              pendingHostClipboardEvent?.type === "clipboard.updated" &&
              pendingHostClipboardEvent.deliveryId === acknowledgement.deliveryId) {
            pendingHostClipboardEvent = null;
          }
        } catch {}
      });
      webSocket.on("close", () => hostSockets.delete(webSocket));
      webSocket.on("error", () => hostSockets.delete(webSocket));
    });
    return;
  }
  if (url.pathname !== "/api/events") {
    socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  const protocols = (request.headers["sec-websocket-protocol"] ?? "").split(",").map((value) => value.trim());
  const tokenProtocol = protocols.find((value) => value.startsWith("bearer."));
  const token = tokenProtocol?.slice(7) ?? "";
  const authorized = /^[A-Za-z0-9_-]{40,64}$/u.test(token) && sessions.has(tokenDigest(token));
  if (!authorized || !protocols.includes("airling")) {
    socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  webSocketServer.handleUpgrade(request, socket, head, (webSocket) => webSocketServer.emit("connection", webSocket, request));
});

webSocketServer.on("connection", (socket) => {
  connectedSockets.add(socket);
  socket.send(JSON.stringify({ type: "connection.ready", protocolVersion, occurredAt: new Date().toISOString() }));
  socket.on("close", () => connectedSockets.delete(socket));
  socket.on("error", () => connectedSockets.delete(socket));
});

await loadTransfers();
await loadSessions();
server.listen(port, host, () => {
  process.stdout.write(`Airling server listening on ${transportScheme}://${host}:${port}\n`);
  if (bonjour && mdnsEnabled) publishMdnsService();
});

function shutdown() {
  // Upgraded WebSocket connections are not closed by server.close().
  // Terminate them explicitly so SIGTERM can complete during test and app shutdown.
  for (const socket of connectedSockets) socket.terminate();
  for (const socket of hostSockets) socket.terminate();
  connectedSockets.clear();
  hostSockets.clear();

  const closeServer = () => server.close(() => process.exit(0));
  if (bonjour && advertisedService) {
    bonjour.unpublishAll(() => { bonjour.destroy(); closeServer(); });
    return;
  }
  if (bonjour) bonjour.destroy();
  closeServer();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
