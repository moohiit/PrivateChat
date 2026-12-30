# PrivateChat — Roadmap

A web-based, end-to-end encrypted private chat platform. Users find each other by a
unique username/ID, connect via an accept-the-request handshake, and choose per
conversation whether messages are persisted. Message text and file contents are
encrypted in the browser; the servers relay and store ciphertext. Deploys on **Vercel
serverless** with realtime on a **Cloudflare Worker** (Durable Objects via PartyServer).

> **How to read this file.** It is the build log (sections 1 to 3) and the backlog
> (section 4). The early sections record decisions as they were made, including the
> original plan to host realtime on PartyKit. For what the code does today, and for its
> limits, read [README.md](README.md) and [SECURITY.md](SECURITY.md). In particular the
> project was first described as "zero-knowledge"; that wording has been dropped. Since
> December 2026 the server no longer receives the passphrase (a login secret is sent),
> but it still sees metadata (see SECURITY.md).

---

## 1. Core Decisions (locked)

| Area | Decision | Rationale |
|------|----------|-----------|
| Hosting | **Vercel serverless** for the Next.js app (UI + API routes), fully stateless | No long-running server to manage; scales to zero. |
| Realtime | **PartyKit** (Cloudflare Durable Objects) — one room per conversation + a presence lobby | Real WebSockets on the edge, closest match to a Socket.IO design. Holds in-memory presence/requests per room; can persist ciphertext in DO storage. |
| Encryption | **ECDH P-256 + AES-256-GCM** via the browser **Web Crypto API** | Native, no heavy deps, easy to audit. Forward secrecy (Double Ratchet) is a stretch goal, not MVP. |
| Persistence | **Ciphertext-only blobs** in the conversation's **DO storage** when ON; **in-memory relay** when OFF | The relay cannot read message text either way. Persisting stores `{ciphertext, iv}` plus sender, time and media metadata. |
| Database | **Turso** (libSQL — serverless SQLite) for the **identity registry only** | "Minimal DB": the only queryable store is username→public-key. Vercel's filesystem is ephemeral, so file-based SQLite is not an option. |
| Auth | Username + passphrase (Argon2); passphrase also unlocks the local private key. JWT issued by Vercel, verified by the Worker on connect. | Keeps identity minimal. Since the key backup was added, the private key also leaves the device in wrapped form; the passphrase is sent to the server to sign in. |

### Trust boundary note
The Worker and Turso see **ciphertext + metadata**: never message text, file contents,
unwrapped private keys or conversation keys. Moving realtime off your own server shifts
the *metadata* trust boundary (who talks to whom, when, file names and sizes) to include
Cloudflare. Message **content** stays unreadable by the servers as long as the sign-in
server does not keep the passphrase it is sent; SECURITY.md explains that limit.

### What is stored where
- **Turso (libSQL):** `users(id, username, public_key, pwd_hash, created_at, display_name, avatar)` and `key_backups(user_id, wrapped, salt, iv)` (the passphrase-wrapped private key).
- **Conversation DO storage:** members, saving preferences and the disappearing timer; when saving is ON, `{id, from, ciphertext, iv, media, sentAt, ...}` per message.
- **Lobby DO storage:** contacts, unread counts, visibility, and per conversation the last message's time, sender, kind and id (plus its ciphertext only while saving is ON).
- **DO memory (ephemeral):** presence, pending chat requests, socket↔user map.
- **R2:** encrypted media bytes.
- **Client IndexedDB:** the wrapped private key, the unwrapped non-extractable key (until sign-out), the account's own public key, pinned contact keys, a conversation-list cache.
- **Never stored anywhere server-side:** unwrapped private keys, plaintext, conversation keys, the passphrase (it is received and hashed, not kept).

---

## 2. Architecture

```
┌─────────────────────────────────────────────┐
│  Browser (client)                            │
│  • Next.js UI (App Router, React)            │
│  • Web Crypto: keygen, ECDH, AES-GCM         │
│  • IndexedDB: wrapped private key + (opt)    │
│    local plaintext history cache             │
│  • partysocket client                        │
└───────┬───────────────────────────┬──────────┘
        │ HTTPS (auth, key lookup)   │ WebSocket (ciphertext only)
┌───────▼─────────────────┐  ┌───────▼──────────────────────────┐
│  Vercel (Next.js)       │  │  PartyKit (Cloudflare DO)        │
│  • API routes:          │  │  • room per conversation:        │
│    signup / login       │  │    - presence + pending requests │
│    upload/fetch pubkey  │  │      (in-memory)                 │
│    username lookup      │  │    - relays ciphertext           │
│    issue connect JWT    │  │    - persists blob if ON (DO     │
│  • Stateless            │  │      storage)                    │
└───────┬─────────────────┘  │  • presence lobby room           │
        │                    └──────────────────────────────────┘
┌───────▼─────────────────┐
│  Turso (libSQL)         │
│  identity registry only │
└─────────────────────────┘
```

### Crypto flow (per conversation)
1. **Signup:** client generates ECDH P-256 keypair. Private key is wrapped with an
   AES-GCM key derived from the passphrase (PBKDF2, high iteration count) and stored in
   IndexedDB. Public key (SPKI) uploaded to a Vercel API route → Turso.
2. **Connect:** after login, Vercel issues a short-lived JWT. Client opens a PartyKit
   connection passing the JWT; PartyKit verifies it (shared secret) before joining rooms.
3. **Request:** A searches B by username (Vercel lookup) → sends chat request via the
   presence lobby room. B accepts → a conversation room is opened for both.
4. **Key agreement:** each side fetches the other's public key (Vercel), runs
   ECDH → HKDF → per-conversation AES-256-GCM key. (Stretch: ratchet per message.)
5. **Message:** encrypt plaintext with AES-GCM + fresh 96-bit IV → send `{ciphertext, iv}`
   to the conversation room. PartyKit relays to the other member; if persistence ON, it
   also writes the blob to DO storage. Recipient decrypts client-side.
6. **Persistence toggle:** per conversation; default OFF. OFF = relay and forget.
   Stretch: TTL auto-expiry on stored blobs.

---

## 3. Phased Plan

### Phase 0 — Scaffold ✅
- [x] `create-next-app` (TypeScript, App Router, Tailwind), deploy skeleton to Vercel.
- [x] Init PartyKit project (`partykit`/`partyserver`); local dev wiring.
- [x] Add deps: `partysocket`, `@libsql/client` (Turso), `@node-rs/argon2`, `jose` (JWT), `zod`.
- [x] Provision Turso DB; migration for `users` table. (local file DB in dev; remote Turso for prod)

### Phase 1 — Identity & auth ✅
- [x] Signup/login API routes (Zod-validated). Hash passphrase with Argon2.
- [x] Client-side keypair generation on signup; upload public key to Turso.
- [x] Wrap & store private key in IndexedDB; unlock on login with passphrase.
- [x] Session cookie (httpOnly) + short-lived **connect JWT** endpoint for PartyKit.
- [x] Username uniqueness + lookup endpoint.

### Phase 2 — PartyKit transport & presence ✅
- [x] PartyKit server verifies connect JWT on `onBeforeConnect` (lobby party).
- [x] Presence lobby room: in-memory `userId → connections`; online/offline broadcast + snapshot.
- [x] Disconnect cleanup; reconnect handling (partysocket auto-reconnect, fresh token per connect).
- [x] Dev port pinned to 1999 (`partykit dev --port 1999`); verified via `scripts/presence-check.ts`.
- [x] Distinctive brand theme + mobile-first responsive UI (globals.css design system).

### Phase 3 — Chat requests (the handshake) ✅
- [x] `request:send` / `request:incoming` / `request:accept` / `request:reject` via lobby.
- [x] Pending requests held in DO memory; delivered via snapshot/outbox when recipient connects.
- [x] On accept, derive a stable conversation id = HMAC-SHA256(JWT_SECRET, sorted user-id pair).
- [x] Unified `LobbyProvider` context + Dashboard UI (new-chat, requests, online, conversations).
- [x] Verified via `scripts/handshake-check.ts` (send/accept/reject, offline delivery, shared id).

### Phase 4 — E2E key exchange ✅
- [x] Public-key fetch endpoint (Vercel → Turso): `/api/users/key?userId=`.
- [x] ECDH → HKDF(salt=conversationId) → AES-256-GCM derivation utility (shared client lib).
- [x] Derive + cache key per conversation on accept; in-memory keystore; clear on logout.
- [x] Verify-fingerprint UI: 60-digit safety number (order-independent) shown per conversation.
- [x] Verified via `scripts/crypto-check.ts` (shared key, round-trip, eavesdropper + cross-convo fail).

### Phase 5 — Messaging ✅
- [x] Conversation room (`main` party): membership-authorized via signed ticket (`cid` == room id).
- [x] `message:send` (ciphertext+iv) → relay to the other member; server sees ciphertext only.
- [x] Client encrypt/decrypt pipeline (useChat) + ChatView UI; render decrypted messages.
- [x] Delivery/read receipts, typing indicator, peer room-presence; optimistic UI + ordering.
- [x] `/api/conversation-token` mints per-conversation ticket (membership recomputed server-side).
- [x] Verified via `scripts/messaging-check.ts` (relay, decrypt, ciphertext-only, receipts, presence).
- Note: relay-only this phase — offline/history persistence is Phase 6.

### Phase 6 — Persistence toggle ✅
- [x] Per-conversation persist flag (negotiated; effective = AND of both members' prefs).
- [x] When ON: write `{ciphertext, iv}` blobs to DO storage; replay history on room join.
- [x] When OFF: relay only. No message content is stored: the room writes nothing and the
      lobby keeps just the last message's time, sender, kind and id for the list.
      (Originally the lobby kept the last message's ciphertext regardless; fixed Dec 2026.)
- [x] "Clear history" wipes the room's stored blobs (broadcast to both).
- [x] Key-unlock gate: unwrapped key cached in IndexedDB (survives reload); passphrase
      prompt only when needed; "Open" gated on key-ready to avoid a derive race.
- [x] Verified via `scripts/persistence-check.ts` (ephemeral vs stored, replay, clear).
- The conversation list did not survive a reload at this point; Phase 7 fixed that.

### Phase 7 — UX polish ✅
- [x] Conversation list: **server-authoritative** (lobby persists contacts for both
      members in DO storage; `conversations:snapshot` on connect) + IndexedDB cache,
      so it's symmetric for both parties and survives reload/new device. Fixes the
      "one side has the conversation, the other doesn't" bug.
- [x] Peer presence dots in the conversation list; typing indicators (in ChatView).
- [x] Key-loss / new-device messaging: multi-device encrypted key backup + UnlockGate.
- [x] Accessibility: focus-visible rings, reduced-motion, ARIA roles/labels, live region.
- [x] Responsive throughout (mobile-first).
- [x] Unread badges — done later via lobby<-room RPC (see the backlog below).
- [x] Verified: all scripts pass, incl. conversations:snapshot on reconnect.

### Privacy: discoverability + contact-aware presence ✅
- [x] Opt-in **public visibility** (default OFF). Only visible users appear in others'
      "Online now" list, so strangers can't browse you to send requests.
- [x] Reachable by **username search** regardless of visibility (must know the handle).
- [x] **Contact-aware presence:** people you already have a conversation with see each
      other's online status even when hidden (lobby tailors presence per recipient:
      visible-to-public OR is-a-contact). Visibility pref persisted in DO storage.
- [x] Conversation list shows an online indicator (dot + "online") for contacts.
- [x] Verified: presence-check (visibility transitions), handshake-check (contacts see
      each other online while both hidden; hidden contact in reconnect snapshot).

### Phase 8 — Hardening & deploy ✅
- [x] Best-effort rate-limit on signup/login; all input Zod-validated.
- [x] Security headers (CSP scoped to self + PartyKit, X-Frame DENY, nosniff,
      Referrer-Policy, Permissions-Policy, HSTS in prod) via next.config.
- [x] CSRF: Origin-check proxy on `/api` POST + httpOnly/Secure/SameSite=Lax cookies.
- [x] Short JWT TTLs (session 7d, connect 5m, conversation ticket 10m); unguessable
      room ids; conversation room drops oversized ciphertext frames.
- [x] Threat-model review written: [SECURITY.md](SECURITY.md).
- [x] Deploy guide written: [DEPLOY.md](DEPLOY.md) (Vercel + PartyKit + Turso, shared
      JWT_SECRET, env wiring). Executing the deploy needs your accounts.
- [x] Verified live: headers present, cross-origin POST → 403, rate limit → 429;
      all realtime/crypto scripts still pass.

### Realtime migration: PartyKit → PartyServer (Cloudflare) ✅
- [x] Migrated `party/` from PartyKit to **PartyServer + Wrangler** (deploy to the user's
      own Cloudflare account) — the shared `partykit.dev` domain hit Cloudflare's
      10k-custom-domain limit. Same Durable Object logic, same protocol/paths.
- [x] `wrangler.jsonc` with `new_sqlite_classes` (free-plan DOs); `onBeforeConnect` token
      auth; local dev via `wrangler dev` on :8787.

### Phase 9 — Encrypted media + message deletion ✅
- [x] **Photo sharing, encrypted:** compress (canvas/WebP) + AES-GCM encrypt in the
      browser with the conversation key; only ciphertext goes to **R2** via Worker
      `/media` routes (ticket-auth, cid-scoped). Recipient downloads → decrypts → can save.
- [x] Image messages carry a `MediaRef`; persisted with history when both enable saving.
- [x] **Delete for everyone** (single/multi-select): removes both clients' copies, stored
      history rows, AND the R2 blob. Clear-history also purges blobs.
- [x] **Ephemeral-photo cleanup:** scope-keyed blobs (`p/`=kept, `e/`=ephemeral) + R2
      lifecycle rule expiring `e/` after 30 days — without breaking saved photos.
- [x] Verified via `scripts/media-check.ts` (upload, cid-scoped auth, decrypt-match,
      relay, delete-removes-blob) + prod smoke against the live Worker.

### 🚀 Deployment status: LIVE
- [x] **Cloudflare Worker** (realtime + R2 media): `privatechat-party.<sub>.workers.dev`.
- [x] **R2** bucket `privatechat-media` + `ephemeral-30d` lifecycle rule.
- [x] **Turso** remote DB migrated (`users`, `key_backups`).
- [x] **Vercel** app live; 4 env vars wired (`TURSO_*`, `JWT_SECRET`, `NEXT_PUBLIC_PARTYKIT_HOST`).
- [x] Repo on GitHub; `JWT_SECRET` shared between Vercel + the Worker.

---

## 4. Future Features Backlog

Tiered by effort. ⚠️ = touches what the server can see — only do with a client-side
approach so the server never sees plaintext.

### Completion pass (December 2026) ✅
- [x] Next.js upgraded to a patched release; unused `partykit` dependency removed.
- [x] `/demo`: Alice and Bob in one tab with the real crypto modules and a "what the
      server sees" pane; linked from the landing page.
- [x] Safety number computed from the locally stored own key; restored identities are
      checked (public key must belong to the unwrapped private key) before being saved.
- [x] Contact keys pinned on first use; a changed key blocks the chat until accepted.
- [x] Lobby keeps no message ciphertext when saving is off; previews are cleared or
      replaced on delete, clear, edit and expiry.
- [x] Room tickets issued only for accepted connections (enforced on the server).
- [x] Health routes on the Worker and the app; CI; share image, icons, metadata.
- [x] README, SECURITY and DEPLOY rewritten to match the code.

### 🟢 Quick wins (hours)
- [x] **Unread badges + last-message preview** in the conversation list. Conversation room
      notifies the lobby via DO RPC (`recordActivity`/`clearUnread`); lobby tracks per-user
      unread + a ciphertext preview (client decrypts), pushes `conversation:activity`. List
      sorts by recent + shows a total-unread badge. Verified by `scripts/unread-check.ts` (7/7).
- [x] Emoji **reactions** to messages (👍❤️😂😮😢🙏; toggle, relayed + persisted on the
      stored message; chips show counts). Verified in `scripts/reactions-check.ts`.
- [x] **Reply / quote** a message — replyTo references a message id (E2E: the client
      renders the quote from its own decrypted copy); carried on relay + history.
- [x] **Disappearing messages** — per-conversation TTL (off/1h/24h/7d, either member sets it).
      Server stamps `expiresAt`; a Durable Object **alarm** sweeps expired messages (history
      rows + R2 blobs) and broadcasts deletion; clients also expire locally via timers.
      Verified by `scripts/disappear-check.ts` (5/5, incl. the alarm sweep).
- [x] **Safety-number change alert** — warn + re-verify if a peer's public key changes (anti key-swap).
      Keys are pinned per device in IndexedDB; a changed key is not used until accepted.
- [ ] Light/dark theme toggle; empty-state & loading polish.

### 🟡 Messaging power features (~a day each)
- [x] **Voice messages** — record via MediaRecorder → encrypt → R2 (same pipeline as photos,
      `MediaRef.kind: "audio"`); inline player + download. Mic button in the composer.
- [x] **Any-file sharing** (PDFs/docs/etc.) — 📎 attach button; encrypt → R2 (kind "file"
      + original name); recipient gets a file card with size + download. ≤7 MB.
- [ ] **Message search** — client-side over decrypted history (stays E2E).
- [x] **Edit messages** + "edited" marker. Verified by `scripts/edit-check.ts`.
- [x] **Profile**: display name + avatar (public). Verified by `scripts/profile-check.ts`.
- [ ] ⚠️ Link previews — only via client-side fetch/oembed, never server-side.

### 🔵 Bigger swings (multi-day, high impact)
- [ ] **Voice & video calls (WebRTC)** — P2P-encrypted media; lobby/room used for signaling.
- [ ] **Group chats** — sender-key model in a multi-member Durable Object room.
- [ ] **Forward secrecy (Double Ratchet)** — per-message ratcheting keys (Signal-grade).
- [ ] ⚠️ **Push notifications (Web Push)** + installable **PWA** — notify "new message" without content.

### 🟣 Production hardening
- [x] **Keep the passphrase away from the server**: the browser sends a login secret
      (PBKDF2, salted with the username) and wraps the key separately; older accounts are
      upgraded at their next sign-in. Verified by `scripts/login-secret-check.ts` and
      `scripts/account-api-check.ts`.
- [ ] **Bind ciphertext to its context**: message id, sender and conversation id as
      AES-GCM additional data.
- [ ] **Encrypt file name, type and size** along with the bytes.
- [x] **Persist pending requests** and queued notices in Durable Object storage.
- [x] **Close idle sockets**: a Normal chat or the lobby in a background tab lets go of its
      connection after 10 minutes and reconnects when shown. (Hibernation still open.)
- [x] **Upload quota** per user (200 MB a day); whether media is kept follows the room's mode.
- [x] Shared **rate limiting** (counts in Turso, so every instance sees them).
- [x] **Delete account** (Turso rows, every conversation's storage and R2 objects).
      Still open: revoke sessions, "log out everywhere".
- [x] **Block** a user (report still open). Verified by `scripts/block-delete-check.ts`.
- [x] **Normal and Secure chats** with a save request the other person accepts; a page per chat.
- [x] **CI**: lint, both type checks, a production build and the standalone checks
      (`npm test`) run on every push and pull request.
- [ ] Run the realtime checks (`npm run test:realtime`) in CI against `wrangler dev`.
- [ ] **Error tracking / observability** (Sentry; Worker `observability` already enabled).

## 5. Key Risks & Notes
- **Two deploy targets:** Next.js on Vercel + PartyKit on Cloudflare. Wire the PartyKit
  host URL + a shared JWT secret as env vars on both.
- **Metadata** (who talks to whom, when) is visible to Vercel + PartyKit even though
  content is not. Document this; minimize what is logged.
- **Lose passphrase ⇒ lose private key ⇒ lose persisted history.** By design; surfaced in
  the sign-up form. The encrypted key backup (added later) restores the key on a new
  device but still needs the passphrase.
- **Conversation room ids** must be unguessable (hash a salted, sorted user-id pair) so
  outsiders can't join a room; PartyKit `onConnect` must also authorize membership.
- **DO storage limits:** fine for text ciphertext; for media, offload to object storage
  (R2/S3) and store only references.

---

*See the project memory file for the durable constraints that must survive across sessions.*
