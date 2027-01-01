"use client";

import type { useRouter } from "next/navigation";

export type Router = ReturnType<typeof useRouter>;

/**
 * Moving between the app's pages, with a direction the page transitions can
 * show: forward slides the new page in from the right, back from the left
 * (see PageTransition and globals.css).
 */

/** Paths this tab opened with goForward, so there is an entry to go back to. Cleared on reload. */
const pushed = new Set<string>();

export function goForward(router: Router, href: string): void {
  pushed.add(href.split("#")[0]);
  router.push(href, { transitionTypes: ["nav-forward"] });
}

/**
 * Back to where this page was opened from. When the app opened it, that is a
 * step back in history (animated here, since React does not animate history
 * navigations); otherwise there is nothing to go back to and `fallback`
 * replaces this page.
 */
export function goBack(router: Router, fallback: string): void {
  const here = window.location.pathname;
  if (!pushed.has(here)) {
    router.replace(fallback, { transitionTypes: ["nav-back"] });
    return;
  }
  pushed.delete(here);
  animatedHistoryBack(router);
}

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => Promise<void> | void) => { finished: Promise<void> };
};

/**
 * router.back() inside a view transition the page starts itself: the old
 * page's picture slides out to the right while the new one comes in. The
 * update is done once the new page has rendered (or after a short wait).
 */
function animatedHistoryBack(router: Router): void {
  const doc = document as ViewTransitionDocument;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!doc.startViewTransition || reduced || document.documentElement.classList.contains("theme-switching")) {
    router.back();
    return;
  }
  const root = document.documentElement;
  const from = window.location.href;
  root.classList.add("history-back");
  const transition = doc.startViewTransition(
    () =>
      new Promise<void>((resolve) => {
        const started = Date.now();
        let changedAt = 0;
        const main = document.querySelector("main") ?? document.body;
        // Rendering is paused during the update, so no requestAnimationFrame here.
        const observer = new MutationObserver(() => {
          if (window.location.href !== from) finish();
        });
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          observer.disconnect();
          window.clearInterval(poll);
          window.setTimeout(resolve, 30);
        };
        const poll = window.setInterval(() => {
          if (window.location.href !== from && !changedAt) changedAt = Date.now();
          if ((changedAt && Date.now() - changedAt > 400) || Date.now() - started > 900) finish();
        }, 16);
        observer.observe(main, { childList: true, subtree: true });
        router.back();
      }),
  );
  transition.finished.finally(() => root.classList.remove("history-back"));
}
