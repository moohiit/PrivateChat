"use client";

import { useEffect, useState } from "react";

import type { Gender } from "@/lib/profile-fields";

/**
 * Profile fetching/updating: display name and avatar, and the date of birth
 * and gender when the person shows them (always, for your own). Avatars are
 * small square WebP data URLs. A tiny module-level cache + subscriber set
 * keeps every Avatar/header in sync after an edit without prop-drilling.
 */

export type Profile = {
  userId: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  dob?: string | null;
  gender?: Gender | null;
  about?: string | null;
  /** Only on your own profile. */
  showPersonal?: boolean;
  aboutEditsLeft?: number;
  aboutRetryAt?: number | null;
};

const cache = new Map<string, Profile>();
const pending = new Map<string, Promise<Profile | null>>();
const subscribers = new Set<() => void>();
/** Ids the server has no account for (deleted, or never existed). */
const missing = new Set<string>();

/** After useProfile has asked: the server has no such account. */
export function isProfileMissing(userId: string): boolean {
  return missing.has(userId);
}

function notify() {
  for (const fn of subscribers) fn();
}

async function fetchProfile(userId: string): Promise<Profile | null> {
  if (cache.has(userId)) return cache.get(userId)!;
  if (pending.has(userId)) return pending.get(userId)!;
  const p = (async () => {
    try {
      const res = await fetch(
        `/api/users/profile?userId=${encodeURIComponent(userId)}`,
      );
      if (!res.ok) {
        if (res.status === 404 || res.status === 400) {
          missing.add(userId);
          notify();
        }
        return null;
      }
      const { profile } = (await res.json()) as { profile: Profile };
      cache.set(userId, profile);
      notify();
      return profile;
    } catch {
      return null;
    } finally {
      pending.delete(userId);
    }
  })();
  pending.set(userId, p);
  return p;
}

/** Fetch someone's profile again (it may have changed), keeping the cached copy meanwhile. */
export async function reloadProfile(userId: string): Promise<void> {
  try {
    const res = await fetch(`/api/users/profile?userId=${encodeURIComponent(userId)}`);
    if (!res.ok) {
      if (res.status === 404 || res.status === 400) {
        missing.add(userId);
        notify();
      }
      return;
    }
    const { profile } = (await res.json()) as { profile: Profile };
    cache.set(userId, profile);
    notify();
  } catch {
    /* keep what is cached */
  }
}

/** Subscribe a component to a peer's profile (fetches once, updates on change). */
export function useProfile(userId: string | null): Profile | null {
  const [, force] = useState(0);
  useEffect(() => {
    const rerender = () => force((n) => n + 1);
    subscribers.add(rerender);
    if (userId) void fetchProfile(userId);
    return () => {
      subscribers.delete(rerender);
    };
  }, [userId]);
  return userId ? cache.get(userId) ?? null : null;
}

/** Load (and cache) the signed-in user's own profile. */
export async function loadOwnProfile(): Promise<Profile | null> {
  try {
    const res = await fetch("/api/users/profile");
    if (!res.ok) return null;
    const { profile } = (await res.json()) as { profile: Profile };
    cache.set(profile.userId, profile);
    notify();
    return profile;
  } catch {
    return null;
  }
}

/** Someone's @username changed: keep the cached profile in step. */
export function setCachedUsername(userId: string, username: string): void {
  const p = cache.get(userId);
  if (!p || p.username === username) return;
  cache.set(userId, { ...p, username });
  notify();
}

/**
 * Save the signed-in user's profile and update the local cache. Personal
 * details are sent only when given, so they are left as they are otherwise.
 * Resolves to an error message, or null when saved.
 */
export async function saveOwnProfile(input: {
  userId: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  dob?: string | null;
  gender?: Gender | null;
  showPersonal?: boolean;
}): Promise<string | null> {
  const personal = input.showPersonal !== undefined;
  let res: Response;
  try {
    res = await fetch("/api/users/profile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        displayName: input.displayName,
        avatar: input.avatar,
        ...(personal
          ? { dob: input.dob ?? null, gender: input.gender ?? null, showPersonal: input.showPersonal }
          : {}),
      }),
    });
  } catch {
    return "Couldn't reach the server. Check your connection.";
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    const error = (data?.error as string | undefined) ?? "";
    if (error === "avatar too large") return "That picture is too large.";
    if (error === "name too long") return "The name can be at most 40 characters.";
    return error || "Couldn't save your profile.";
  }
  const prev = cache.get(input.userId);
  cache.set(input.userId, {
    ...prev,
    userId: input.userId,
    username: input.username,
    displayName: input.displayName,
    avatar: input.avatar,
    ...(personal
      ? { dob: input.dob ?? null, gender: input.gender ?? null, showPersonal: input.showPersonal }
      : {}),
  });
  notify();
  return null;
}

/** Compress an image File into a small square WebP data URL for an avatar. */
export async function compressAvatar(file: File, dim = 128): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const sx = (bitmap.width - side) / 2;
  const sy = (bitmap.height - side) / 2;
  const canvas = document.createElement("canvas");
  canvas.width = dim;
  canvas.height = dim;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unsupported");
  ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, dim, dim);
  bitmap.close?.();
  return canvas.toDataURL("image/webp", 0.8);
}

export type AboutResult =
  | { ok: true; about: string | null; remaining: number }
  | { ok: false; retryAt: number }
  | { ok: false; error: string };

/** Save your About text (3 changes in any 24 hours) and update the cache. */
export async function saveOwnAbout(userId: string, about: string): Promise<AboutResult> {
  let res: Response;
  try {
    res = await fetch("/api/users/about", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ about }),
    });
  } catch {
    return { ok: false, error: "Couldn't reach the server. Check your connection." };
  }
  const data = await res.json().catch(() => null);
  if (res.status === 429 && typeof data?.retryAt === "number") {
    const p = cache.get(userId);
    if (p) cache.set(userId, { ...p, aboutEditsLeft: 0, aboutRetryAt: data.retryAt });
    notify();
    return { ok: false, retryAt: data.retryAt };
  }
  if (!res.ok || !data?.ok) return { ok: false, error: (data?.error as string) || "Couldn't save your About." };
  const p = cache.get(userId);
  if (p) cache.set(userId, { ...p, about: data.about, aboutEditsLeft: data.remaining, aboutRetryAt: data.retryAt ?? null });
  notify();
  return { ok: true, about: data.about, remaining: data.remaining };
}
