import { getSession } from "@/lib/session";
import HomeShell from "@/components/HomeShell";

/**
 * Shared by the home page (the conversation list), each chat page and the
 * settings page. The lobby connection and the unlocked keys live here, so
 * moving between pages keeps them instead of reconnecting.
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
    <HomeShell userId={session.userId} username={session.username}>
      {children}
    </HomeShell>
  );
}
