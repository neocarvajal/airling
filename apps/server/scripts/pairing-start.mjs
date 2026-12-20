import { request } from "node:https";

const port = Number(process.env.AIRLING_PORT ?? 4318);
const endpoint = `https://127.0.0.1:${port}/api/pairing/start`;

function createPairingCode() {
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: "127.0.0.1",
      port,
      path: "/api/pairing/start",
      method: "POST",
      headers: { accept: "application/json" },
      rejectUnauthorized: false,
      timeout: 5_000
    }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => {
        const status = response.statusCode ?? 500;
        if (status < 200 || status >= 300) {
          reject(new Error("HTTP " + status));
          return;
        }
        try { resolve(JSON.parse(body)); }
        catch { reject(new Error("Invalid JSON response")); }
      });
    });
    req.on("timeout", () => req.destroy(new Error("Request timed out")));
    req.on("error", reject);
    req.end();
  });
}

let result;
try {
  result = await createPairingCode();
} catch {
  process.stderr.write(`Could not reach the local Airling server at ${endpoint}. Start the server first.\n`);
  process.exit(1);
}

if (typeof result.code !== "string" || !/^\d{6}$/u.test(result.code)) {
  process.stderr.write("Airling returned an invalid pairing response.\n");
  process.exit(1);
}

process.stdout.write(`Pairing code: ${result.code}\n`);
process.stdout.write(`Expires in: ${result.expiresInSeconds} seconds\n`);
