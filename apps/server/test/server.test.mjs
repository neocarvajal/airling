import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";

test("server exposes health and streams a verified transfer", async (t) => {
  const storageDirectory = await mkdtemp(join(tmpdir(), "airling-test-"));
  const port = 44000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, ["src/server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, AIRLING_HOST: "127.0.0.1", AIRLING_PORT: String(port), AIRLING_STORAGE_DIR: storageDirectory }
  });
  t.after(async () => {
    child.kill("SIGTERM");
    await once(child, "exit").catch(() => {});
    await rm(storageDirectory, { recursive: true, force: true });
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const health = await fetch(`${baseUrl}/health`);
      if (health.ok) { ready = true; break; }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(ready, true, "server should start");

  const health = await fetch(`${baseUrl}/health`);
  assert.deepEqual(await health.json(), { status: "ok", protocolVersion: "1" });

  const payload = Buffer.from("Airling streaming test payload");
  const digest = createHash("sha256").update(payload).digest("hex");
  const upload = await fetch(`${baseUrl}/api/transfers`, {
    method: "POST",
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(payload.length),
      "x-airling-file-name": "sample.txt",
      "x-airling-file-size": String(payload.length),
      "x-airling-sha256": digest
    },
    body: payload
  });
  assert.equal(upload.status, 201);
  const result = await upload.json();
  assert.equal(result.transfer.sha256, digest);
  assert.equal(result.transfer.fileName, "sample.txt");

  const download = await fetch(`${baseUrl}/api/transfers/${result.transfer.id}`);
  assert.equal(download.status, 200);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), payload);
});
