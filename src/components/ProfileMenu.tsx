"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DropdownMenu } from "radix-ui";
import { LogOut, Settings, UserPen } from "lucide-react";
import Avatar from "@/components/Avatar";
import { logout } from "@/lib/client/auth";
import { loadOwnProfile, useProfile } from "@/lib/client/profile";

const ITEM =
  "flex w-full cursor-default select-none items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm outline-none transition-colors data-[disabled]:pointer-events-none data-[disabled]:opacity-40 data-[highlighted]:bg-surface-strong";
const ICON = "h-4 w-4 shrink-0 text-muted";

/**
 * The header's own avatar. It opens a small menu that grows out of the
 * picture: who is signed in, then Edit profile, Settings and Sign out.
 */
export default function ProfileMenu({
  userId,
  username,
}: {
  userId: string;
  username: string;
}) {
  const router = useRouter();
  const profile = useProfile(userId);
  const [signingOut, setSigningOut] = useState(false);
  // The cache follows a rename made in another tab before this page reloads.
  const handle = profile?.username || username;
  const name = profile?.displayName || handle;

  useEffect(() => {
    void loadOwnProfile();
  }, []);

  async function signOut() {
    setSigningOut(true);
    await logout();
    router.push("/login");
    router.refresh();
  }

  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger
        aria-label="Your profile menu"
        title="Your profile"
        disabled={signingOut}
        className="rounded-full ring-1 ring-border-soft transition hover:ring-border-strong data-[state=open]:ring-2 data-[state=open]:ring-accent disabled:opacity-50"
      >
        <Avatar name={name} avatar={profile?.avatar} size={34} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={8}
          collisionPadding={12}
          className="menu-pop z-50 w-64 overflow-hidden rounded-xl border border-border-strong bg-bg-elevated p-1.5 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.55)]"
        >
          <div className="flex items-center gap-3 px-2.5 pb-2.5 pt-2">
            <Avatar name={name} avatar={profile?.avatar} size={40} />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{name}</p>
              <p className="identifier truncate text-xs text-faint">@{handle}</p>
            </div>
          </div>
          <DropdownMenu.Separator className="my-1 h-px bg-border-soft" />
          <DropdownMenu.Item asChild className={ITEM}>
            <Link href="/profile" transitionTypes={["nav-forward"]}>
              <UserPen className={ICON} aria-hidden />
              Edit profile
            </Link>
          </DropdownMenu.Item>
          <DropdownMenu.Item asChild className={ITEM}>
            <Link href="/settings" transitionTypes={["nav-forward"]}>
              <Settings className={ICON} aria-hidden />
              Settings
            </Link>
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="my-1 h-px bg-border-soft" />
          <DropdownMenu.Item
            className={`${ITEM} text-danger data-[highlighted]:bg-danger/10`}
            onSelect={() => void signOut()}
          >
            <LogOut className="h-4 w-4 shrink-0" aria-hidden />
            {signingOut ? "Signing out…" : "Sign out"}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
