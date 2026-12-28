import React from "react";
import ReactDOM from "react-dom/client";
import { Theme } from "@radix-ui/themes";
import "@radix-ui/themes/styles.css";
import "@fontsource-variable/manrope/wght.css";
import "@fontsource/doto/400.css";
import App from "./App";
import "./style.css";
import "./components/ui/velora-effects.css";
import "./components/ui/velora-shell.css";
import "./components/glassyui/liquid.css";
import { GlassProvider } from "./components/glassyui";

const initialTheme = (() => {
  try {
    const saved = window.localStorage.getItem("airling-theme");
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Fall back to the operating system preference when storage is unavailable.
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
})();
document.documentElement.dataset.theme = initialTheme;
document.documentElement.dataset.lgTheme = initialTheme;
document.documentElement.style.colorScheme = initialTheme;

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <GlassProvider defaultTheme={initialTheme}>
      <Theme appearance="inherit" accentColor="cyan" grayColor="slate" radius="large" scaling="100%">
        <App />
      </Theme>
    </GlassProvider>
  </React.StrictMode>,
);
