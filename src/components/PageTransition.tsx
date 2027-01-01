import { ViewTransition, type ReactNode } from "react";

const DIRECTION = {
  "nav-forward": "nav-forward",
  "nav-back": "nav-back",
  default: "page-fade",
};

/**
 * Wraps a page so moving between pages animates: forward slides the new page
 * in from the right, back from the left, anything else cross-fades. A
 * refresh of the same page does not animate. Put it in each page, not the
 * layout: layouts stay mounted, so they never enter or leave.
 */
export default function PageTransition({ children }: { children: ReactNode }) {
  return (
    <ViewTransition enter={DIRECTION} exit={DIRECTION} update="none" default="none">
      <div>{children}</div>
    </ViewTransition>
  );
}

/**
 * Someone's avatar that glides between pages: the same person's avatar in the
 * conversation list, the chat header and their profile page is one shape
 * moving, not three swapping. One per person per page.
 */
export function AvatarMorph({ userId, children }: { userId: string; children: ReactNode }) {
  return (
    <ViewTransition name={`avatar-${userId}`} share="morph" default="none">
      <span className="relative inline-block shrink-0 rounded-full">{children}</span>
    </ViewTransition>
  );
}
