import Link from "next/link";
import {
  ArrowRight,
  Fingerprint,
  Handshake,
  History,
  KeyRound,
  Paperclip,
  Play,
  ScanEye,
  ShieldCheck,
  Timer,
  UserPlus,
} from "lucide-react";
import Brand from "@/components/Brand";
import ThemeToggle from "@/components/ThemeToggle";
import CipherStrip from "./CipherStrip";
import Hero3D from "./Hero3D";
import LandingMotion from "./LandingMotion";
import Reveal from "./Reveal";
import SpotlightCard from "./SpotlightCard";

/**
 * The page a signed-out visitor sees. Every claim on it states what the code
 * does today; the limits are named at the bottom and listed in SECURITY.md.
 */

const SOURCE = "https://github.com/moohiit/PrivateChat";
const SECURITY = `${SOURCE}/blob/main/SECURITY.md`;

const FEATURES = [
  {
    icon: ShieldCheck,
    label: "Encrypted in your browser",
    note: "ECDH P-256 and AES-256-GCM. Message text and file contents leave your device as ciphertext.",
    wide: true,
  },
  {
    icon: Fingerprint,
    label: "Keys you can check",
    note: "A safety number per chat, and a warning if a contact's key ever changes.",
  },
  {
    icon: Handshake,
    label: "Connect by consent",
    note: "A chat opens only after the other person accepts your request.",
  },
  {
    icon: History,
    label: "Saved or not, per chat",
    note: "History is kept on the server only if both people switch it on.",
  },
  {
    icon: Timer,
    label: "Disappearing messages",
    note: "Set a timer for a chat. When it runs out the message is removed for both of you, and from the server.",
  },
  {
    icon: Paperclip,
    label: "Photos, voice notes, files",
    note: "Encrypted before upload. Names, types and sizes are not hidden from the server.",
    wide: true,
  },
];

const STEPS = [
  {
    icon: UserPlus,
    title: "Find someone by username",
    text: "Send a request. Nothing opens until they accept it.",
  },
  {
    icon: KeyRound,
    title: "Two browsers agree on a key",
    text: "Each one combines its own private key with the other's public key. The shared key is worked out on both sides and never sent.",
  },
  {
    icon: ShieldCheck,
    title: "Messages leave as ciphertext",
    text: "Text and files are encrypted before they leave your device. The server relays what it cannot read.",
  },
  {
    icon: ScanEye,
    title: "Check the safety number",
    text: "Read the 60 digits to each other once. If they match, nobody swapped a key in between.",
  },
];

export default function Landing() {
  return (
    <LandingMotion>
      <header className="sticky top-0 z-20 border-b border-border-soft bg-bg/70 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-5 py-3">
          <Link href="/" aria-label="PrivateChat home">
            <Brand size="sm" />
          </Link>
          <nav className="hidden items-center gap-6 text-sm text-muted md:flex">
            <a href="#how" className="transition-colors hover:text-foreground">
              How it works
            </a>
            <a href="#features" className="transition-colors hover:text-foreground">
              Features
            </a>
            <Link href="/demo" className="transition-colors hover:text-foreground">
              Live demo
            </Link>
            <a
              href={SOURCE}
              rel="noreferrer"
              className="transition-colors hover:text-foreground"
            >
              Source
            </a>
          </nav>
          <div className="flex items-center gap-2">
            <Link
              href="/login"
              className="btn-ghost rounded-[0.6rem] px-3.5 py-2 text-sm font-medium"
            >
              Sign in
            </Link>
            <Link
              href="/signup"
              className="btn-accent hidden rounded-[0.6rem] px-3.5 py-2 text-sm font-semibold sm:inline-block"
            >
              Create account
            </Link>
            <ThemeToggle />
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-20 px-5 pb-20 pt-8 sm:gap-28 sm:pt-12">
        {/* Hero */}
        <section className="grid items-center gap-6 lg:grid-cols-[1.05fr_1fr] lg:gap-4">
          <div className="flex flex-col items-center gap-6 text-center lg:items-start lg:text-left">
            <Reveal>
              <span className="identifier inline-flex items-center gap-2 rounded-full border border-border-soft bg-surface px-3 py-1 text-xs text-muted">
                <span className="dot dot-live h-1.5 w-1.5 rounded-full bg-accent" />
                encrypted in the browser · open source
              </span>
            </Reveal>

            <Reveal delay={0.05}>
              <h1 className="max-w-2xl text-[2.6rem] font-semibold leading-[1.05] tracking-tight sm:text-6xl">
                Talk freely.
                <br />
                <span className="text-glow text-accent">Encrypted end to end.</span>
              </h1>
            </Reveal>

            <Reveal delay={0.1}>
              <p className="max-w-md text-base leading-relaxed text-muted sm:text-lg">
                Find people by username, connect only after they accept your
                request, and decide whether each conversation is remembered or
                disappears.
              </p>
            </Reveal>

            <Reveal delay={0.15} className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
              <Link
                href="/signup"
                className="btn-accent group inline-flex items-center justify-center gap-2 rounded-[0.7rem] px-6 py-3 text-sm font-semibold"
              >
                Create your account
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
              </Link>
              <Link
                href="/demo"
                className="btn-ghost inline-flex items-center justify-center gap-2 rounded-[0.7rem] px-6 py-3 text-sm font-semibold"
              >
                <Play className="h-4 w-4 text-accent" aria-hidden />
                See how it works
              </Link>
            </Reveal>

            <Reveal delay={0.2}>
              <p className="max-w-md text-xs leading-relaxed text-faint">
                The demo runs two people in one tab with the app&apos;s real
                encryption code, and shows what the server would see. No
                account, no network.
              </p>
            </Reveal>
          </div>

          <Hero3D className="order-first mx-auto -mb-2 aspect-square w-full max-w-[15rem] sm:max-w-sm lg:order-none lg:mb-0 lg:max-w-none" />
        </section>

        {/* What travels */}
        <Reveal as="section" className="flex flex-col gap-3">
          <CipherStrip />
          <p className="text-center text-xs text-faint">
            An illustration. The{" "}
            <Link href="/demo" className="text-muted underline underline-offset-2 hover:text-accent">
              live demo
            </Link>{" "}
            shows the real ciphertext the app produces.
          </p>
        </Reveal>

        {/* How it works */}
        <section id="how" className="flex scroll-mt-24 flex-col gap-8">
          <SectionHeading
            eyebrow="how it works"
            title="Four steps, two browsers, one relay"
          />
          <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {STEPS.map((step, i) => (
              <Reveal as="li" key={step.title} delay={i * 0.06} className="h-full">
                <SpotlightCard className="flex h-full flex-col gap-3 p-5">
                  <div className="flex items-center justify-between">
                    <span className="grid h-9 w-9 place-items-center rounded-lg border border-border-soft bg-surface-strong text-accent">
                      <step.icon className="h-[1.1rem] w-[1.1rem]" aria-hidden />
                    </span>
                    <span className="identifier text-xs text-faint">
                      0{i + 1}
                    </span>
                  </div>
                  <h3 className="text-sm font-semibold">{step.title}</h3>
                  <p className="text-xs leading-relaxed text-muted">{step.text}</p>
                </SpotlightCard>
              </Reveal>
            ))}
          </ol>
        </section>

        {/* Features */}
        <section id="features" className="flex scroll-mt-24 flex-col gap-8">
          <SectionHeading
            eyebrow="what you get"
            title="Private by default, and plain about its limits"
          />
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {FEATURES.map((f, i) => (
              <Reveal
                as="li"
                key={f.label}
                delay={i * 0.05}
                className={f.wide ? "lg:col-span-2" : ""}
              >
                <SpotlightCard className="flex h-full flex-col gap-2 p-5">
                  <f.icon className="h-5 w-5 text-accent" aria-hidden />
                  <span className="mt-1 text-sm font-semibold">{f.label}</span>
                  <span className="text-xs leading-relaxed text-muted">{f.note}</span>
                </SpotlightCard>
              </Reveal>
            ))}
          </ul>
        </section>

        {/* Demo */}
        <Reveal as="section">
          <div className="glow-border surface relative overflow-hidden p-7 sm:p-10">
            <div className="relative flex flex-col items-start gap-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex max-w-xl flex-col gap-2">
                <span className="identifier text-xs uppercase tracking-[0.2em] text-accent">
                  no account needed
                </span>
                <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">
                  Watch two people chat, and what the server gets.
                </h2>
                <p className="text-sm leading-relaxed text-muted">
                  Alice and Bob side by side, running the same encryption code
                  as the app. Swap a key on the server and see the safety
                  numbers stop matching.
                </p>
              </div>
              <Link
                href="/demo"
                className="btn-accent group inline-flex shrink-0 items-center gap-2 rounded-[0.7rem] px-6 py-3 text-sm font-semibold"
              >
                Open the demo
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
              </Link>
            </div>
          </div>
        </Reveal>

        <p className="mx-auto max-w-2xl text-center text-xs leading-relaxed text-faint">
          The server can still see who talks to whom and when, plus file names
          and sizes, and it sees your passphrase while you sign in. The full
          list, with what is planned next, is in{" "}
          <a
            href={SECURITY}
            className="text-muted underline underline-offset-2 hover:text-accent"
            rel="noreferrer"
          >
            SECURITY.md
          </a>
          .
        </p>
      </main>

      <footer className="border-t border-border-soft">
        <div className="mx-auto flex w-full max-w-6xl flex-col items-center justify-between gap-4 px-5 py-6 text-xs text-faint sm:flex-row">
          <Brand size="sm" />
          <nav className="flex items-center gap-5">
            <Link href="/demo" className="transition-colors hover:text-foreground">
              Live demo
            </Link>
            <a href={SECURITY} rel="noreferrer" className="transition-colors hover:text-foreground">
              Security notes
            </a>
            <a href={SOURCE} rel="noreferrer" className="transition-colors hover:text-foreground">
              Source on GitHub
            </a>
          </nav>
        </div>
      </footer>
    </LandingMotion>
  );
}

function SectionHeading({ eyebrow, title }: { eyebrow: string; title: string }) {
  return (
    <Reveal className="flex flex-col items-center gap-2 text-center">
      <span className="identifier text-xs uppercase tracking-[0.2em] text-accent">
        {eyebrow}
      </span>
      <h2 className="max-w-xl text-2xl font-semibold tracking-tight sm:text-3xl">
        {title}
      </h2>
    </Reveal>
  );
}
