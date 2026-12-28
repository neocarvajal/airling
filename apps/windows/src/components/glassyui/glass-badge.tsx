import { type HTMLAttributes, type ReactNode } from "react"
import { cn } from "@/lib/utils"

export interface GlassBadgeProps extends HTMLAttributes<HTMLSpanElement> {
  children: ReactNode
  tone?: "neutral" | "accent"
}

export function GlassBadge({
  children,
  className,
  tone = "neutral",
  ...props
}: GlassBadgeProps) {
  return (
    <span className={cn("lg-badge", tone === "accent" && "lg-badge-accent", className)} {...props}>
      {children}
    </span>
  )
}
