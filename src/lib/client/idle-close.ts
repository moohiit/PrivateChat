"use client";

import type PartySocket from "partysocket";

/** How long a tab may stay in the background before its connection closes. */
export const IDLE_CLOSE_MS = 10 * 60 * 1000;

/**
 * Close a realtime connection after the tab has been hidden for a while and
 * reopen it when the tab is shown again. An open connection keeps its Durable
 * Object running (and counted against the Worker's duration allowance), so a
 * tab forgotten in the background should not hold one for hours. `canClose`
 * lets the caller keep a connection that must stay (a Secure chat, where a
 * message that arrives while closed would be lost). Returns a cleanup function.
 */
export function closeWhenIdle(socket: PartySocket, canClose: () => boolean = () => true): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closedForIdle = false;

  const onVisibility = () => {
    if (document.visibilityState === "hidden") {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (document.visibilityState === "hidden" && canClose()) {
          closedForIdle = true;
          socket.close(4000, "idle");
        }
      }, IDLE_CLOSE_MS);
    } else {
      if (timer) clearTimeout(timer);
      timer = null;
      if (closedForIdle) {
        closedForIdle = false;
        socket.reconnect();
      }
    }
  };

  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    if (timer) clearTimeout(timer);
  };
}
