import { after } from "next/server";
import { announce, authorize, fail, failFrom, limit, ok } from "@/lib/verification-api";
import { getVerificationState, revokeChallenge } from "@/lib/verification";

type Ctx = { params: Promise<{ conversationId: string }> };

/**
 * DELETE ?peer=<userId>: revokes the caller's own waiting code. Nobody can
 * revoke the other participant's code.
 */
export async function DELETE(req: Request, ctx: Ctx) {
  const { conversationId } = await ctx.params;
  const peer = new URL(req.url).searchParams.get("peer");
  const auth = await authorize(conversationId, peer);
  if (auth instanceof Response) return auth;
  const p = auth.participants;

  const limited = await limit(req, [{ key: `vrev:u:${p.me}`, limit: 20, windowMs: 10 * 60_000 }]);
  if (limited) return limited;

  try {
    if (!(await revokeChallenge(p))) {
      return fail(404, "NO_ACTIVE_CHALLENGE", "You have no code waiting.");
    }
    const state = await getVerificationState(p);
    after(() => announce(p, state));
    return ok({ revoked: true, verification: state });
  } catch (err) {
    return failFrom(err);
  }
}
