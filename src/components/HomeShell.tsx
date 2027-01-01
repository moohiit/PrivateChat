"use client";

import { useEffect, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { toast } from "sonner";
import Brand from "@/components/Brand";
import NotificationBell from "@/components/NotificationBell";
import ProfileMenu from "@/components/ProfileMenu";
import ThemeToggle from "@/components/ThemeToggle";
import UnlockGate from "@/components/UnlockGate";
import { LobbyProvider, useLobby } from "@/lib/client/lobby";

/**
 * The signed-in frame: header and page. The header sits inside the lobby
 * connection so its notification bell can show requests and new messages.
 * While the key is still locked the header is shown without the bell.
 */
export default function HomeShell({
  userId,
  username,
  children,
}: {
  userId: string;
  username: string;
  children: ReactNode;
}) {
  return (
    <UnlockGate
      userId={userId}
      username={username}
      frame={(content) => (
        <Frame userId={userId} username={username}>
          {content}
        </Frame>
      )}
    >
      <LobbyProvider selfUserId={userId}>
        <LobbyErrors />
        <Frame userId={userId} username={username} live>
          {children}
        </Frame>
      </LobbyProvider>
    </UnlockGate>
  );
}

function Frame({
  userId,
  username,
  live = false,
  children,
}: {
  userId: string;
  username: string;
  live?: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname();
  // The home page is wider on large screens, with Online now beside the
  // conversations; chat, profile and settings keep the narrower column.
  const width = pathname === "/" ? "max-w-3xl lg:max-w-6xl" : "max-w-3xl";
  return (
    <div className="flex min-h-[100dvh] flex-col">
      <header className="site-header sticky top-0 z-10 border-b border-border-soft bg-bg/70 backdrop-blur">
        <div className={`mx-auto flex w-full ${width} items-center justify-between gap-2 px-4 py-3 sm:px-6`}>
          <Link href="/" transitionTypes={["nav-back"]} aria-label="Conversations" className="rounded-lg">
            <Brand size="sm" compact />
          </Link>
          <div className="flex items-center gap-1.5 sm:gap-2.5">
            <ThemeToggle />
            {live && <NotificationBell />}
            <ProfileMenu userId={userId} username={username} />
          </div>
        </div>
      </header>

      <main className={`mx-auto w-full ${width} flex-1 px-4 py-6 sm:px-6 sm:py-10`}>
        {children}
      </main>
    </div>
  );
}

/**
 * Errors from the lobby (a refused request, a declined one) show as a notice
 * on whichever page is open, then are cleared.
 */
function LobbyErrors() {
  const { error, clearError } = useLobby();
  useEffect(() => {
    if (!error) return;
    toast.error(error);
    clearError();
  }, [error, clearError]);
  return null;
}
