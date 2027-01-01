import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import PageTransition from "@/components/PageTransition";
import PeerProfilePage from "@/components/PeerProfilePage";

export const metadata: Metadata = {
  title: "Profile",
  robots: { index: false, follow: false },
};

export default async function UserProfile({
  params,
}: {
  params: Promise<{ userId: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  const { userId } = await params;
  // Your own profile is the edit page.
  if (userId === session.userId) redirect("/profile");
  return (
    <PageTransition>
      <PeerProfilePage key={userId} userId={userId} />
    </PageTransition>
  );
}
