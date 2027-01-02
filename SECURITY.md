# PrivateChat: security model

This document says what PrivateChat protects, what it does not, and what is planned. It describes the code in this repository as it is today. PrivateChat is a portfolio project. It has not had an independent security review and should not be relied on for anything that matters.

## Summary

- Message text and the contents of photos, voice notes and files are encrypted in the browser, and so are a file's name, type and size. The servers relay and store them as ciphertext and store no key that can decrypt them.
- Each message's ciphertext is bound to its conversation, message id and sender, so the relay cannot pass one message off as another or as sent by the other person.
- The servers can see metadata: who talks to whom and when, whether a message is text, a photo, a voice note or a file, roughly how big it is, reactions, and who is online.
- The server stores only an encrypted copy of your private key and never the key itself, and it never receives the passphrase: the browser sends a login secret derived from it, which cannot unlock the key. Accounts made before this send their passphrase once more, at their next sign-in, and are then upgraded.
- The servers are trusted to deliver honestly. Encryption stops them reading or forging messages; it does not stop them dropping, re-sending or reordering them.

There are three servers: the Next.js app on Vercel (pages, sign-in, key and token routes), a Cloudflare Worker with Durable Objects and R2 (realtime relay, conversation list, media), and a Turso database (accounts). Profile pictures can optionally be kept on Cloudinary instead of in the database (see below).

## Cryptography

| Purpose | What is used |
|---|---|
| Identity key | ECDH P-256 key pair, generated in the browser with Web Crypto. |
| Conversation key | ECDH between my private key and the contact's public key, then HKDF-SHA256 with the conversation id as salt, giving one AES-256-GCM key per conversation. Both sides compute it; it is never sent. |
| Messages | AES-256-GCM with a fresh random 96-bit IV per message. Additional authenticated data: the conversation id, the message id and the sender's user id (see "Message format 2" below). An edit is bound the same way as the message it replaces. |
| Media | The file bytes are encrypted with the conversation key (AES-256-GCM, fresh IV, bound to the message id and sender) and uploaded to R2. The file's type, size, name, image dimensions and audio length are encrypted into the message itself. |
| Private key at rest | Wrapped with AES-256-GCM under a key from PBKDF2-SHA256(passphrase, 16-byte random salt, 310,000 iterations). |
| Sign-in | A login secret: PBKDF2-SHA256(passphrase, salt `privatechat/login/v2/` + lower-case username, 600,000 iterations), 256 bits. Only it is sent; the server checks it against an Argon2id hash (19 MiB, 2 passes). The key-wrapping key above uses a random salt and a different purpose, so the login secret does not give it. |
| Recovery code | 25 random characters (125 bits). HKDF-SHA256 turns it into two unrelated values: an auth value, sent to the server and stored as an Argon2id hash, and an AES-256-GCM key that locks a second copy of the private key and never leaves the browser. |

The same two long-term keys are used for the life of a conversation, so there is no forward secrecy.

**Message format 2.** A message's text is encrypted with additional data `["privatechat/message/v2", conversationId, messageId, senderId]` (a JSON array, so the fields cannot run into each other). A media message's details use the label `"privatechat/media-details/v2"` and its bytes `"privatechat/media-bytes/v2"` with the same fields, so one kind of ciphertext cannot be passed off as another. The receiving browser uses the id and sender the message arrived with; if either was changed on the way, AES-GCM refuses the ciphertext and the message shows as unreadable. A media message carries no text: its ciphertext holds the file's details, and the media reference the Worker sees has only the object id, the IV, the kind (photo, voice, file) and fixed placeholders for type (`application/octet-stream`) and size (0).

Messages saved before this format have no additional data and their file details in the clear. They are still read: when the bound attempt fails, the browser tries again without additional data. That second attempt cannot open a format 2 ciphertext under the wrong id or sender, because a bound ciphertext never decrypts without its additional data; it only lets old messages through, and those can still be moved (limit 4).

## Where keys live

- **Private key, wrapped.** In the browser's IndexedDB, and the same wrapped blob on the server (the `key_backups` table) so another device can restore it.
- **Private key, recovery copy.** On the server (the `recovery_keys` table), locked with a key derived from the recovery code. The server keeps a hash of the code's auth value, never the code. Making a new code replaces the copy and the hash, so the old code stops working.
- **Private key, unwrapped.** Only in the browser. It is imported as a non-extractable `CryptoKey`, held in memory, and also cached in IndexedDB so a reload does not ask for the passphrase again. Scripts running on the site's origin can use that key but cannot export it. It is removed on sign-out.
- **Own public key.** Saved in IndexedDB when the account is created. This local copy, not the server's, is what the safety number uses.
- **Contacts' public keys.** Fetched from the server and pinned in IndexedDB on first use (see below).
- **Conversation keys.** Derived when needed and held in memory only.
- **Passphrase.** Not stored anywhere and not sent. The server gets the login secret derived from it (see Cryptography) and keeps its Argon2id hash. The exception is an account made before the login secret: at its next sign-in the browser sends the passphrase once so the server can check it against the old hash and replace that with the hash of the login secret (`users.auth_version` goes from 1 to 2). Tabs opened before the change still send the passphrase and are accepted until they reload.
- **Recovery code.** Shown once, at sign-up or when a new one is made, and kept by you. Not stored anywhere by the app.

## What the servers can see

| | Next.js app (Vercel) | Worker, Durable Objects, R2 (Cloudflare) | Database (Turso) |
|---|---|---|---|
| Message text | no | ciphertext only | no |
| Contents of photos, voice notes, files | no | ciphertext only | no |
| File name, type, exact size, image dimensions, audio length | no | no: encrypted in the message (messages sent before this change carry them in the clear) | no |
| Kind of attachment (photo, voice note, file); length of the encrypted file | no | yes | no |
| Reactions (which emoji, on which message, by whom) | no | yes | no |
| Who talks to whom, when, how often, message sizes | partly (who requests a room ticket) | yes | no |
| Who is online; typing and read receipts | no | yes | no |
| Contact list, unread counts, unanswered chat requests | no | yes | no |
| Username, display name, avatar, public key | yes | user ids and usernames | yes |
| Six-digit code checks: who checked whose code in which conversation, and when (the codes themselves are kept only as an HMAC) | yes | that a check happened, and the result | yes: kept until either key changes or an account is deleted; unused codes for 7 days |
| Passphrase | no (the login secret in transit; only from accounts not yet upgraded, once) | no | an Argon2id hash of the login secret |
| Private key | only the wrapped copy | no | only the wrapped copy |

"Ciphertext only" means the server holds bytes it has no key for. It does not mean nothing can be learned: sizes and timing are visible.

**Profile pictures on Cloudinary.** When the Cloudinary variables are set, a new profile picture is cropped to 512 px and re-encoded as WebP in the browser (which drops location and camera metadata), sent to the app, and uploaded by the app to Cloudinary with the API secret, which stays on the server. The database then holds the picture's address instead of the image. Only profile pictures go there; chat photos, voice notes and files never do. The address has a random part, so it cannot be guessed from the user id, but anyone who has it can open the picture without signing in, and Cloudinary sees the IP address of each browser that loads one. The app stores only addresses it got back from its own upload. A replaced or removed picture is deleted from Cloudinary, and so is the picture of a deleted account. Without the variables, pictures stay in the database as small data URLs.

## Verifying a contact

A server that hands out public keys could hand out its own instead and sit in the middle. Two mechanisms make that visible.

**Safety number.** Each chat has a 60-digit number, a hash of the two public keys. It is computed on your device from your own public key as stored in your browser (not a copy fetched from the server) and the key pinned for your contact. If you and your contact read the same number to each other over another channel, neither key was swapped. A server cannot make the two numbers agree by lying about keys, because each side uses its own local key. The number says nothing about a compromised device, and nothing compares it for you: you have to do it.

**Six-digit codes.** From a conversation row, one person can generate a six-digit code, read it out on a call or in an SMS, and the other enters it. The code is made and checked by the Vercel app, which stores only an HMAC of it (keyed by `VERIFICATION_CODE_SECRET`), locks it after 5 wrong tries and lets it expire after 5 minutes. A match shows that whoever is signed in to the other account received the code through that channel. It does not show who holds the encryption keys: the server makes the code and decides the result from its own copy of the public keys, so a server that swapped keys could also report a match. The panel says this and links to the safety number, which is the check a server cannot fake. (A short code that is safe against a dishonest server needs a commitment step, as in Matrix's SAS verification; a code derived directly from the two keys is not, because a server can generate key pairs until six digits match.)

**Pinned keys (trust on first use).** The first public key your device sees for a contact is saved in IndexedDB. Every later session compares what the server returns with that pin. If it differs, the new key is not used: no conversation key is derived, the chat cannot be opened, and a warning shows the safety number for the new key. Messages flow again only after you accept it. PrivateChat has no key rotation, so a changed key should not occur in normal use. Pins are per browser; a new device starts with none and trusts the first key it is given, which is why comparing safety numbers still matters.

**Forgot passphrase.** On "Forgot your passphrase?" the browser derives the auth value from the recovery code and sends it with the username. If the server's hash matches, it returns the recovery copy and the public key on record; the same answer, after the same hashing, is given for an unknown username, an account without a code and a wrong code, and five tries a minute per address and ten an hour per username are allowed. The browser opens the copy with the code, checks that it is the account's key (and, if this device already knows the account, the key it knows), locks it with the new passphrase and sends that and the new passphrase's login secret, with the auth value again, to replace the hash and the key backup in one write. The key pair does not change, so contacts see no key change and saved history stays readable. Making a new code, or changing the passphrase while signed in, needs the current passphrase as well as the session. A device that still holds the key locked with an old passphrase replaces it from the backup at the next sign-in, but only if the backup holds the same key pair.

**Restoring on a new device.** The key backup comes from the server together with the public key on record. After the passphrase unwraps the private key, the browser checks that the public key really belongs to it before saving anything. The private key is non-extractable, so the check is done with a throwaway key pair: `ECDH(private, ephemeralPublic)` must equal `ECDH(ephemeralPrivate, claimedPublic)`. If they differ, the restore is refused and nothing is written.

## Saving and deleting

Each conversation is in one of two modes, kept by its room. New conversations start in **Normal**.

- **Normal.** Like WhatsApp: message ciphertext is stored in the conversation's Durable Object so the history survives a reload and a new device, and the lobby keeps the last message's ciphertext so the list can show a preview after the browser decrypts it. The room also keeps whether each stored message was delivered or seen, so the sender's ticks are right after a reload. Only the newest 500 saved messages are kept: older ones can no longer be shown, so they are deleted, with their media, the next time either person opens the chat.
- **Secure.** Messages are relayed and not written to storage by the Worker. For the conversation list the lobby keeps the time, sender, kind (text, photo, voice, file) and id of the last message, and no content. Unread counts and the contact list are kept either way. A chat request stays until it is answered, and a notice for someone who was offline stays until they next connect; both are dropped after 30 days.
- **Switching.** Either person can switch a Normal chat to Secure at any time and chooses whether the history saved so far is deleted for both or kept (readable, with nothing new added); the ciphertext is stripped from the list preview either way. Going from Secure to Normal needs both: one person's "Save history" is a request, kept by the room until it is answered or withdrawn, shown to the other person in the chat (Accept, Decline) and in their conversation list. A decline is shown to the person who asked. Conversations from before modes kept their choice: saving on for both became Normal, otherwise Secure, and a person who had switched saving on alone is shown as asking.
- **Deleting.** A conversation belongs to both people equally: either one can delete any message in it for both, and either one can clear the chat. Deleting a message for everyone, or a disappearing message expiring, removes its stored ciphertext and its media object. Clearing a chat removes everything stored for it, including the media of stored messages. In each case the list preview is replaced by the previous stored message or removed. Preview records written by earlier versions, which kept ciphertext for every conversation, are rewritten without it the next time they are read.
- **Media.** Encrypted files have to be stored in R2 to be delivered, even in Secure. Whether an object is kept is decided by the room's mode at upload, not by the request: objects from Secure chats are removed when the message is deleted or expires, and otherwise by a 30-day lifecycle rule on the bucket (set up in [DEPLOY.md](DEPLOY.md)); objects from Normal chats are kept until deleted. Each person may upload 200 MB of encrypted bytes a day across all chats, and the media reference stored with a message is checked and bounded by the room (from current clients it holds only the object id, IV and kind; older ones also sent type, size, name and dimensions in the clear).
- **Deleting an account** needs the passphrase (its login secret) as well as the session. The Worker first removes every conversation the account was in, with all stored messages and media, takes them out of the other people's lists (they are told why), and erases the account's contacts, requests, notices and blocks; only then are the account row, key backup and recovery copy deleted, so a failure can be retried. A session cookie copied before the deletion gets no new tokens.
- **Other clients.** Deleting removes the servers' copies and asks the other browser to remove its copy. It cannot undo what the other person already saw or copied.

## Other protections

- **Tokens.** Short-lived HS256 JWTs signed with a secret shared by the app and the Worker: a connect token (5 minutes) for the lobby and a conversation ticket (10 minutes) for one room and its media. The room accepts a ticket only if its conversation id equals the room id.
- **Consent enforced on the server.** A ticket is issued only if the lobby confirms the two users have an accepted connection and neither has blocked the other. If the lobby cannot be reached, no ticket is issued.
- **Blocking.** A block hides the two people from each other's presence, removes unanswered requests between them, refuses new requests and room tickets in both directions, and closes an open chat. The blocked person is not told; their chat shows only that it is not available.
- **Room ids.** `HMAC-SHA256(secret, sorted user ids)`, 128 bits, so they cannot be guessed from user ids.
- **Session cookie.** `httpOnly`, `Secure` in production, `SameSite=Lax`, 7 days.
- **Cross-site requests.** SameSite cookies, JSON bodies, and an Origin check on every `POST` under `/api`.
- **Headers.** A Content Security Policy that allows connections only to the site itself and the Worker and runs only scripts that carry a nonce made fresh for each page request (`'strict-dynamic'`, no `'unsafe-inline'` for scripts), `X-Frame-Options: DENY`, `nosniff`, a strict referrer policy, a permissions policy, and HSTS in production. Inline styles are still allowed. Because of the nonce every page is rendered per request.
- **Limits.** Sign-up, sign-in, recovery, passphrase changes and account deletion are rate limited per address (and per account where it applies). The counts are kept in Turso, so the limit holds across all server instances; keys are stored as SHA-256 hashes, and if the database cannot be reached the instance falls back to its own memory. Text frames over about 96 KB and uploads over 8 MB are rejected, and uploads have the daily quota above.
- **Idle tabs.** A Normal chat left in a background tab for 10 minutes closes its connection (its history is saved) and reconnects when shown; so does the lobby. Secure chats stay connected, since a message that arrives while closed would be lost.

## Known limits and next steps

In rough order of importance.

1. **Anyone with the recovery code and the username can take over the account.** That is the point of the code, so it has to be kept as privately as the passphrase. The code itself is never sent, and guessing it from the stored hash means guessing 125 random bits. Sessions opened before a passphrase reset stay valid until they expire (limit 9).
2. **A new device trusts the backup it is given.** The restore check proves the backup's public key matches its private key. It does not prove the backup is the one you uploaded. The server no longer receives the passphrase, so it cannot make a backup that opens with it unless it guesses the passphrase; contacts who already pinned your key would also get a key-changed warning.
3. **Accounts not yet upgraded.** An account made before the login secret sends its passphrase once more, at its next sign-in. Until then the server holds the Argon2id hash of the passphrase itself.
4. **The relay still decides order and delivery.** Each ciphertext is bound to its conversation, message id and sender, so a relay that moves it to another message or labels it as the other person's makes it unreadable. What it still controls: the order and timing of messages, receipts, typing, reactions and deletes; it can drop messages or re-send one unchanged (the app ignores an id it already shows, but a message deleted earlier could be shown again). Both people hold the same key, so either of them could make a ciphertext that names the other as sender: the binding stops the relay, not the other person (that would need signatures). Messages stored before format 2 are accepted without the binding and can still be moved or relabelled.
   *Next:* refuse unbound messages once history from before format 2 is gone; number or chain messages so drops and reordering show.
5. **No forward secrecy.** If a private key is ever exposed, every message captured from that conversation, past and future, can be decrypted. A ratchet would address this; it is a large change.
6. **Metadata is in the clear.** See the table above. File names, types and sizes are encrypted now, but the kind of attachment is not, and the length of the encrypted file in R2 shows its size to within the 16-byte tag. Padding the bytes would hide it.
7. **The code is delivered by the server.** As with any web app, the JavaScript that does the encryption is served on each visit. A compromised host could serve different code. The CSP blocks scripts injected into a page (they lack the nonce), not a host that serves bad code itself.
8. **The unwrapped key is cached in the browser.** It is non-extractable, but a script injected into the page could use it while you are signed in.
9. **Sessions cannot be revoked.** Signing out deletes the cookie; the 7-day token stays valid if it was copied (except that a deleted account's token gets nothing).
10. **Key wrapping strength.** PBKDF2 with 310,000 iterations is below the 600,000 that OWASP currently recommends for PBKDF2-HMAC-SHA256. The wrapped key is held by the server, so it can be guessed against offline; use a long passphrase. Raising the count needs a re-wrap at sign-in.
11. **Tokens travel in the URL query** to the Worker, so short-lived tokens appear in its request logs.

## Reporting a problem

Open an issue on the GitHub repository. Please leave real passphrases, keys and tokens out of it.
