"use client";

import type { useRouter } from "next/navigation";

type Router = ReturnType<typeof useRouter>;

/** Set when a chat was opened from the list in this tab, cleared on reload. */
let fromList = false;

export function chatHref(conversationId: string): string {
  return `/chat/${encodeURIComponent(conversationId)}`;
}

export function openChat(router: Router, conversationId: string): void {
  fromList = true;
  router.push(chatHref(conversationId));
}

/**
 * Leave a chat for the list. Coming from the list, step back in history so the
 * browser's Back button does not return to the chat; opened from a link or a
 * reload, there is no list entry to go back to, so replace this one.
 */
export function leaveChat(router: Router): void {
  if (fromList) router.back();
  else router.replace("/");
}
