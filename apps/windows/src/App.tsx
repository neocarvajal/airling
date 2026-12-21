import { useEffect, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { invoke, isTauri } from "@tauri-apps/api/core";

interface DiscoveredServer {
  serviceName: string;
  host: string;
  addresses: string[];
  port: number;
  protocolVersion: string;
  httpPath: string;
  eventsPath: string;
  scheme: "http" | "https";
}

type ConnectionStatus = "connecting" | "connected" | "reconnecting" | "disconnected";

let eventConnectionSequence = 0;

interface ServerEvent {
  type: "connection.ready" | "transfer.created";
  protocolVersion: string;
  occurredAt: string;
  transfer?: TransferMetadata;
}

interface TransferMetadata {
  id: string;
  fileName: string;
  size: number;
  sha256: string;
  createdAt: string;
}

interface TransferProgress {
  direction: "upload" | "download";
  fileName: string;
  transferredBytes: number;
  totalBytes: number;
}

interface HostPairingInfo {
  code: string;
  expiresInSeconds: number;
  certificatePem: string;
  fingerprintSha256: string;
}

interface HostServerStatus {
  status: "starting" | "running" | "stopped" | "error";
  message?: string | null;
}


function mergeTransferLists(
  current: TransferMetadata[],
  incoming: TransferMetadata[],
): TransferMetadata[] {
  const merged = new Map<string, TransferMetadata>(
    incoming.map((transfer): [string, TransferMetadata] => [transfer.id, transfer]),
  );
  for (const transfer of current) {
    if (!merged.has(transfer.id)) merged.set(transfer.id, transfer);
  }
  return [...merged.values()].sort(
    (left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt),
  );
}

export default function App() {
  const [servers, setServers] = useState<DiscoveredServer[]>([]);
  const [selectedServer, setSelectedServer] = useState<DiscoveredServer | null>(null);
  const [pairingCode, setPairingCode] = useState("");
  const [certificatePem, setCertificatePem] = useState("");
  const [paired, setPaired] = useState(false);
  const [sessionToken, setSessionToken] = useState("");
  const [transfers, setTransfers] = useState<TransferMetadata[]>([]);
  const [loadingTransfers, setLoadingTransfers] = useState(false);
  const [downloadingTransferId, setDownloadingTransferId] = useState("");
  const [uploading, setUploading] = useState(false);
  const [transferProgress, setTransferProgress] = useState<TransferProgress | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>("disconnected");
  const [hostServerStatus, setHostServerStatus] = useState<HostServerStatus>({ status: "starting" });
  const [hostPairingInfo, setHostPairingInfo] = useState<HostPairingInfo | null>(null);
  const [creatingHostPairing, setCreatingHostPairing] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");


  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    void listen<TransferProgress>("airling-transfer-progress", ({ payload }) => {
      setTransferProgress(payload);
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    }).catch((cause) => {
      if (!disposed) setError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    void invoke<HostServerStatus>("get_host_server_status")
      .then((status) => { if (!disposed) setHostServerStatus(status); })
      .catch((cause) => {
        if (!disposed) setHostServerStatus({
          status: "error",
          message: cause instanceof Error ? cause.message : String(cause),
        });
      });
    void listen<HostServerStatus>("airling-host-server-status", ({ payload }) => {
      setHostServerStatus(payload);
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    }).catch((cause) => {
      if (!disposed) setHostServerStatus({
        status: "error",
        message: cause instanceof Error ? cause.message : String(cause),
      });
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);


  useEffect(() => {
    if (!paired || !selectedServer || !sessionToken || !isTauri()) {
      setConnectionStatus("disconnected");
      return;
    }

    let disposed = false;
    const connectionId = `windows-${++eventConnectionSequence}`;
    let unlistenEvents: UnlistenFn | undefined;
    let unlistenStatus: UnlistenFn | undefined;

    async function connectEvents() {
      try {
        const [stopEvents, stopStatus] = await Promise.all([
          listen<ServerEvent>("airling-event", ({ payload }) => {
            if (payload.protocolVersion !== "1") return;
            if (payload.type === "connection.ready") {
              void invoke<TransferMetadata[]>("list_transfers", {
                server: selectedServer,
                token: sessionToken,
                certificatePem,
              }).then((items) => setTransfers((current) => mergeTransferLists(current, items))).catch((cause) => {
                setError(cause instanceof Error ? cause.message : String(cause));
              });
            }
            if (payload.type === "transfer.created" && payload.transfer) {
              setTransfers((current) => [
                payload.transfer!,
                ...current.filter((item) => item.id !== payload.transfer!.id),
              ]);
            }
          }),
          listen<ConnectionStatus>("airling-connection-status", ({ payload }) => {
            setConnectionStatus(payload);
          }),
        ]);

        if (disposed) {
          stopEvents();
          stopStatus();
          return;
        }

        unlistenEvents = stopEvents;
        unlistenStatus = stopStatus;
        await invoke("start_event_listener", {
          server: selectedServer,
          token: sessionToken,
          certificatePem,
          connectionId,
        });
        if (disposed) await invoke("stop_event_listener", { connectionId });
      } catch (cause) {
        if (!disposed) {
          setConnectionStatus("disconnected");
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      }
    }

    void connectEvents();

    return () => {
      disposed = true;
      unlistenEvents?.();
      unlistenStatus?.();
      void invoke("stop_event_listener", { connectionId }).catch(() => undefined);
    };
  }, [paired, selectedServer, sessionToken, certificatePem]);

  async function createHostPairing() {
    if (!isTauri()) return;
    setCreatingHostPairing(true);
    setError("");
    setNotice("");
    try {
      const info = await invoke<HostPairingInfo>("create_host_pairing");
      setHostPairingInfo(info);
      setNotice("A new one-time pairing code is ready. It expires in two minutes.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCreatingHostPairing(false);
    }
  }

  async function copyHostValue(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(label + " copied to the clipboard.");
    } catch {
      setError("Could not copy the " + label.toLowerCase() + ". Select and copy it manually.");
    }
  }

  async function discover() {
    if (!isTauri()) {
      setError("Native discovery is available in the Windows desktop app.");
      return;
    }

    setScanning(true);
    setError("");
    setNotice("");
    try {
      const results = await invoke<DiscoveredServer[]>(
        "discover_airling_servers",
        { timeoutMs: 5000 },
      );
      setServers(results);
      if (selectedServer) {
        const refreshed = results.find((server) => server.serviceName === selectedServer.serviceName);
        setSelectedServer(refreshed ?? null);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setScanning(false);
    }
  }

  function selectServer(server: DiscoveredServer) {
    setSelectedServer(server);
    setPairingCode("");
    setCertificatePem("");
    setPaired(false);
    setSessionToken("");
    setTransfers([]);
    setError("");
    setNotice("");
  }

  async function refreshTransfers(token = sessionToken) {
    if (!selectedServer || !token || !isTauri()) return;
    setLoadingTransfers(true);
    setError("");
    try {
      const items = await invoke<TransferMetadata[]>("list_transfers", {
        server: selectedServer,
        token,
        certificatePem,
      });
      setTransfers((current) => mergeTransferLists(current, items));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoadingTransfers(false);
    }
  }
  async function downloadTransfer(transfer: TransferMetadata) {
    if (!selectedServer || !sessionToken || !isTauri()) return;
    setDownloadingTransferId(transfer.id);
    setTransferProgress(null);
    setError("");
    setNotice("");
    try {
      const result = await invoke<string>("download_transfer", {
        server: selectedServer,
        transfer,
        token: sessionToken,
        certificatePem,
      });
      setNotice(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDownloadingTransferId("");
      setTransferProgress(null);
    }
  }

  async function uploadTransfer() {
    if (!selectedServer || !sessionToken || !isTauri()) return;
    setUploading(true);
    setTransferProgress(null);
    setError("");
    setNotice("");
    try {
      const result = await invoke<string>("upload_transfer", {
        server: selectedServer,
        token: sessionToken,
        certificatePem,
      });
      setNotice(result);
      if (!result.startsWith("Upload cancelled")) await refreshTransfers();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setUploading(false);
      setTransferProgress(null);
    }
  }
  async function claimPairing() {
    if (!selectedServer || pairingCode.length !== 6 || !isTauri()) return;

    setPairing(true);
    setError("");
    setNotice("");
    try {
      const token = await invoke<string>("claim_pairing", {
        server: selectedServer,
        code: pairingCode,
        certificatePem,
      });
      setSessionToken(token);
      setPaired(true);
      await refreshTransfers(token);
      setPairingCode("");
      setNotice("This device is paired. Your session token stays in memory for this app session.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPairing(false);
    }
  }

  return (
    <main className="shell">
      <header className="topbar">
        <div className="wordmark"><span className="mark">A</span> airling</div>
        <span className={`status host-${hostServerStatus.status}`} title={hostServerStatus.message ?? "The local Airling transfer server"}>
          <i /> HOST SERVER · {hostServerStatus.status.toUpperCase()}
        </span>
      </header>

      <section className="hero">
        <p className="eyebrow">NEARBY DEVICES</p>
        <h1>Move files.<br /><em>Feel the flow.</em></h1>
        <p className="intro">
          Find an Airling device on your local network, then pair with its one-time code.
        </p>
        <button className="scan" onClick={discover} disabled={scanning || pairing}>
          {scanning ? "Searching…" : "Find nearby devices"}
        </button>
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="notice" role="status">{notice}</p>}
      </section>

      <section className="pairing-panel host-pairing">
        <div className="section-heading">
          <h2>This device · Airling host</h2>
          <span className={`connection-state ${hostServerStatus.status === "running" ? "connected" : "disconnected"}`}>
            {hostServerStatus.status.toUpperCase()}
          </span>
        </div>
        <p>Share files with nearby devices by generating a temporary pairing code. The code is valid for two minutes and can only be used once.</p>
        {hostServerStatus.message && <p className="error" role="alert">{hostServerStatus.message}</p>}
        <button className="pair" onClick={createHostPairing} disabled={creatingHostPairing || hostServerStatus.status !== "running"}>
          {creatingHostPairing ? "Generating…" : hostPairingInfo ? "Generate new pairing code" : "Generate pairing code"}
        </button>
        {hostPairingInfo && (
          <div className="host-pairing-details">
            <div className="host-code-row">
              <div>
                <small>ONE-TIME PAIRING CODE · VALID FOR {Math.floor(hostPairingInfo.expiresInSeconds / 60)} MINUTES AFTER GENERATION</small>
                <strong className="host-code">{hostPairingInfo.code}</strong>
              </div>
              <button className="select-device" onClick={() => copyHostValue(hostPairingInfo.code, "Pairing code")}>Copy code</button>
            </div>
            <div className="host-certificate-heading">
              <strong>Host certificate</strong>
              <button className="select-device" onClick={() => copyHostValue(hostPairingInfo.certificatePem, "Certificate")}>Copy certificate</button>
            </div>
            <small>SHA-256 fingerprint: {hostPairingInfo.fingerprintSha256}</small>
            <textarea aria-label="Host TLS certificate PEM" readOnly value={hostPairingInfo.certificatePem} rows={5} />
          </div>
        )}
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
              <li className={`device ${selectedServer?.serviceName === server.serviceName ? "selected" : ""}`} key={server.serviceName}>
                <div className="device-icon">⌁</div>
                <div className="device-info">
                  <strong>{server.serviceName}</strong>
                  <small>{server.addresses.join(", ") || server.host}:{server.port}</small>
                </div>
                <span className="version">{server.scheme.toUpperCase()} · v{server.protocolVersion}</span>
                <button className="select-device" onClick={() => selectServer(server)}>
                  {selectedServer?.serviceName === server.serviceName ? "Selected" : "Select"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {selectedServer && (
        <section className="pairing-panel">
          <div className="section-heading"><h2>Pair with {selectedServer.serviceName}</h2></div>
          {paired && sessionToken.length > 0 ? (
            <>
            <div className="paired-state"><span className="paired-dot" /> Paired · secure session active <span className={`connection-state ${connectionStatus}`}>{connectionStatus}</span></div>
<div className="transfer-heading">
  <h3>Available transfers</h3>
  <div className="transfer-actions">
    <button className="select-device" onClick={uploadTransfer} disabled={uploading || downloadingTransferId.length > 0}>
      {uploading ? "Uploading…" : "Send a file"}
    </button>
    <button className="select-device" onClick={() => refreshTransfers()} disabled={loadingTransfers || uploading}>
      {loadingTransfers ? "Refreshing…" : "Refresh"}
    </button>
  </div>
</div>
 {transferProgress && (
   <div className="transfer-progress" role="status" aria-live="polite">
     <div className="transfer-progress-label">
       <strong>{transferProgress.direction === "upload" ? "Sending" : "Receiving"} {transferProgress.fileName}</strong>
       <span>{transferProgress.totalBytes > 0 ? Math.min(100, Math.round((transferProgress.transferredBytes / transferProgress.totalBytes) * 100)) : 100}%</span>
     </div>
     <progress
       max={transferProgress.totalBytes || 1}
       value={Math.min(transferProgress.transferredBytes, transferProgress.totalBytes)}
       aria-label={`${transferProgress.direction === "upload" ? "Upload" : "Download"} progress`}
     />
     <small>{(transferProgress.transferredBytes / 1024 / 1024).toFixed(1)} MB of {(transferProgress.totalBytes / 1024 / 1024).toFixed(1)} MB</small>
   </div>
 )}
 {transfers.length === 0 ? (
   <p className="transfer-empty">{loadingTransfers ? "Loading transfers…" : "No files have been shared yet."}</p>
 ) : (
   <ul className="transfer-list">
     {transfers.map((transfer) => (
       <li key={transfer.id} className="transfer-item">
         <div className="transfer-info">
           <strong>{transfer.fileName}</strong>
           <small>{(transfer.size / 1024 / 1024).toFixed(2)} MB · {new Date(transfer.createdAt).toLocaleString()}</small>
         </div>
         <span className="transfer-hash" title={transfer.sha256}>{transfer.sha256.slice(0, 12)}</span>
         <button
           className="download-transfer"
           onClick={() => downloadTransfer(transfer)}
           disabled={downloadingTransferId.length > 0 || uploading}
         >
           {downloadingTransferId === transfer.id ? "Saving…" : "Download"}
         </button>
       </li>
     ))}
   </ul>
 )}
            </>
          ) : (
            <>
              <p>Paste the host certificate PEM obtained directly from the host device, then enter its six-digit one-time code. The certificate is used as an explicit trust anchor; mDNS is not trusted.</p>
              <textarea
                aria-label="Host TLS certificate PEM"
                placeholder="-----BEGIN CERTIFICATE-----"
                value={certificatePem}
                onChange={(event) => setCertificatePem(event.target.value)}
                rows={5}
              />
              <div className="pairing-controls">
                <input
                  aria-label="Six-digit pairing code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="000000"
                  value={pairingCode}
                  onChange={(event) => setPairingCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                />
                <button className="pair" onClick={claimPairing} disabled={pairing || pairingCode.length !== 6 || certificatePem.trim().length === 0}>
                  {pairing ? "Pairing…" : "Pair device"}
                </button>
              </div>
            </>
          )}
        </section>
      )}
      <footer>DISCOVERY DOES NOT AUTHORIZE ACCESS · ONE-TIME PAIRING REQUIRED</footer>
    </main>
  );
}
