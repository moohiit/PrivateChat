"use client";

import { useSyncExternalStore } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { THEME_COOKIE, type ThemeChoice } from "@/lib/theme";

/**
 * Cycles the theme: system → light → dark → system. The choice is kept in a
 * cookie (one year) and applied at once through data-theme on <html>; with
 * "system" both go and the CSS media query decides.
 */

const NEXT: Record<ThemeChoice, ThemeChoice> = {
  system: "light",
  light: "dark",
  dark: "system",
};

const LABEL: Record<ThemeChoice, string> = {
  system: "Theme: same as your system",
  light: "Theme: light",
  dark: "Theme: dark",
};

const listeners = new Set<() => void>();

function readChoice(): ThemeChoice {
  const t = document.documentElement.dataset.theme;
  return t === "light" || t === "dark" ? t : "system";
}

export function setTheme(choice: ThemeChoice) {
  const root = document.documentElement;
  const secure = location.protocol === "https:" ? "; Secure" : "";
  if (choice === "system") {
    delete root.dataset.theme;
    document.cookie = `${THEME_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax${secure}`;
  } else {
    root.dataset.theme = choice;
    document.cookie = `${THEME_COOKIE}=${choice}; Max-Age=31536000; Path=/; SameSite=Lax${secure}`;
  }
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The picked theme ("system" during server rendering). */
export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribe, readChoice, () => "system");
}

const LIGHT_QUERY = "(prefers-color-scheme: light)";

function subscribeResolved(listener: () => void) {
  const media = window.matchMedia(LIGHT_QUERY);
  media.addEventListener("change", listener);
  const stop = subscribe(listener);
  return () => {
    media.removeEventListener("change", listener);
    stop();
  };
}

function readResolved(): "light" | "dark" {
  const choice = readChoice();
  if (choice !== "system") return choice;
  return window.matchMedia(LIGHT_QUERY).matches ? "light" : "dark";
}

/** The theme in effect, with "system" resolved (dark during server rendering). */
export function useResolvedTheme(): "light" | "dark" {
  return useSyncExternalStore(subscribeResolved, readResolved, () => "dark");
}

export default function ThemeToggle({ className = "" }: { className?: string }) {
  const choice = useThemeChoice();
  const Icon = choice === "light" ? Sun : choice === "dark" ? Moon : Monitor;
  const next = NEXT[choice];
  return (
    <button
      type="button"
      onClick={() => setTheme(next)}
      aria-label={`${LABEL[choice]}. Switch to ${next === "system" ? "the system setting" : next}.`}
      title={LABEL[choice]}
      className={`btn-ghost grid h-9 w-9 shrink-0 place-items-center rounded-[0.625rem] ${className}`}
    >
      <Icon className="h-4 w-4" aria-hidden />
    </button>
  );
}
