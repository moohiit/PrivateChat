import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import EditProfilePage from "@/components/EditProfilePage";
import PageTransition from "@/components/PageTransition";

export const metadata: Metadata = {
  title: "Edit profile",
  robots: { index: false, follow: false },
};

export default async function Profile() {
  const session = await getSession();
  if (!session) redirect("/login");
  return (
    <PageTransition>
      <EditProfilePage userId={session.userId} username={session.username} />
    </PageTransition>
  );
}
