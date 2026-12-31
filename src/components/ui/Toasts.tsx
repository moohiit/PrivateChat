"use client";

import { Toaster } from "sonner";
import { useThemeChoice } from "@/components/ThemeToggle";

/** Where the app's short notices appear (sonner), styled like the rest of the site. */
export default function Toasts() {
  const theme = useThemeChoice();
  return (
    <Toaster
      theme={theme}
      position="top-center"
      offset={{ top: "calc(env(safe-area-inset-top) + 0.75rem)" }}
      mobileOffset={{ top: "calc(env(safe-area-inset-top) + 0.75rem)" }}
      toastOptions={{
        classNames: {
          toast: "!bg-bg-elevated !border-border-strong !text-foreground !rounded-xl !shadow-2xl",
          description: "!text-muted",
          error: "!text-warn",
          success: "!text-accent",
        },
      }}
    />
  );
}
