import { createContext, useContext, useState, type ReactNode } from "react";
import { Moon, Pause, Play, Sun } from "lucide-react";

export type Theme = "light" | "dark";

const ThemeContext = createContext<{ theme: Theme; onToggleTheme: () => void }>({
  theme: "light",
  onToggleTheme: () => {},
});

export function useSiteTheme() {
  return useContext(ThemeContext);
}

export function SiteThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      return localStorage.getItem("scanny-theme") === "dark" ? "dark" : "light";
    } catch {
      return "light";
    }
  });
  function onToggleTheme() {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    try {
      localStorage.setItem("scanny-theme", next);
    } catch {
      // Keep the in-memory preference when storage is unavailable.
    }
  }
  return <ThemeContext.Provider value={{ theme, onToggleTheme }}>{children}</ThemeContext.Provider>;
}

export function SiteBrand({ onClick, homeLink }: { onClick?: () => void; homeLink?: boolean }) {
  if (homeLink) return <a className="guide-brand" href="/" aria-label="Scanny home">Scanny</a>;
  if (!onClick) return <div className="guide-brand">Scanny</div>;
  return <button type="button" className="guide-brand" onClick={onClick}>Scanny</button>;
}

export function ThemeToggle({ theme, onToggleTheme }: {
  theme: Theme;
  onToggleTheme: () => void;
}) {
  const dark = theme === "dark";
  return (
    <button type="button" className="guide-icon-btn" onClick={onToggleTheme}
      aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
      title={dark ? "Light mode" : "Dark mode"} data-testid="button-theme-toggle">
      {dark ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
    </button>
  );
}

export function MotionToggle({ paused, onToggleMotion }: {
  paused: boolean;
  onToggleMotion: () => void;
}) {
  const label = paused ? "Resume motion" : "Pause motion";
  return (
    <button type="button" className="guide-icon-btn" onClick={onToggleMotion}
      aria-label={label} title={label}>
      {paused ? <Play size={16} aria-hidden="true" /> : <Pause size={16} aria-hidden="true" />}
    </button>
  );
}
