import { type HTMLAttributes, type ReactNode } from "react"
import { cn } from "@/lib/utils"

export interface GlassSurfaceProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode
}

export function GlassSurface({ children, className, ...props }: GlassSurfaceProps) {
  return (
    <div className={cn("lg-surface", className)} {...props}>
      {children}
    </div>
  )
}

export interface GlassPanelProps extends GlassSurfaceProps {
  variant?: "panel" | "card" | "pill"
}

export function GlassPanel({
  children,
  className,
  variant = "panel",
  ...props
}: GlassPanelProps) {
  const variantClass =
    variant === "card" ? "lg-card" : variant === "pill" ? "lg-pill" : "lg-panel"
  return (
    <GlassSurface className={cn(variantClass, className)} {...props}>
      {children}
    </GlassSurface>
  )
}
