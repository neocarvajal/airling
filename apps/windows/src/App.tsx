import { useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";

interface DiscoveredServer {
  serviceName: string;
  host: string;
  addresses: string[];
  port: number;
  protocolVersion: string;
  httpPath: string;
  eventsPath: string;
}

export default function App() {
  const [servers, setServers] = useState<DiscoveredServer[]>([]);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState("");

  async function discover() {
    if (!isTauri()) {
      setError("Native discovery is available in the Windows desktop app.");
      return;
    }

    setScanning(true);
    setError("");
    try {
      const results = await invoke<DiscoveredServer[]>(
        "discover_airling_servers",
        { timeoutMs: 5000 },
      );
      setServers(results);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setScanning(false);
    }
  }

  return (
    <main className="shell">
      <header className="topbar">
        <div className="wordmark"><span className="mark">A</span> airling</div>
        <span className="status"><i /> LOCAL NETWORK</span>
      </header>

      <section className="hero">
        <p className="eyebrow">NEARBY DEVICES</p>
        <h1>Move files.<br /><em>Feel the flow.</em></h1>
        <p className="intro">
          Find an Airling device on your local network to start a secure pairing session.
        </p>
        <button className="scan" onClick={discover} disabled={scanning}>
          {scanning ? "Searching…" : "Find nearby devices"}
        </button>
        {error && <p className="error" role="alert">{error}</p>}
      </section>

      <section className="devices" aria-live="polite">
        <div className="section-heading">
          <h2>Available devices</h2>
          <span>{servers.length}</span>
        </div>
        {servers.length === 0 ? (
          <div className="empty">
            <div className="radar"><span /><span /><span /></div>
            <p>{scanning ? "Listening for Airling devices…" : "No devices found yet"}</p>
            <small>Make sure both devices are connected to the same Wi-Fi network.</small>
          </div>
        ) : (
          <ul className="device-list">
            {servers.map((server) => (
              <li className="device" key={server.serviceName}>
                <div className="device-icon">⌁</div>
                <div className="device-info">
                  <strong>{server.serviceName}</strong>
                  <small>{server.addresses.join(", ") || server.host}:{server.port}</small>
                </div>
                <span className="version">v{server.protocolVersion}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <footer>DISCOVERY DOES NOT AUTHORIZE ACCESS · PAIRING REQUIRED</footer>
    </main>
  );
}
