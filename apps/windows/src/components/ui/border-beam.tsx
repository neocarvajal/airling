import { type CSSProperties } from "react"
import { cn } from "@/lib/utils"

export interface BorderBeamProps {
  className?: string
  /** Duration of a full orbit in seconds. */
  duration?: number
  /** Width of the glowing beam stroke in pixels. */
  borderWidth?: number
  /** Accent colors for the traveling light beam. */
  colorFrom?: string
  colorTo?: string
}

/**
 * Traveling border beam overlay inspired by Velora UI's Border Beam.
 * Pure CSS conic-gradient mask; works in Light and Dark themes with zero deps.
 */
export function BorderBeam({
  className,
  duration = 8,
  borderWidth = 1.5,
  colorFrom = "var(--air-accent)",
  colorTo = "var(--air-accent-alt)",
}: BorderBeamProps) {
  const style = {
    "--beam-duration": `${duration}s`,
    "--beam-width": `${borderWidth}px`,
    "--beam-from": colorFrom,
    "--beam-to": colorTo,
  } as CSSProperties

  return <div className={cn("velora-border-beam", className)} style={style} aria-hidden="true" />
}
