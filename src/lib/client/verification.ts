"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Browser side of conversation verification (server: src/lib/verification.ts).
 *
 * The server is the source of truth: nothing here decides that a conversation
 * is verified; it only shows what /status (or a validate answer) says.
 *
 * A code this page generated is kept in memory only (never in storage), so it
 * survives closing and reopening the panel but not a reload: the server never
 * sends it twice. After a reload the panel offers to replace or revoke it.
 */

export type ConversationVerificationStatus =
  | "NOT_VERIFIED"
  | "PARTIALLY_VERIFIED"
  | "MUTUALLY_VERIFIED";

export type VerificationDirection = {
  generatorId: string;
  verifierId: string;
  status: "VERIFIED" | "PENDING" | "NOT_VERIFIED";
  verifiedAt: string | null;
  expiresAt: string | null;
};

export type VerificationState = {
  conversationId: string;
  status: ConversationVerificationStatus;
  directions: VerificationDirection[];
  updatedAt: string | null;
};

export type VerificationStatus = {
  verification: VerificationState;
  /** False when the server has no VERIFICATION_CODE_SECRET. */
  available: boolean;
  challenges: {
    mine: { expiresAt: string } | null;
    forMe: { expiresAt: string } | null;
  };
};

export type ApiFailure = {
  ok: false;
  code: string;
  message: string;
  attemptsLeft?: number;
  /** The request never got an answer (offline, timeout). */
  network?: boolean;
};

type ApiResult<T> = ({ ok: true } & T) | ApiFailure;

async function call<T>(url: string, init?: RequestInit): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await fetch(url, {
      cache: "no-store",
      ...init,
      headers: init?.body ? { "content-type": "application/json" } : undefined,
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    return { ok: false, network: true, code: "NETWORK", message: "No connection. Check your network and try again." };
  }
  const data = (await res.json().catch(() => null)) as
    | ({ success: true } & T)
    | { success: false; error?: { code?: string; message?: string; attemptsLeft?: number } }
    | null;
  if (res.ok && data && data.success) return { ok: true, ...(data as T) };
  const err = data && !data.success ? data.error : undefined;
  if (res.status === 401) {
    return { ok: false, code: "UNAUTHORIZED", message: "Your session ended. Sign in again." };
  }
  return {
    ok: false,
    code: err?.code ?? "SERVER_ERROR",
    message: err?.message ?? "Something went wrong. Try again.",
    attemptsLeft: err?.attemptsLeft,
  };
}

const base = (cid: string) => `/api/conversations/${encodeURIComponent(cid)}/verification`;

export function fetchVerificationStatus(cid: string, peer: string) {
  return call<VerificationStatus>(`${base(cid)}/status?peer=${encodeURIComponent(peer)}`);
}

export function generateVerificationCode(cid: string, peer: string) {
  const requestId = crypto.randomUUID();
  return call<{ challenge: { id: string; code: string; status: "PENDING"; expiresAt: string } }>(
    `${base(cid)}/generate`,
    { method: "POST", body: JSON.stringify({ peerUserId: peer, requestId }) },
  );
}

export function validateVerificationCode(cid: string, peer: string, code: string) {
  return call<{ verification: VerificationState & { verifiedBy: string; verifiedGenerator: string; verifiedAt: string | null } }>(
    `${base(cid)}/validate`,
    { method: "POST", body: JSON.stringify({ peerUserId: peer, code }) },
  );
}

export function revokeVerificationCode(cid: string, peer: string) {
  return call<{ revoked: true; verification: VerificationState }>(
    `${base(cid)}/challenge?peer=${encodeURIComponent(peer)}`,
    { method: "DELETE" },
  );
}

/* ---------------------- A code kept in memory only --------------------- */

type HeldCode = { code: string; expiresAt: number; heldAt: number };
const held = new Map<string, HeldCode>();

export function holdCode(cid: string, code: string, expiresAt: string): void {
  held.set(cid, { code, expiresAt: Date.parse(expiresAt), heldAt: Date.now() });
}
export function heldCode(cid: string): HeldCode | null {
  return held.get(cid) ?? null;
}
export function dropCode(cid: string): void {
  held.delete(cid);
}

/* ------------------ "State changed" hints from the lobby ---------------- */

const listeners = new Map<string, Set<() => void>>();

/** Called by the lobby socket on `conversation:verification-updated`. */
export function emitVerificationUpdated(cid: string): void {
  for (const fn of listeners.get(cid) ?? []) fn();
}

function onVerificationUpdated(cid: string, fn: () => void): () => void {
  let set = listeners.get(cid);
  if (!set) listeners.set(cid, (set = new Set()));
  set.add(fn);
  return () => set.delete(fn);
}

/* ------------------------------- The hook ------------------------------ */

export type UseVerification = {
  data: VerificationStatus | null;
  error: ApiFailure | null;
  refresh: () => Promise<void>;
  /** Apply a state the server just returned (validate / revoke answer). */
  apply: (v: VerificationState) => void;
};

/**
 * The authoritative status of one conversation: read on open, on every lobby
 * hint, when the window regains focus, and every 20 s while a code is waiting
 * (30 s otherwise), so it converges even without the socket. With
 * `live: false` (a list of many rows) it reads once and then only on lobby
 * hints: no timer, no read on focus.
 */
export function useVerification(
  cid: string,
  peer: string,
  { live = true }: { live?: boolean } = {},
): UseVerification {
  const [data, setData] = useState<VerificationStatus | null>(null);
  const [error, setError] = useState<ApiFailure | null>(null);
  const seq = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++seq.current;
    const startedAt = Date.now();
    const res = await fetchVerificationStatus(cid, peer);
    if (mine !== seq.current) return;
    if (!res.ok) {
      setError(res);
      return;
    }
    const { ok: _ok, ...status } = res;
    void _ok;
    // A held code the server no longer has waiting before its expiry was
    // entered or revoked: gone for good. (Only if it was held before this read
    // began.) An expired one stays, so the panel can say it expired.
    const h = heldCode(cid);
    if (h && !status.challenges.mine && h.heldAt < startedAt && h.expiresAt > startedAt) dropCode(cid);
    setError(null);
    setData(status);
  }, [cid, peer]);

  const apply = useCallback((v: VerificationState) => {
    setData((d) => (d ? { ...d, verification: v } : d));
  }, []);

  useEffect(() => {
    // First read right after mount (from a callback, like the others below).
    const first = window.setTimeout(() => void refresh(), 0);
    const off = onVerificationUpdated(cid, () => void refresh());
    const onFocus = () => void refresh();
    if (live) window.addEventListener("focus", onFocus);
    return () => {
      window.clearTimeout(first);
      off();
      window.removeEventListener("focus", onFocus);
    };
  }, [cid, refresh, live]);

  const waiting = !!(data?.challenges.mine || data?.challenges.forMe);
  useEffect(() => {
    if (!live) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, waiting ? 20_000 : 30_000);
    return () => window.clearInterval(id);
  }, [refresh, waiting, live]);

  return { data, error, refresh, apply };
}

/** The current time, ticking every second while `on`. */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [on]);
  return now;
}

export function formatCountdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}
