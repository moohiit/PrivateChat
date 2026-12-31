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

/**
 * The login secret (src/lib/crypto/login-secret.ts): 32 bytes, base64url. It is
 * what browsers send in place of the passphrase. Routes still accept a
 * passphrase from tabs opened before the change.
 */
export const loginSecretSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/, "invalid login secret");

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

const needsSecret = (v: { loginSecret?: string; password?: string }) => !!(v.loginSecret || v.password);
const SECRET_REQUIRED = { message: "passphrase is required" };

export const signupSchema = z.object({
  username: usernameSchema,
  loginSecret: loginSecretSchema.optional(),
  password: passwordSchema.optional(),
  publicKey: publicKeySchema,
  wrappedKey: wrappedKeySchema,
  // Optional so a browser that has not reloaded since this was added can
  // still sign up; the dashboard then offers to create a code.
  recovery: recoverySchema.optional(),
}).refine(needsSecret, SECRET_REQUIRED);

/** Set up or replace the recovery code: needs the current passphrase (its login secret). */
export const setRecoverySchema = recoverySchema.extend({
  loginSecret: loginSecretSchema.optional(),
  password: passwordSchema.optional(),
}).refine(needsSecret, SECRET_REQUIRED);

/** Forgot passphrase, step 1: prove the code, get the recovery copy. */
export const recoverStartSchema = z.object({
  username: usernameSchema,
  auth: z.string().min(40).max(64),
});

/** Forgot passphrase, step 2: the new passphrase (its login secret) and the key locked with it. */
export const recoverCompleteSchema = recoverStartSchema.extend({
  loginSecret: loginSecretSchema.optional(),
  password: passwordSchema.optional(),
  wrappedKey: wrappedKeySchema,
}).refine(needsSecret, SECRET_REQUIRED);

/** Change the passphrase while signed in: current and new, as login secrets. */
export const changePassphraseSchema = z.object({
  currentLoginSecret: loginSecretSchema.optional(),
  currentPassword: passwordSchema.optional(),
  loginSecret: loginSecretSchema.optional(),
  password: passwordSchema.optional(),
  wrappedKey: wrappedKeySchema,
}).refine((v) => !!(v.currentLoginSecret || v.currentPassword), SECRET_REQUIRED)
  .refine(needsSecret, SECRET_REQUIRED);

export const loginSchema = z.object({
  username: usernameSchema,
  loginSecret: loginSecretSchema.optional(),
  password: passwordSchema.optional(),
}).refine(needsSecret, SECRET_REQUIRED);

/** Delete the account: needs the passphrase (its login secret) as well as the session. */
export const deleteAccountSchema = z.object({
  loginSecret: loginSecretSchema.optional(),
  password: passwordSchema.optional(),
}).refine(needsSecret, SECRET_REQUIRED);

/**
 * Change the @username: the new name, the current login secret (derived with
 * the old name) and the login secret for the new name. The login secret is
 * salted with the username, so the hash is replaced with the name.
 */
export const changeUsernameSchema = z.object({
  username: usernameSchema,
  currentLoginSecret: loginSecretSchema.optional(),
  currentPassword: passwordSchema.optional(),
  loginSecret: loginSecretSchema.optional(),
}).refine((v) => !!(v.currentLoginSecret || v.currentPassword), SECRET_REQUIRED)
  .refine((v) => !!(v.loginSecret || v.currentPassword), SECRET_REQUIRED);

export type SignupInput = z.infer<typeof signupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
