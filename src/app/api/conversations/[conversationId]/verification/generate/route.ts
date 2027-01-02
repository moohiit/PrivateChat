import { after } from "next/server";
import {
  announce,
  authorize,
  fail,
  failFrom,
  limit,
  notConfigured,
  ok,
} from "@/lib/verification-api";
import { createChallenge, getVerificationState, verificationSecret } from "@/lib/verification";

type Ctx = { params: Promise<{ conversationId: string }> };

const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * POST: a new six-digit code from the signed-in participant for the other one.
 * Body: { peerUserId, requestId? }. The plaintext code is in this response
 * only; it is never logged, stored, pushed over a socket or shown by /status.
 */
export async function POST(req: Request, ctx: Ctx) {
  const secret = verificationSecret();
  if (!secret) return notConfigured();

  const early = await limit(req, [{ key: "vgen:ip:{ip}", limit: 30, windowMs: 10 * 60_000 }]);
  if (early) return early;

  const body = (await req.json().catch(() => null)) as { peerUserId?: unknown; requestId?: unknown } | null;
  const { conversationId } = await ctx.params;
  const auth = await authorize(conversationId, body?.peerUserId);
  if (auth instanceof Response) return auth;
  const p = auth.participants;

  const requestId = body?.requestId;
  if (requestId !== undefined && (typeof requestId !== "string" || !REQUEST_ID.test(requestId))) {
    return fail(400, "INVALID_REQUEST", "Invalid request id.");
  }

  const limited = await limit(req, [
    { key: `vgen:u:${p.me}`, limit: 10, windowMs: 10 * 60_000 },
    // Replacing the code in one direction over and over.
    { key: `vgen:c:${p.conversationId}:${p.me}`, limit: 5, windowMs: 10 * 60_000 },
  ]);
  if (limited) return limited;

  try {
    const challenge = await createChallenge(p, { secret, requestId: (requestId as string) ?? null });
    // after(): Vercel keeps the function alive for this once the answer is sent.
    after(() => getVerificationState(p).then((s) => announce(p, s)).catch(() => {}));
    return ok({ challenge });
  } catch (err) {
    return failFrom(err);
  }
}
