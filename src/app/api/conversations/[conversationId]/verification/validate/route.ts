import { after } from "next/server";
import { announce, authorize, fail, failFrom, limit, notConfigured, ok } from "@/lib/verification-api";
import { isCodeFormat, validateChallenge, verificationSecret } from "@/lib/verification";

type Ctx = { params: Promise<{ conversationId: string }> };

/**
 * POST: the signed-in participant enters the code the other one generated.
 * Body: { peerUserId, code } where code is exactly six digits, as a string.
 */
export async function POST(req: Request, ctx: Ctx) {
  const secret = verificationSecret();
  if (!secret) return notConfigured();

  const early = await limit(req, [{ key: "vval:ip:{ip}", limit: 60, windowMs: 10 * 60_000 }]);
  if (early) return early;

  const body = (await req.json().catch(() => null)) as { peerUserId?: unknown; code?: unknown } | null;
  const { conversationId } = await ctx.params;
  const auth = await authorize(conversationId, body?.peerUserId);
  if (auth instanceof Response) return auth;
  const p = auth.participants;

  if (!isCodeFormat(body?.code)) return fail(400, "INVALID_FORMAT", "Enter the 6-digit code.");

  const limited = await limit(req, [
    { key: `vval:u:${p.me}`, limit: 20, windowMs: 10 * 60_000 },
    { key: `vval:c:${p.conversationId}:${p.me}`, limit: 15, windowMs: 10 * 60_000 },
  ]);
  if (limited) return limited;

  try {
    const state = await validateChallenge(p, body.code, { secret });
    after(() => announce(p, state));
    const mine = state.directions.find((d) => d.verifierId === p.me && d.generatorId === p.peer);
    return ok({
      verification: {
        conversationId: p.conversationId,
        status: state.status,
        verifiedBy: p.me,
        verifiedGenerator: p.peer,
        verifiedAt: mine?.verifiedAt ?? null,
        directions: state.directions,
        updatedAt: state.updatedAt,
      },
    });
  } catch (err) {
    return failFrom(err);
  }
}
