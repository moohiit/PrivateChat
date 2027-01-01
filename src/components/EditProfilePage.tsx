"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, AtSign, Camera, Eye, EyeOff, Lock, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import Avatar from "@/components/Avatar";
import { CardAction, PictureCard } from "@/components/PeerCard";
import { changeUsername } from "@/lib/client/auth";
import {
  compressAvatar,
  loadOwnProfile,
  saveOwnAbout,
  saveOwnProfile,
  useProfile,
  setCachedUsername,
} from "@/lib/client/profile";
import {
  GENDERS,
  GENDER_LABELS,
  ABOUT_EDITS_PER_DAY,
  MAX_ABOUT,
  MIN_DOB,
  isValidDob,
  todayIso,
  type Gender,
} from "@/lib/profile-fields";

type Form = {
  /** Saved on its own (limited to 3 changes a day), so not part of the form's Save. */
  about: string;
  displayName: string;
  avatar: string | null;
  dob: string;
  gender: Gender | null;
  showDob: boolean;
  showGender: boolean;
};

const EMPTY: Form = { about: "", displayName: "", avatar: null, dob: "", gender: null, showDob: false, showGender: false };

const USERNAME = /^[A-Za-z0-9_]+$/;

function usernameProblem(value: string): string | null {
  const v = value.trim();
  if (v.length < 3) return "At least 3 characters.";
  if (v.length > 20) return "At most 20 characters.";
  if (!USERNAME.test(v)) return "Use only letters, numbers and underscores.";
  return null;
}

/** Edit profile: picture, display name, birthday and gender (shown or private), and the @username. */
export default function EditProfilePage({
  userId,
  username,
}: {
  userId: string;
  username: string;
}) {
  const [saved, setSaved] = useState<Form | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [pictureOpen, setPictureOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    void loadOwnProfile().then((p) => {
      if (!alive) return;
      const loaded: Form = {
        about: p?.about ?? "",
        displayName: p?.displayName ?? "",
        avatar: p?.avatar ?? null,
        dob: p?.dob ?? "",
        gender: p?.gender ?? null,
        showDob: p?.showDob ?? false,
        showGender: p?.showGender ?? false,
      };
      setSaved(loaded);
      setForm(loaded);
    });
    return () => {
      alive = false;
    };
  }, []);

  const set = <K extends keyof Form>(key: K, value: Form[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const dirty =
    !!saved &&
    (form.displayName.trim() !== saved.displayName ||
      form.avatar !== saved.avatar ||
      form.dob !== saved.dob ||
      form.gender !== saved.gender ||
      form.showDob !== saved.showDob ||
      form.showGender !== saved.showGender);
  const dobProblem = form.dob && !isValidDob(form.dob) ? "Enter a real date, not in the future." : null;

  async function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError("Pick an image file.");
      return;
    }
    try {
      set("avatar", await compressAvatar(file));
      setError(null);
    } catch {
      setError("Couldn't read that image. Try another one.");
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!dirty || dobProblem) return;
    setBusy(true);
    setError(null);
    const next: Form = { ...form, displayName: form.displayName.trim() };
    const result = await saveOwnProfile({
      userId,
      username,
      displayName: next.displayName || null,
      avatar: next.avatar,
      dob: next.dob || null,
      gender: next.gender,
      showDob: next.showDob,
      showGender: next.showGender,
    });
    setBusy(false);
    if (result.error !== null) {
      setError(result.error);
      return;
    }
    // Keep what the server stored (a new picture's URL), so the next save
    // sends it back unchanged instead of uploading the picture again.
    const stored: Form = { ...next, avatar: result.avatar };
    setSaved(stored);
    setForm(stored);
    toast.success("Profile saved.");
  }

  const name = form.displayName.trim() || username;

  return (
    <div className="flex w-full flex-col gap-4">
      <div className="flex items-center gap-2">
        <Link
          href="/"
          transitionTypes={["nav-back"]}
          aria-label="Back to conversations"
          className="grid h-9 w-9 place-items-center rounded-lg text-faint hover:bg-surface-strong hover:text-foreground"
        >
          <ArrowLeft className="h-[1.1rem] w-[1.1rem]" aria-hidden />
        </Link>
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Edit profile</h1>
      </div>

      {!saved ? (
        <section className="surface p-8 text-center text-sm text-faint">Loading…</section>
      ) : (
        <form onSubmit={save} className="flex flex-col gap-4">
          <section className="surface flex flex-col gap-5 p-4 sm:p-5">
            <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-center sm:gap-5">
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setPictureOpen(true)}
                  aria-label="See your picture"
                  className="rounded-full transition-transform duration-200 hover:scale-[1.03] active:scale-95"
                >
                  <Avatar name={name} avatar={form.avatar} size={96} />
                </button>
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  aria-label={form.avatar ? "Change picture" : "Upload picture"}
                  className="absolute -bottom-1 -right-1 grid h-9 w-9 place-items-center rounded-full border-2 border-bg-elevated bg-accent-fill text-accent-ink shadow-md transition hover:brightness-110"
                >
                  <Camera className="h-4 w-4" aria-hidden />
                </button>
              </div>
              <div className="flex flex-col items-center gap-2 sm:items-start">
                <p className="text-center text-xs text-faint sm:text-left">
                  A square crop of your picture is shown to people you chat with.
                </p>
                <div className="flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    className="btn-ghost rounded-lg px-3 py-1.5 text-xs"
                  >
                    {form.avatar ? "Change picture" : "Upload picture"}
                  </button>
                  {form.avatar && (
                    <button
                      type="button"
                      onClick={() => set("avatar", null)}
                      className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs text-faint hover:bg-danger/10 hover:text-danger"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden />
                      Remove
                    </button>
                  )}
                </div>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                onChange={onPick}
                className="hidden"
                aria-hidden
                tabIndex={-1}
              />
            </div>

            <AboutEditor userId={userId} initial={saved.about} />

            <label className="flex flex-col gap-1.5">
              <span className="text-xs text-muted">Display name</span>
              <input
                value={form.displayName}
                onChange={(e) => set("displayName", e.target.value)}
                maxLength={40}
                placeholder={username}
                className="field px-3 py-2.5 text-base text-foreground sm:text-sm"
              />
              <span className="text-[0.7rem] text-faint">
                Shown to people you chat with, in place of @{username}.
              </span>
            </label>
          </section>

          <PictureCard
            open={pictureOpen}
            onOpenChange={setPictureOpen}
            name={name}
            avatar={form.avatar}
            subtitle={form.avatar !== saved.avatar ? "Save changes to keep this" : `@${username}`}
          >
            <CardAction
              label="Change picture"
              onClick={() => fileRef.current?.click()}
              icon={<Camera className="h-5 w-5" aria-hidden />}
            />
            <CardAction
              label="Delete picture"
              danger
              disabled={!form.avatar}
              onClick={() => set("avatar", null)}
              icon={<Trash2 className="h-5 w-5" aria-hidden />}
            />
          </PictureCard>

          <section className="surface flex flex-col gap-5 p-4 sm:p-5">
            <h2 className="text-sm font-medium tracking-tight">Personal details</h2>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="dob" className="text-xs text-muted">
                Date of birth
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="dob"
                  type="date"
                  value={form.dob}
                  min={MIN_DOB}
                  max={todayIso()}
                  onChange={(e) => set("dob", e.target.value)}
                  aria-invalid={!!dobProblem}
                  className="field min-w-0 flex-1 px-3 py-2.5 text-base text-foreground sm:max-w-xs sm:text-sm"
                />
                {form.dob && (
                  <button
                    type="button"
                    onClick={() => set("dob", "")}
                    aria-label="Clear date of birth"
                    className="grid h-9 w-9 place-items-center rounded-lg text-faint hover:bg-surface-strong hover:text-foreground"
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </button>
                )}
              </div>
              {dobProblem && <span className="text-xs text-danger">{dobProblem}</span>}
              <VisibilitySwitch
                id="show-dob"
                label="Show my date of birth"
                on={form.showDob}
                onChange={(v) => set("showDob", v)}
              />
            </div>

            <div className="flex flex-col gap-2">
              <span id="gender-label" className="text-xs text-muted">
                Gender
              </span>
              <div role="radiogroup" aria-labelledby="gender-label" className="flex flex-wrap gap-2">
                {GENDERS.map((g) => {
                  const on = form.gender === g;
                  return (
                    <button
                      key={g}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => set("gender", on ? null : g)}
                      className={`rounded-full border px-3.5 py-1.5 text-sm transition-colors ${
                        on
                          ? "border-accent bg-accent/15 font-medium text-accent"
                          : "border-border-soft text-muted hover:border-border-strong hover:text-foreground"
                      }`}
                    >
                      {GENDER_LABELS[g]}
                    </button>
                  );
                })}
              </div>
              <VisibilitySwitch
                id="show-gender"
                label="Show my gender"
                on={form.showGender}
                onChange={(v) => set("showGender", v)}
              />
            </div>
          </section>

          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2">
            {dirty && (
              <button
                type="button"
                onClick={() => {
                  setForm(saved);
                  setError(null);
                }}
                className="btn-ghost rounded-[0.625rem] px-4 py-2 text-sm"
              >
                Discard
              </button>
            )}
            <button
              type="submit"
              disabled={!dirty || busy || !!dobProblem}
              className="btn-accent rounded-[0.625rem] px-4 py-2 text-sm font-semibold disabled:opacity-50"
            >
              {busy ? "Saving…" : "Save changes"}
            </button>
          </div>
        </form>
      )}

      <UsernameCard userId={userId} username={username} />
    </div>
  );
}

/** When the next About change is allowed, in this person's own time. */
function retryTime(at: number): string {
  return new Date(at).toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * The About text, right under the picture. It saves on its own: it can
 * change 3 times in any 24 hours, and a change past that shows when the next
 * one is allowed.
 */
function AboutEditor({ userId, initial }: { userId: string; initial: string }) {
  const profile = useProfile(userId);
  const [saved, setSaved] = useState(initial);
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [limitAt, setLimitAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const left = profile?.aboutEditsLeft ?? ABOUT_EDITS_PER_DAY;
  const changed = text.trim() !== saved.trim();

  async function save() {
    if (!changed || busy) return;
    setBusy(true);
    setError(null);
    const result = await saveOwnAbout(userId, text);
    setBusy(false);
    if (result.ok) {
      setSaved(result.about ?? "");
      setText(result.about ?? "");
      setLimitAt(null);
      toast.success("About saved.");
    } else if ("retryAt" in result) {
      setLimitAt(result.retryAt);
    } else {
      setError(result.error);
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor="about" className="text-xs text-muted">
        About
      </label>
      <textarea
        id="about"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setLimitAt(null);
          setError(null);
        }}
        maxLength={MAX_ABOUT}
        rows={3}
        placeholder="Write a little about yourself"
        aria-describedby="about-note"
        className="field resize-none px-3 py-2.5 text-base leading-relaxed text-foreground sm:text-sm"
      />
      <div className="flex items-start justify-between gap-3">
        <div id="about-note" className="min-w-0 text-[0.7rem]">
          {limitAt ? (
            <p role="alert" className="text-xs font-medium text-danger">
              You&apos;ve reached the limit of {ABOUT_EDITS_PER_DAY} changes in 24 hours. You can edit your About
              again on {retryTime(limitAt)}.
            </p>
          ) : error ? (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          ) : (
            <p className="text-faint">
              Everyone who opens your profile can read it.{" "}
              {left > 0
                ? `${left} of ${ABOUT_EDITS_PER_DAY} changes left in 24 hours.`
                : profile?.aboutRetryAt
                  ? `No changes left until ${retryTime(profile.aboutRetryAt)}.`
                  : "No changes left for now."}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="identifier text-[0.7rem] text-faint">
            {text.length}/{MAX_ABOUT}
          </span>
          <button
            type="button"
            onClick={() => void save()}
            disabled={!changed || busy}
            className="btn-accent rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
          >
            {busy ? "Saving…" : "Save about"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Change the @username. Needs the passphrase: sign-in is tied to the name. */
function UsernameCard({ userId, username }: { userId: string; username: string }) {
  const router = useRouter();
  const [value, setValue] = useState(username);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const next = value.trim().replace(/^@/, "");
  const changed = next !== username;
  const problem = changed ? usernameProblem(next) : null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!changed || problem || !password) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await changeUsername(userId, username, next, password);
      setCachedUsername(userId, saved);
      setPassword("");
      setValue(saved);
      toast.success(`You're now @${saved}. Sign in with it from now on.`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't change your username.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="surface flex flex-col gap-4 p-4 sm:p-5">
      <div>
        <h2 className="text-sm font-medium tracking-tight">Username</h2>
        <p className="mt-0.5 text-xs text-faint">
          People find you and you sign in with it. Your chats, contacts and keys stay the same.
        </p>
      </div>

      <label className="flex flex-col gap-1.5">
        <span className="text-xs text-muted">New username</span>
        <span className="field flex items-center gap-1.5 px-3 focus-within:border-accent">
          <AtSign className="h-4 w-4 shrink-0 text-faint" aria-hidden />
          <input
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setError(null);
            }}
            maxLength={21}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={!!problem}
            className="identifier min-w-0 flex-1 bg-transparent py-2.5 text-base text-foreground outline-none sm:text-sm"
          />
        </span>
        {problem && <span className="text-xs text-danger">{problem}</span>}
      </label>

      {changed && !problem && (
        <label className="banner-in flex flex-col gap-1.5">
          <span className="text-xs text-muted">Passphrase</span>
          <span className="field flex items-center gap-1.5 px-3 focus-within:border-accent">
            <Lock className="h-4 w-4 shrink-0 text-faint" aria-hidden />
            <input
              type="password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setError(null);
              }}
              autoComplete="current-password"
              placeholder="Confirm it's you"
              className="min-w-0 flex-1 bg-transparent py-2.5 text-base text-foreground outline-none sm:text-sm"
            />
          </span>
        </label>
      )}

      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={!changed || !!problem || !password || busy}
          className="btn-accent rounded-[0.625rem] px-4 py-2 text-sm font-semibold disabled:opacity-50"
        >
          {busy ? "Changing…" : "Change username"}
        </button>
      </div>
    </form>
  );
}

/** A show/hide switch for one personal detail: on means everyone who opens the profile sees it. */
function VisibilitySwitch({
  id,
  label,
  on,
  onChange,
}: {
  id: string;
  label: string;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="mt-1 flex items-center justify-between gap-4 rounded-xl bg-inset px-3 py-2.5">
      <div className="flex min-w-0 items-center gap-2.5">
        {on ? (
          <Eye className="h-4 w-4 shrink-0 text-accent" aria-hidden />
        ) : (
          <EyeOff className="h-4 w-4 shrink-0 text-muted" aria-hidden />
        )}
        <div className="min-w-0">
          <p id={`${id}-label`} className="text-sm">
            {label}
          </p>
          <p className="text-xs text-faint">{on ? "Everyone can see it" : "Only you can see it"}</p>
        </div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby={`${id}-label`}
        onClick={() => onChange(!on)}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
          on ? "bg-accent-fill" : "bg-surface-strong"
        }`}
      >
        <span
          className={`inline-block h-5 w-5 transform rounded-full bg-bg transition-transform ${
            on ? "translate-x-5" : "translate-x-0.5"
          }`}
        />
      </button>
    </div>
  );
}
