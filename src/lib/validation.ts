import { z } from "zod";

/** Unique handle others search by: 3–20 chars, letters/digits/underscore. */
export const usernameSchema = z
  .string()
  .trim()
  .min(3, "username must be at least 3 characters")
  .max(20, "username must be at most 20 characters")
  .regex(/^[a-zA-Z0-9_]+$/, "use only letters, numbers, and underscores");

/** The passphrase: also unlocks the local private key, so allow it to be long. */
export const passwordSchema = z
  .string()
  .min(8, "passphrase must be at least 8 characters")
  .max(200);

/** Base64 ECDH P-256 public key (SPKI). Bounded to reject junk. */
export const publicKeySchema = z.string().min(40).max(2000);

const b64 = z.string().min(1).max(4000);

/** Passphrase-wrapped private key blob, stored as the account's key backup. */
export const wrappedKeySchema = z.object({
  wrapped: b64,
  salt: b64,
  iv: b64,
});

/**
 * A recovery code's auth value (base64 of 32 bytes) and the copy of the
 * private key locked with the code. See src/lib/crypto/recovery.ts.
 */
export const recoverySchema = z.object({
  auth: z.string().min(40).max(64),
  wrappedKey: wrappedKeySchema,
});

export const signupSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
  publicKey: publicKeySchema,
  wrappedKey: wrappedKeySchema,
  // Optional so a browser that has not reloaded since this was added can
  // still sign up; the dashboard then offers to create a code.
  recovery: recoverySchema.optional(),
});

/** Set up or replace the recovery code: needs the current passphrase. */
export const setRecoverySchema = recoverySchema.extend({
  password: passwordSchema,
});

/** Forgot passphrase, step 1: prove the code, get the recovery copy. */
export const recoverStartSchema = z.object({
  username: usernameSchema,
  auth: z.string().min(40).max(64),
});

/** Forgot passphrase, step 2: the new passphrase and the key locked with it. */
export const recoverCompleteSchema = recoverStartSchema.extend({
  password: passwordSchema,
  wrappedKey: wrappedKeySchema,
});

/** Change the passphrase while signed in. */
export const changePassphraseSchema = z.object({
  currentPassword: passwordSchema,
  password: passwordSchema,
  wrappedKey: wrappedKeySchema,
});

export const loginSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
});

export type SignupInput = z.infer<typeof signupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
