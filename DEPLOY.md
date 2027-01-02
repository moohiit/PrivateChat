# Deploying PrivateChat

Three pieces, one shared secret:

- **Database: Turso** (libSQL). Accounts, public keys, passphrase hashes, encrypted key backups.
- **Realtime server: Cloudflare Worker** with Durable Objects and an R2 bucket, deployed with Wrangler.
- **App: Next.js on Vercel.** Pages and the sign-in, key and token API routes.

`JWT_SECRET` must be **identical** on Vercel and on the Worker. Vercel signs sessions, connect tokens and room tickets; the Worker verifies them. Generate it once:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

**Order matters when updating:** deploy the Worker first, then the app. The app asks the Worker (`/internal/contact`) whether two users are connected before it issues a room ticket, and it refuses tickets if the Worker does not answer. An app deployed against an older Worker cannot open chats.

---

## 1. Turso (database)

```bash
# install the CLI: https://docs.turso.tech/cli
turso db create privatechat
turso db show privatechat --url            # -> TURSO_DATABASE_URL  (libsql://...)
turso db tokens create privatechat         # -> TURSO_AUTH_TOKEN
```

Apply the schema to the remote database:

```bash
TURSO_DATABASE_URL=libsql://... TURSO_AUTH_TOKEN=... npm run migrate
```

## 2. Cloudflare (Worker, Durable Objects, R2)

Log in once:

```bash
npx wrangler login
```

### 2a. R2 bucket for encrypted media

The Worker stores encrypted photos, voice notes and files in a bucket named `privatechat-media` (see `wrangler.jsonc`). Create it before the first deploy:

```bash
npx wrangler r2 bucket create privatechat-media
```

Media sent in a conversation that is not saving history is stored under the `e/` prefix. Add a lifecycle rule that deletes those objects after 30 days, so a file sent with saving off does not stay in the bucket indefinitely:

```bash
npx wrangler r2 bucket lifecycle add privatechat-media ephemeral-30d e/ --expire-days 30
npx wrangler r2 bucket lifecycle list privatechat-media     # confirm the rule is there
```

Media sent while saving is on is stored under `p/` and is kept until the message is deleted or the chat is cleared. Do not add a rule for that prefix.

### 2b. Secret and deploy

```bash
npx wrangler secret put JWT_SECRET         # paste the shared secret
npm run party:deploy                       # wrangler deploy
```

Note the host from the output, for example `privatechat-party.<your-subdomain>.workers.dev`.

Check it:

```bash
curl https://privatechat-party.<your-subdomain>.workers.dev/health
# {"ok":true,"service":"privatechat-party","time":...}
```

## 3. Vercel (the app)

Import the repository in Vercel and set these environment variables:

| Variable | Value |
|---|---|
| `TURSO_DATABASE_URL` | from step 1 |
| `TURSO_AUTH_TOKEN` | from step 1 |
| `JWT_SECRET` | the shared secret, same as the Worker's |
| `NEXT_PUBLIC_PARTYKIT_HOST` | the Worker host from step 2, without `https://` |
| `VERIFICATION_CODE_SECRET` | a random secret of at least 32 characters, generated like `JWT_SECRET` but **different** from it. It keys the HMAC that stores conversation verification codes. Vercel only: the Worker never sees it. Without it, code verification says it is not set up. |
| `VERIFICATION_CODE_TTL_SECONDS` | optional; how long a verification code works, default `300` (5 minutes) |
| `VERIFICATION_MAX_ATTEMPTS` | optional; wrong entries before a code locks, default `5` |
| `NEXT_PUBLIC_SITE_URL` | optional; the public address of the site, for link previews. Left unset, the project's production domain on Vercel is used. |
| `NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME` | optional; Cloudinary cloud name, from the console Dashboard. Set it with the two below to keep profile pictures on Cloudinary. |
| `CLOUDINARY_API_KEY` | optional; from Settings > API Keys in the Cloudinary console |
| `CLOUDINARY_API_SECRET` | optional; from the same page. Server-only: it never reaches the browser. |

Deploy. It is a standard Next.js build with no custom server.

`NEXT_PUBLIC_PARTYKIT_HOST` is read at **build** time: it is compiled into the browser code and into the Content Security Policy (`connect-src`). If the Worker host changes, redeploy the app. `NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME` is the same (it goes into `img-src`), so redeploy after setting or changing the Cloudinary variables. Pictures saved before then stay in the database until their owner next saves the profile, when they move to Cloudinary.

Check it:

```bash
curl https://<your-site>/api/health
# {"ok":true,"db":"up"}      (503 with "db":"down" if the database cannot be reached)
```

## 4. Verify by hand

- Open `/demo`. It needs no account and should show two matching safety numbers.
- Sign up two users in two browsers, send and accept a request, exchange messages.
- In DevTools, Network, WS: the frames carry `ciphertext` and `iv`, never the text you typed.
- Switch saving on in both browsers, reload, and confirm the history comes back.

## 5. Monitoring

Both health routes are unauthenticated, return JSON and expose nothing private, so any external uptime checker can poll them:

| What | URL | Healthy |
|---|---|---|
| Worker | `https://<worker-host>/health` | `200`, `{"ok":true,...}` |
| App and database | `https://<your-site>/api/health` | `200`, `{"ok":true,"db":"up"}` |

Worker logs are on (`observability` in `wrangler.jsonc`). Vercel keeps runtime logs for a short time only on the free plan.

## Notes

- **Rotating `JWT_SECRET`** signs everyone out and, more importantly, changes every conversation id (it is an HMAC under this secret), which orphans stored history and contact lists. Do it deliberately.
- **Rate limiting** is in memory, per server instance. See [SECURITY.md](SECURITY.md).
- **Moving to another domain:** keys live in the browser's IndexedDB per origin, so on a new address each user signs in and restores from the encrypted backup, and pinned contact keys start again from first use.
- **Local development** is described in [README.md](README.md): `npm run party:dev` runs the Worker on `127.0.0.1:8787` with simulated Durable Objects and R2, and needs a `.dev.vars` file containing `JWT_SECRET`.
