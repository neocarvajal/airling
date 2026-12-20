const port = Number(process.env.AIRLING_PORT ?? 4318);
const endpoint = `http://127.0.0.1:${port}/api/pairing/start`;

let response;
try {
  response = await fetch(endpoint, {
    method: "POST",
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(5_000)
  });
} catch {
  process.stderr.write(`Could not reach the local Airling server at ${endpoint}. Start the server first.\n`);
  process.exit(1);
}

if (!response.ok) {
  process.stderr.write(`Airling refused to create a pairing code (HTTP ${response.status}).\n`);
  process.exit(1);
}

const result = await response.json();
if (typeof result.code !== "string" || !/^\\d{6}$/u.test(result.code)) {
  process.stderr.write("Airling returned an invalid pairing response.\n");
  process.exit(1);
}

process.stdout.write(`Pairing code: ${result.code}\n`);
process.stdout.write(`Expires in: ${result.expiresInSeconds} seconds\n`);
