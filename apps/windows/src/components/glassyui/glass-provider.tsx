import { createContext, useContext, useEffect, useState, type ReactNode } from "react"

export type GlassTheme = "light" | "dark"

interface GlassContextValue {
  theme: GlassTheme
  setTheme: (theme: GlassTheme) => void
}

const GlassContext = createContext<GlassContextValue | null>(null)

export interface GlassProviderProps {
  children: ReactNode
  defaultTheme?: GlassTheme
}

/**
 * Glassy UI preference provider synced with `<html data-lg-theme="...">`.
 */
export function GlassProvider({ children, defaultTheme = "light" }: GlassProviderProps) {
  const [theme, setTheme] = useState<GlassTheme>(() => {
    const existing = document.documentElement.dataset.lgTheme
    if (existing === "light" || existing === "dark") return existing
    return defaultTheme
  })

  useEffect(() => {
    document.documentElement.dataset.lgTheme = theme
  }, [theme])

  return <GlassContext.Provider value={{ theme, setTheme }}>{children}</GlassContext.Provider>
}

export function useGlass() {
  const ctx = useContext(GlassContext)
  if (!ctx) {
    throw new Error("useGlass must be used within a GlassProvider")
  }
  return ctx
}
