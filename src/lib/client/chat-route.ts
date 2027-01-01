"use client";

import { goBack, goForward } from "@/lib/client/nav";
import type { Router } from "@/lib/client/nav";

export function chatHref(conversationId: string): string {
  return `/chat/${encodeURIComponent(conversationId)}`;
}

export function openChat(router: Router, conversationId: string): void {
  goForward(router, chatHref(conversationId));
}

/**
 * Leave a chat for the list. Opened from within the app, step back in history
 * so the browser's Back button does not return to the chat; opened from a
 * link or a reload, there is no entry to go back to, so replace this one.
 */
export function leaveChat(router: Router): void {
  goBack(router, "/");
}
