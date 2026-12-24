import { type ButtonHTMLAttributes, type ReactNode } from "react"
import { cn } from "@/lib/utils"

export interface MovingBorderButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  children: ReactNode
  /** Duration of the border rotation in seconds. */
  duration?: number
}

/**
 * Button with a continuous glowing rotating border inspired by Velora UI's Moving Border.
 */
export function MovingBorderButton({
  children,
  className,
  duration = 4.5,
  type = "button",
  ...props
}: MovingBorderButtonProps) {
  return (
    <button
      type={type}
      className={cn("velora-moving-border", className)}
      style={{ ["--moving-duration" as string]: `${duration}s` }}
      {...props}
    >
      <span className="velora-moving-border-ring" aria-hidden="true" />
      <span className="velora-moving-border-content">{children}</span>
    </button>
  )
}
