import { type ButtonHTMLAttributes, type ReactNode } from "react"
import { cn } from "@/lib/utils"

export interface GlassButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  children: ReactNode
  variant?: "default" | "prominent" | "ghost"
  size?: "sm" | "md" | "lg"
}

export function GlassButton({
  children,
  className,
  variant = "default",
  size = "md",
  type = "button",
  ...props
}: GlassButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        "lg-button",
        variant === "prominent" && "lg-button-prominent",
        variant === "ghost" && "lg-button-ghost",
        size === "sm" && "lg-button-sm",
        size === "lg" && "lg-button-lg",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  )
}
