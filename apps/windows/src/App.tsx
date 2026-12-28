/// <reference types="vite/client" />
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Button } from "@radix-ui/themes";
import airlingLogo from "../../../docs/airling-logo.png";
import { FolderReceive } from "./components/ui/folder-receive";
import { CrystalSelect } from "./components/ui/crystal-select";
import { GlowingCard } from "./components/ui/glowing-effect";
import { BorderBeam } from "./components/ui/border-beam";
import { MovingBorderButton } from "./components/ui/moving-border";
import { DraggableCard } from "./components/ui/draggable-card";
import { FocusCards } from "./components/ui/focus-cards";
import { GlassBadge } from "./components/glassyui";

interface DiscoveredServer {
  serviceName: string;
  deviceType: "android";
  host: string;
  addresses: string[];
  port: number;
  protocolVersion: string;
  httpPath: string;
  pairingPath: string;
  eventsPath: string;
  scheme: "http" | "https" | "local";
  tlsFingerprint: string;
}

type ConnectionStatus = "connecting" | "connected" | "reconnecting" | "disconnected" | "unavailable";

let eventConnectionSequence = 0;
let hostEventConnectionSequence = 0;

interface PhoneNotification {
  id: string;
  packageName: string;
  appName: string;
  title: string;
  text: string;
  postedAtUnixMs: number;
}

interface ServerEvent {
  type: "connection.ready" | "transfer.receiving" | "transfer.progress" | "transfer.created" | "transfer.failed" | "pairing.completed" | "notification.received";
  protocolVersion: string;
  occurredAt: string;
  transfer?: Pick<TransferMetadata, "id" | "fileName" | "size"> & Partial<Pick<TransferMetadata, "sha256" | "createdAt">> & { receivedBytes?: number };
  transferId?: string;
  receivedBytes?: number;
  totalBytes?: number;
  notification?: PhoneNotification;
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
  hostAddress: string;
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

function playFileReceivedSound() {
  try {
    const audio = new window.AudioContext();
    const now = audio.currentTime;
    const notes = [
      { frequency: 740, start: 0 },
      { frequency: 988, start: 0.12 },
    ];
    for (const note of notes) {
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(note.frequency, now + note.start);
      gain.gain.setValueAtTime(0.0001, now + note.start);
      gain.gain.exponentialRampToValueAtTime(0.1, now + note.start + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + 0.2);
      oscillator.connect(gain);
      gain.connect(audio.destination);
      oscillator.start(now + note.start);
      oscillator.stop(now + note.start + 0.21);
    }
    window.setTimeout(() => { void audio.close().catch(() => {}); }, 500);
  } catch {
    // Receiving must continue even if the platform blocks audio playback.
  }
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

function formatTransferEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "Calculating time…";
  if (seconds >= 3600) {
    return `${Math.floor(seconds / 3600)}h ${Math.ceil((seconds % 3600) / 60)}m left`;
  }
  if (seconds >= 60) {
    return `${Math.floor(seconds / 60)}m ${Math.ceil(seconds % 60)}s left`;
  }
  return `${Math.ceil(seconds)}s left`;
}

function formatTransferRate(speedBytesPerSecond: number, etaSeconds: number | null): string {
  if (speedBytesPerSecond <= 0) return "Calculating speed…";
  return `${(speedBytesPerSecond / 1024 / 1024).toFixed(1)} MB/s · ${formatTransferEta(etaSeconds)}`;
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

function InteractivePairingQr({
  qrSvg,
  onRefresh,
  disabled,
}: {
  qrSvg: string;
  onRefresh: () => void;
  disabled: boolean;
}) {
  const [pointer, setPointer] = useState({ x: 50, y: 50, tiltX: 0, tiltY: 0, active: false });
  const [pressed, setPressed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState(false);
  const [lens, setLens] = useState<{ x: number; y: number; id: number } | null>(null);
  const lensSequence = useRef(0);

  function triggerLens(x: number, y: number) {
    setLens({ x, y, id: ++lensSequence.current });
  }

  function moveGlass(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType === "touch") return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width;
    const y = (event.clientY - bounds.top) / bounds.height;
    setPointer({
      x: Math.max(0, Math.min(100, x * 100)),
      y: Math.max(0, Math.min(100, y * 100)),
      tiltX: (0.5 - y) * 10,
      tiltY: (x - 0.5) * 10,
      active: true,
    });
  }

  function pressGlass(event: ReactPointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width;
    const y = (event.clientY - bounds.top) / bounds.height;
    setPointer({
      x: Math.max(0, Math.min(100, x * 100)),
      y: Math.max(0, Math.min(100, y * 100)),
      tiltX: event.pointerType === "touch" ? 0 : (0.5 - y) * 10,
      tiltY: event.pointerType === "touch" ? 0 : (x - 0.5) * 10,
      active: true,
    });
    setPressed(true);
    const frame = event.currentTarget.querySelector<HTMLElement>(".host-qr-frame");
    if (frame && event.target instanceof Node && frame.contains(event.target)) {
      const frameBounds = frame.getBoundingClientRect();
      triggerLens(
        Math.max(0, Math.min(100, ((event.clientX - frameBounds.left) / frameBounds.width) * 100)),
        Math.max(0, Math.min(100, ((event.clientY - frameBounds.top) / frameBounds.height) * 100)),
      );
    }
  }

  function resetGlass() {
    setPointer((current) => ({ ...current, tiltX: 0, tiltY: 0, active: false }));
    setPressed(false);
  }

  async function refreshFromCrystal() {
    if (disabled || refreshing) return;
    setRefreshing(true);
    setRefreshError(false);
    triggerLens(50, 50);
    try {
      await onRefresh();
    } catch {
      setRefreshError(true);
    } finally {
      setRefreshing(false);
      setPressed(false);
    }
  }

  return (
    <div
      className={"host-qr-glass" + (pointer.active ? " is-interactive" : "") + (pressed ? " is-pressed" : "") + (refreshing ? " is-refreshing" : "")}
      onPointerMove={moveGlass}
      onPointerLeave={resetGlass}
      onPointerDown={pressGlass}
      onPointerUp={() => setPressed(false)}
      style={{
        padding: "14px",
        borderRadius: "44px",
        transformStyle: "preserve-3d",
        transform: `perspective(800px) rotateX(${pointer.tiltX}deg) rotateY(${pointer.tiltY}deg)`,
        background: `radial-gradient(circle at ${pointer.x}% ${pointer.y}%, rgba(255,255,255,.55), transparent 38%), linear-gradient(145deg, #ffffffcc, #ffffff30 45%, #b9a8ff55)`,
        boxShadow:
          "inset 0 1px 2px #fff, inset 0 -8px 18px #6b5cff33, 0 24px 50px #2a1f7a33",
      }}
    >
      <div className="host-qr-glass-rim" aria-hidden="true" />
      <div className="host-qr-glass-sheen" aria-hidden="true" />
      <div className="host-qr-glass-edge" aria-hidden="true" />
      <div
        className="host-qr-frame"
        style={{
          position: "relative",
          borderRadius: "32px",
          transform: "translateZ(24px)",
          overflow: "hidden",
          background: "#fff",
        }}
      >
        <img
          className="host-pairing-qr"
          src={"data:image/svg+xml;charset=utf-8," + encodeURIComponent(qrSvg)}
          alt="Secure Airling device pairing QR code"
          draggable={false}
        />
        <button
          type="button"
          aria-label="Generate a new secure pairing QR code"
          title="Toca el logo para generar un código nuevo"
          disabled={disabled || refreshing}
          onClick={() => void refreshFromCrystal()}
          style={{
            position: "absolute",
            left: "41%",
            top: "41%",
            width: "18%",
            height: "18%",
            padding: 0,
            border: 0,
            borderRadius: "50%",
            background: "#fff",
            boxShadow: "0 4px 14px rgba(42, 31, 122, 0.28), inset 0 1px 2px #fff",
            cursor: disabled || refreshing ? "wait" : "pointer",
            display: "grid",
            placeItems: "center",
            overflow: "hidden",
            transition: "transform 0.6s cubic-bezier(0.22, 1, 0.36, 1)",
            transform: refreshing ? "rotateY(360deg) scale(0.92)" : "rotateY(0deg) scale(1)",
          }}
        >
          <img
            src="/airling-logo.png"
            alt="Airling"
            draggable={false}
            style={{ width: "86%", height: "86%", objectFit: "contain", borderRadius: "50%" }}
          />
        </button>
        {lens && (
          <div
            key={lens.id}
            className="host-qr-refraction"
            aria-hidden="true"
            style={{ left: lens.x + "%", top: lens.y + "%" }}
            onAnimationEnd={() => setLens(null)}
          >
            <img
              src={"data:image/svg+xml;charset=utf-8," + encodeURIComponent(qrSvg)}
              alt=""
              draggable={false}
            />
          </div>
        )}
      </div>
      <button
        className="host-qr-crystal-trigger"
        type="button"
        aria-label="Generate a new secure pairing QR code"
        title="Generate a new QR code"
        disabled={disabled || refreshing}
        onClick={() => void refreshFromCrystal()}
      >
        <span className="host-qr-logo-orb" aria-hidden="true">
          <img src={airlingLogo} alt="" draggable={false} />
        </span>
        <span className="host-qr-trigger-copy">
          {refreshing ? "Creating secure code…" : refreshError ? "Could not refresh · Try again" : "Generate new QR"}
        </span>
        <span className="host-qr-trigger-spark" aria-hidden="true" />
      </button>
    </div>
  );
}

export default function App() {
  const [themeMode, setThemeMode] = useState<"light" | "dark">(() => {
    try {
      const saved = window.localStorage.getItem("airling-theme");
      return saved === "dark" ? "dark" : "light";
    } catch {
      return "light";
    }
  });
  useEffect(() => {
    document.documentElement.dataset.theme = themeMode;
    document.documentElement.dataset.lgTheme = themeMode;
    document.documentElement.style.colorScheme = themeMode;
    if (isTauri()) {
      void getCurrentWindow().setTheme(themeMode).catch(() => {
        // Native title-bar theming is optional; the in-app theme remains active.
      });
    }
    try {
      window.localStorage.setItem("airling-theme", themeMode);
    } catch {
      // Theme selection still applies for the current session if storage is unavailable.
    }
  }, [themeMode]);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [activePage, setActivePage] = useState<"transfer" | "nearby" | "connect" | "files" | "settings">("transfer");
  const [activitySearch, setActivitySearch] = useState("");
  const [filesView, setFilesView] = useState<"received" | "activity">("received");
  const [activityEntries, setActivityEntries] = useState<ActivityEntry[]>([]);
  const [servers, setServers] = useState<DiscoveredServer[]>([]);
  const [selectedServer, setSelectedServer] = useState<DiscoveredServer | null>(null);
  const [certificatePem, setCertificatePem] = useState("");
  const [paired, setPaired] = useState(false);
  const [sessionToken, setSessionToken] = useState("");
  const [, setTransfers] = useState<TransferMetadata[]>([]);
  const [, setLoadingTransfers] = useState(false);
  const downloadingTransferId = "";
  const uploading = false;
  const [transferProgress, setTransferProgress] = useState<TransferProgress | null>(null);
  const transferSampleRef = useRef<{ direction: TransferProgress["direction"]; fileName: string; bytes: number; at: number; speed: number } | null>(null);
  const uploadingRef = useRef(false);
  const hostOutgoingTransferRef = useRef(false);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>("disconnected");
  const [hostServerStatus, setHostServerStatus] = useState<HostServerStatus>({ status: "starting", enabled: true, discoverable: true });
  const [hostPairingInfo, setHostPairingInfo] = useState<HostPairingInfo | null>(null);
  const [hostPairingClosing, setHostPairingClosing] = useState(false);
  const [pairingPanelOpen, setPairingPanelOpen] = useState(false);
  const [hostIncomingTransfer, setHostIncomingTransfer] = useState<TransferMetadata | null>(null);
  const [hostReceivingTransfer, setHostReceivingTransfer] = useState<{ id: string; fileName: string; size: number; receivedBytes: number } | null>(null);
  const [closingIncomingTransferId, setClosingIncomingTransferId] = useState("");
  const [hostTransfers, setHostTransfers] = useState<TransferMetadata[]>([]);
  const [pendingHostFile, setPendingHostFile] = useState<HostFileSelection | null>(null);
  const [launchingHostTransfer, setLaunchingHostTransfer] = useState(false);
  const [hostSendCompleted, setHostSendCompleted] = useState(false);
  const [cancelingHostFile, setCancelingHostFile] = useState(false);
  const [gestureStatus, setGestureStatus] = useState("Waiting for camera…");
  const [gestureProgress, setGestureProgress] = useState(0);
  const [gestureGrabbed, setGestureGrabbed] = useState(false);
  const [gestureModalOpen, setGestureModalOpen] = useState(false);
  const [gestureModalClosing, setGestureModalClosing] = useState(false);
  const [airGrabFlashMode, setAirGrabFlashMode] = useState<"auto" | "off">("auto");
  const [airGrabFlashActive, setAirGrabFlashActive] = useState(false);
  const airGrabFlashModeRef = useRef<"auto" | "off">("auto");
  const cameraVideoRef = useRef<HTMLVideoElement | null>(null);
  const cameraOverlayRef = useRef<HTMLCanvasElement | null>(null);
  const [fileDropActive, setFileDropActive] = useState(false);
  const [creatingHostPairing, setCreatingHostPairing] = useState(false);
  const [updatingHostSettings, setUpdatingHostSettings] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [clipboardSyncEnabled, setClipboardSyncEnabled] = useState(() => window.localStorage.getItem("airling.clipboardSyncEnabled") !== "false");
  const [requestingFiles, setRequestingFiles] = useState(false);
  const [devicePresence, setDevicePresence] = useState<"checking" | "online" | "offline" | "unpaired">("unpaired");
  const [deviceLastSeen, setDeviceLastSeen] = useState<number | null>(null);
  const [findingDevice, setFindingDevice] = useState(false);
  const [deviceLocation, setDeviceLocation] = useState<"idle" | "found" | "not-found">("idle");
  const [deviceLocationAddress, setDeviceLocationAddress] = useState("");
  const [phoneNotifications, setPhoneNotifications] = useState<PhoneNotification[]>([]);
  const lastClipboardSyncText = useRef("");
  const clipboardSyncRemotePending = useRef<boolean | null>(null);
  const [serverLog, setServerLog] = useState("");
  const [serverLogError, setServerLogError] = useState("");
  const [loadingServerLog, setLoadingServerLog] = useState(false);


  useEffect(() => {
    if (!paired || !selectedServer || !sessionToken || !certificatePem || !isTauri()) {
      setDevicePresence("unpaired");
      setDeviceLastSeen(null);
      return;
    }
    let disposed = false;
    let busy = false;
    const checkPresence = async () => {
      if (disposed || busy) return;
      busy = true;
      try {
        const status = await invoke<"online" | "offline" | "unpaired">("check_android_presence", {
          server: selectedServer,
          token: sessionToken,
          certificatePem,
        });
        if (!disposed) {
          setDevicePresence(status);
          if (status === "online") setDeviceLastSeen(Date.now());
        }
      } catch {
        if (!disposed) setDevicePresence("offline");
      } finally {
        busy = false;
      }
    };
    setDevicePresence("checking");
    void checkPresence();
    const timer = window.setInterval(() => void checkPresence(), 5000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [paired, selectedServer, sessionToken, certificatePem]);

  useEffect(() => {
    if (!gestureModalOpen) return;
    const dialog = document.querySelector<HTMLElement>(".air-grab-modal");
    const focusable = () => dialog?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    dialog?.querySelector<HTMLElement>(".air-grab-cancel")?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const items = focusable();
      if (!items?.length) {
        event.preventDefault();
        dialog?.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [gestureModalOpen]);

  useEffect(() => {
    if (!historyOpen) return;
    const dialog = document.querySelector<HTMLElement>(".history-window");
    const focusable = () => dialog?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    const firstField = dialog?.querySelector<HTMLElement>('input[type="search"]');
    firstField?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setHistoryOpen(false);
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusable();
      if (!items?.length) {
        event.preventDefault();
        dialog?.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.querySelector<HTMLButtonElement>(".sidebar-link[aria-controls='history-window']")?.focus();
    };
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

  async function filterReceivedPeerTransfers(items: TransferMetadata[]): Promise<TransferMetadata[]> {
    const activity = await invoke<ActivityEntry[]>("list_activity");
    const sentIds = new Set(
      activity
        .filter((entry) => entry.action === "sent_to_device" && entry.transferId)
        .map((entry) => entry.transferId as string),
    );
    return items.filter((item) => !sentIds.has(item.id));
  }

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
      if (payload.type === "notification.received" && payload.notification) {
        setPhoneNotifications((current) => [payload.notification!, ...current.filter((item) => item.id !== payload.notification!.id)].slice(0, 30));
        return;
      }
      if (payload.type === "pairing.completed") {
        setHostPairingClosing(true);
        setNotice("Device paired successfully. Airling is ready to transfer files.");
        playPairingSuccessSound();
        window.setTimeout(() => {
          setHostPairingInfo(null);
          setHostPairingClosing(false);
          setPairingPanelOpen(false);
        }, 650);
        return;
      }
      // Ignore local uploads initiated by this PC; they are not incoming files.
      if (hostOutgoingTransferRef.current) return;
      if (payload.type === "transfer.receiving" && payload.transfer) {
        setHostIncomingTransfer(null);
        setHostReceivingTransfer({
          id: payload.transfer.id,
          fileName: payload.transfer.fileName,
          size: payload.transfer.size,
          receivedBytes: payload.transfer.receivedBytes ?? 0,
        });
        setClosingIncomingTransferId("");
        return;
      }
      if (payload.type === "transfer.progress" && payload.transferId) {
        setHostReceivingTransfer((current) => current && current.id === payload.transferId
          ? { ...current, receivedBytes: Math.min(current.size, payload.receivedBytes ?? current.receivedBytes) }
          : current);
        return;
      }
      if (payload.type === "transfer.failed" && payload.transferId) {
        setHostReceivingTransfer((current) => current?.id === payload.transferId ? null : current);
        setNotice("The incoming transfer could not be completed. Please try again.");
        return;
      }
      if (payload.type !== "transfer.created" || !payload.transfer) return;
      playFileReceivedSound();
      setHostReceivingTransfer((current) => current?.id === payload.transfer?.id ? null : current);
      setClosingIncomingTransferId("");
      void invoke<TransferMetadata[]>("list_host_transfers").then((items) => {
        setHostTransfers(items);
        const received = items.find((item) => item.id === payload.transfer?.id);
        if (received) setHostIncomingTransfer(received);
      }).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)));
      void recordActivity("received_on_pc", payload.transfer.fileName, payload.transfer.size, payload.transfer.id);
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

    if (selectedServer.scheme !== "https" || selectedServer.eventsPath !== "/api/events") {
      // Live events are optional. Android currently supports secure pairing and
      // file transfers without advertising the WebSocket endpoint.
      setConnectionStatus("unavailable");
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
              }).then(async (items) => {
                const receivedItems = await filterReceivedPeerTransfers(items);
                setTransfers(receivedItems);
              }).catch((cause) => {
                setError(cause instanceof Error ? cause.message : String(cause));
              });
            }
            if (payload.type === "transfer.created" && payload.transfer && !uploadingRef.current) {
              // Event metadata can be partial; refresh from the server for the
              // complete TransferMetadata before updating the received-files list.
              void refreshTransfers();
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

  useEffect(() => {
    if (!clipboardSyncEnabled || !paired || !selectedServer || !sessionToken || !certificatePem || !isTauri()) {
      lastClipboardSyncText.current = "";
      return;
    }
    let disposed = false;
    let busy = false;
    let initialized = false;
    let retryAfter = 0;
    const syncClipboard = async () => {
      if (disposed || busy || Date.now() < retryAfter) return;
      busy = true;
      try {
        const text = await invoke<string | null>("get_clipboard_text");
        if (!text || disposed) return;
        if (!initialized) {
          lastClipboardSyncText.current = text;
          initialized = true;
          return;
        }
        if (text === lastClipboardSyncText.current) return;
        await invoke("send_clipboard_to_android", {
          server: selectedServer,
          token: sessionToken,
          certificatePem,
          text,
        });
        lastClipboardSyncText.current = text;
        retryAfter = 0;
      } catch {
        retryAfter = Date.now() + 1500;
      } finally {
        busy = false;
      }
    };
    void syncClipboard();
    const timer = window.setInterval(() => void syncClipboard(), 500);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [clipboardSyncEnabled, paired, selectedServer, sessionToken, certificatePem]);

  useEffect(() => {
    if (!paired || !selectedServer || !sessionToken || !certificatePem || !isTauri()) return;
    let disposed = false;
    let busy = false;
    const retryRemoteSetting = async () => {
      const enabled = clipboardSyncRemotePending.current;
      if (disposed || busy || enabled === null) return;
      busy = true;
      try {
        await invoke("set_clipboard_sync_enabled", {
          server: selectedServer,
          token: sessionToken,
          certificatePem,
          enabled,
        });
        if (clipboardSyncRemotePending.current === enabled) {
          clipboardSyncRemotePending.current = null;
          setNotice(enabled ? "Automatic clipboard sync is on." : "Clipboard sync is paused.");
        }
      } catch {
        // Android stops its local host while the app is in the background; retry when it returns.
      } finally {
        busy = false;
      }
    };
    void retryRemoteSetting();
    const timer = window.setInterval(() => void retryRemoteSetting(), 2500);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [clipboardSyncEnabled, paired, selectedServer, sessionToken, certificatePem]);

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

  async function createHostPairing(silent = false) {
    if (!isTauri()) return;
    setCreatingHostPairing(true);
    if (!silent) {
      setError("");
      setNotice("");
    }
    try {
      const info = await invoke<HostPairingInfo>("create_host_pairing");
      setHostPairingClosing(false);
      setHostPairingInfo(info);
      if (!silent) setNotice("A new one-time pairing code is ready. It expires in three minutes.");
    } catch (cause) {
      if (!silent) setError(cause instanceof Error ? cause.message : String(cause));
      else throw cause;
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
        { timeoutMs: 4000 },
      );
      setServers(() => {
        if (!paired || !selectedServer) return results;
        const activeStillListed = results.some((candidate) =>
          candidate.serviceName === selectedServer.serviceName &&
          candidate.tlsFingerprint === selectedServer.tlsFingerprint
        );
        return activeStillListed ? results : [selectedServer, ...results];
      });
      setSelectedServer((current) => {
        if (!current) return null;
        return results.find((candidate) =>
          candidate.serviceName === current.serviceName &&
          candidate.tlsFingerprint === current.tlsFingerprint
        ) ?? current;
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setScanning(false);
    }
  }

  async function requestAndroidPairing(server: DiscoveredServer) {
    if (!isTauri()) return;
    setPairing(true);
    setError("");
    setNotice("Connection request sent. Approve it on your Android device…");
    try {
      const result = await invoke<PairingResult>("request_android_pairing", {
        server,
        deviceName: "Windows PC",
      });
      setCertificatePem(result.certificatePem);
      setSessionToken(result.token);
      setPaired(true);
      await invoke("set_clipboard_sync_enabled", {
        server,
        token: result.token,
        certificatePem: result.certificatePem,
        enabled: clipboardSyncEnabled,
      });
      const items = await invoke<TransferMetadata[]>("list_transfers", {
        server,
        token: result.token,
        certificatePem: result.certificatePem,
      });
      setTransfers(await filterReceivedPeerTransfers(items));
      setNotice("Connection approved. Choose what you want to do with this device below.");
      setActivePage("nearby");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setNotice("");
    } finally {
      setPairing(false);
    }
  }

  function selectServer(server: DiscoveredServer) {
    if (pairing) return;
    if (paired && selectedServer?.serviceName === server.serviceName) {
      setActivePage("nearby");
      return;
    }
    setSelectedServer(server);
    setCertificatePem("");
    setPaired(false);
    setSessionToken("");
    setTransfers([]);
    setError("");
    setNotice("");
    void requestAndroidPairing(server);
  }

  async function findMyDevice() {
    if (!paired || !selectedServer || !isTauri() || findingDevice) return;
    setFindingDevice(true);
    setDeviceLocation("idle");
    setDeviceLocationAddress("");
    try {
      const results = await invoke<DiscoveredServer[]>("discover_airling_servers", { timeoutMs: 5000 });
      const found = results.find((candidate) =>
        candidate.serviceName === selectedServer.serviceName &&
        candidate.tlsFingerprint.replace(/[^a-f0-9]/gi, "").toLowerCase() === selectedServer.tlsFingerprint.replace(/[^a-f0-9]/gi, "").toLowerCase()
      );
      if (found) {
        setSelectedServer(found);
        setServers((current) => [found, ...current.filter((item) => item.serviceName !== found.serviceName)]);
        setDeviceLocationAddress(found.addresses.find((address) => address.includes(".")) ?? found.host);
        setDeviceLocation("found");
      } else {
        setDeviceLocation("not-found");
      }
    } catch {
      setDeviceLocation("not-found");
    } finally {
      setFindingDevice(false);
    }
  }

  async function requestFiles() {
    if (!paired || !selectedServer || !sessionToken || !certificatePem || !isTauri() || requestingFiles) return;
    setRequestingFiles(true); setError(""); setNotice("");
    try {
      await invoke("request_android_files", { server: selectedServer, token: sessionToken, certificatePem });
      setNotice("File request sent. Approve it on your Android phone and choose a file to send.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setRequestingFiles(false); }
  }

  async function toggleClipboardSync() {
    if (!paired || !selectedServer || !sessionToken || !certificatePem || !isTauri()) return;
    const enabled = !clipboardSyncEnabled;
    setError("");
    setNotice("");
    clipboardSyncRemotePending.current = enabled;
    window.localStorage.setItem("airling.clipboardSyncEnabled", String(enabled));
    setClipboardSyncEnabled(enabled);
    lastClipboardSyncText.current = "";
    try {
      await invoke("set_clipboard_sync_enabled", {
        server: selectedServer,
        token: sessionToken,
        certificatePem,
        enabled,
      });
      clipboardSyncRemotePending.current = null;
      setNotice(enabled ? "Automatic clipboard sync is on." : "Clipboard sync is paused.");
    } catch {
      setNotice(enabled
        ? "Clipboard sync is on on this PC. Android will be updated when it is available."
        : "Clipboard sync is paused on this PC. Android will be updated when it is available.");
    }
  }

  async function refreshTransfers(token = sessionToken, silent = false) {
    if (!selectedServer || !token || !isTauri()) return;
    setLoadingTransfers(true);
    if (!silent) setError("");
    try {
      const items = await invoke<TransferMetadata[]>("list_transfers", {
        server: selectedServer,
        token,
        certificatePem,
      });
      const receivedItems = await filterReceivedPeerTransfers(items);
      setTransfers(receivedItems);
    } catch (cause) {
      if (!silent) setError(cause instanceof Error ? cause.message : String(cause));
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

  async function refreshHostTransfers() {
    if (!isTauri()) return;
    try {
      const items = await invoke<TransferMetadata[]>("list_host_transfers");
      setHostTransfers(items);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function refreshActivity() {
    if (!isTauri()) return;
    try {
      const items = await invoke<ActivityEntry[]>("list_activity");
      setActivityEntries(items.sort((a, b) => b.occurredAtMs - a.occurredAtMs));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  function openTransferCenter() {
    setHistoryOpen(false);
    setActivePage("files");
    setActivitySearch("");
    setFilesView("received");
    void refreshHostTransfers();
    void refreshActivity();
    void refreshTransfers();
  }

  async function recordActivity(action: ActivityEntry["action"], fileName: string, size: number, transferId?: string) {
    if (!isTauri()) return;
    try {
      await invoke("record_activity", { action, fileName, size, transferId: transferId ?? null });
      if (activePage === "files" && filesView === "activity") void refreshActivity();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  const normalizedActivitySearch = activitySearch.trim().toLocaleLowerCase();
  const filteredHostTransfers = hostTransfers.filter((transfer) =>
    transfer.fileName.toLocaleLowerCase().includes(normalizedActivitySearch),
  );
  const filteredActivityEntries = activityEntries.filter((entry) =>
    entry.fileName.toLocaleLowerCase().includes(normalizedActivitySearch),
  );
  const activityActionLabel: Record<ActivityEntry["action"], string> = {
    received_on_pc: "Received on this PC",
    downloaded_to_pc: "Downloaded to this PC",
    saved_to_pc: "Saved to this PC",
    sent_to_device: "Sent to device",
  };

  function dismissIncomingTransfer(transfer: TransferMetadata) {
    setClosingIncomingTransferId(transfer.id);
    window.setTimeout(() => {
      setHostIncomingTransfer((current) => current?.id === transfer.id ? null : current);
      setClosingIncomingTransferId((current) => current === transfer.id ? "" : current);
    }, 420);
  }

  async function viewHostTransfer(transfer: TransferMetadata) {
    if (!isTauri()) return;
    setError("");
    setNotice("");
    try {
      const message = await invoke<string>("open_host_transfer", { transferId: transfer.id });
      setNotice(message);
      dismissIncomingTransfer(transfer);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function saveHostTransfer(transfer: TransferMetadata) {
    if (!isTauri()) return;
    setError("");
    setNotice("");
    try {
      const message = await invoke<string>("save_host_transfer", { transferId: transfer.id });
      setNotice(message);
      if (message.startsWith("Saved ")) {
        await recordActivity("saved_to_pc", transfer.fileName, transfer.size, transfer.id);
        dismissIncomingTransfer(transfer);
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

  function toggleAirGrabAutoFlash() {
    const nextMode = airGrabFlashModeRef.current === "auto" ? "off" : "auto";
    airGrabFlashModeRef.current = nextMode;
    setAirGrabFlashMode(nextMode);
    setAirGrabFlashActive(false);
  }

  function renderAirGrabFlashControl(className: string) {
    const label = airGrabFlashMode === "auto" ? "Auto flash" : "Flash off";
    return (
      <button
        type="button"
        className={className + (airGrabFlashMode === "auto" ? " is-enabled" : "") + (airGrabFlashActive ? " is-active" : "")}
        onClick={toggleAirGrabAutoFlash}
        aria-label={`Automatic screen flash ${airGrabFlashMode === "auto" ? "enabled" : "disabled"}. Click to toggle.`}
        aria-pressed={airGrabFlashMode === "auto"}
        title={`Automatic screen flash: ${airGrabFlashMode === "auto" ? "enabled" : "disabled"}`}
      >
        <span aria-hidden="true">⚡</span> {label}
      </button>
    );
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
    hostOutgoingTransferRef.current = true;
    setGestureModalOpen(false);
    transferSampleRef.current = null;
    setTransferProgress(null);
    setError("");
    setNotice("");
    try {
      const result = await invoke<string>("launch_host_transfer");
      setNotice(result);
      if (pendingHostFile) await recordActivity("sent_to_device", pendingHostFile.fileName, pendingHostFile.size);
      // Keep the selected file visible long enough to play its delivery animation,
      // then move it directly into Files & Activity without received-file actions.
      setHostSendCompleted(true);
      await new Promise((resolve) => window.setTimeout(resolve, 560));
      setPendingHostFile(null);
      setHostSendCompleted(false);
      // The upload is already complete. Refreshing the peer's transfer index is
      // secondary and must not turn a successful send into a visible error.
      void refreshTransfers(sessionToken, true);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (message.toLowerCase().includes("cancelled")) setNotice("Transfer cancelled. The incomplete upload was discarded.");
      else setError(message);
    } finally {
      hostOutgoingTransferRef.current = false;
      setLaunchingHostTransfer(false);
      transferSampleRef.current = null;
    setTransferProgress(null);
    }
  }


  // Air Grab: an open palm arms the gesture; a sustained fist captures the file.
  // Only moving the captured fist away from the camera pulls the file out and sends it.
  useEffect(() => {
    if (!pendingHostFile || launchingHostTransfer || uploading || downloadingTransferId.length > 0 || !isTauri()) return;
    let cancelled = false;
    let animationFrame = 0;
    let stream: MediaStream | null = null;
    let landmarker: import("@mediapipe/tasks-vision").HandLandmarker | null = null;
    let lastVideoTime = -1;
    let lastDetectionAt = 0;
    let fistStartedAt = 0;
    let awayStartedAt = 0;
    let armed = false;
    let captured = false;
    let sent = false;
    let capturedPalmWidth = 0;
    let lastLightSampleAt = 0;
    let darkSince = 0;
    let autoFlashTriggered = false;
    let lastFlashMode = airGrabFlashModeRef.current;
    const lightSampleCanvas = document.createElement("canvas");
    lightSampleCanvas.width = 16;
    lightSampleCanvas.height = 12;
    const lightSampleContext = lightSampleCanvas.getContext("2d", { willReadFrequently: true });

    async function startHandTracking() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("This Windows device does not expose camera access to Airling.");
        }
        setGestureStatus("Requesting camera permission…");
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24, max: 24 } },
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
          if (video.currentTime !== lastVideoTime && performance.now() - lastDetectionAt >= 100) {
            lastDetectionAt = performance.now();
            lastVideoTime = video.currentTime;
            const now = performance.now();
            const currentFlashMode = airGrabFlashModeRef.current;
            if (currentFlashMode !== lastFlashMode) {
              if (currentFlashMode === "auto") {
                autoFlashTriggered = false;
                darkSince = 0;
              }
              lastFlashMode = currentFlashMode;
            }
            if (currentFlashMode === "auto" && !autoFlashTriggered && lightSampleContext && now - lastLightSampleAt >= 600) {
              lastLightSampleAt = now;
              try {
                lightSampleContext.drawImage(video, 0, 0, lightSampleCanvas.width, lightSampleCanvas.height);
                const pixels = lightSampleContext.getImageData(0, 0, lightSampleCanvas.width, lightSampleCanvas.height).data;
                let luminanceTotal = 0;
                for (let pixel = 0; pixel < pixels.length; pixel += 4) {
                  luminanceTotal += 0.2126 * pixels[pixel] + 0.7152 * pixels[pixel + 1] + 0.0722 * pixels[pixel + 2];
                }
                const averageLuminance = luminanceTotal / (pixels.length / 4);
                if (averageLuminance < 64) {
                  if (darkSince === 0) darkSince = now;
                  if (now - darkSince >= 1200) {
                    autoFlashTriggered = true;
                    setAirGrabFlashActive(true);
                  }
                } else {
                  darkSince = 0;
                }
              } catch {
                // Lighting assistance is optional; hand tracking must continue if sampling fails.
              }
            }
            const result = landmarker.detectForVideo(video, now);
            const hand = result.landmarks?.[0];
            if (hand?.length) {
              const now = performance.now();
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
                setGestureStatus("Open hand detected · close your fist to capture");
              } else if (!captured && armed && closedHand) {
                if (fistStartedAt === 0) fistStartedAt = now;
                const captureProgress = Math.max(0, Math.min(1, (now - fistStartedAt) / 340));
                setGestureProgress(captureProgress);
                setGestureStatus(captureProgress >= 1 ? "File captured · move your fist away to pull it out" : "Closing fist · hold to capture");
                if (captureProgress >= 1) {
                  captured = true;
                  capturedPalmWidth = Math.max(palmWidth, 0.001);
                  awayStartedAt = 0;
                  setGestureGrabbed(true);
                  setGestureModalOpen(true);
                  setGestureProgress(0);
                  setGestureStatus("File captured · move your closed fist away from the camera");
                }
              } else if (captured) {
                // Once captured, keep tracking palm size even if finger classification flickers.
                // A smaller apparent palm means the fist is moving away; moving closer never sends.
                const depthRatio = palmWidth / capturedPalmWidth;
                if (depthRatio <= 0.82) {
                  const pullProgress = Math.max(0, Math.min(1, (0.82 - depthRatio) / 0.20));
                  if (awayStartedAt === 0) awayStartedAt = now;
                  setGestureProgress(pullProgress);
                  setGestureStatus(pullProgress >= 1
                    ? "File pulled free · sending to Android…"
                    : "Pulling file out · keep moving your fist away…");
                  if (pullProgress >= 1 && now - awayStartedAt >= 180 && !sent) {
                    sent = true;
                    setGestureModalClosing(true);
                    setGestureStatus("Released · sending file to Android…");
                    window.setTimeout(() => {
                      if (!cancelled) void launchHostTransfer();
                    }, 360);
                  }
                } else {
                  awayStartedAt = 0;
                  setGestureProgress(0);
                  setGestureStatus("File captured · move your closed fist away from the camera");
                }
              } else if (armed) {
                fistStartedAt = 0;
                setGestureProgress(0);
                setGestureStatus("Open hand detected · close your fist to capture");
              } else {
                setGestureProgress(0);
                setGestureStatus("Show an open hand to arm Air Grab");
              }
            } else if (!captured) {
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

    void startHandTracking();
    return () => {
      cancelled = true;
      setAirGrabFlashActive(false);
      cancelAnimationFrame(animationFrame);
      landmarker?.close();
      stream?.getTracks().forEach((track) => track.stop());
      if (cameraVideoRef.current) cameraVideoRef.current.srcObject = null;
      const context = cameraOverlayRef.current?.getContext("2d");
      if (context && cameraOverlayRef.current) context.clearRect(0, 0, cameraOverlayRef.current.width, cameraOverlayRef.current.height);
    };
  }, [pendingHostFile, launchingHostTransfer, uploading, downloadingTransferId]);

  async function loadServerLog() {
    if (!isTauri() || loadingServerLog) return;
    setLoadingServerLog(true);
    setServerLogError("");
    try {
      const content = await invoke<string>("read_host_server_log_tail", { maxLines: 120 });
      setServerLog(content);
    } catch (cause) {
      setServerLogError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoadingServerLog(false);
    }
  }

  async function copyServerLog() {
    if (!serverLog) return;
    try {
      await navigator.clipboard.writeText(serverLog);
      setNotice("Server log copied. Review it before sharing.");
      setError("");
    } catch {
      setServerLogError("Could not copy the server log. Check clipboard permissions and try again.");
    }
  }

  async function copyDiagnostics() {
    const snapshot = [
      "Airling diagnostic snapshot",
      `Captured: ${new Date().toISOString()}`,
      `Host service: ${hostServerStatus.status}`,
      `File sharing: ${hostServerStatus.enabled ? "enabled" : "paused"}`,
      `Network visibility: ${hostServerStatus.discoverable ? "visible" : "hidden"}`,
      `Discovered devices: ${servers.length}`,
      `Selected device: ${selectedServer?.serviceName ?? "none"}`,
      `Paired session: ${paired ? "yes" : "no"}`,
      `Live events: ${connectionStatus}`,
      `Transfer: ${transferProgress ? `${transferProgress.direction} · ${transferProgress.totalBytes > 0 ? Math.round(transferProgress.transferredBytes / transferProgress.totalBytes * 100) : 0}%` : "idle"}`,
      `Current error: ${error || hostServerStatus.message || "none"}`,
    ].join("\n");
    try {
      await navigator.clipboard.writeText(snapshot);
      setNotice("Diagnostic snapshot copied. Review it before sharing.");
      setError("");
    } catch {
      setError("Could not copy diagnostics. Check clipboard permissions and try again.");
    }
  }

  return (
    <main className={"shell " + (fileDropActive ? "file-drop-active" : "")} data-theme={themeMode}>
      {fileDropActive && (
        <div className="file-drop-overlay" role="status" aria-live="polite" aria-label="File drop zone active">
          <div className="file-drop-card">
            <span className="file-drop-orbit" aria-hidden="true"><i /></span>
            <div className="file-drop-document" aria-hidden="true"><span>＋</span></div>
            <strong>Drop to add to Airling</strong>
            <small>Your file will be ready in the send tray.</small>
          </div>
        </div>
      )}
      <aside className="app-sidebar" aria-label="Primary navigation">
        <div className="sidebar-brand"><img className="brand-mark" src="/airling-icon.png" alt="Airling" /></div>
        <button type="button" className={"sidebar-link " + (activePage === "transfer" ? "active" : "")} onClick={() => { setHistoryOpen(false); setActivePage("transfer"); }} aria-current={activePage === "transfer" ? "page" : undefined} title="Transfer">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7h10v10"/><path d="M7 17 17 7"/></svg><span>Transfer</span>
        </button>
        <button type="button" className={"sidebar-link " + (activePage === "nearby" ? "active" : "")} onClick={() => { setHistoryOpen(false); setActivePage("nearby"); if (!paired) void discover(); }} aria-current={activePage === "nearby" ? "page" : undefined} title="Nearby devices">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="2"/><path d="M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8M8.4 8.4a5 5 0 0 0 0 7.2M15.6 8.4a5 5 0 0 1 0 7.2"/></svg><span>Nearby</span>
        </button>
        <button type="button" className={"sidebar-link " + (activePage === "connect" ? "active" : "")} onClick={() => { setHistoryOpen(false); setActivePage("connect"); }} aria-current={activePage === "connect" ? "page" : undefined} title="Device features">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 12h8M12 8v8"/><circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 2.1 2.1m8.6 8.6 2.1 2.1m0-12.8-2.1 2.1m-8.6 8.6-2.1 2.1"/></svg><span>Connect</span>
        </button>
        <button type="button" className={"sidebar-link " + (activePage === "files" ? "active" : "")} onClick={openTransferCenter} aria-current={activePage === "files" ? "page" : undefined} title="Files">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H10l2 2h6.5A2.5 2.5 0 0 1 21 9.5v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/><path d="M3 10h18"/></svg><span>Files</span>
        </button>
        <button type="button" className={"sidebar-link " + (activePage === "settings" ? "active" : "")} onClick={() => { setHistoryOpen(false); setActivePage("settings"); }} aria-current={activePage === "settings" ? "page" : undefined} title="Settings">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z"/><path d="m19.4 15 .1.1a1.8 1.8 0 0 1-2.5 2.5l-.1-.1a1.8 1.8 0 0 0-3 .9v.2a1.8 1.8 0 0 1-3.6 0v-.2a1.8 1.8 0 0 0-3-.9l-.1.1a1.8 1.8 0 0 1-2.5-2.5l.1-.1a1.8 1.8 0 0 0-.9-3h-.2a1.8 1.8 0 0 1 0-3.6h.2a1.8 1.8 0 0 0 .9-3l-.1-.1a1.8 1.8 0 0 1 2.5-2.5l.1.1a1.8 1.8 0 0 0 3-.9v-.2a1.8 1.8 0 0 1 3.6 0v.2a1.8 1.8 0 0 0 3 .9l.1-.1a1.8 1.8 0 0 1 2.5 2.5l-.1.1a1.8 1.8 0 0 0 .9 3h.2a1.8 1.8 0 0 1 0 3.6h-.2a1.8 1.8 0 0 0-.9 3Z"/></svg><span>Settings</span>
        </button>
        <div className="sidebar-spacer" />
        <button type="button" role="switch" aria-checked={themeMode === "dark"} aria-label={themeMode === "dark" ? "Dark theme enabled" : "Light theme enabled"} title={themeMode === "dark" ? "Switch to light theme" : "Switch to dark theme"} className={"sidebar-theme-toggle " + (themeMode === "dark" ? "on" : "")} onClick={() => setThemeMode(themeMode === "dark" ? "light" : "dark")}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            {themeMode === "dark" ? <path d="M20.5 15.2A8.5 8.5 0 0 1 8.8 3.5 8.5 8.5 0 1 0 20.5 15.2Z" /> : <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" /></>}
          </svg>
          <span className="sidebar-theme-track"><i /></span>
        </button>
      </aside>
      <header className="topbar">
        <div className="topbar-title"><strong>{activePage === "settings" ? "Settings" : activePage === "files" ? "Files" : activePage === "nearby" ? "Nearby devices" : activePage === "connect" ? "Connect" : "Airling"}</strong><small>{activePage === "settings" ? "Manage your Airling PC" : activePage === "files" ? "Received files on this PC" : activePage === "nearby" ? "Discover and pair devices on your local network" : activePage === "connect" ? "Tools that make your devices work together" : "Private file transfer"}</small></div>
        <div className="topbar-meta">
          <span role="status" aria-live="polite" className={"topbar-status " + (hostServerStatus.status === "running" ? "is-ready" : hostServerStatus.status === "error" ? "is-error" : "")}>
            <i /> {hostServerStatus.status === "running" ? "PC ready" : hostServerStatus.status === "starting" ? "Starting" : hostServerStatus.status === "stopped" ? "Paused" : "Service issue"}
          </span>
        </div>
      </header>
      {activePage === "settings" && (
      <section className="quick-settings" aria-label="Sharing controls">
        <div className="quick-settings-heading">
          <strong>PC sharing</strong>
          <small>Control incoming transfers and local network visibility.</small>
        </div>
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
          <div className="host-switch-row theme-control-row">
            <div className="host-switch-copy">
              <strong>Appearance</strong>
              <small>Choose how Airling looks on this PC.</small>
            </div>
            <CrystalSelect
              ariaLabel="Appearance theme"
              value={themeMode}
              onChange={(next) => setThemeMode(next)}
              options={[
                { value: "light", label: "Light", description: "Crystal ice", icon: "☀" },
                { value: "dark", label: "Dark", description: "Obsidian glow", icon: "☾" },
              ]}
            />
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


      </section>
      )}

      {activePage === "transfer" && (
      <>
      <div className="app-feedback-slot" aria-live="polite">
        {error && <p className="error" role="alert">{error}</p>}
        {!error && notice && <p className="notice" role="status">{notice}</p>}
      </div>

      <GlowingCard className="host-glow-shell">
      <section className="host-control-card">
        <BorderBeam duration={9} />
        <div className="host-control-heading">
          <div>
            <p className="eyebrow">YOUR DEVICE</p>
            <h2>Your transfer space</h2>
            <p>Send files from this PC or receive them securely from your phone. Everything stays on your local network.</p>
          </div>
          <GlassBadge tone={hostServerStatus.status === "running" ? "accent" : "neutral"} className={"host-status-indicator host-status-" + hostServerStatus.status}>
            <span className="host-status-dot" />
            <span>{hostServerStatus.status === "running" ? "Ready" : hostServerStatus.status === "starting" ? "Starting" : hostServerStatus.status === "stopped" ? "Paused" : "Needs attention"}</span>
          </GlassBadge>
        </div>

        {hostTransfers.length > 0 && (
          <div className="history-entry-row">
            <div><strong>Received on this PC</strong><small>{hostTransfers.length} file{hostTransfers.length === 1 ? "" : "s"} available in Airling</small></div>
            <button className="text-action" onClick={openTransferCenter}>View files →</button>
          </div>
        )}

        {hostReceivingTransfer && (
          <div
            key={hostReceivingTransfer.id}
            className={"host-arrival-banner is-uploading file-tone-" + fileTypeTone(hostReceivingTransfer.fileName)}
            role="status"
            aria-live="polite"
          >
            <span className="host-arrival-file is-uploading-file" aria-hidden="true">
              <span className="host-arrival-file-mark">{fileTypeIcon(hostReceivingTransfer.fileName)}</span>
              <span className="host-arrival-file-extension">{hostReceivingTransfer.fileName.split(".").pop()?.toUpperCase() ?? "FILE"}</span>
            </span>
            <div className="host-arrival-details">
              <strong>Receiving file…</strong>
              <small>{hostReceivingTransfer.fileName} · {(hostReceivingTransfer.receivedBytes / 1024 / 1024).toFixed(1)} of {(hostReceivingTransfer.size / 1024 / 1024).toFixed(1)} MB</small>
              <div className="host-receive-progress" aria-label={Math.round(hostReceivingTransfer.receivedBytes / Math.max(1, hostReceivingTransfer.size) * 100) + "% received"}>
                <span style={{ width: Math.min(100, hostReceivingTransfer.receivedBytes / Math.max(1, hostReceivingTransfer.size) * 100) + "%" }} />
              </div>
              <small className="host-receive-percent">{Math.round(hostReceivingTransfer.receivedBytes / Math.max(1, hostReceivingTransfer.size) * 100)}% · Keep Airling open while the file arrives</small>
            </div>
          </div>
        )}

        {hostIncomingTransfer && (
          <div
            key={hostIncomingTransfer.id}
            className={"host-arrival-banner is-receiving file-tone-" + fileTypeTone(hostIncomingTransfer.fileName) + (closingIncomingTransferId === hostIncomingTransfer.id ? " is-dismissing" : "")}
            role="status"
            aria-live="polite"
          >
            <BorderBeam duration={6} />
            <FolderReceive
              open={closingIncomingTransferId !== hostIncomingTransfer.id}
              badge={hostIncomingTransfer.fileName.split(".").pop()?.toUpperCase() ?? "FILE"}
              size={74}
              className="host-arrival-folder"
            />
            <div className="host-arrival-details">
              <strong>File received successfully</strong>
              <small>{hostIncomingTransfer.fileName} · {(hostIncomingTransfer.size / 1024 / 1024).toFixed(2)} MB · verified by Airling</small>
              <div className="host-arrival-actions">
                <button type="button" className="download-transfer" onClick={() => void viewHostTransfer(hostIncomingTransfer)} disabled={closingIncomingTransferId === hostIncomingTransfer.id}>View</button>
                <button type="button" className="download-transfer primary" onClick={() => void saveHostTransfer(hostIncomingTransfer)} disabled={closingIncomingTransferId === hostIncomingTransfer.id}>Download</button>
              </div>
            </div>
          </div>
        )}

      {hostServerStatus.status === "running" && (
        <GlowingCard className="host-glow-shell">
        <section className="host-send-panel">
          <BorderBeam duration={11} />
          {!pendingHostFile && (
            <button
              type="button"
              className="host-dropzone"
              onClick={chooseHostFile}
              disabled={launchingHostTransfer || cancelingHostFile || uploading || downloadingTransferId.length > 0}
            >
              <span className="host-dropzone-icon" aria-hidden="true">＋</span>
              <span className="host-dropzone-copy">
                <strong>Drop a file here to send</strong>
                <small>or browse files on your computer · private, local transfers</small>
              </span>
              <span className="host-dropzone-action">Browse files <span aria-hidden="true">↗</span></span>
            </button>
          )}
          <div className="host-send-heading">
            <div>
              <strong>Send to this Android</strong>
              <small>Choose a file or drop it into this window. Open your hand, then close it to grab and send.</small>
            </div>
            {pendingHostFile && (
              <Button className="select-device" color="jade" variant="soft" size="2" onClick={chooseHostFile} disabled={launchingHostTransfer || cancelingHostFile || uploading || downloadingTransferId.length > 0}>
                Choose another file
              </Button>
            )}
          </div>
          {pendingHostFile && (
            <>
              <div className={"host-file-stage file-tone-" + fileTypeTone(pendingHostFile.fileName) + (gestureGrabbed ? " is-grabbed" : "") + (airGrabFlashActive ? " is-flashing" : "")} aria-live="polite">
                <DraggableCard onLaunch={() => void launchHostTransfer()}>
                  <div
                    key={pendingHostFile.fileName}
                    className={"host-floating-file" + (hostSendCompleted ? " is-sending" : "")}
                    aria-label={pendingHostFile.fileName}
                  >
                    <div className="host-file-document" aria-hidden="true"><div className="host-file-document-head"><span>{fileTypeIcon(pendingHostFile.fileName)}</span><b>{pendingHostFile.fileName.split(".").pop()?.toUpperCase() ?? "FILE"}</b></div><i /><i /><i /><strong>{pendingHostFile.fileName}</strong></div>
                  </div>
                </DraggableCard>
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
                      : formatTransferRate(transferProgress.speedBytesPerSecond, transferProgress.etaSeconds)}</small>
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
                  {airGrabFlashActive && (
                    <div className="air-grab-screen-flash" aria-hidden="true">
                      <div className="air-grab-flash-window" />
                    </div>
                  )}
                  <div className="host-gesture-heading">
                    <strong>Air Grab</strong>
                    {renderAirGrabFlashControl("host-gesture-flash-toggle")}
                  </div>
                  <small>{gestureStatus}</small>
                  <div className="host-gesture-meter"><span style={{ width: (gestureProgress * 100) + "%" }} /></div>
                  <small>Open your palm, close your fist to capture, then move away to send.</small>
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
        </GlowingCard>
        )}



      </section>
      </GlowingCard>
      </>
      )}

      {activePage === "connect" && (
        <section className="connect-workspace" aria-labelledby="connect-workspace-title">
          <div className="connect-intro">
            <span className="connect-eyebrow">DEVICE TOOLS</span>
            <h2 id="connect-workspace-title">More ways to work across devices</h2>
            <p>Pair once with Nearby, then use these tools to keep your devices in sync.</p>
          </div>
          <div className="connect-feature-grid">
            <article className="connect-feature-card connect-clipboard-card">
              <span className="connect-feature-icon" aria-hidden="true">▤</span>
              <div className="connect-feature-copy">
                <h3>Clipboard Sync</h3>
                <p>Automatically sync plain text between paired devices. Windows syncs in the background; Android syncs while Airling is open.</p>
              </div>
              <span className="connect-feature-status">{!paired ? "Pair a device" : clipboardSyncEnabled ? "Automatic · On" : "Paused"}</span>
              <button
                type="button"
                role="switch"
                aria-checked={clipboardSyncEnabled}
                aria-label="Automatic clipboard sync"
                className={"toggle-switch " + (clipboardSyncEnabled ? "on" : "")}
                onClick={() => void toggleClipboardSync()}
                disabled={!paired}
              ><span /></button>
            </article>
            <article className="connect-feature-card">
              <span className="connect-feature-icon" aria-hidden="true">⇄</span>
              <div className="connect-feature-copy">
                <h3>Request Files</h3>
                <p>Ask your phone to send a file. Android will ask for your approval before opening its file picker.</p>
              </div>
              <button type="button" className="text-action" onClick={() => void requestFiles()} disabled={!paired || requestingFiles}>
                {requestingFiles ? "Sending request…" : "Request files"}
              </button>
            </article>
            <article className="connect-feature-card">
              <span className="connect-feature-icon" aria-hidden="true">◉</span>
              <div className="connect-feature-copy">
                <h3>Device Presence</h3>
                <p>Securely checks your paired phone every five seconds while Airling is open.</p>
              </div>
              <span
                className={"connect-feature-status presence-" + devicePresence}
                title={deviceLastSeen ? "Last seen " + new Date(deviceLastSeen).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "No successful presence check yet"}
              >
                {devicePresence === "checking" ? "Checking" : devicePresence === "online" ? "Online" : devicePresence === "unpaired" ? "Pair again" : "Offline"}
              </span>
            </article>
            <article className="connect-feature-card">
              <span className="connect-feature-icon" aria-hidden="true">⌖</span>
              <div className="connect-feature-copy">
                <h3>Find My Device</h3>
                <p>Search your local Wi-Fi for your paired phone. This checks network presence, not GPS location.</p>
              </div>
              <button type="button" className="text-action" onClick={() => void findMyDevice()} disabled={!paired || findingDevice}>
                {findingDevice ? "Searching…" : "Find phone"}
              </button>
              {deviceLocation !== "idle" && (
                <span className={"connect-feature-status presence-" + (deviceLocation === "found" ? "online" : "offline")}>
                  {deviceLocation === "found" ? "Found · " + deviceLocationAddress : "Not found on Wi-Fi"}
                </span>
              )}
            </article>
            <article className="connect-feature-card">
              <span className="connect-feature-icon" aria-hidden="true">▣</span>
              <div className="connect-feature-copy">
                <h3>Notification Bridge</h3>
                <p>Choose allowed apps in Android. Their notification previews arrive here over your paired connection.</p>
              </div>
              <span className={"connect-feature-status " + (phoneNotifications.length ? "presence-online" : "presence-checking")}>{phoneNotifications.length ? phoneNotifications.length + " received" : "Configure on Android"}</span>
            </article>
          </div>
          {phoneNotifications.length > 0 && (
            <div className="connect-notification-feed" aria-live="polite">
              <div className="connect-notification-feed-heading">
                <strong>Phone notifications</strong>
                <button type="button" className="text-action" onClick={() => setPhoneNotifications([])}>Clear</button>
              </div>
              {phoneNotifications.slice(0, 5).map((item) => (
                <article className="connect-notification-item" key={item.id}>
                  <div><strong>{item.appName}</strong><time>{new Date(item.postedAtUnixMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time></div>
                  {item.title && <b>{item.title}</b>}
                  {item.text && <p>{item.text}</p>}
                </article>
              ))}
            </div>
          )}
          <div className="connect-footer-note">
            <span className="service-light" />
            <span>These features will use your existing secure device pairing. File transfers remain in Transfer.</span>
          </div>
        </section>
      )}

      {activePage === "nearby" && (
      <>
      <section className="devices" aria-live="polite">
        <div className="section-heading devices-heading">
          <div><h2>Nearby devices</h2><span>{servers.length}</span></div>
          <Button className="scan" color="jade" variant="solid" size="2" onClick={discover} disabled={scanning || pairing}>
            {scanning ? "Searching…" : "Find Devices"}
          </Button>
        </div>
        {servers.length === 0 ? (
          <div className="empty">
            <div className="radar"><span /><span /><span /></div>
            <p>{scanning ? "Searching for Airling devices…" : "No devices found yet"}</p>
            <small>Keep Airling open on your Android phone and connected to this local network. Scan this PC's QR code to pair securely.</small>
          </div>
        ) : (
          <ul className="device-list">
            {servers.map((server) => (
              <li
                className={`device ${selectedServer?.serviceName === server.serviceName ? "selected" : ""}`}
                key={server.serviceName}
                role="button"
                tabIndex={0}
                aria-pressed={selectedServer?.serviceName === server.serviceName}
                onClick={() => selectServer(server)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    selectServer(server);
                  }
                }}
              >
                <div className="device-icon">⌁</div>
                <div className="device-info">
                  <strong>{server.serviceName}</strong>
                  <small>{server.addresses.join(", ") || server.host}</small>
                </div>
                <span className="version">Android · nearby</span>
                <span className="device-presence-status">Airling is running</span>
              </li>
            ))}
          </ul>
        )}
      </section>
        {hostServerStatus.status === "running" && (
          <div className="compact-pairing">
            <button
              type="button"
              className="compact-pairing-trigger pair-device-cta"
              aria-haspopup="dialog"
              aria-expanded={pairingPanelOpen}
              onClick={() => setPairingPanelOpen(true)}
            >
              <span className="pair-device-cta-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none">
                  <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2v2h-2zM14 18h6v2h-6z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round"/>
                </svg>
              </span>
              <span className="pair-device-cta-copy">
                <strong>Pair device</strong>
                <small>Scan a QR code to connect your phone</small>
              </span>
              <span className="pair-device-cta-action">Show QR <span aria-hidden="true">→</span></span>
            </button>
            {pairingPanelOpen && (
              <div
                className={"pairing-modal-backdrop" + (hostPairingClosing ? " is-closing" : "")}
                role="presentation"
                onMouseDown={(event) => {
                  if (event.target === event.currentTarget) setPairingPanelOpen(false);
                }}
              >
                <section
                  className={"pairing-modal" + (hostPairingClosing ? " is-closing" : "")}
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="pairing-modal-title"
                >
                  <header className="pairing-modal-header">
                    <div>
                      <span className="pairing-modal-eyebrow">SECURE LOCAL CONNECTION</span>
                      <h2 id="pairing-modal-title">Pair a new device</h2>
                      <p>{hostServerStatus.discoverable
                        ? "Scan this QR code with Airling on your phone to pair securely."
                        : "Enable local network visibility in Settings before creating a pairing QR."}</p>
                    </div>
                    <button
                      type="button"
                      className="pairing-modal-close"
                      aria-label="Close pairing dialog"
                      onClick={() => setPairingPanelOpen(false)}
                    >×</button>
                  </header>
                  <div className="pairing-modal-body">
                    {!hostPairingInfo ? (
                      <div className="pairing-modal-empty">
                        <div className="pairing-modal-qr-placeholder" aria-hidden="true">QR</div>
                        <strong>Ready to connect your phone?</strong>
                        <span>A temporary QR code and backup pairing details will appear here.</span>
                        <button
                          className="pair"
                          onClick={() => { void createHostPairing(); }}
                          disabled={creatingHostPairing || updatingHostSettings || !hostServerStatus.discoverable}
                        >
                          {creatingHostPairing ? "Generating…" : !hostServerStatus.discoverable ? "Enable visibility in Settings" : "Generate QR code"}
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className={"host-pairing-details pairing-modal-details" + (hostPairingClosing ? " is-closing" : "")}>
                          <div className="host-qr-layout">
                            <InteractivePairingQr
                              qrSvg={hostPairingInfo.qrSvg}
                              onRefresh={() => createHostPairing(true)}
                              disabled={creatingHostPairing || updatingHostSettings || !hostServerStatus.discoverable}
                            />
                            <div className="host-qr-copy">
                              <span className="host-qr-kicker">SCAN TO CONNECT</span>
                              <strong>Open Airling on your phone</strong>
                              <small>Scan once to connect. Your device will reconnect automatically after app or PC restarts.</small>
                              <div className="host-code-row">
                                <div>
                                  <small>BACKUP PAIRING CODE · 3 MINUTES</small>
                                  <strong className="host-code">{hostPairingInfo.code}</strong>
                                </div>
                                <button className="select-device" onClick={() => copyHostValue(hostPairingInfo.code, "Pairing code")}>Copy</button>
                              </div>
                              <div className="host-code-row">
                                <div>
                                  <small>THIS PC · LOCAL IP ADDRESS</small>
                                  <strong className="host-code">{hostPairingInfo.hostAddress}</strong>
                                </div>
                                <button className="select-device" onClick={() => copyHostValue(hostPairingInfo.hostAddress, "Host IP address")}>Copy IP</button>
                              </div>
                            </div>
                          </div>
                          <div className="host-verification-code">
                            <small>MANUAL PAIRING · VERIFY THIS NUMBER ON BOTH DEVICES</small>
                            <strong>{hostPairingInfo.verificationCode}</strong>
                          </div>
                        </div>
                        <footer className="pairing-modal-footer">
                          <span>To generate a new QR code, click the Airling logo in the center of the card. The current code expires automatically for your security.</span>
                        </footer>
                      </>
                    )}
                  </div>
                </section>
              </div>
            )}
          </div>
        )}

            {selectedServer && (
        <section className="pairing-panel nearby-device-panel" aria-live="polite">
          <div className="section-heading">
            <h2>{paired && sessionToken.length > 0 ? selectedServer.serviceName : `Pair with ${selectedServer.serviceName}`}</h2>
          </div>
          {paired && sessionToken.length > 0 ? (
            <>
              <div className="paired-state">
                <span className="paired-dot" /> Securely connected
                <span className={`connection-state ${connectionStatus}`}>{connectionStatus === "unavailable" ? "Live updates unavailable" : connectionStatus}</span>
              </div>
              <p className="nearby-next-step">Your devices are connected. What would you like to do?</p>
              <div className="nearby-destination-grid">
                <button type="button" className="nearby-destination-card" onClick={() => setActivePage("transfer")}>
                  <span className="nearby-destination-icon" aria-hidden="true">⇄</span>
                  <span className="nearby-destination-copy">
                    <strong>Transfer</strong>
                    <small>Send or receive files with this device. Open the file transfer workspace and choose what to share.</small>
                    <em>Go to Transfer <span aria-hidden="true">→</span></em>
                  </span>
                </button>
                <button type="button" className="nearby-destination-card" onClick={() => setActivePage("connect")}>
                  <span className="nearby-destination-icon" aria-hidden="true">⌘</span>
                  <span className="nearby-destination-copy">
                    <strong>Connect</strong>
                    <small>Use cross-device tools such as clipboard sync, device presence and other connected features.</small>
                    <em>Explore Connect <span aria-hidden="true">→</span></em>
                  </span>
                </button>
              </div>
            </>
          ) : (
            <div className="pairing-request-state" role="status" aria-live="polite">
              {pairing ? (
                <>
                  <div className="pairing-request-headline">
                    <span className="paired-dot" aria-hidden="true" />
                    <strong>Waiting for approval on Android…</strong>
                  </div>
                  <p>Check your phone and approve the connection request from this Windows PC.</p>
                </>
              ) : (
                <>
                  <p>Approve the connection request on your Android device to establish a secure session.</p>
                  <button className="pair" onClick={() => void requestAndroidPairing(selectedServer)}>
                    Try connection again
                  </button>
                </>
              )}
            </div>
          )}
        </section>
      )}
      </>
      )}
      {activePage === "settings" && (
      <details className="diagnostics-panel" open>
        <summary>
          <span className="diagnostics-summary-main">
            <span className="diagnostics-summary-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
              </svg>
            </span>
            <span className="diagnostics-summary-copy">
              <strong>Connection diagnostics</strong>
              <small>Live service health, network visibility, and local server logs</small>
            </span>
          </span>
          <svg className="diagnostics-summary-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </summary>
        <div className="diagnostics-content">
          <p className="diagnostics-intro">Review the current service and connection state when troubleshooting. No pairing codes, certificates, or session tokens are included.</p>
          <dl className="diagnostics-grid">
            <div><dt>Windows sharing</dt><dd><span className={`diagnostic-state state-${hostServerStatus.status}`}>{hostServerStatus.status === "running" ? "Ready" : hostServerStatus.status === "starting" ? "Starting" : hostServerStatus.status === "stopped" ? "Paused" : "Needs attention"}</span></dd></div>
            <div><dt>Network visibility</dt><dd><span className={`diagnostic-state state-${hostServerStatus.discoverable ? "visible" : "hidden"}`}>{hostServerStatus.discoverable ? "Visible" : "Hidden"}</span></dd></div>
            <div><dt>Nearby devices</dt><dd className="diagnostic-metric">{servers.length}</dd></div>
            <div><dt>Paired device</dt><dd className="diagnostic-metric">{selectedServer?.serviceName ?? "None"}</dd></div>
            <div><dt>Live events</dt><dd><span className={`diagnostic-state state-${connectionStatus}`}>{connectionStatus === "unavailable" ? "Not supported by this device" : connectionStatus === "connected" ? "Connected" : connectionStatus === "connecting" ? "Connecting" : connectionStatus === "reconnecting" ? "Reconnecting" : "Disconnected"}</span></dd></div>
            <div><dt>Transfer</dt><dd><span className={`diagnostic-state state-${transferProgress ? "active" : "idle"}`}>{transferProgress ? (transferProgress.direction === "upload" ? "Sending" : "Receiving") : "Idle"}</span></dd></div>
          </dl>
          <div className="diagnostics-actions-bar">
            <MovingBorderButton onClick={() => void copyDiagnostics()}>
              Copy diagnostic snapshot
            </MovingBorderButton>
          </div>
          <section className="server-log-panel" aria-label="Server log">
            <div className="server-log-heading">
              <div><strong>Server log</strong><small>Latest 120 lines · up to 64 KB · stored locally on this PC</small></div>
              <div className="server-log-actions">
                <button type="button" className="download-transfer" onClick={() => void loadServerLog()} disabled={loadingServerLog}>{loadingServerLog ? "Loading…" : serverLog ? "Refresh" : "Load log"}</button>
                <button type="button" className="download-transfer" onClick={() => void copyServerLog()} disabled={!serverLog}>Copy</button>
              </div>
            </div>
            {serverLogError && <p className="error" role="alert">{serverLogError}</p>}
            {serverLog ? <pre className="server-log-output" tabIndex={0}>{serverLog}</pre> : <p className="server-log-empty">Load the log when troubleshooting the Windows sharing service.</p>}
          </section>
        </div>
      </details>
      )}
      {activePage === "files" && (
        <section className="files-page" aria-labelledby="files-page-title">
          <header className="files-page-header">
            <div>
              <p className="eyebrow">AIRLING FILES</p>
              <h1 id="files-page-title">Files &amp; activity</h1>
              <p>Files received and stored securely on this PC.</p>
            </div>
            <span className="files-page-count">{filesView === "received" ? filteredHostTransfers.length : filteredActivityEntries.length} {filesView === "received" ? "files" : "events"}</span>
          </header>
          <nav className="files-view-tabs" aria-label="Files sections">
            <button type="button" className={filesView === "received" ? "active" : ""} aria-pressed={filesView === "received"} onClick={() => { setFilesView("received"); setActivitySearch(""); }}>Received files</button>
            <button type="button" className={filesView === "activity" ? "active" : ""} aria-pressed={filesView === "activity"} onClick={() => { setFilesView("activity"); setActivitySearch(""); void refreshActivity(); }}>Recent activity</button>
          </nav>
          <div className="files-page-toolbar">
            <label className="activity-search">
              <span aria-hidden="true">⌕</span>
              <input
                type="search"
                value={activitySearch}
                onChange={(event) => setActivitySearch(event.target.value)}
                placeholder={filesView === "received" ? "Search received files" : "Search activity"}
                aria-label={filesView === "received" ? "Search received files by name" : "Search activity by file name"}
              />
              {activitySearch && <button type="button" onClick={() => setActivitySearch("")} aria-label="Clear search">×</button>}
            </label>
          </div>
          <div className="files-page-list">
            {filesView === "received" ? (
              <>
                <div className="history-section-heading">
                  <h2>Received files</h2>
                  <span>{filteredHostTransfers.length}</span>
                </div>
                {filteredHostTransfers.length === 0 ? (
                  <p className="transfer-empty">{normalizedActivitySearch ? "No received files match your search." : "Files you receive will appear here after you view or download them."}</p>
                ) : (
                  <FocusCards
                    items={filteredHostTransfers.map((transfer) => ({
                      id: transfer.id,
                      title: transfer.fileName,
                      subtitle: `${(transfer.size / 1024 / 1024).toFixed(2)} MB · ${new Date(transfer.createdAt).toLocaleString()}`,
                      badge: transfer.fileName.split(".").pop()?.toUpperCase() ?? "FILE",
                      icon: fileTypeIcon(transfer.fileName),
                      actions: (
                        <>
                          <button
                            type="button"
                            className="download-transfer"
                            onClick={() => void viewHostTransfer(transfer)}
                            aria-label={`View ${transfer.fileName}`}
                          >
                            View
                          </button>
                          <button
                            type="button"
                            className="download-transfer primary"
                            onClick={() => void saveHostTransfer(transfer)}
                            aria-label={`Download ${transfer.fileName}`}
                          >
                            Download
                          </button>
                        </>
                      ),
                    }))}
                  />
                )}
              </>
            ) : (
              <>
                <div className="history-section-heading">
                  <h2>Recent activity</h2>
                  <span>{filteredActivityEntries.length}</span>
                </div>
                {filteredActivityEntries.length === 0 ? (
                  <p className="transfer-empty">{normalizedActivitySearch ? "No activity matches your search." : "File transfers and actions will appear here as you use Airling."}</p>
                ) : (
                  <ul className="transfer-list activity-list">
                    {filteredActivityEntries.map((entry) => (
                      <li key={entry.id} className="transfer-item activity-item">
                        <span className={"transfer-file-icon file-tone-" + fileTypeTone(entry.fileName)} aria-hidden="true">{fileTypeIcon(entry.fileName)}</span>
                        <div className="transfer-info">
                          <strong>{entry.fileName}</strong>
                          <small>{activityActionLabel[entry.action]} · {(entry.size / 1024 / 1024).toFixed(2)} MB · {new Date(entry.occurredAtMs).toLocaleString()}</small>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
        </section>
      )}
      {historyOpen && (
        <div
          className="history-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="history-title"
          aria-describedby="history-description"
          onClick={(event) => { if (event.target === event.currentTarget) setHistoryOpen(false); }}
        >
          <section id="history-window" className="history-window">
            <header className="history-window-header">
              <div><p className="eyebrow">AIRLING FILES</p><h2 id="history-title">Files &amp; activity</h2><small id="history-description">Files received and stored securely on this PC.</small></div>
              <button className="history-close" onClick={() => setHistoryOpen(false)} aria-label="Close files and activity">×</button>
            </header>
            <div className="activity-toolbar">
              <div className="activity-search">
                <span aria-hidden="true">⌕</span>
                <input
                  type="search"
                  value={activitySearch}
                  onChange={(event) => setActivitySearch(event.target.value)}
                  placeholder="Search received files"
                  aria-label="Search received files by name"
                />
                {activitySearch && <button type="button" onClick={() => setActivitySearch("")} aria-label="Clear search">×</button>}
              </div>
            </div>
            <div className="history-section received-files-list">
              <div className="history-section-heading">
                <h3>Received files</h3>
                <span>{filteredHostTransfers.length}</span>
              </div>
              {filteredHostTransfers.length === 0 ? (
                <p className="transfer-empty">{normalizedActivitySearch ? "No received files match your search." : "Files you receive will appear here after you view or download them."}</p>
              ) : (
                <ul className="transfer-list">
                  {filteredHostTransfers.map((transfer) => (
                    <li key={transfer.id} className="transfer-item">
                      <span className={"transfer-file-icon file-tone-" + fileTypeTone(transfer.fileName)} aria-hidden="true">{fileTypeIcon(transfer.fileName)}</span>
                      <div className="transfer-info">
                        <strong>{transfer.fileName}</strong>
                        <small>{(transfer.size / 1024 / 1024).toFixed(2)} MB · {new Date(transfer.createdAt).toLocaleString()}</small>
                      </div>
                      <button
                        type="button"
                        className="download-transfer"
                        onClick={() => void viewHostTransfer(transfer)}
                        aria-label={`View ${transfer.fileName}`}
                      >
                        View
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        </div>
      )}
      {pendingHostFile && gestureModalOpen && (
        <div className={"air-grab-modal" + (gestureModalClosing ? " is-closing" : "")} role="dialog" aria-modal="true" aria-labelledby="air-grab-file-name" aria-describedby="air-grab-instruction">
          <div className={"air-grab-modal-card file-tone-" + fileTypeTone(pendingHostFile.fileName)}>
            {airGrabFlashActive && (
              <div className="air-grab-screen-flash" aria-hidden="true">
                <div className="air-grab-flash-window" />
              </div>
            )}
            <div className="air-grab-modal-heading">
              <span className="air-grab-kicker">AIRLING · AIR GRAB</span>
              {renderAirGrabFlashControl("air-grab-flash-toggle")}
            </div>
            <div className="air-grab-file-visual" aria-hidden="true" style={{ transform: `perspective(600px) scale(${1 + gestureProgress * 0.85}) scaleY(${1 + gestureProgress * 0.22})` }}>
              <span>{fileTypeIcon(pendingHostFile.fileName)}</span>
              <b>{pendingHostFile.fileName.split(".").pop()?.toUpperCase() ?? "FILE"}</b>
            </div>
            <strong id="air-grab-file-name" className="air-grab-file-name">{pendingHostFile.fileName}</strong>
            <small id="air-grab-instruction" className="air-grab-instruction" aria-live="polite">{gestureStatus}</small>
            <div className="air-grab-meter" role="progressbar" aria-label="File capture progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(gestureProgress * 100)}><span style={{ width: (gestureProgress * 100) + "%" }} /></div>
            <small className="air-grab-hint">Close your fist to capture, then move it away from the camera to pull the file out.</small>
            <button className="select-device air-grab-cancel" type="button" onClick={cancelHostFileSelection}>Cancel selection</button>
          </div>
        </div>
      )}
      <footer><span className="footer-mark" aria-hidden="true">⌁</span><span>DISCOVERY DOES NOT AUTHORIZE ACCESS · ONE-TIME PAIRING REQUIRED</span></footer>
    </main>
  );
}
