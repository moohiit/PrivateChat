"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLobby } from "@/lib/client/lobby";
import ChatView from "@/components/ChatView";
import { leaveChat } from "@/lib/client/chat-route";

/** Why a known conversation cannot open yet. */
const BLOCKED: Record<string, string> = {
  locked: "Your key is locked on this device.",
  error: "The key for this conversation could not be derived.",
  "key-changed":
    "This contact's key has changed. Review it in your conversations before chatting.",
};

/** The chat page: one conversation, found by the id in the URL. */
export default function ChatPage({ conversationId }: { conversationId: string }) {
  const router = useRouter();
  const { conversations, convoCrypto, synced, selfUserId, blocked, setBlocked } = useLobby();
  const convo = conversations.find((c) => c.conversationId === conversationId);
  const status = convo ? convoCrypto[conversationId]?.status : undefined;

  if (convo && blocked.some((u) => u.userId === convo.peer.userId)) {
    return (
      <Notice title={`You blocked @${convo.peer.username}`}>
        Unblock them to open this chat again.{" "}
        <button
          onClick={() => setBlocked(convo.peer.userId, false)}
          className="font-semibold text-accent hover:underline"
        >
          Unblock
        </button>
      </Notice>
    );
  }

  if (convo && status === "ready") {
    return (
      <ChatView
        key={conversationId}
        conversation={convo}
        selfUserId={selfUserId}
        onBack={() => leaveChat(router)}
      />
    );
  }

  if (!convo && synced) {
    return (
      <Notice title="Conversation not found">
        It may have been removed, or the link belongs to another account.
      </Notice>
    );
  }

  if (status && BLOCKED[status]) {
    return <Notice title="This chat can't open yet">{BLOCKED[status]}</Notice>;
  }

  return (
    <p className="flex items-center justify-center py-20 text-sm text-faint">
      Opening secure channel…
    </p>
  );
}

function Notice({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="surface mx-auto w-full max-w-sm p-6 text-center">
      <h1 className="text-lg font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-muted">{children}</p>
      <Link
        href="/"
        className="btn-accent mt-4 inline-block rounded-[0.625rem] px-4 py-2.5 text-sm font-semibold"
      >
        Back to conversations
      </Link>
    </div>
  );
}
