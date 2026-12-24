import { useState, type ReactNode } from "react"
import { cn } from "@/lib/utils"

export interface FocusCardItem {
  id: string
  title: string
  subtitle?: string
  badge?: string
  icon?: ReactNode
  actions?: ReactNode
}

export interface FocusCardsProps {
  items: FocusCardItem[]
  className?: string
  onSelect?: (id: string) => void
}

/**
 * Interactive focus-blur card grid inspired by Velora UI's Focus Cards.
 * Ideal for Airling's native Files explorer: hovering a card highlights it
 * while softly dimming sibling cards.
 */
export function FocusCards({ items, className, onSelect }: FocusCardsProps) {
  const [hovered, setHovered] = useState<string | null>(null)

  return (
    <div className={cn("velora-focus-grid", hovered && "has-focus", className)}>
      {items.map((item) => {
        const isFocused = hovered === item.id
        return (
          <div
            key={item.id}
            className={cn("velora-focus-card", isFocused && "is-focused")}
            onMouseEnter={() => setHovered(item.id)}
            onMouseLeave={() => setHovered(null)}
            onClick={() => onSelect?.(item.id)}
          >
            <div className="velora-focus-card-head">
              {item.icon && (
                <span className="velora-focus-card-icon" aria-hidden="true">
                  {item.icon}
                </span>
              )}
              {item.badge && <span className="velora-focus-card-badge">{item.badge}</span>}
            </div>
            <div className="velora-focus-card-body">
              <strong title={item.title}>{item.title}</strong>
              {item.subtitle && <small>{item.subtitle}</small>}
            </div>
            {item.actions && (
              <div
                className="velora-focus-card-actions"
                onClick={(event) => event.stopPropagation()}
              >
                {item.actions}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
