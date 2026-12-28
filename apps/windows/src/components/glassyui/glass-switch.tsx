import { cn } from "@/lib/utils"

export interface GlassSwitchProps {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  ariaLabel: string
  disabled?: boolean
  className?: string
}

export function GlassSwitch({
  checked,
  onCheckedChange,
  ariaLabel,
  disabled = false,
  className,
}: GlassSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      className={cn("lg-switch", className)}
      onClick={() => onCheckedChange(!checked)}
    >
      <span className="lg-switch-thumb" aria-hidden="true" />
    </button>
  )
}
