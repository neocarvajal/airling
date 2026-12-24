import { useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from "react"
import { cn } from "@/lib/utils"

export interface GlowingCardProps {
  children: ReactNode
  className?: string
  disabled?: boolean
}

/**
 * Pointer-tracking glowing surface inspired by Velora UI's Glowing Effect.
 */
export function GlowingCard({ children, className, disabled = false }: GlowingCardProps) {
  const ref = useRef<HTMLDivElement>(null)

  const handleMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || !ref.current) return
    const rect = ref.current.getBoundingClientRect()
    ref.current.style.setProperty("--glow-x", `${event.clientX - rect.left}px`)
    ref.current.style.setProperty("--glow-y", `${event.clientY - rect.top}px`)
    ref.current.style.setProperty("--glow-opacity", "1")
  }

  const handleLeave = () => {
    if (!ref.current) return
    ref.current.style.setProperty("--glow-opacity", "0")
  }

  return (
    <div
      ref={ref}
      className={cn("velora-glow-card", className)}
      onPointerMove={handleMove}
      onPointerLeave={handleLeave}
    >
      <div className="velora-glow-layer" aria-hidden="true" />
      {children}
    </div>
  )
}
