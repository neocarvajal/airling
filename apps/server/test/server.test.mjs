import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";

async function startServer(storageDirectory, port) {
  const child = spawn(process.execPath, ["src/server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, AIRLING_HOST: "127.0.0.1", AIRLING_PORT: String(port), AIRLING_STORAGE_DIR: storageDirectory }
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (child.exitCode !== null) throw new Error("Server exited before becoming ready.");
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return { child, baseUrl };
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  child.kill("SIGTERM");
  throw new Error("Server did not become ready.");
}

async function pair(baseUrl) {
  const start = await fetch(`${baseUrl}/api/pairing/start`, { method: "POST" });
  assert.equal(start.status, 201);
  const { code } = await start.json();
  const claim = await fetch(`${baseUrl}/api/pairing/claim`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code })
  });
  assert.equal(claim.status, 200);
  return (await claim.json()).token;
}

test("startup removes abandoned partial upload files", async (t) => {
  const storageDirectory = await mkdtemp(join(tmpdir(), "airling-stale-upload-"));
  const stalePath = join(storageDirectory, "123e4567-e89b-12d3-a456-426614174000.part");
  const committedId = "123e4567-e89b-12d3-a456-426614174001";
  const committedPath = join(storageDirectory, committedId);
  const orphanPath = join(storageDirectory, "123e4567-e89b-12d3-a456-426614174002");
  const committedContent = "verified transfer";
  await writeFile(stalePath, Buffer.alloc(1024));
  await writeFile(committedPath, committedContent);
  await writeFile(orphanPath, "orphaned blob");
  await writeFile(join(storageDirectory, "transfers.json"), JSON.stringify([{
    id: committedId,
    fileName: "verified.txt",
    size: Buffer.byteLength(committedContent),
    sha256: createHash("sha256").update(committedContent).digest("hex"),
    createdAt: new Date().toISOString()
  }]));
  const port = 49000 + Math.floor(Math.random() * 500);
  const running = await startServer(storageDirectory, port);
  t.after(async () => {
    if (running.child.exitCode === null) {
      running.child.kill("SIGTERM");
      await once(running.child, "exit").catch(() => {});
    }
    await rm(storageDirectory, { recursive: true, force: true });
  });
  await assert.rejects(readFile(stalePath), { code: "ENOENT" });
  await assert.rejects(readFile(orphanPath), { code: "ENOENT" });
  assert.equal(await readFile(committedPath, "utf8"), committedContent);
});

test("concurrent uploads persist every completed transfer", async (t) => {
  const storageDirectory = await mkdtemp(join(tmpdir(), "airling-concurrent-upload-"));
  const port = 49500 + Math.floor(Math.random() * 400);
  const running = await startServer(storageDirectory, port);
  t.after(async () => {
    if (running.child.exitCode === null) {
      running.child.kill("SIGTERM");
      await once(running.child, "exit").catch(() => {});
    }
    await rm(storageDirectory, { recursive: true, force: true });
  });

  const token = await pair(running.baseUrl);
  const payloads = ["first concurrent file", "second concurrent file", "third concurrent file"];
  const results = await Promise.all(payloads.map(async (value, index) => {
    const payload = Buffer.from(value);
    const digest = createHash("sha256").update(payload).digest("hex");
    const response = await fetch(`${running.baseUrl}/api/transfers`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/octet-stream",
        "content-length": String(payload.length),
        "x-airling-file-name": `concurrent-${index}.txt`,
        "x-airling-file-size": String(payload.length),
        "x-airling-sha256": digest
      },
      body: payload
    });
    assert.equal(response.status, 201);
    return (await response.json()).transfer;
  }));

  const listing = await fetch(`${running.baseUrl}/api/transfers`, {
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(listing.status, 200);
  const transfers = (await listing.json()).transfers;
  assert.equal(transfers.length, payloads.length);
  assert.deepEqual(new Set(transfers.map((item) => item.id)), new Set(results.map((item) => item.id)));
  const persisted = JSON.parse(await readFile(join(storageDirectory, "transfers.json"), "utf8"));
  assert.equal(persisted.length, payloads.length);
});

test("pairing protects transfers and transfer metadata survives restart", async (t) => {
  const storageDirectory = await mkdtemp(join(tmpdir(), "airling-test-"));
  const port = 44000 + Math.floor(Math.random() * 1000);
  let running = await startServer(storageDirectory, port);
  t.after(async () => {
    if (running?.child.exitCode === null) {
      running.child.kill("SIGTERM");
      await once(running.child, "exit").catch(() => {});
    }
    await rm(storageDirectory, { recursive: true, force: true });
  });

  const { baseUrl } = running;
  const health = await fetch(`${baseUrl}/health`);
  assert.deepEqual(await health.json(), { status: "ok", protocolVersion: "1" });

  const payload = Buffer.from("Airling streaming test payload");
  const digest = createHash("sha256").update(payload).digest("hex");

  const denied = await fetch(`${baseUrl}/api/transfers`, { method: "POST" });
  assert.equal(denied.status, 401);

  const token = await pair(baseUrl);
  const rejectedSocket = new WebSocket("ws://127.0.0.1:" + port + "/api/events", ["airling", "bearer.invalid-token"]);
  await assert.rejects(once(rejectedSocket, "open"), /401/u);

  const socket = new WebSocket("ws://127.0.0.1:" + port + "/api/events", ["airling", "bearer." + token]);
  t.after(() => socket.close());
  const nextEvent = (expectedType) => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Timed out waiting for " + expectedType)), 3000);
    const onMessage = (data) => {
      const event = JSON.parse(data.toString());
      if (event.type !== expectedType) return;
      clearTimeout(timeout); socket.off("message", onMessage); resolve(event);
    };
    socket.on("message", onMessage); socket.once("error", reject);
  });
  const readyEventPromise = nextEvent("connection.ready");
  await once(socket, "open");
  assert.equal(socket.protocol, "airling");
  const readyEvent = await readyEventPromise;
  assert.equal(readyEvent.protocolVersion, "1");

  const hostSocket = new WebSocket("ws://127.0.0.1:" + port + "/api/host/events");
  t.after(() => hostSocket.close());
  const hostReady = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Timed out waiting for host connection.ready")), 3000);
    hostSocket.on("message", (data) => {
      const event = JSON.parse(data.toString());
      if (event.type !== "connection.ready") return;
      clearTimeout(timeout);
      resolve(event);
    });
    hostSocket.once("error", reject);
  });
  await once(hostSocket, "open");
  assert.equal((await hostReady).protocolVersion, "1");

  const deniedClipboard = await fetch(`${baseUrl}/api/clipboard`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "unauthorized" })
  });
  assert.equal(deniedClipboard.status, 401);

  const clipboardText = "Airling clipboard sync ✓ ".repeat(500);
  const clipboardEvent = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Timed out waiting for host clipboard.updated")), 3000);
    hostSocket.on("message", (data) => {
      const event = JSON.parse(data.toString());
      if (event.type !== "clipboard.updated") return;
      clearTimeout(timeout);
      resolve(event);
    });
    hostSocket.once("error", reject);
  });
  void clipboardEvent.catch(() => {});
  const clipboardResponse = await fetch(`${baseUrl}/api/clipboard`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ text: clipboardText })
  });
  const clipboardResponseBody = await clipboardResponse.json();
  assert.equal(clipboardResponse.status, 202, JSON.stringify(clipboardResponseBody));
  assert.equal((await clipboardEvent).text, clipboardText);

  const hostTransferEvent = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Timed out waiting for host transfer.created")), 3000);
    hostSocket.on("message", (data) => {
      const event = JSON.parse(data.toString());
      if (event.type !== "transfer.created") return;
      clearTimeout(timeout);
      resolve(event);
    });
    hostSocket.once("error", reject);
  });

  const createdEventPromise = nextEvent("transfer.created");
  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": "application/octet-stream",
    "content-length": String(payload.length),
    "x-airling-file-name-utf8": Buffer.from("Informe mensual 2026.pdf", "utf8").toString("hex"),
    "x-airling-file-size": String(payload.length),
    "x-airling-sha256": digest
  };
  const upload = await fetch(`${baseUrl}/api/transfers`, { method: "POST", headers, body: payload });
  assert.equal(upload.status, 201);
  const result = await upload.json();
  assert.equal(result.transfer.sha256, digest);
  assert.equal(result.transfer.fileName, "Informe mensual 2026.pdf");
  const createdEvent = await createdEventPromise;
  assert.equal(createdEvent.transfer.id, result.transfer.id);
  const hostCreatedEvent = await hostTransferEvent;
  assert.equal(hostCreatedEvent.transfer.id, result.transfer.id);

  const download = await fetch(`${baseUrl}/api/transfers/${result.transfer.id}`, {
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(download.status, 200);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), payload);

  running.child.kill("SIGTERM");
  await once(running.child, "exit");
  running = await startServer(storageDirectory, port);

  const restoredSession = await fetch(`${running.baseUrl}/api/transfers`, {
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(restoredSession.status, 200, "paired-device sessions should survive a server restart");

  const revoked = await fetch(`${running.baseUrl}/api/pairing/revoke`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(revoked.status, 200);
  const deniedAfterRevoke = await fetch(`${running.baseUrl}/api/transfers`, {
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(deniedAfterRevoke.status, 401);

  const newToken = await pair(running.baseUrl);
  const restored = await fetch(`${running.baseUrl}/api/transfers/${result.transfer.id}`, {
    headers: { authorization: `Bearer ${newToken}` }
  });
  assert.equal(restored.status, 200);
  assert.deepEqual(Buffer.from(await restored.arrayBuffer()), payload);
});


test("host discovery can be toggled through the loopback control endpoint", async (t) => {
  const storageDirectory = await mkdtemp(join(tmpdir(), "airling-host-control-"));
  const port = 45000 + Math.floor(Math.random() * 1000);
  const running = await startServer(storageDirectory, port);
  t.after(async () => {
    if (running.child.exitCode === null) {
      running.child.kill("SIGTERM");
      await once(running.child, "exit").catch(() => {});
    }
    await rm(storageDirectory, { recursive: true, force: true });
  });

  const invalid = await fetch(`${running.baseUrl}/api/host/discovery`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled: "false" })
  });
  assert.equal(invalid.status, 400);

  const disabled = await fetch(`${running.baseUrl}/api/host/discovery`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled: false })
  });
  assert.equal(disabled.status, 200);
  assert.deepEqual(await disabled.json(), { discoverable: false });
});

test("the host can request a graceful local server shutdown", async (t) => {
  const storageDirectory = await mkdtemp(join(tmpdir(), "airling-host-shutdown-"));
  const port = 46000 + Math.floor(Math.random() * 1000);
  const running = await startServer(storageDirectory, port);
  t.after(async () => {
    if (running.child.exitCode === null) {
      running.child.kill("SIGTERM");
      await once(running.child, "exit").catch(() => {});
    }
    await rm(storageDirectory, { recursive: true, force: true });
  });

  const response = await fetch(`${running.baseUrl}/api/host/shutdown`, { method: "POST" });
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { status: "shutting-down" });
  let timeout;
  await Promise.race([
    once(running.child, "exit"),
    new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error("Server did not shut down gracefully.")), 5000);
      timeout.unref();
    })
  ]);
  clearTimeout(timeout);
  assert.notEqual(running.child.exitCode, null);
});


test("a new pairing code invalidates the previous code", async (t) => {
  const storageDirectory = await mkdtemp(join(tmpdir(), "airling-pairing-rotation-"));
  const port = 47000 + Math.floor(Math.random() * 1000);
  const running = await startServer(storageDirectory, port);
  t.after(async () => {
    if (running.child.exitCode === null) {
      running.child.kill("SIGTERM");
      await once(running.child, "exit").catch(() => {});
    }
    await rm(storageDirectory, { recursive: true, force: true });
  });

  const firstResponse = await fetch(`${running.baseUrl}/api/pairing/start`, { method: "POST" });
  const first = await firstResponse.json();
  assert.equal(firstResponse.status, 201);
  assert.equal(first.expiresInSeconds, 180);
  assert.equal(typeof first.expiresAtUnixMs, "number");
  assert.ok(first.expiresAtUnixMs > Date.now());

  const secondResponse = await fetch(`${running.baseUrl}/api/pairing/start`, { method: "POST" });
  const second = await secondResponse.json();
  assert.equal(secondResponse.status, 201);

  const claim = async (code) => fetch(`${running.baseUrl}/api/pairing/claim`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code })
  });
  assert.equal((await claim(first.code)).status, 401);
  assert.equal((await claim(second.code)).status, 200);
});


test("loopback host can claim repeated one-use sessions without LAN throttling", async (t) => {
  const storageDirectory = await mkdtemp(join(tmpdir(), "airling-loopback-"));
  const port = 45000 + Math.floor(Math.random() * 1000);
  const running = await startServer(storageDirectory, port);
  t.after(async () => {
    if (running.child.exitCode === null) {
      running.child.kill("SIGTERM");
      await once(running.child, "exit").catch(() => {});
    }
    await rm(storageDirectory, { recursive: true, force: true });
  });

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const start = await fetch(`${running.baseUrl}/api/pairing/start`, { method: "POST" });
    assert.equal(start.status, 201);
    const { code } = await start.json();
    const claim = await fetch(`${running.baseUrl}/api/pairing/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code })
    });
    assert.equal(claim.status, 200, `loopback claim ${attempt + 1} should not be rate limited`);
    const { token } = await claim.json();
    const revoke = await fetch(`${running.baseUrl}/api/pairing/revoke`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(revoke.status, 200);
  }
});


test("cancelled uploads discard partial data and never enter transfer history", async (t) => {
  const storageDirectory = await mkdtemp(join(tmpdir(), "airling-cancelled-upload-"));
  const port = 48000 + Math.floor(Math.random() * 1000);
  const running = await startServer(storageDirectory, port);
  t.after(async () => {
    if (running.child.exitCode === null) {
      running.child.kill("SIGTERM");
      await once(running.child, "exit").catch(() => {});
    }
    await rm(storageDirectory, { recursive: true, force: true });
  });

  const token = await pair(running.baseUrl);
  const payload = Buffer.alloc(1024 * 1024, 0x41);
  const digest = createHash("sha256").update(payload).digest("hex");
  const controller = new AbortController();
  let streamController;
  const body = new ReadableStream({
    start(stream) {
      streamController = stream;
    }
  });
  const uploadPromise = fetch(`${running.baseUrl}/api/transfers`, {
    method: "POST",
    duplex: "half",
    signal: controller.signal,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/octet-stream",
      "x-airling-file-name": "cancelled.bin",
      "x-airling-file-size": String(payload.length),
      "x-airling-sha256": digest
    },
    body
  });
  streamController.enqueue(payload.subarray(0, 64 * 1024));
  await new Promise((resolve) => setTimeout(resolve, 150));
  controller.abort();
  streamController.error(new Error("Test upload cancelled."));
  await assert.rejects(uploadPromise);

  await new Promise((resolve) => setTimeout(resolve, 150));
  const listing = await fetch(`${running.baseUrl}/api/transfers`, {
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(listing.status, 200);
  assert.deepEqual((await listing.json()).transfers, []);

  const { readdir } = await import("node:fs/promises");
  const storedFiles = await readdir(storageDirectory);
  assert.equal(storedFiles.some((name) => name.endsWith(".part")), false);
  assert.equal(storedFiles.some((name) => name === "transfers.json"), false);
});


test("authenticated Edge Transfer updates reach the resident host overlay", async (t) => {
  const storageDirectory = await mkdtemp(join(tmpdir(), "airling-edge-update-"));
  const port = 48500 + Math.floor(Math.random() * 400);
  const running = await startServer(storageDirectory, port);
  let socket;
  t.after(async () => {
    if (socket && socket.readyState !== WebSocket.CLOSED) socket.close();
    if (running.child.exitCode === null) {
      running.child.kill("SIGTERM");
      await once(running.child, "exit").catch(() => {});
    }
    await rm(storageDirectory, { recursive: true, force: true });
  });

  const token = await pair(running.baseUrl);
  socket = new WebSocket(`ws://127.0.0.1:${port}/api/host/events`);
  await once(socket, "open");
  const [ready] = await once(socket, "message");
  assert.equal(JSON.parse(ready.toString()).type, "connection.ready");

  const nextEvent = once(socket, "message");
  const response = await fetch(`${running.baseUrl}/api/edge-transfer/update`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      fileName: "edge document.pdf",
      phase: "drag",
      side: "left",
      y: 0.37,
      progress: 0.82
    })
  });
  assert.equal(response.status, 202);
  const [rawEvent] = await nextEvent;
  const event = JSON.parse(rawEvent.toString());
  assert.equal(event.type, "edge.transfer.update");
  assert.equal(event.fileName, "edge document.pdf");
  assert.equal(event.phase, "drag");
  assert.equal(event.side, "left");
  assert.equal(event.y, 0.37);
  assert.equal(event.progress, 0.82);
});


test("queues the latest clipboard update until the Windows host event channel reconnects", async (t) => {
  const storageDirectory = await mkdtemp(join(tmpdir(), "airling-clipboard-queue-"));
  const port = 48800 + Math.floor(Math.random() * 300);
  const running = await startServer(storageDirectory, port);
  let socket;
  t.after(async () => {
    if (socket && socket.readyState !== WebSocket.CLOSED) socket.close();
    if (running.child.exitCode === null) {
      running.child.kill("SIGTERM");
      await once(running.child, "exit").catch(() => {});
    }
    await rm(storageDirectory, { recursive: true, force: true });
  });

  const token = await pair(running.baseUrl);
  const clipboardText = "Latest copy from Android while Windows was reconnecting.";
  for (const text of ["An older clipboard value.", clipboardText]) {
    const response = await fetch(`${running.baseUrl}/api/clipboard`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ text })
    });
    assert.equal(response.status, 202);
    assert.equal((await response.json()).status, "clipboard-queued");
  }

  socket = new WebSocket(`ws://127.0.0.1:${port}/api/host/events`);
  const clipboardEvent = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Timed out waiting for queued host clipboard.updated")), 3000);
    socket.on("message", (data) => {
      const event = JSON.parse(data.toString());
      if (event.type !== "clipboard.updated") return;
      clearTimeout(timeout);
      resolve(event);
    });
    socket.once("error", reject);
  });
  await once(socket, "open");
  const event = await clipboardEvent;
  assert.equal(event.text, clipboardText);
  assert.equal(event.protocolVersion, "1");

  const reconnectSocket = new WebSocket(`ws://127.0.0.1:${port}/api/host/events`);
  const readyMessagePromise = once(reconnectSocket, "message");
  const resent = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Unacknowledged clipboard update was not redelivered")), 3000);
    reconnectSocket.on("message", (data) => {
      const message = JSON.parse(data.toString());
      if (message.type !== "clipboard.updated") return;
      clearTimeout(timeout);
      resolve(message);
    });
    reconnectSocket.once("error", reject);
  });
  await once(reconnectSocket, "open");
  const [readyMessage] = await readyMessagePromise;
  assert.equal(JSON.parse(readyMessage.toString()).type, "connection.ready");
  assert.equal((await resent).text, clipboardText);
  reconnectSocket.send(JSON.stringify({
    type: "clipboard.applied",
    protocolVersion: "1",
    text: clipboardText
  }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  reconnectSocket.close();
  socket.close();
  socket = null;

  const finalSocket = new WebSocket(`ws://127.0.0.1:${port}/api/host/events`);
  const finalReadyPromise = once(finalSocket, "message");
  await once(finalSocket, "open");
  const [finalReady] = await finalReadyPromise;
  assert.equal(JSON.parse(finalReady.toString()).type, "connection.ready");
  const unexpected = await Promise.race([
    once(finalSocket, "message").then(([data]) => JSON.parse(data.toString())),
    new Promise((resolve) => setTimeout(() => resolve(null), 150))
  ]);
  assert.equal(unexpected, null, "Acknowledged clipboard update must not be delivered again");
  finalSocket.close();
});
