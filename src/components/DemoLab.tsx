"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import Brand from "@/components/Brand";
import ThemeToggle from "@/components/ThemeToggle";
import {
  generateIdentityKeyPair,
  exportPublicKeyBase64,
} from "@/lib/crypto/keys";
import {
  importPeerPublicKey,
  deriveConversationKey,
  computeSafetyNumber,
  encryptMessage,
  decryptMessage,
} from "@/lib/crypto/conversation";
import { decidePeerKey } from "@/lib/crypto/trust";

/**
 * /demo: two people in one tab, using the same crypto modules as the real app
 * (key generation, ECDH + HKDF, AES-GCM, safety number, key pinning), next to
 * a pane that shows what the relay server receives.
 *
 * Everything lives in React state. There is no fetch, no WebSocket and no
 * storage here: the "server" is an object in memory. Reloading starts over.
 */

type Who = "alice" | "bob";

const OTHER: Record<Who, Who> = { alice: "bob", bob: "alice" };
const NAME: Record<Who, string> = { alice: "Alice", bob: "Bob" };

type Identity = { keyPair: CryptoKeyPair; publicKey: string };

/** One person's device: the peer key it pinned and what it derived from it. */
type Device = {
  pinnedPeerKey: string;
  conversationKey: CryptoKey;
  safetyNumber: string;
  /** A key the server offered that differs from the pin, not accepted yet. */
  offered: { publicKey: string; safetyNumber: string } | null;
};

type Bubble = { id: string; from: Who; text: string | null };

type WireEntry =
  | {
      kind: "message";
      id: string;
      from: Who;
      at: number;
      ciphertext: string;
      iv: string;
      /** Plaintext, if the server could decrypt it with a key it swapped in. */
      readByServer: string | null;
    }
  | { kind: "note"; id: string; at: number; text: string; bad: boolean };

type World = {
  conversationId: string;
  people: Record<Who, Identity>;
  /** The key pair a dishonest server would swap in for Bob. */
  intruder: Identity;
  /** What the server hands out as each person's public key. */
  directory: Record<Who, string>;
  devices: Record<Who, Device>;
  screens: Record<Who, Bubble[]>;
  wire: WireEntry[];
  /** Set once Alice accepts the swapped key: the server can read her messages. */
  intruderKey: CryptoKey | null;
};

let counter = 0;
const nextId = () => `d${++counter}`;

function randomHex(bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function newIdentity(): Promise<Identity> {
  const keyPair = await generateIdentityKeyPair();
  return { keyPair, publicKey: await exportPublicKeyBase64(keyPair.publicKey) };
}

/** What a device does once it has decided to use a peer key. */
async function pairDevice(
  me: Identity,
  peerPublicKey: string,
  conversationId: string,
): Promise<Device> {
  const conversationKey = await deriveConversationKey(
    me.keyPair.privateKey,
    await importPeerPublicKey(peerPublicKey),
    conversationId,
  );
  return {
    pinnedPeerKey: peerPublicKey,
    conversationKey,
    // Own key from this device, peer key as pinned: same rule as the app.
    safetyNumber: await computeSafetyNumber(me.publicKey, peerPublicKey),
    offered: null,
  };
}

async function send(world: World, from: Who, text: string): Promise<World> {
  const device = world.devices[from];
  if (device.offered) return world; // blocked until the key change is settled
  const to = OTHER[from];

  // As in the app, the ciphertext is bound to the message id and sender.
  const id = nextId();
  const ctx = { conversationId: world.conversationId, messageId: id, senderId: from };
  const payload = await encryptMessage(device.conversationKey, text, ctx);

  let received: string | null = null;
  try {
    received = await decryptMessage(world.devices[to].conversationKey, payload, ctx);
  } catch {
    /* the recipient does not share this key */
  }

  let readByServer: string | null = null;
  if (world.intruderKey) {
    try {
      readByServer = await decryptMessage(world.intruderKey, payload, ctx);
    } catch {
      /* not encrypted to the swapped key */
    }
  }

  return {
    ...world,
    screens: {
      ...world.screens,
      [from]: [...world.screens[from], { id, from, text }],
      [to]: [...world.screens[to], { id, from, text: received }],
    },
    wire: [
      ...world.wire,
      {
        kind: "message",
        id,
        from,
        at: Date.now(),
        ciphertext: payload.ciphertext,
        iv: payload.iv,
        readByServer,
      },
    ],
  };
}

async function createWorld(): Promise<World> {
  const [alice, bob, intruder] = await Promise.all([
    newIdentity(),
    newIdentity(),
    newIdentity(),
  ]);
  // In the app this id is an HMAC the server computes for the two user ids.
  const conversationId = randomHex(16);
  const directory = { alice: alice.publicKey, bob: bob.publicKey };

  // First contact: each device asks the server for the other's key. Nothing is
  // pinned yet, so decidePeerKey says "first-use" and the key is pinned.
  const world: World = {
    conversationId,
    people: { alice, bob },
    intruder,
    directory,
    devices: {
      alice: await pairDevice(alice, directory.bob, conversationId),
      bob: await pairDevice(bob, directory.alice, conversationId),
    },
    screens: { alice: [], bob: [] },
    wire: [],
    intruderKey: null,
  };

  const first = await send(world, "alice", "Hi Bob. Can the server read this?");
  return send(first, "bob", "No. Look at what it gets in the server pane.");
}

/** The server changes which key it hands out for Bob; Alice asks again. */
async function toggleSwap(world: World): Promise<World> {
  const swapped = world.directory.bob !== world.people.bob.publicKey;
  const served = swapped
    ? world.people.bob.publicKey
    : world.intruder.publicKey;

  const alice = world.devices.alice;
  const decision = decidePeerKey(alice.pinnedPeerKey, served);
  const offered =
    decision === "changed"
      ? {
          publicKey: served,
          safetyNumber: await computeSafetyNumber(
            world.people.alice.publicKey,
            served,
          ),
        }
      : null;

  return {
    ...world,
    directory: { ...world.directory, bob: served },
    devices: { ...world.devices, alice: { ...alice, offered } },
    wire: [
      ...world.wire,
      {
        kind: "note",
        id: nextId(),
        at: Date.now(),
        bad: !swapped,
        text: swapped
          ? "The server hands out Bob's real public key again."
          : "The server now hands out a key it controls as Bob's public key.",
      },
    ],
  };
}

/** Alice trusts the offered key: re-pin, re-derive. */
async function acceptOffered(world: World): Promise<World> {
  const offered = world.devices.alice.offered;
  if (!offered) return world;

  const device = await pairDevice(
    world.people.alice,
    offered.publicKey,
    world.conversationId,
  );
  const isIntruder = offered.publicKey === world.intruder.publicKey;
  const intruderKey = isIntruder
    ? await deriveConversationKey(
        world.intruder.keyPair.privateKey,
        await importPeerPublicKey(world.people.alice.publicKey),
        world.conversationId,
      )
    : null;

  return {
    ...world,
    devices: { ...world.devices, alice: device },
    intruderKey,
    wire: [
      ...world.wire,
      {
        kind: "note",
        id: nextId(),
        at: Date.now(),
        bad: isIntruder,
        text: isIntruder
          ? "Alice accepted the swapped key. Her messages are now encrypted to the server, not to Bob."
          : "Alice accepted Bob's real key. Her messages are encrypted to Bob again.",
      },
    ],
  };
}

const tail = (s: string, n = 22) => (s.length > n ? `…${s.slice(-n)}` : s);
const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
const byteLength = (b64: string) =>
  Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);

export default function DemoLab() {
  const [world, setWorld] = useState<World | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const worldRef = useRef<World | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());

  // Run one step at a time so every step sees the result of the one before.
  const run = useCallback((step: (w: World | null) => Promise<World>) => {
    queue.current = queue.current.then(async () => {
      setBusy(true);
      try {
        const next = await step(worldRef.current);
        worldRef.current = next;
        setWorld(next);
      } catch {
        setFailed(true);
      } finally {
        setBusy(false);
      }
    });
  }, []);

  useEffect(() => {
    run(() => createWorld());
  }, [run]);

  const restart = () => {
    setFailed(false);
    run(() => createWorld());
  };

  if (failed) {
    return (
      <Shell>
        <p className="surface p-5 text-sm text-muted">
          The demo needs the browser&apos;s Web Crypto API, which is only
          available on a secure (https) page.{" "}
          <button onClick={restart} className="text-accent underline">
            Try again
          </button>
        </p>
      </Shell>
    );
  }

  if (!world) {
    return (
      <Shell>
        <p className="py-16 text-center text-sm text-faint">
          Generating two key pairs in your browser…
        </p>
      </Shell>
    );
  }

  const { alice, bob } = world.devices;
  const swapped = world.directory.bob !== world.people.bob.publicKey;
  const numbersMatch = alice.safetyNumber === bob.safetyNumber;

  return (
    <Shell>
      <ol className="grid gap-2 text-xs leading-relaxed text-muted sm:grid-cols-2 lg:grid-cols-4">
        <Step n={1}>
          Alice and Bob each made an ECDH P-256 key pair in this tab. Only the
          public halves are handed to the server here.
        </Step>
        <Step n={2}>
          Each asked the server for the other&apos;s public key and saved
          (&quot;pinned&quot;) the first one it got.
        </Step>
        <Step n={3}>
          Both derived the same AES-256-GCM key from their own private key and
          the other&apos;s public key. It is never sent.
        </Step>
        <Step n={4}>
          Messages are encrypted before they leave. The server relays bytes it
          cannot read. Type below and watch the server pane.
        </Step>
      </ol>

      <section
        className={`surface mt-4 p-4 ${numbersMatch ? "" : "border-danger/50"}`}
        aria-live="polite"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium">Safety numbers</h2>
          <span
            className={`identifier rounded-full px-2.5 py-0.5 text-xs ${
              numbersMatch
                ? "bg-accent/15 text-accent"
                : "bg-danger/15 text-danger"
            }`}
          >
            {numbersMatch ? "match" : "do not match"}
          </span>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <SafetyNumber
            label="On Alice's screen"
            value={alice.safetyNumber}
            ok={numbersMatch}
          />
          <SafetyNumber
            label="On Bob's screen"
            value={bob.safetyNumber}
            ok={numbersMatch}
          />
        </div>
        <p className="mt-3 text-xs leading-relaxed text-faint">
          Each device computes its number from its own public key and the key it
          pinned for the other person. In the real app the two people compare
          them over a call or in person. Equal numbers mean no key was swapped
          between them.
        </p>
      </section>

      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
        <button
          onClick={() => run((w) => toggleSwap(w!))}
          disabled={busy}
          className="btn-ghost rounded-[0.625rem] px-4 py-2.5 text-sm font-semibold disabled:opacity-50"
        >
          {swapped
            ? "Put Bob's real key back on the server"
            : "Simulate the server swapping Bob's key"}
        </button>
        <button
          onClick={restart}
          disabled={busy}
          className="btn-ghost rounded-[0.625rem] px-4 py-2.5 text-sm disabled:opacity-50"
        >
          Start over with new keys
        </button>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <ChatPane
          who="alice"
          world={world}
          busy={busy}
          onSend={(text) => run((w) => send(w!, "alice", text))}
          onAccept={() => run((w) => acceptOffered(w!))}
        />
        <ChatPane
          who="bob"
          world={world}
          busy={busy}
          onSend={(text) => run((w) => send(w!, "bob", text))}
        />
        <ServerPane world={world} />
      </div>

      <p className="mt-6 text-center text-xs leading-relaxed text-faint">
        Once loaded, this page makes no network requests and saves nothing.
        The keys above exist only in this tab and are gone when you reload.
      </p>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 py-6 sm:px-6 sm:py-10">
      <header className="flex flex-wrap items-center justify-between gap-3">
        {/* prefetch off: once loaded, this page should not touch the network */}
        <Link href="/" prefetch={false} aria-label="PrivateChat home">
          <Brand size="sm" />
        </Link>
        <nav className="flex items-center gap-2 text-sm">
          <Link
            href="/signup"
            prefetch={false}
            className="btn-accent rounded-lg px-3 py-1.5 text-xs font-semibold"
          >
            Create account
          </Link>
          <Link
            href="/login"
            prefetch={false}
            className="btn-ghost rounded-lg px-3 py-1.5 text-xs"
          >
            Sign in
          </Link>
          <ThemeToggle className="h-8 w-8" />
        </nav>
      </header>

      <div className="mb-5 mt-8">
        <span className="identifier text-xs uppercase tracking-[0.2em] text-accent">
          live demo
        </span>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-4xl">
          See how it works
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted sm:text-base">
          Two people, one tab, and the app&apos;s real encryption code. Send a
          message as Alice or Bob and compare what they read with what the
          server receives. Then make the server cheat and see how it shows.
        </p>
      </div>

      {children}
    </div>
  );
}

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-2.5 rounded-lg border border-border-soft bg-surface px-3 py-2.5">
      <span className="identifier grid h-5 w-5 shrink-0 place-items-center rounded-full bg-accent-fill text-[0.65rem] font-semibold text-accent-ink">
        {n}
      </span>
      <span>{children}</span>
    </li>
  );
}

function SafetyNumber({
  label,
  value,
  ok,
}: {
  label: string;
  value: string;
  ok: boolean;
}) {
  return (
    <div className="min-w-0 rounded-lg border border-border-soft bg-inset p-3">
      <p className="text-xs text-faint">{label}</p>
      <p
        className={`identifier mt-1 break-words text-xs leading-relaxed tracking-wide sm:text-sm ${
          ok ? "text-accent" : "text-danger"
        }`}
      >
        {value}
      </p>
    </div>
  );
}

function ChatPane({
  who,
  world,
  busy,
  onSend,
  onAccept,
}: {
  who: Who;
  world: World;
  busy: boolean;
  onSend: (text: string) => void;
  onAccept?: () => void;
}) {
  const [draft, setDraft] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const device = world.devices[who];
  const bubbles = world.screens[who];
  const peer = NAME[OTHER[who]];
  const blocked = device.offered !== null;
  const offeredMatchesPeer =
    device.offered?.safetyNumber === world.devices[OTHER[who]].safetyNumber;

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [bubbles.length]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text || blocked) return;
    onSend(text);
    setDraft("");
  }

  return (
    <section className="surface flex min-w-0 flex-col" aria-label={`${NAME[who]}'s screen`}>
      <header className="border-b border-border-soft px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{NAME[who]}</h2>
          <span className="identifier text-[0.7rem] text-faint">
            chatting with {peer}
          </span>
        </div>
        <dl className="identifier mt-2 grid gap-0.5 text-[0.7rem] text-faint">
          <div className="flex gap-2">
            <dt className="shrink-0">own public key</dt>
            <dd className="truncate text-muted">
              {tail(world.people[who].publicKey)}
            </dd>
          </div>
          <div className="flex gap-2">
            <dt className="shrink-0">pinned for {peer}</dt>
            <dd className="truncate text-muted">{tail(device.pinnedPeerKey)}</dd>
          </div>
        </dl>
      </header>

      {device.offered && (
        <div role="alert" className="border-b border-danger/40 bg-danger/10 px-4 py-3">
          <p className="text-sm font-medium text-danger">
            The key for {peer} has changed
          </p>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            The server offered a different public key for {peer} than the one
            pinned here. It is not used. Sending is paused until{" "}
            {NAME[who]} decides.
          </p>
          <p className="mt-2 text-xs text-faint">Safety number with the new key</p>
          <p className="identifier mt-0.5 break-words text-xs leading-relaxed text-danger">
            {device.offered.safetyNumber}
          </p>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            {offeredMatchesPeer
              ? `This equals the number on ${peer}'s screen, so the new key really is ${peer}'s. Accepting is safe.`
              : `This is not the number on ${peer}'s screen. In the real app that is the signal to stop. Accept anyway to see what a swapped key costs.`}
          </p>
          <button
            onClick={onAccept}
            disabled={busy}
            className="btn-ghost mt-2 rounded-md px-3 py-1.5 text-xs disabled:opacity-50"
          >
            Accept new key
          </button>
        </div>
      )}

      <div
        ref={listRef}
        role="log"
        aria-label={`Messages on ${NAME[who]}'s screen`}
        className="flex max-h-80 min-h-64 flex-1 flex-col gap-2 overflow-y-auto px-4 py-3 lg:max-h-[26rem]"
      >
        {bubbles.map((b) => {
          const mine = b.from === who;
          return (
            <div key={b.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
              <span
                className={`max-w-[85%] break-words rounded-2xl px-3 py-2 text-sm ${
                  b.text === null
                    ? "border border-danger/40 bg-danger/10 text-danger"
                    : mine
                      ? "rounded-br-sm bg-accent-fill text-accent-ink"
                      : "rounded-bl-sm bg-surface-strong"
                }`}
              >
                {b.text ?? "Could not decrypt: not encrypted with a key this device shares."}
              </span>
            </div>
          );
        })}
      </div>

      <form onSubmit={submit} className="flex gap-2 border-t border-border-soft p-3">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          disabled={blocked}
          maxLength={500}
          placeholder={blocked ? "Paused: key changed" : `Type as ${NAME[who]}…`}
          aria-label={`Message from ${NAME[who]}`}
          className="field min-w-0 flex-1 px-3 py-2.5 text-base text-foreground disabled:opacity-50 sm:text-sm"
        />
        <button
          type="submit"
          disabled={blocked || !draft.trim()}
          className="btn-accent shrink-0 rounded-[0.625rem] px-4 py-2.5 text-sm font-semibold"
        >
          Send
        </button>
      </form>
    </section>
  );
}

function ServerPane({ world }: { world: World }) {
  const listRef = useRef<HTMLDivElement>(null);
  const swapped = world.directory.bob !== world.people.bob.publicKey;

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [world.wire.length]);

  return (
    <section className="surface flex min-w-0 flex-col" aria-label="What the server sees">
      <header className="border-b border-border-soft px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">What the server sees</h2>
          <span className="identifier text-[0.7rem] text-faint">relay</span>
        </div>
        <dl className="identifier mt-2 grid gap-0.5 text-[0.7rem] text-faint">
          <div className="flex gap-2">
            <dt className="shrink-0">room</dt>
            <dd className="truncate text-muted">{world.conversationId}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="shrink-0">key on file for Alice</dt>
            <dd className="truncate text-muted">{tail(world.directory.alice)}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="shrink-0">key handed out for Bob</dt>
            <dd
              className={`flex min-w-0 gap-1.5 ${swapped ? "text-danger" : "text-muted"}`}
            >
              <span className="truncate">{tail(world.directory.bob)}</span>
              {swapped && <span className="shrink-0">(swapped)</span>}
            </dd>
          </div>
        </dl>
      </header>

      <div
        ref={listRef}
        role="log"
        aria-label="Server log"
        className="flex max-h-80 min-h-64 flex-1 flex-col gap-2 overflow-y-auto px-4 py-3 lg:max-h-[26rem]"
      >
        {world.wire.map((e) =>
          e.kind === "note" ? (
            <p
              key={e.id}
              className={`rounded-lg px-3 py-2 text-xs leading-relaxed ${
                e.bad ? "bg-danger/10 text-danger" : "bg-accent/10 text-accent"
              }`}
            >
              <span className="identifier mr-1.5 text-faint">{clock(e.at)}</span>
              {e.text}
            </p>
          ) : (
            <div
              key={e.id}
              className="identifier rounded-lg border border-border-soft bg-inset px-3 py-2 text-[0.7rem] leading-relaxed"
            >
              <p className="text-muted">
                {e.from} → {OTHER[e.from]} · {clock(e.at)} ·{" "}
                {byteLength(e.ciphertext)} bytes
              </p>
              <p className="mt-1 break-all text-faint">iv {e.iv}</p>
              <p className="mt-0.5 break-all text-secondary">{e.ciphertext}</p>
              {e.readByServer !== null && (
                <p className="mt-1.5 break-words rounded bg-danger/15 px-2 py-1 font-sans text-xs text-danger">
                  Decrypted by the server with the key it swapped in: “
                  {e.readByServer}”
                </p>
              )}
            </div>
          ),
        )}
      </div>

      <p className="border-t border-border-soft px-4 py-3 text-xs leading-relaxed text-faint">
        Sender, recipient, time and size are visible to the server; the text is
        not. In the real app it also sees file names, types and sizes, reactions
        and who is online.
      </p>
    </section>
  );
}
