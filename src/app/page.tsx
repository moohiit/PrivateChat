import { getSession } from "@/lib/session";
import Brand from "@/components/Brand";
import LogoutButton from "@/components/LogoutButton";
import ProfileButton from "@/components/ProfileButton";
import Dashboard from "@/components/Dashboard";
import UnlockGate from "@/components/UnlockGate";
import Landing from "@/components/landing/Landing";

export default async function Home() {
  const session = await getSession();

  if (session) {
    return (
      <div className="flex min-h-[100dvh] flex-col">
        <header className="sticky top-0 z-10 border-b border-border-soft bg-bg/70 backdrop-blur">
          <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
            <Brand size="sm" />
            <div className="flex items-center gap-3">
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
            <Dashboard selfUserId={session.userId} selfUsername={session.username} />
          </UnlockGate>
        </main>
      </div>
    );
  }

  return <Landing />;
}
