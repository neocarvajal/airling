import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react"
import { cn } from "@/lib/utils"

export interface DraggableCardProps {
  children: ReactNode
  className?: string
  /** Called when the user drags the card beyond the release threshold. */
  onLaunch?: () => void
  launchThreshold?: number
}

/**
 * Physics-inspired draggable 3D card for moving files between devices.
 * Inspired by Velora UI's Draggable Card component.
 */
export function DraggableCard({
  children,
  className,
  onLaunch,
  launchThreshold = 110,
}: DraggableCardProps) {
  const originRef = useRef<{ x: number; y: number } | null>(null)
  const [offset, setOffset] = useState({ x: 0, y: 0, dragging: false })

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    originRef.current = { x: event.clientX, y: event.clientY }
    event.currentTarget.setPointerCapture?.(event.pointerId)
    setOffset({ x: 0, y: 0, dragging: true })
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!originRef.current) return
    setOffset({
      x: event.clientX - originRef.current.x,
      y: event.clientY - originRef.current.y,
      dragging: true,
    })
  }

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!originRef.current) return
    const dx = event.clientX - originRef.current.x
    const dy = event.clientY - originRef.current.y
    const dist = Math.hypot(dx, dy)
    originRef.current = null
    setOffset({ x: 0, y: 0, dragging: false })
    if (dist >= launchThreshold && onLaunch) {
      onLaunch()
    }
  }

  const rotateY = Math.max(-14, Math.min(14, offset.x * 0.08))
  const rotateX = Math.max(-14, Math.min(14, -offset.y * 0.08))

  return (
    <div
      className={cn("velora-draggable-card", offset.dragging && "is-dragging", className)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      style={{
        transform: `perspective(900px) translate3d(${offset.x}px, ${offset.y}px, 0) rotateX(${rotateX}deg) rotateY(${rotateY}deg)`,
        transition: offset.dragging
          ? "none"
          : "transform 420ms cubic-bezier(0.22, 1, 0.36, 1)",
      }}
    >
      {children}
    </div>
  )
}
