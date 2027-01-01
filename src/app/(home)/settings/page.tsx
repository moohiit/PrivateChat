import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import SettingsPage from "@/components/SettingsPage";
import PageTransition from "@/components/PageTransition";

export const metadata: Metadata = {
  title: "Settings",
  robots: { index: false, follow: false },
};

export default async function Settings() {
  const session = await getSession();
  if (!session) redirect("/login");
  return (
    <PageTransition>
      <SettingsPage username={session.username} />
    </PageTransition>
  );
}
