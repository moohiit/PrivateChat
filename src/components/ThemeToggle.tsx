"use client";

import { useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { Moon, Sun } from "lucide-react";
import { THEME_COOKIE, type ThemeChoice } from "@/lib/theme";

/**
 * A light/dark switch. Until one is picked the site follows the system setting
 * (no cookie, and the CSS media query decides); the switch then shows the theme
 * in effect, and flipping it stores the other one in a cookie (one year),
 * applied at once through data-theme on <html>. Where the browser supports
 * view transitions, the new theme spreads out in a circle from the switch.
 */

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

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => void) => {
    ready: Promise<void>;
    finished: Promise<void>;
  };
};

/** Switch to `next`, revealed as a circle growing from the middle of `origin`. */
function switchTheme(next: "light" | "dark", origin: HTMLElement) {
  const doc = document as ViewTransitionDocument;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!doc.startViewTransition || reduced) {
    setTheme(next);
    return;
  }
  const box = origin.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  // Far enough to cover the farthest corner of the screen.
  const radius = Math.hypot(
    Math.max(x, window.innerWidth - x),
    Math.max(y, window.innerHeight - y),
  );
  const root = document.documentElement;
  root.classList.add("theme-switching");
  const transition = doc.startViewTransition(() => {
    flushSync(() => setTheme(next));
  });
  transition.ready
    .then(() => {
      root.animate(
        {
          clipPath: [
            `circle(0px at ${x}px ${y}px)`,
            `circle(${radius}px at ${x}px ${y}px)`,
          ],
        },
        {
          duration: 650,
          easing: "cubic-bezier(0.4, 0, 0.2, 1)",
          pseudoElement: "::view-transition-new(root)",
        },
      );
    })
    .catch(() => {});
  transition.finished.finally(() => root.classList.remove("theme-switching"));
}

export default function ThemeToggle({ className = "" }: { className?: string }) {
  const theme = useResolvedTheme();
  const dark = theme === "dark";
  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label="Dark theme"
      title={dark ? "Switch to light theme" : "Switch to dark theme"}
      onClick={(e) => switchTheme(dark ? "light" : "dark", e.currentTarget)}
      className={`relative inline-flex h-8 w-[3.75rem] shrink-0 items-center rounded-full border border-border-soft bg-surface-strong transition-colors hover:border-border-strong ${className}`}
    >
      <Sun
        className={`absolute left-2 h-3.5 w-3.5 transition-opacity ${dark ? "text-faint opacity-60" : "opacity-0"}`}
        aria-hidden
      />
      <Moon
        className={`absolute right-2 h-3.5 w-3.5 transition-opacity ${dark ? "opacity-0" : "text-faint opacity-60"}`}
        aria-hidden
      />
      <span
        aria-hidden
        className={`grid h-6 w-6 place-items-center rounded-full bg-bg-elevated text-accent shadow-sm ring-1 ring-border-soft transition-transform duration-300 ${
          dark ? "translate-x-[1.95rem]" : "translate-x-[0.2rem]"
        }`}
      >
        {dark ? (
          <Moon className="h-3.5 w-3.5" />
        ) : (
          <Sun className="h-3.5 w-3.5" />
        )}
      </span>
    </button>
  );
}
