import { NextResponse } from "next/server";
import { db } from "@/lib/db";

/**
 * GET /api/health: for an uptime monitor. Unauthenticated; it runs `SELECT 1`
 * against the database and reports only whether that worked. No table is read
 * and no detail of a failure is returned.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

export async function GET() {
  try {
    await db.execute("SELECT 1");
    return NextResponse.json({ ok: true, db: "up" }, { headers: NO_STORE });
  } catch {
    return NextResponse.json(
      { ok: false, db: "down" },
      { status: 503, headers: NO_STORE },
    );
  }
}
