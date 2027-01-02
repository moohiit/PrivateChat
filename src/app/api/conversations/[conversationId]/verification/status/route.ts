import { authorize, failFrom, limit, ok } from "@/lib/verification-api";
import { getVerificationState, ownPendingChallenge, verificationSecret } from "@/lib/verification";

type Ctx = { params: Promise<{ conversationId: string }> };

/**
 * GET ?peer=<userId>: the authoritative verification state. Both participants
 * get the same `verification`; `challenges` tells the caller only whether a
 * code of theirs, or one meant for them, is waiting and until when. No code,
 * HMAC or attempt count is ever returned.
 */
export async function GET(req: Request, ctx: Ctx) {
  const early = await limit(req, [{ key: "vstat:ip:{ip}", limit: 300, windowMs: 60_000 }]);
  if (early) return early;

  const { conversationId } = await ctx.params;
  const peer = new URL(req.url).searchParams.get("peer");
  const auth = await authorize(conversationId, peer);
  if (auth instanceof Response) return auth;
  const p = auth.participants;

  const limited = await limit(req, [{ key: `vstat:u:${p.me}`, limit: 120, windowMs: 60_000 }]);
  if (limited) return limited;

  try {
    const now = Date.now();
    const [verification, mine, theirs] = await Promise.all([
      getVerificationState(p, now),
      ownPendingChallenge(p, now),
      ownPendingChallenge({ conversationId: p.conversationId, me: p.peer, peer: p.me }, now),
    ]);
    return ok({
      verification,
      available: verificationSecret() !== null,
      challenges: {
        mine: mine ? { expiresAt: mine.expiresAt } : null,
        forMe: theirs ? { expiresAt: theirs.expiresAt } : null,
      },
    });
  } catch (err) {
    return failFrom(err);
  }
}
