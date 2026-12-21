import { useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { Badge, Button } from "@radix-ui/themes";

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
type ActivityFilter = "all" | "received" | "shared";

let eventConnectionSequence = 0;
let hostEventConnectionSequence = 0;

interface ServerEvent {
  type: "connection.ready" | "transfer.created" | "pairing.completed";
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

interface ActivityEntry {
  id: string;
  action: "received_on_pc" | "downloaded_to_pc" | "saved_to_pc" | "sent_to_device";
  fileName: string;
  size: number;
  occurredAtMs: number;
  transferId?: string | null;
}

interface TransferProgress {
  direction: "upload" | "download";
  fileName: string;
  transferredBytes: number;
  totalBytes: number;
  speedBytesPerSecond: number;
  etaSeconds: number | null;
}

interface HostFileSelection { fileName: string; size: number; }

interface PairingResult { token: string; certificatePem: string; }

interface HostPairingInfo {
  code: string;
  expiresInSeconds: number;
  verificationCode: string;
  qrSvg: string;
}

interface HostServerStatus {
  status: "starting" | "running" | "stopped" | "error";
  message?: string | null;
  enabled: boolean;
  discoverable: boolean;
}


function playPairingSuccessSound() {
  try {
    const audio = new window.AudioContext();
    const now = audio.currentTime;
    const notes = [
      { frequency: 660, start: 0 },
      { frequency: 880, start: 0.13 },
    ];
    for (const note of notes) {
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(note.frequency, now + note.start);
      gain.gain.setValueAtTime(0.0001, now + note.start);
      gain.gain.exponentialRampToValueAtTime(0.12, now + note.start + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + 0.19);
      oscillator.connect(gain);
      gain.connect(audio.destination);
      oscillator.start(now + note.start);
      oscillator.stop(now + note.start + 0.2);
    }
    window.setTimeout(() => { void audio.close().catch(() => {}); }, 500);
  } catch {
    // Audio is a non-blocking enhancement; pairing must succeed without it.
  }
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

function fileTypeIcon(fileName: string): string {
  const extension = fileName.split(".").pop()?.toLowerCase() ?? "";
  if (extension === "pdf") return "PDF";
  if (["xls", "xlsx", "csv"].includes(extension)) return "XLS";
  if (["doc", "docx", "odt", "rtf"].includes(extension)) return "DOC";
  if (["ppt", "pptx"].includes(extension)) return "PPT";
  if (["zip", "rar", "7z", "tar", "gz"].includes(extension)) return "ZIP";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "heic"].includes(extension)) return "IMG";
  if (["mp4", "mov", "mkv", "avi", "webm"].includes(extension)) return "VID";
  if (["mp3", "wav", "flac", "m4a", "ogg"].includes(extension)) return "AUD";
  if (["js", "ts", "tsx", "jsx", "py", "rs", "java", "kt", "json", "html", "css"].includes(extension)) return "CODE";
  return extension ? extension.slice(0, 4).toUpperCase() : "FILE";
}

function fileTypeTone(fileName: string): string {
  const extension = fileName.split(".").pop()?.toLowerCase() ?? "";
  if (extension === "pdf") return "pdf";
  if (["xls", "xlsx", "csv"].includes(extension)) return "excel";
  if (["doc", "docx", "odt", "rtf"].includes(extension)) return "word";
  if (["ppt", "pptx"].includes(extension)) return "powerpoint";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "heic"].includes(extension)) return "image";
  if (["zip", "rar", "7z", "tar", "gz"].includes(extension)) return "archive";
  return "generic";
}

export default function App() {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>("all");
  const [activitySearch, setActivitySearch] = useState("");
  const [activityEntries, setActivityEntries] = useState<ActivityEntry[]>([]);
  const [servers, setServers] = useState<DiscoveredServer[]>([]);
  const [selectedServer, setSelectedServer] = useState<DiscoveredServer | null>(null);
  const [pairingCode, setPairingCode] = useState("");
  const [verificationCode, setVerificationCode] = useState("");
  const [certificatePem, setCertificatePem] = useState("");
  const [paired, setPaired] = useState(false);
  const [sessionToken, setSessionToken] = useState("");
  const [transfers, setTransfers] = useState<TransferMetadata[]>([]);
  const [incomingTransferId, setIncomingTransferId] = useState("");
  const [loadingTransfers, setLoadingTransfers] = useState(false);
  const [downloadingTransferId, setDownloadingTransferId] = useState("");
  const [uploading, setUploading] = useState(false);
  const [transferProgress, setTransferProgress] = useState<TransferProgress | null>(null);
  const transferSampleRef = useRef<{ direction: TransferProgress["direction"]; fileName: string; bytes: number; at: number; speed: number } | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>("disconnected");
  const [hostServerStatus, setHostServerStatus] = useState<HostServerStatus>({ status: "starting", enabled: true, discoverable: true });
  const [hostPairingInfo, setHostPairingInfo] = useState<HostPairingInfo | null>(null);
  const [hostPairingClosing, setHostPairingClosing] = useState(false);
  const [hostIncomingTransfer, setHostIncomingTransfer] = useState<TransferMetadata | null>(null);
  const [hostTransfers, setHostTransfers] = useState<TransferMetadata[]>([]);
  const [pendingHostFile, setPendingHostFile] = useState<HostFileSelection | null>(null);
  const [launchingHostTransfer, setLaunchingHostTransfer] = useState(false);
  const [cancelingHostFile, setCancelingHostFile] = useState(false);
  const [gestureStatus, setGestureStatus] = useState("Waiting for camera…");
  const [gestureProgress, setGestureProgress] = useState(0);
  const [gestureGrabbed, setGestureGrabbed] = useState(false);
  const [gestureModalOpen, setGestureModalOpen] = useState(false);
  const [gestureModalClosing, setGestureModalClosing] = useState(false);
  const cameraVideoRef = useRef<HTMLVideoElement | null>(null);
  const cameraOverlayRef = useRef<HTMLCanvasElement | null>(null);
  const [fileDropActive, setFileDropActive] = useState(false);
  const [creatingHostPairing, setCreatingHostPairing] = useState(false);
  const [updatingHostSettings, setUpdatingHostSettings] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!historyOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setHistoryOpen(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [historyOpen]);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    void listen<Omit<TransferProgress, "speedBytesPerSecond" | "etaSeconds">>("airling-transfer-progress", ({ payload }) => {
      const now = performance.now();
      const previous = transferSampleRef.current;
      const sameTransfer = previous?.direction === payload.direction && previous.fileName === payload.fileName;
      const elapsedSeconds = sameTransfer && previous ? (now - previous.at) / 1000 : 0;
      const deltaBytes = sameTransfer && previous ? Math.max(0, payload.transferredBytes - previous.bytes) : 0;
      const instantSpeed = elapsedSeconds > 0 ? deltaBytes / elapsedSeconds : 0;
      const speed = sameTransfer && previous && previous.speed > 0
        ? previous.speed * 0.68 + instantSpeed * 0.32
        : instantSpeed;
      transferSampleRef.current = { direction: payload.direction, fileName: payload.fileName, bytes: payload.transferredBytes, at: now, speed };
      const remaining = Math.max(0, payload.totalBytes - payload.transferredBytes);
      setTransferProgress({
        ...payload,
        speedBytesPerSecond: speed,
        etaSeconds: speed > 1 && remaining > 0 ? remaining / speed : remaining === 0 ? 0 : null,
      });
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
    void getCurrentWebview().onDragDropEvent((event) => {
      if (disposed) return;
      if (event.payload.type === "enter" || event.payload.type === "over") {
        setFileDropActive(true);
      } else if (event.payload.type === "leave") {
        setFileDropActive(false);
      } else if (event.payload.type === "drop") {
        setFileDropActive(false);
        const paths = event.payload.paths;
        if (!paths.length) return;
        if (paths.length > 1) {
          setNotice("For now, drop one file at a time. The first file was added to the send tray.");
        }
        void queueHostFile(paths[0]);
      }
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
          enabled: true,
          discoverable: true,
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
        enabled: true,
        discoverable: true,
      });
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);


  useEffect(() => {
    if (!isTauri() || hostServerStatus.status !== "running") return;
    void refreshHostTransfers();
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    const connectionId = `host-${++hostEventConnectionSequence}`;
    void listen<ServerEvent>("airling-host-transfer", ({ payload }) => {
      if (payload.protocolVersion !== "1") return;
      if (payload.type === "pairing.completed") {
        setHostPairingClosing(true);
        setNotice("Device paired successfully. The QR code has been closed.");
        playPairingSuccessSound();
        window.setTimeout(() => {
          setHostPairingInfo(null);
          setHostPairingClosing(false);
        }, 650);
        return;
      }
      if (payload.type !== "transfer.created" || !payload.transfer) return;
      setHostIncomingTransfer(payload.transfer);
      void refreshHostTransfers();
      void recordActivity("received_on_pc", payload.transfer.fileName, payload.transfer.size, payload.transfer.id);
      window.setTimeout(() => setHostIncomingTransfer((current) => current?.id === payload.transfer?.id ? null : current), 5000);
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    }).catch((cause) => {
      if (!disposed) setError(cause instanceof Error ? cause.message : String(cause));
    });
    void invoke("start_host_event_listener", { connectionId }).catch((cause) => {
      if (!disposed) setError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => {
      disposed = true;
      unlisten?.();
      void invoke("stop_host_event_listener", { connectionId }).catch(() => {});
    };
  }, [hostServerStatus.status]);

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
              setIncomingTransferId(payload.transfer.id);
              window.setTimeout(() => setIncomingTransferId((current) => current === payload.transfer!.id ? "" : current), 3200);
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

  async function updateHostSharing(enabled: boolean) {
    if (!isTauri() || updatingHostSettings) return;
    setUpdatingHostSettings(true);
    setError("");
    setNotice("");
    try {
      const status = await invoke<HostServerStatus>("set_host_server_enabled", { enabled });
      setHostServerStatus(status);
      if (!enabled) {
        setHostPairingInfo(null);
        setNotice("File sharing is paused. Your received files remain saved on this device.");
      } else {
        setNotice("Airling is starting its local sharing service.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setUpdatingHostSettings(false);
    }
  }

  async function updateHostDiscoverability(enabled: boolean) {
    if (!isTauri() || updatingHostSettings) return;
    setUpdatingHostSettings(true);
    setError("");
    setNotice("");
    try {
      const status = await invoke<HostServerStatus>("set_host_discoverable", { enabled });
      setHostServerStatus(status);
      setNotice(enabled
        ? "Nearby Airling devices can now discover this PC."
        : "This PC is hidden from automatic discovery. Sharing remains available to already paired devices.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setUpdatingHostSettings(false);
    }
  }

  async function createHostPairing() {
    if (!isTauri()) return;
    setCreatingHostPairing(true);
    setError("");
    setNotice("");
    try {
      const info = await invoke<HostPairingInfo>("create_host_pairing");
      setHostPairingClosing(false);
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
    setVerificationCode("");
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
  async function cancelActiveTransfer() {
    if (!isTauri()) return;
    try {
      const cancelled = await invoke<boolean>("cancel_active_transfer");
      setNotice(cancelled ? "Cancelling transfer and removing the incomplete file…" : "No active transfer to cancel.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function downloadTransfer(transfer: TransferMetadata) {
    if (!selectedServer || !sessionToken || uploading || launchingHostTransfer || downloadingTransferId.length > 0 || !isTauri()) return;
    setDownloadingTransferId(transfer.id);
    transferSampleRef.current = null;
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
      if (result.startsWith("Downloaded and verified ")) {
        await recordActivity("downloaded_to_pc", transfer.fileName, transfer.size, transfer.id);
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (message.toLowerCase().includes("cancelled")) setNotice("Transfer cancelled. The incomplete file was discarded.");
      else setError(message);
    } finally {
      setDownloadingTransferId("");
      transferSampleRef.current = null;
    setTransferProgress(null);
    }
  }

  async function refreshHostTransfers() {
    if (!isTauri()) return;
    try {
      const items = await invoke<TransferMetadata[]>("list_host_transfers");
      setHostTransfers(items);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  function openTransferCenter() {
    setHistoryOpen(true);
    setActivityFilter("all");
    setActivitySearch("");
    void refreshHostTransfers();
    void refreshTransfers();
    void refreshActivity();
  }

  async function refreshActivity() {
    if (!isTauri()) return;
    try {
      const entries = await invoke<ActivityEntry[]>("list_activity");
      setActivityEntries(entries);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function recordActivity(action: ActivityEntry["action"], fileName: string, size: number, transferId?: string) {
    if (!isTauri()) return;
    try {
      await invoke("record_activity", { action, fileName, size, transferId: transferId ?? null });
      await refreshActivity();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  const activityActionLabel: Record<ActivityEntry["action"], string> = {
    received_on_pc: "Received on this PC",
    downloaded_to_pc: "Downloaded to this PC",
    saved_to_pc: "Saved to this PC",
    sent_to_device: "Sent to device",
  };

  const normalizedActivitySearch = activitySearch.trim().toLocaleLowerCase();
  const filteredActivityEntries = activityEntries.filter((entry) => {
    const searchableText = `${entry.fileName} ${activityActionLabel[entry.action]}`.toLocaleLowerCase();
    const matchesSearch = searchableText.includes(normalizedActivitySearch);
    const matchesDirection = activityFilter === "all"
      || (activityFilter === "received" && entry.action !== "sent_to_device")
      || (activityFilter === "shared" && entry.action === "sent_to_device");
    return matchesSearch && matchesDirection;
  });
  const filteredHostTransfers = hostTransfers.filter((transfer) =>
    transfer.fileName.toLocaleLowerCase().includes(normalizedActivitySearch),
  );
  const filteredPeerTransfers = transfers.filter((transfer) =>
    transfer.fileName.toLocaleLowerCase().includes(normalizedActivitySearch),
  );

  async function saveHostTransfer(transfer: TransferMetadata) {
    if (!isTauri()) return;
    setError("");
    setNotice("");
    try {
      const message = await invoke<string>("save_host_transfer", { transferId: transfer.id });
      setNotice(message);
      if (message.startsWith("Saved ")) {
        await recordActivity("saved_to_pc", transfer.fileName, transfer.size, transfer.id);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function queueHostFile(path: string) {
    if (!isTauri() || launchingHostTransfer || cancelingHostFile) return;
    setError("");
    try {
      const selected = await invoke<HostFileSelection>("queue_host_file", { path });
      setPendingHostFile(selected);
      setGestureProgress(0);
      setGestureGrabbed(false);
      setGestureModalOpen(false);
      setGestureModalClosing(false);
      setGestureStatus("Show an open hand, then close it to capture the file");
      setNotice("File ready · open your hand, then close it to grab and send.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function chooseHostFile() {
    if (!isTauri() || launchingHostTransfer || cancelingHostFile) return;
    setError("");
    setNotice("");
    try {
      const selected = await invoke<HostFileSelection | null>("select_host_file");
      if (selected) {
        setPendingHostFile(selected);
        setGestureProgress(0);
        setGestureGrabbed(false);
        setGestureModalOpen(false);
        setGestureModalClosing(false);
        setGestureStatus("Show an open hand, then close it to capture the file");
        setNotice("File ready · close your hand to capture, then move toward or away to release.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function cancelHostFileSelection() {
    if (!pendingHostFile || launchingHostTransfer || cancelingHostFile || !isTauri()) return;
    setCancelingHostFile(true);
    setPendingHostFile(null);
    setGestureProgress(0);
    setGestureGrabbed(false);
    setGestureModalOpen(false);
    setGestureModalClosing(false);
    setGestureStatus("Camera off · choose a file to activate Air Grab");
    setNotice("File selection cancelled. Camera is off.");
    setError("");
    try {
      await invoke("clear_pending_host_file");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCancelingHostFile(false);
    }
  }

  async function launchHostTransfer() {
    if (!pendingHostFile || launchingHostTransfer || cancelingHostFile || uploading || downloadingTransferId.length > 0 || !isTauri()) return;
    setLaunchingHostTransfer(true);
    setGestureModalOpen(false);
    transferSampleRef.current = null;
    setTransferProgress(null);
    setError("");
    setNotice("");
    try {
      const result = await invoke<string>("launch_host_transfer");
      setNotice(result);
      if (pendingHostFile) await recordActivity("sent_to_device", pendingHostFile.fileName, pendingHostFile.size);
      setPendingHostFile(null);
      await refreshTransfers();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (message.toLowerCase().includes("cancelled")) setNotice("Transfer cancelled. The incomplete upload was discarded.");
      else setError(message);
    } finally {
      setLaunchingHostTransfer(false);
      transferSampleRef.current = null;
    setTransferProgress(null);
    }
  }


  // Air Grab: open palm arms the gesture; a sustained fist captures the file.
  // A clear change in apparent palm size then releases it (toward or away from camera).
  useEffect(() => {
    if (!pendingHostFile || launchingHostTransfer || uploading || downloadingTransferId.length > 0 || !isTauri()) return;
    let cancelled = false;
    let animationFrame = 0;
    let stream: MediaStream | null = null;
    let landmarker: import("@mediapipe/tasks-vision").HandLandmarker | null = null;
    let lastVideoTime = -1;
    let lastSeenAt = 0;
    let fistStartedAt = 0;
    let depthStartedAt = 0;
    let armed = false;
    let captured = false;
    let sent = false;
    let capturedPalmWidth = 0;

    async function startHandTracking() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("This Windows device does not expose camera access to Airling.");
        }
        setGestureStatus("Requesting camera permission…");
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: "user", width: { ideal: 960 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } },
        });
        if (cancelled) { stream.getTracks().forEach((track) => track.stop()); return; }
        const video = cameraVideoRef.current;
        const canvas = cameraOverlayRef.current;
        if (!video || !canvas) throw new Error("Camera preview is not available.");
        video.srcObject = stream;
        await video.play();

        setGestureStatus("Loading hand recognition…");
        const vision = await import("@mediapipe/tasks-vision");
        const fileset = await vision.FilesetResolver.forVisionTasks(
          "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm",
        );
        landmarker = await vision.HandLandmarker.createFromOptions(fileset, {
          baseOptions: {
            modelAssetPath: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
            delegate: "GPU",
          },
          runningMode: "VIDEO",
          numHands: 1,
        });
        if (cancelled) return;
        setGestureStatus("Show an open hand to arm Air Grab");

        const detect = () => {
          if (cancelled || !landmarker || !video || video.readyState < 2) {
            if (!cancelled) animationFrame = requestAnimationFrame(detect);
            return;
          }
          if (video.currentTime !== lastVideoTime) {
            lastVideoTime = video.currentTime;
            const result = landmarker.detectForVideo(video, performance.now());
            const hand = result.landmarks?.[0];
            if (hand?.length) {
              const now = performance.now();
              lastSeenAt = now;
              const wrist = hand[0];
              const fingerPairs = [[8, 6], [12, 10], [16, 14], [20, 18]];
              const extendedFingers = fingerPairs.filter(([tip, pip]) => {
                const tipDistance = Math.hypot(hand[tip].x - wrist.x, hand[tip].y - wrist.y);
                const pipDistance = Math.hypot(hand[pip].x - wrist.x, hand[pip].y - wrist.y);
                return tipDistance > pipDistance * 1.18;
              }).length;
              const palmWidth = Math.hypot(hand[5].x - hand[17].x, hand[5].y - hand[17].y);
              const openPalm = extendedFingers >= 3;
              const closedHand = extendedFingers <= 1;

              if (!captured && openPalm) {
                armed = true;
                fistStartedAt = 0;
                setGestureGrabbed(false);
                setGestureProgress(0);
                setGestureStatus("Open hand detected · close your hand to capture");
              } else if (!captured && armed && closedHand) {
                if (fistStartedAt === 0) fistStartedAt = now;
                const progress = Math.max(0, Math.min(1, (now - fistStartedAt) / 340));
                setGestureProgress(progress);
                setGestureStatus(progress >= 1 ? "File captured · move toward or away to release" : "Closing hand · hold to capture");
                if (progress >= 1) {
                  captured = true;
                  capturedPalmWidth = Math.max(palmWidth, 0.001);
                  depthStartedAt = 0;
                  setGestureGrabbed(true);
                  setGestureModalOpen(true);
                  setGestureProgress(0);
                  setGestureStatus("Captured · move your closed hand toward or away from the screen");
                }
              } else if (captured && closedHand) {
                const depthRatio = palmWidth / capturedPalmWidth;
                const depthDelta = Math.abs(depthRatio - 1);
                const movedInDepth = depthDelta >= 0.18;
                if (movedInDepth) {
                  if (depthStartedAt === 0) depthStartedAt = now;
                  const progress = Math.max(0, Math.min(1, (now - depthStartedAt) / 190));
                  setGestureProgress(progress);
                  setGestureStatus(depthRatio > 1
                    ? "Moving toward you · releasing file…"
                    : "Moving away · releasing file…");
                  if (progress >= 1 && !sent) {
                    sent = true;
                    setGestureModalClosing(true);
                    setGestureStatus("Released · sending file to Android…");
                    window.setTimeout(() => {
                      if (!cancelled) void launchHostTransfer();
                    }, 360);
                  }
                } else {
                  depthStartedAt = 0;
                  setGestureProgress(0);
                  setGestureStatus("Captured · move toward or away from the screen to release");
                }
              } else if (!captured && armed) {
                fistStartedAt = 0;
                setGestureProgress(0);
                setGestureStatus("Open hand detected · close your hand to capture");
              } else if (!captured) {
                setGestureProgress(0);
                setGestureStatus("Show an open hand to arm Air Grab");
              }
            } else if (nowElapsed() - lastSeenAt > 1200 && !captured) {
              armed = false;
              fistStartedAt = 0;
              setGestureProgress(0);
              setGestureStatus("Show an open hand to arm Air Grab");
            }
          }
          if (!cancelled) animationFrame = requestAnimationFrame(detect);
        };
        animationFrame = requestAnimationFrame(detect);
      } catch (cause) {
        if (!cancelled) {
          setGestureStatus("Air gesture unavailable");
          setError("Air gesture could not start: " + (cause instanceof Error ? cause.message : String(cause)) + " Use the Send file button instead.");
        }
      }
    }

    function nowElapsed() { return performance.now(); }

    void startHandTracking();
    return () => {
      cancelled = true;
      cancelAnimationFrame(animationFrame);
      landmarker?.close();
      stream?.getTracks().forEach((track) => track.stop());
      if (cameraVideoRef.current) cameraVideoRef.current.srcObject = null;
      const context = cameraOverlayRef.current?.getContext("2d");
      if (context && cameraOverlayRef.current) context.clearRect(0, 0, cameraOverlayRef.current.width, cameraOverlayRef.current.height);
    };
  }, [pendingHostFile, launchingHostTransfer, uploading, downloadingTransferId]);

  async function uploadTransfer() {
    if (!selectedServer || !sessionToken || launchingHostTransfer || downloadingTransferId.length > 0 || !isTauri()) return;
    setUploading(true);
    transferSampleRef.current = null;
    setTransferProgress(null);
    setError("");
    setNotice("");
    try {
      const uploaded = await invoke<TransferMetadata | null>("upload_transfer", {
        server: selectedServer,
        token: sessionToken,
        certificatePem,
      });
      if (uploaded) {
        setNotice(`Uploaded and verified ${uploaded.fileName}.`);
        await recordActivity("sent_to_device", uploaded.fileName, uploaded.size, uploaded.id);
        await refreshTransfers();
      } else {
        setNotice("Upload cancelled.");
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (message.toLowerCase().includes("cancelled")) setNotice("Transfer cancelled. The incomplete upload was discarded.");
      else setError(message);
    } finally {
      setUploading(false);
      transferSampleRef.current = null;
    setTransferProgress(null);
    }
  }
  async function claimPairing() {
    if (!selectedServer || pairingCode.length !== 6 || verificationCode.length !== 6 || !isTauri()) return;

    setPairing(true);
    setError("");
    setNotice("");
    try {
      const result = await invoke<PairingResult>("claim_pairing", {
        server: selectedServer,
        code: pairingCode,
        verificationCode,
      });
      setCertificatePem(result.certificatePem);
      setSessionToken(result.token);
      setPaired(true);
      await refreshTransfers(result.token);
      setPairingCode("");
      setVerificationCode("");
      setNotice("This device is paired. Your session token stays in memory for this app session.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPairing(false);
    }
  }

  return (
    <main className={"shell " + (fileDropActive ? "file-drop-active" : "")}>
      {fileDropActive && (
        <div className="file-drop-overlay" aria-live="polite" aria-label="File drop zone active">
          <div className="file-drop-card">
            <span className="file-drop-orbit" aria-hidden="true"><i /></span>
            <div className="file-drop-document" aria-hidden="true"><span>＋</span></div>
            <strong>Drop to add to Airling</strong>
            <small>Your file will be ready to send to your paired phone.</small>
          </div>
        </div>
      )}
      <header className="topbar">
        <div className="wordmark"><span className="mark">A</span> airling</div>
        <div className="topbar-actions">
          <button className="history-link" onClick={openTransferCenter}>Files &amp; activity <span>{hostTransfers.length + transfers.length}</span></button>
          <Badge className={`status host-${hostServerStatus.status}`} color={hostServerStatus.status === "running" ? "jade" : hostServerStatus.status === "error" ? "red" : "gray"} variant="soft" title={hostServerStatus.message ?? "Airling local sharing status"}>
            {hostServerStatus.status === "running" ? "Sharing ready" : hostServerStatus.status === "starting" ? "Starting Airling" : hostServerStatus.status === "stopped" ? "Sharing paused" : "Host needs attention"}
          </Badge>
        </div>
      </header>

      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow">YOUR LOCAL FILE SPACE</p>
          <h1>Send files.<br /><em>Simply.</em></h1>
          <p className="intro">
            Your devices, connected privately on the same network.
          </p>
        </div>
        <div className="hero-actions">
          <Button className="scan" color="jade" variant="solid" size="3" onClick={discover} disabled={scanning || pairing}>
            {scanning ? "Searching…" : "Find other PCs"}
          </Button>
        </div>
      </section>
      <div className="app-feedback-slot" aria-live="polite">
        {error && <p className="error" role="alert">{error}</p>}
        {!error && notice && <p className="notice" role="status">{notice}</p>}
      </div>

      <section className="host-control-card">
        <div className="host-control-heading">
          <div>
            <p className="eyebrow">YOUR DEVICE</p>
            <h2>Share with nearby devices</h2>
            <p>Airling manages the secure transfer service automatically. No terminal or network setup needed.</p>
          </div>
          <div className={"host-status-indicator host-status-" + hostServerStatus.status}>
            <span className="host-status-dot" />
            <span>{hostServerStatus.status === "running" ? "Ready" : hostServerStatus.status === "starting" ? "Starting" : hostServerStatus.status === "stopped" ? "Paused" : "Needs attention"}</span>
          </div>
        </div>

        {hostTransfers.length > 0 && (
          <div className="history-entry-row">
            <div><strong>Received on this PC</strong><small>{hostTransfers.length} file{hostTransfers.length === 1 ? "" : "s"} available in Airling</small></div>
            <button className="text-action" onClick={openTransferCenter}>View files →</button>
          </div>
        )}

        {hostIncomingTransfer && (
          <div className="host-arrival-banner" role="status" aria-live="polite">
            <span className="host-arrival-orbit"><i /></span>
            <div>
              <strong>New file available to paired devices</strong>
              <small>{hostIncomingTransfer.fileName} · {(hostIncomingTransfer.size / 1024 / 1024).toFixed(2)} MB · verified by Airling</small>
            </div>
          </div>
        )}

{hostServerStatus.status === "running" && (
        <section className="host-send-panel">
          <div className="host-send-heading">
            <div>
              <strong>Send to this Android</strong>
              <small>Choose a file or drop it into this window. Open your hand, then close it to grab and send.</small>
            </div>
            <Button className="select-device" color="jade" variant="soft" size="2" onClick={chooseHostFile} disabled={launchingHostTransfer || cancelingHostFile || uploading || downloadingTransferId.length > 0}>
              {pendingHostFile ? "Choose another file" : "Choose file"}
            </Button>
          </div>
          {pendingHostFile && (
            <>
              <div className={"host-file-stage file-tone-" + fileTypeTone(pendingHostFile.fileName) + (gestureGrabbed ? " is-grabbed" : "")} aria-live="polite">
                <div
                  key={pendingHostFile.fileName}
                  className={"host-floating-file" + (launchingHostTransfer ? " is-sending" : "")}
                  aria-label={pendingHostFile.fileName}
                >
                  <div className="host-file-document" aria-hidden="true"><div className="host-file-document-head"><span>{fileTypeIcon(pendingHostFile.fileName)}</span><b>{pendingHostFile.fileName.split(".").pop()?.toUpperCase() ?? "FILE"}</b></div><i /><i /><i /><strong>{pendingHostFile.fileName}</strong></div>
                </div>
              </div>
              {launchingHostTransfer && transferProgress && (
                <div className="transfer-progress" role="status" aria-live="polite">
                  <div className="transfer-progress-label">
                    <strong>Sending {transferProgress.fileName} to Android</strong>
                    <span>{transferProgress.totalBytes > 0 ? Math.min(100, Math.round(transferProgress.transferredBytes / transferProgress.totalBytes * 100)) : 0}%</span>
                  </div>
                  <progress max={transferProgress.totalBytes || 1} value={Math.min(transferProgress.transferredBytes, transferProgress.totalBytes)} />
                  <div className="transfer-progress-meta">
                    <small>{(transferProgress.transferredBytes / 1024 / 1024).toFixed(1)} MB / {(transferProgress.totalBytes / 1024 / 1024).toFixed(1)} MB</small>
                    <small>{transferProgress.transferredBytes >= transferProgress.totalBytes && transferProgress.totalBytes > 0
                      ? "Verifying integrity…"
                      : transferProgress.speedBytesPerSecond > 0
                        ? `${(transferProgress.speedBytesPerSecond / 1024 / 1024).toFixed(1)} MB/s · ${transferProgress.etaSeconds === null ? "Calculating time…" : transferProgress.etaSeconds >= 3600 ? `${Math.floor(transferProgress.etaSeconds / 3600)}h ${Math.ceil((transferProgress.etaSeconds % 3600) / 60)}m left` : transferProgress.etaSeconds >= 60 ? `${Math.floor(transferProgress.etaSeconds / 60)}m ${Math.ceil(transferProgress.etaSeconds % 60)}s left` : `${Math.ceil(transferProgress.etaSeconds)}s left`}`
                        : "Calculating speed…"}</small>
                  </div>
                  {transferProgress.transferredBytes < transferProgress.totalBytes && (
                    <button className="select-device transfer-cancel" type="button" onClick={cancelActiveTransfer}>Cancel transfer</button>
                  )}
                </div>
              )}
              <div className="host-gesture-row" aria-label="Hand gesture recognition status">
                <div className="host-camera-preview" aria-hidden="true">
                  <video ref={cameraVideoRef} autoPlay muted playsInline />
                  <canvas ref={cameraOverlayRef} className="host-camera-overlay" />
                </div>
                <div className="host-gesture-copy">
                  <strong>Air Grab</strong>
                  <small>{gestureStatus}</small>
                  <div className="host-gesture-meter"><span style={{ width: (gestureProgress * 100) + "%" }} /></div>
                  <small>Open your palm, then close your hand to grab the document.</small>
                </div>
              </div>
              <div className="host-file-actions">
                <Button className="select-device host-send-now" color="jade" variant="solid" size="3" onClick={launchHostTransfer} disabled={launchingHostTransfer || cancelingHostFile || uploading || downloadingTransferId.length > 0}>
                  {launchingHostTransfer ? "Sending…" : "Send file"}
                </Button>
                <Button className="select-device host-cancel-selection" color="gray" variant="soft" size="3" onClick={cancelHostFileSelection} disabled={launchingHostTransfer || cancelingHostFile || uploading || downloadingTransferId.length > 0}>
                  {cancelingHostFile ? "Cancelling…" : "Cancel"}
                </Button>
              </div>
            </>
          )}
        </section>
        )}
        <details className="compact-settings">
          <summary>Sharing and visibility settings</summary>
        <div className="host-switch-list">
          <div className="host-switch-row">
            <div className="host-switch-copy">
              <strong>Share files from this PC</strong>
              <small>Allow paired devices to send files here and access shared transfers.</small>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={hostServerStatus.enabled}
              aria-label="Share files from this PC"
              className={"toggle-switch " + (hostServerStatus.enabled ? "on" : "")}
              onClick={() => updateHostSharing(!hostServerStatus.enabled)}
              disabled={updatingHostSettings || hostServerStatus.status === "starting"}
            ><span /></button>
          </div>
          <div className="host-switch-row">
            <div className="host-switch-copy">
              <strong>Visible on local network</strong>
              <small>Let nearby Airling devices find this PC automatically. Paired devices can still connect when discovery is off.</small>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={hostServerStatus.discoverable}
              aria-label="Visible on local network"
              className={"toggle-switch " + (hostServerStatus.discoverable ? "on" : "")}
              onClick={() => updateHostDiscoverability(!hostServerStatus.discoverable)}
              disabled={updatingHostSettings || hostServerStatus.status !== "running"}
            ><span /></button>
          </div>
        </div>

        <div className="host-service-footer">
          <span className={"service-light " + (hostServerStatus.status === "running" ? "active" : "")} />
          <span>{hostServerStatus.status === "running"
            ? (hostServerStatus.discoverable ? "Secure sharing active · Discoverable" : "Secure sharing active · Hidden from discovery")
            : hostServerStatus.status === "starting" ? "Preparing secure sharing…" : hostServerStatus.status === "stopped" ? "Sharing is paused" : "The sharing service needs attention"}</span>
          {hostServerStatus.status === "error" && (
            <button className="select-device" onClick={() => updateHostSharing(true)} disabled={updatingHostSettings}>Retry</button>
          )}
        </div>
        {hostServerStatus.message && <p className="error" role="alert">{hostServerStatus.message}</p>}
        </details>

        {hostServerStatus.status === "running" && (
          <details className="compact-pairing">
            <summary>Pair a new device</summary>
          <div className="host-pairing">
            <div className="host-pairing-intro">
              <div>
                <strong>Pair a new device</strong>
                <small>{hostServerStatus.discoverable
                  ? "Generate a temporary QR to connect another Airling device securely."
                  : "Enable local network visibility before creating a pairing QR."}</small>
              </div>
              <button className="pair" onClick={createHostPairing} disabled={creatingHostPairing || updatingHostSettings || !hostServerStatus.discoverable}>
                {creatingHostPairing ? "Generating…" : !hostServerStatus.discoverable ? "Enable visibility to pair" : hostPairingInfo ? "New QR" : "Generate QR"}
              </button>
            </div>
            {hostPairingInfo && (
              <div className={"host-pairing-details" + (hostPairingClosing ? " is-closing" : "")}>
                <div className="host-qr-layout">
                  <div className="host-qr-frame">
                    <img
                      className="host-pairing-qr"
                      src={"data:image/svg+xml;charset=utf-8," + encodeURIComponent(hostPairingInfo.qrSvg)}
                      alt="Secure Airling device pairing QR code"
                    />
                  </div>
                  <div className="host-qr-copy">
                    <span className="host-qr-kicker">SCAN TO CONNECT</span>
                    <strong>Open Airling on your phone</strong>
                    <small>Scan once to connect. Airling securely saves the pairing and reconnects automatically after app or PC restarts.</small>
                    <div className="host-code-row">
                      <div>
                        <small>BACKUP PAIRING CODE · 2 MINUTES</small>
                        <strong className="host-code">{hostPairingInfo.code}</strong>
                      </div>
                      <button className="select-device" onClick={() => copyHostValue(hostPairingInfo.code, "Pairing code")}>Copy</button>
                    </div>
                  </div>
                </div>
                <div className="host-verification-code">
                  <small>MANUAL PAIRING · VERIFY THIS NUMBER ON BOTH DEVICES</small>
                  <strong>{hostPairingInfo.verificationCode}</strong>
                </div>
              </div>
            )}
          </div>
          </details>
        )}
      </section>

      <section className="devices" aria-live="polite">
        <div className="section-heading">
          <h2>Other Airling hosts</h2>
          <span>{servers.length}</span>
        </div>
        {servers.length === 0 ? (
          <div className="empty">
            <div className="radar"><span /><span /><span /></div>
            <p>{scanning ? "Looking for other Airling PCs…" : "No devices found yet"}</p>
            <small>This search finds other Airling hosts. Pair your phone by scanning the QR code in the panel above.</small>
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
  <h3>Send to a paired device</h3>
  <div className="transfer-actions">
    <button className="select-device" onClick={uploadTransfer} disabled={uploading || launchingHostTransfer || downloadingTransferId.length > 0}>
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
     <div className="transfer-progress-meta">
       <small>{(transferProgress.transferredBytes / 1024 / 1024).toFixed(1)} MB of {(transferProgress.totalBytes / 1024 / 1024).toFixed(1)} MB</small>
       <small>{transferProgress.transferredBytes >= transferProgress.totalBytes && transferProgress.totalBytes > 0
         ? "Verifying integrity…"
         : transferProgress.speedBytesPerSecond > 0
           ? `${(transferProgress.speedBytesPerSecond / 1024 / 1024).toFixed(1)} MB/s · ${transferProgress.etaSeconds === null ? "Calculating time…" : `${Math.ceil(transferProgress.etaSeconds)}s left`}`
           : "Calculating transfer speed…"}</small>
     </div>
     {transferProgress.transferredBytes < transferProgress.totalBytes && (
       <button className="select-device transfer-cancel" type="button" onClick={cancelActiveTransfer}>
         Cancel transfer
       </button>
     )}
   </div>
 )}
 <div className="history-entry-row peer-history-entry">
   <div><strong>Shared with this device</strong><small>{transfers.length} file{transfers.length === 1 ? "" : "s"} available</small></div>
   <button className="text-action" onClick={openTransferCenter}>View files →</button>
 </div>
            </>
          ) : (
            <>
              <p>Enter the one-time pairing code and the six-digit security number shown on the other Airling device. Airling verifies the number before trusting its certificate.</p>
              <div className="pairing-controls">
                <input
                  aria-label="Six-digit pairing code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="Pairing code"
                  value={pairingCode}
                  onChange={(event) => setPairingCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                />
                <input
                  aria-label="Six-digit security number"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="Security number"
                  value={verificationCode}
                  onChange={(event) => setVerificationCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                />
                <button className="pair" onClick={claimPairing} disabled={pairing || pairingCode.length !== 6 || verificationCode.length !== 6}>
                  {pairing ? "Verifying…" : "Pair device"}
                </button>
              </div>
            </>
          )}
        </section>
      )}
      {historyOpen && (
        <div
          className="history-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="history-title"
          onClick={(event) => { if (event.target === event.currentTarget) setHistoryOpen(false); }}
        >
          <section className="history-window">
            <header className="history-window-header">
              <div><p className="eyebrow">AIRLING FILES</p><h2 id="history-title">Files &amp; activity</h2><small>Search and manage files currently available through your paired devices.</small></div>
              <button className="history-close" onClick={() => setHistoryOpen(false)} aria-label="Close files and activity">×</button>
            </header>
            <div className="activity-toolbar">
              <div className="activity-search">
                <span aria-hidden="true">⌕</span>
                <input
                  type="search"
                  value={activitySearch}
                  onChange={(event) => setActivitySearch(event.target.value)}
                  placeholder="Search by file name"
                  aria-label="Search files by name"
                />
                {activitySearch && <button type="button" onClick={() => setActivitySearch("")} aria-label="Clear search">×</button>}
              </div>
              <div className="activity-filters" role="group" aria-label="Filter files by direction">
                {(["all", "received", "shared"] as ActivityFilter[]).map((filter) => (
                  <button
                    key={filter}
                    type="button"
                    className={activityFilter === filter ? "active" : ""}
                    aria-pressed={activityFilter === filter}
                    onClick={() => setActivityFilter(filter)}
                  >
                    {filter === "all" ? "All files" : filter === "received" ? "Received" : "Shared"}
                  </button>
                ))}
              </div>
            </div>
            <div className="history-section">
                <div className="history-section-heading">
                  <h3>Recent activity</h3>
                  <span>{filteredActivityEntries.length}</span>
                </div>
                {filteredActivityEntries.length === 0 ? (
                  <p className="transfer-empty">Completed transfers and file actions will appear here.</p>
                ) : (
                  <ul className="transfer-list">
                    {filteredActivityEntries.map((entry) => (
                      <li key={entry.id} className="transfer-item">
                        <span className="transfer-file-icon" aria-hidden="true">{fileTypeIcon(entry.fileName)}</span>
                        <div className="transfer-info">
                          <strong>{entry.fileName}</strong>
                          <small>{activityActionLabel[entry.action]} · {(entry.size / 1024 / 1024).toFixed(2)} MB · {new Date(entry.occurredAtMs).toLocaleString()}</small>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            {(activityFilter === "all" || activityFilter === "received") && (
              <div className="history-section">
                <div className="history-section-heading"><h3>Received on this PC</h3><span>{filteredHostTransfers.length}</span></div>
                {filteredHostTransfers.length === 0 ? <p className="transfer-empty">{normalizedActivitySearch ? "No received files match your search." : "No files have arrived on this PC yet."}</p> : (
                  <ul className="transfer-list">
                    {filteredHostTransfers.map((transfer) => (
                      <li key={transfer.id} className="transfer-item">
                        <span className="transfer-file-icon" aria-hidden="true">{fileTypeIcon(transfer.fileName)}</span>
                        <div className="transfer-info"><strong>{transfer.fileName}</strong><small>{(transfer.size / 1024 / 1024).toFixed(2)} MB · {new Date(transfer.createdAt).toLocaleString()}</small></div>
                        <button className="download-transfer" onClick={() => void saveHostTransfer(transfer)}>Save to PC</button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {(activityFilter === "all" || activityFilter === "shared") && (
              <div className="history-section">
                <div className="history-section-heading"><h3>Available from selected device</h3><span>{filteredPeerTransfers.length}</span></div>
                {filteredPeerTransfers.length === 0 ? <p className="transfer-empty">{normalizedActivitySearch ? "No shared files match your search." : "No shared files are available from the selected device."}</p> : (
                  <ul className="transfer-list">
                    {filteredPeerTransfers.map((transfer) => (
                      <li key={transfer.id} className={"transfer-item " + (incomingTransferId === transfer.id ? "transfer-arrived" : "")}>
                        <span className="transfer-file-icon" aria-hidden="true">{fileTypeIcon(transfer.fileName)}</span>
                        <div className="transfer-info"><strong>{transfer.fileName}</strong><small>{(transfer.size / 1024 / 1024).toFixed(2)} MB · {new Date(transfer.createdAt).toLocaleString()}</small></div>
                        <button className="download-transfer" onClick={() => void downloadTransfer(transfer)} disabled={downloadingTransferId.length > 0 || uploading || launchingHostTransfer}>{downloadingTransferId === transfer.id ? "Downloading…" : "Download to PC"}</button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <div className="history-window-footer"><span>Received files stay in Airling until you save a copy. Shared files remain on the selected device.</span><button className="select-device" onClick={() => { void refreshHostTransfers(); void refreshTransfers(); }}>Refresh files</button></div>
          </section>
        </div>
      )}
      {pendingHostFile && gestureModalOpen && (
        <div className={"air-grab-modal" + (gestureModalClosing ? " is-closing" : "")} role="dialog" aria-modal="true" aria-label="Air Grab file capture">
          <div className={"air-grab-modal-card file-tone-" + fileTypeTone(pendingHostFile.fileName)}>
            <span className="air-grab-kicker">AIRLING · AIR GRAB</span>
            <div className="air-grab-file-visual" aria-hidden="true">
              <span>{fileTypeIcon(pendingHostFile.fileName)}</span>
              <b>{pendingHostFile.fileName.split(".").pop()?.toUpperCase() ?? "FILE"}</b>
            </div>
            <strong className="air-grab-file-name">{pendingHostFile.fileName}</strong>
            <small className="air-grab-instruction">{gestureStatus}</small>
            <div className="air-grab-meter"><span style={{ width: (gestureProgress * 100) + "%" }} /></div>
            <small className="air-grab-hint">Keep your fist closed, then bring it closer or move it away from the screen.</small>
            <button className="select-device air-grab-cancel" type="button" onClick={cancelHostFileSelection}>Cancel selection</button>
          </div>
        </div>
      )}
      <footer><span className="footer-mark" aria-hidden="true">⌁</span><span>DISCOVERY DOES NOT AUTHORIZE ACCESS · ONE-TIME PAIRING REQUIRED</span></footer>
    </main>
  );
}
