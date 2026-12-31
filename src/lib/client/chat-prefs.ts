"use client";

import { useSyncExternalStore } from "react";

/**
 * Per-chat preferences kept on this device only (localStorage): whether a
 * chat's notifications are muted, and the chat's colour theme. Neither is
 * sent to the server or to the other person.
 */

export const CHAT_THEMES = [
  { id: "default", label: "Lime", fill: "#b6ff3c" },
  { id: "ocean", label: "Ocean", fill: "#5ad1ff" },
  { id: "sunset", label: "Sunset", fill: "#ffae5c" },
  { id: "grape", label: "Grape", fill: "#c4a1ff" },
  { id: "rose", label: "Rose", fill: "#ff8fb6" },
  { id: "mono", label: "Mono", fill: "#d4d8dd" },
] as const;

export type ChatThemeId = (typeof CHAT_THEMES)[number]["id"];

type Prefs = { muted: string[]; themes: Record<string, ChatThemeId> };

const KEY = "privatechat:chat-prefs";
const EMPTY: Prefs = { muted: [], themes: {} };
const listeners = new Set<() => void>();
let cache: Prefs | null = null;

function read(): Prefs {
  if (cache) return cache;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Prefs> | null;
    cache = {
      muted: Array.isArray(raw?.muted) ? raw.muted.filter((x) => typeof x === "string") : [],
      themes: raw?.themes && typeof raw.themes === "object" ? raw.themes : {},
    };
  } catch {
    cache = { ...EMPTY };
  }
  return cache;
}

function write(next: Prefs) {
  cache = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage full or blocked: the choice still holds for this visit.
  }
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Another tab changed them.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY) return;
    cache = null;
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** All per-chat preferences (empty during server rendering). */
export function useChatPrefs(): Prefs {
  return useSyncExternalStore(subscribe, read, () => EMPTY);
}

export function setMuted(conversationId: string, muted: boolean) {
  const prefs = read();
  const rest = prefs.muted.filter((id) => id !== conversationId);
  write({ ...prefs, muted: muted ? [...rest, conversationId] : rest });
}

export function setChatTheme(conversationId: string, theme: ChatThemeId) {
  const prefs = read();
  const themes = { ...prefs.themes };
  if (theme === "default") delete themes[conversationId];
  else themes[conversationId] = theme;
  write({ ...prefs, themes });
}
