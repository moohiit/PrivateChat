"use client";

import { useEffect, useState } from "react";
import Avatar from "@/components/Avatar";
import ProfileEditor from "@/components/ProfileEditor";
import { loadOwnProfile, useProfile } from "@/lib/client/profile";

/**
 * Home-header button showing only the signed-in user's own avatar (photo or
 * initials); opens the profile editor. Reads from the shared profile cache so it updates after a save.
 */
export default function ProfileButton({
  userId,
  username,
}: {
  userId: string;
  username: string;
}) {
  const [open, setOpen] = useState(false);
  const profile = useProfile(userId);

  useEffect(() => {
    void loadOwnProfile();
  }, []);

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        aria-label="Edit your profile"
        title="Edit your profile"
        className="rounded-full ring-1 ring-border-soft transition hover:ring-border-strong"
      >
        <Avatar
          name={profile?.displayName || username}
          avatar={profile?.avatar}
          size={34}
        />
      </button>
      {open && (
        <ProfileEditor
          userId={userId}
          username={username}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
