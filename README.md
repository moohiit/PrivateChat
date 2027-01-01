# PrivateChat

One-to-one chat where messages, photos, voice notes and files are encrypted in the browser before they are sent, so the servers relay and store content they cannot read.

**Live:** https://chat.mohitpatel.org

**See how it works:** https://chat.mohitpatel.org/demo runs Alice and Bob side by side in one tab with the app's real encryption code, next to a pane showing what the server receives. One button makes the server swap a public key so you can watch the safety numbers stop matching. No account and no network needed.

| The landing page | The demo: what each person reads and what the server gets | The demo: a swapped key is caught |
|---|---|---|
| ![Landing page](docs/screenshots/landing.jpg) | ![Alice and Bob chatting next to the server's view of the same messages](docs/screenshots/demo.jpg) | ![Alice's screen warning that Bob's key has changed](docs/screenshots/demo-key-changed.jpg) |

## What it does

- **Accounts by username.** You find someone by their exact username and send a request. A chat exists only after they accept; the server refuses to open a room for two people who have not connected.
- **Encryption in the browser.** Each account has an ECDH P-256 key pair made by Web Crypto. Two people derive a shared AES-256-GCM key (ECDH, then HKDF salted with the conversation id). Message text, file bytes and a file's name, type and size are encrypted with it before they leave the device, and each message is bound to its id and sender, so the relay cannot move it or pass it off as the other person's.
- **Keys you can check.** Each chat shows a 60-digit safety number, computed on your device from your own key and the key saved for your contact. The first key seen for a contact is pinned; if the server ever returns a different one, the chat is blocked with a warning until you accept it.
- **Two modes per chat.** New chats start in **Normal**: like WhatsApp, every message is stored as ciphertext, so the history survives a reload and a new device. **Secure** keeps nothing: messages are relayed and not stored. Either person can switch a chat to Secure at once and chooses whether the saved history is cleared for both or kept. Going back to Normal needs the other person: "Save history" sends them a request, which shows in their conversation list and as a banner in the chat with Accept and Decline.
- **Your passphrase stays on your device.** The browser derives a separate login secret from it (PBKDF2, salted with the username) and sends only that; the key that locks your private key comes from the passphrase by a different route, so the server cannot open your key backup. Accounts made before this send their passphrase once more at their next sign-in and are upgraded.
- **Delivery ticks.** One tick: sent. Two grey ticks: it reached the other person's device. Two blue ticks: they have seen it. In a Normal chat a message sent while the other person is away waits in the saved history and reaches them, with the time it was sent, when they open the chat.
- **A way back in.** Accounts have no email address, so there is no reset link. Instead, sign-up gives you a recovery code (also available later from the dashboard). With it, "Forgot your passphrase?" sets a new passphrase and keeps your key, contacts and saved history. You can also change the passphrase while signed in.
- **Block and delete.** Blocking someone hides you from each other, stops their requests and closes the chat until you unblock them; they are not told. Deleting your account removes it, your key backup and recovery copy, and every chat you are in with what is stored for it; the people you talked to see that the chat was removed.
- **Each chat has its own page** (`/chat/<id>`), so a reload or a shared tab opens it again.
- **Search within a chat.** Runs on your device over the messages it has decrypted (text and file names), marks every match and jumps between them.
- **Light and dark.** Follows the system setting; the button in the header picks light or dark instead and remembers it.
- **Also:** photos, voice notes and files (encrypted, stored in R2), replies, reactions, edit, delete for everyone, disappearing messages, unread counts, profiles, restore on a new device from an encrypted key backup.

## What the server can and cannot see

The server cannot read message text, the contents of files or their names, types and sizes, and it never receives your passphrase (only a login secret derived from it, which cannot unlock your key). It can see who talks to whom and when, whether a message is text, a photo, a voice note or a file and roughly how big it is, reactions, and who is online. It stores an encrypted copy of your private key and never the key itself. Messages sent before file details were encrypted keep theirs in the clear.

[SECURITY.md](SECURITY.md) has the full list, the limits of the design, and what is planned next. This is a portfolio project and has not had an independent security review.

## Stack

- **Next.js 16** (App Router, TypeScript, Tailwind 4) on **Vercel**: pages and the sign-in, key and token API routes.
- **Cloudflare Worker** with two Durable Object classes ([PartyServer](https://github.com/cloudflare/partykit/tree/main/packages/partyserver), deployed with Wrangler): the lobby (presence, requests, conversation list) and one room per conversation. Encrypted media goes to **R2**.
- **Turso** (libSQL): accounts, public keys, Argon2id hashes of login secrets, encrypted key backups and the shared rate-limit counters. No messages.
- **Web Crypto** in the browser: ECDH P-256, HKDF-SHA256, AES-256-GCM, PBKDF2. No crypto libraries.
- **Interface:** [React Three Fiber](https://r3f.docs.pmnd.rs/) and three.js for the 3D scene on the landing page, [Motion](https://motion.dev/) for its scroll animations, [Radix](https://www.radix-ui.com/) for dialogs, [Sonner](https://sonner.emilkowal.ski/) for notices, [Lucide](https://lucide.dev/) icons.

## Local development

You need Node.js 22.19 or newer (Wrangler's requirement; Next.js alone needs 20.9). No Cloudflare, Turso or Vercel account is needed to run it locally.

### 1. Install

```bash
npm install
```

### 2. Configure

Two files, both git-ignored. They must contain the same `JWT_SECRET`.

```bash
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Paste the generated value into `.env` as `JWT_SECRET=...`, then create `.dev.vars` (read by the Worker under `wrangler dev`) with the same value:

```bash
echo "JWT_SECRET=<the same value>" > .dev.vars
```

`.env.example` already points the database at a local file (`file:./local.db`) and the realtime host at `127.0.0.1:8787`, which is where `wrangler dev` listens. The Cloudinary variables are optional: fill all three to keep profile pictures on Cloudinary, or leave them empty to keep them in the database.

### 3. Create the database tables

```bash
npm run migrate
```

### 4. Run (two terminals)

```bash
npm run party:dev   # the Worker: http://127.0.0.1:8787 (Durable Objects and R2 are simulated locally)
npm run dev         # the app:    http://localhost:3000
```

Open two different browsers (or one normal and one private window), create two accounts, send a request from one and accept it in the other.

## Checks

```bash
npm run lint
npm run typecheck          # the app
npm run party:typecheck    # the Worker
npm test                   # standalone checks: crypto, Cloudinary avatars, key backup, preview rules, request rules, sign-in, recovery codes, login secret
npm run test:realtime      # needs `npm run party:dev` and the database from .env
npm run test:api           # needs the Worker and the app; set APP_URL if not on :3000
```

`npm test` runs without any server. CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs it with lint, both type checks and a production build, and in a second job runs the realtime and API checks against a local Worker and the built app, with placeholder secrets and a database file on the runner. `scripts/with-servers.ts` does that setup and works locally too: build first, then for example `npx tsx scripts/with-servers.ts npm run test:api` (it reads the same variables as the checks and accepts only a `file:` database). The realtime checks drive a local Worker over WebSockets: presence, the request handshake, messaging, the two modes and save requests, media, unread counts and previews, reactions, disappearing messages, edits, delivery to someone who was away and receipts, profiles, blocking and account deletion. The API checks cover tickets, recovery, sign-in with the login secret, the upgrade of older accounts, account deletion and the shared rate limit. One more check needs a Worker restart in the middle and is run by hand: `scripts/request-restart-check.ts` shows that a chat request to someone offline is still there afterwards (the steps are at the top of the file).

## Deploying

[DEPLOY.md](DEPLOY.md) covers Turso, the Worker (including the R2 bucket and its lifecycle rule), Vercel, and the two health endpoints for an uptime monitor.

## Status

Working and deployed: accounts, the request handshake, encrypted text and media, Normal and Secure chats with save requests, delete, edit, reactions, replies, disappearing messages, unread counts, profiles, multi-device restore, safety numbers with key pinning, recovery codes for a forgotten passphrase, sign-in without sending the passphrase, blocking, account deletion, a page per chat, and the in-browser demo.

Known gaps, in the order they matter (details in [SECURITY.md](SECURITY.md) and [ROADMAP.md](ROADMAP.md)):

- The relay still decides the order and delivery of messages, and there is no forward secrecy.
- Messages saved before the binding are still accepted without it.
- Accounts from before the login secret send their passphrase once more, at their next sign-in.

## Design

A custom look defined in [src/app/globals.css](src/app/globals.css): dark background, lime accent, monospace for identifiers, thin-bordered glass cards. The light theme uses the same tokens with light values (a deeper green for accent text, the lime kept for fills). Built mobile-first. The landing page opens with a small 3D scene of two people passing sealed messages through a relay ([src/components/landing/](src/components/landing/)). It loads after the page, only in browsers that can draw it, stops while scrolled out of view, and stands still for people who ask their system for reduced motion; without WebGL a flat drawing takes its place.

## License

[MIT](LICENSE)

## More projects

- [AI Playground](https://github.com/moohiit/ai-playground): ten GenAI tools in one Next.js app, plus Splitzy, its AI expense tracker [on Google Play](https://play.google.com/store/apps/details?id=com.moohiit.expensetracker) · [live](https://aiplayground.mohitpatel.org)
- [ShopEase](https://github.com/moohiit/e-com-shop): multi-vendor marketplace with one-click shopper, seller and admin demos · [live](https://shopease.mohitpatel.org)
- [SastaGram](https://github.com/moohiit/sastagram): social app with stories, polls and real-time chat · [live](https://sastagram.mohitpatel.org)
- [Portfolio](https://github.com/moohiit/portfolio): every project above with its build story · [mohitpatel.org](https://mohitpatel.org)

## Author

**Mohit Patel** · https://mohitpatel.org · GitHub [@moohiit](https://github.com/moohiit)
