import { getSession } from "@/lib/session";
import Brand from "@/components/Brand";
import LogoutButton from "@/components/LogoutButton";
import ProfileButton from "@/components/ProfileButton";
import UnlockGate from "@/components/UnlockGate";
import ThemeToggle from "@/components/ThemeToggle";
import { LobbyProvider } from "@/lib/client/lobby";

/**
 * Shared by the home page (the conversation list) and each chat page. The
 * lobby connection and the unlocked keys live here, so moving between the
 * list and a chat keeps them instead of reconnecting.
 */
export default async function HomeLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSession();
  // Signed out: the home page shows the landing page on its own.
  if (!session) return children;

  return (
    <div className="flex min-h-[100dvh] flex-col">
      <header className="sticky top-0 z-10 border-b border-border-soft bg-bg/70 backdrop-blur">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Brand size="sm" />
          <div className="flex items-center gap-3">
            <ThemeToggle />
            <ProfileButton
              userId={session.userId}
              username={session.username}
            />
            <LogoutButton />
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-6 sm:px-6 sm:py-10">
        <UnlockGate userId={session.userId} username={session.username}>
          <LobbyProvider selfUserId={session.userId}>{children}</LobbyProvider>
        </UnlockGate>
      </main>
    </div>
  );
}
