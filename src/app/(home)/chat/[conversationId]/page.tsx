import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import ChatPage from "@/components/ChatPage";
import PageTransition from "@/components/PageTransition";

export const metadata: Metadata = {
  title: "Chat",
  robots: { index: false, follow: false },
};

export default async function Chat({
  params,
}: {
  params: Promise<{ conversationId: string }>;
}) {
  if (!(await getSession())) redirect("/login");
  const { conversationId } = await params;
  return (
    <PageTransition>
      <ChatPage conversationId={conversationId} />
    </PageTransition>
  );
}
