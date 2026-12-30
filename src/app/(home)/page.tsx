import { getSession } from "@/lib/session";
import Dashboard from "@/components/Dashboard";
import Landing from "@/components/landing/Landing";

export default async function Home() {
  const session = await getSession();
  if (!session) return <Landing />;
  return <Dashboard selfUsername={session.username} />;
}
