import { useEffect, useId, useRef, useState, type ReactNode } from "react"

export interface CrystalSelectOption<T extends string = string> {
  value: T
  label: string
  description?: string
  icon?: ReactNode
}

export interface CrystalSelectProps<T extends string = string> {
  value: T
  options: readonly CrystalSelectOption<T>[]
  onChange: (value: T) => void
  ariaLabel: string
  className?: string
  disabled?: boolean
}

/**
 * Animated glassmorphism dropdown menu inspired by Animate UI and Rare UI.
 * Zero external dependencies; uses Airling's unified Light/Dark CSS tokens.
 */
export function CrystalSelect<T extends string = string>({
  value,
  options,
  onChange,
  ariaLabel,
  className,
  disabled = false,
}: CrystalSelectProps<T>) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const listboxId = useId()
  const selected = options.find((opt) => opt.value === value) ?? options[0]

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false)
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault()
        const currentIndex = options.findIndex((o) => o.value === value)
        const delta = event.key === "ArrowDown" ? 1 : -1
        const nextIndex = (currentIndex + delta + options.length) % options.length
        onChange(options[nextIndex].value)
      }
    }
    document.addEventListener("mousedown", onPointerDown)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("mousedown", onPointerDown)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [open, options, value, onChange])

  return (
    <div
      ref={rootRef}
      className={"crystal-select" + (open ? " is-open" : "") + (className ? " " + className : "")}
    >
      <button
        type="button"
        className="crystal-select-trigger"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="crystal-select-value">
          {selected?.icon && (
            <span className="crystal-select-icon" aria-hidden="true">
              {selected.icon}
            </span>
          )}
          <span>{selected?.label}</span>
        </span>
        <svg
          className="crystal-select-chevron"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      <div
        id={listboxId}
        role="listbox"
        aria-label={ariaLabel}
        className="crystal-select-menu"
        hidden={!open}
      >
        {options.map((option) => {
          const isSelected = option.value === value
          return (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={isSelected}
              className={"crystal-select-option" + (isSelected ? " is-selected" : "")}
              onClick={() => {
                onChange(option.value)
                setOpen(false)
              }}
            >
              <span className="crystal-select-option-main">
                {option.icon && (
                  <span className="crystal-select-icon" aria-hidden="true">
                    {option.icon}
                  </span>
                )}
                <span className="crystal-select-option-text">
                  <strong>{option.label}</strong>
                  {option.description && <small>{option.description}</small>}
                </span>
              </span>
              {isSelected && (
                <svg
                  className="crystal-select-check"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="m5 12 5 5L20 7" />
                </svg>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}
