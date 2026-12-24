import { type CSSProperties } from "react"

export interface FolderReceiveProps {
  /** Whether the folder is currently open receiving a document. */
  open: boolean
  /** Display label or extension shown on the incoming sheet (e.g. "PDF"). */
  badge?: string
  /** Optional filename caption below the folder. */
  fileName?: string
  /** Size in pixels of the folder icon. */
  size?: number
  className?: string
}

/**
 * Animated 3D-inspired folder component for document reception.
 * Inspired by Rare UI's Folder component, implemented with pure CSS/SVG
 * so it works in Airling Windows without requiring Tailwind or extra runtime deps.
 */
export function FolderReceive({
  open,
  badge = "FILE",
  fileName,
  size = 112,
  className,
}: FolderReceiveProps) {
  const safeBadge = badge.trim().slice(0, 5).toUpperCase() || "FILE"

  const wrapperStyle: CSSProperties = {
    display: "inline-flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 10,
    perspective: 720,
    userSelect: "none",
  }

  const stageStyle: CSSProperties = {
    position: "relative",
    width: size,
    height: size * 0.78,
    transformStyle: "preserve-3d",
  }

  const backStyle: CSSProperties = {
    position: "absolute",
    inset: 0,
    borderRadius: "10px 14px 14px 14px",
    background: "linear-gradient(160deg, #1b4b63 0%, #102b3d 100%)",
    boxShadow: "0 14px 32px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(160, 240, 255, 0.28)",
  }

  const tabStyle: CSSProperties = {
    position: "absolute",
    top: -10,
    left: 0,
    width: size * 0.44,
    height: 16,
    borderRadius: "8px 10px 0 0",
    background: "linear-gradient(160deg, #2b6d88 0%, #1b4b63 100%)",
  }

  const paperBase: CSSProperties = {
    position: "absolute",
    left: "12%",
    width: "76%",
    height: "68%",
    borderRadius: 8,
    background: "linear-gradient(180deg, #f8fcff 0%, #dceaf4 100%)",
    boxShadow: "0 4px 12px rgba(0, 0, 0, 0.18)",
    transition: "transform 460ms cubic-bezier(0.22, 1, 0.36, 1), opacity 320ms ease",
  }

  const frontStyle: CSSProperties = {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: "78%",
    borderRadius: 14,
    transformOrigin: "bottom center",
    transform: open ? "rotateX(-34deg) translateZ(10px)" : "rotateX(0deg) translateZ(6px)",
    transition: "transform 420ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 420ms ease",
    background:
      "linear-gradient(155deg, rgba(114, 240, 232, 0.92) 0%, rgba(72, 185, 224, 0.88) 54%, rgba(108, 128, 255, 0.88) 100%)",
    boxShadow: open
      ? "0 18px 36px rgba(85, 230, 223, 0.38), inset 0 1px 1px rgba(255, 255, 255, 0.72)"
      : "0 8px 20px rgba(0, 0, 0, 0.28), inset 0 1px 1px rgba(255, 255, 255, 0.55)",
    display: "grid",
    placeItems: "center",
  }

  return (
    <div className={className} style={wrapperStyle} role="status" aria-live="polite">
      <div style={stageStyle}>
        <div style={backStyle}>
          <div style={tabStyle} />
        </div>

        {/* Back decorative sheet */}
        <div
          style={{
            ...paperBase,
            bottom: "16%",
            opacity: open ? 0.82 : 0.45,
            transform: open ? "translateY(-18px) rotate(-6deg) scale(0.96)" : "translateY(2px) scale(0.92)",
          }}
          aria-hidden="true"
        />

        {/* Primary incoming document sheet */}
        <div
          style={{
            ...paperBase,
            bottom: "14%",
            display: "grid",
            placeItems: "center",
            color: "#15324a",
            fontWeight: 800,
            fontSize: Math.max(10, Math.round(size * 0.11)),
            letterSpacing: "0.08em",
            border: "1px solid rgba(255, 255, 255, 0.9)",
            transform: open
              ? "translateY(-30px) rotate(4deg) scale(1)"
              : "translateY(4px) rotate(0deg) scale(0.92)",
          }}
        >
          {safeBadge}
        </div>

        {/* Front translucent flap */}
        <div style={frontStyle}>
          <svg
            width={Math.round(size * 0.26)}
            height={Math.round(size * 0.26)}
            viewBox="0 0 24 24"
            fill="none"
            stroke="rgba(10, 26, 40, 0.82)"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 4v11" />
            <path d="m7 10 5 5 5-5" />
            <path d="M5 19h14" />
          </svg>
        </div>
      </div>

      {fileName && (
        <span
          style={{
            maxWidth: size * 2.1,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            fontSize: 12,
            fontWeight: 600,
            color: "rgba(235, 246, 255, 0.92)",
            letterSpacing: "-0.01em",
          }}
        >
          {fileName}
        </span>
      )}
    </div>
  )
}
