import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * docs/api.md §3 — constant-cost, no DB call, no env dump.
 * reports { ok: true, ts } per the v0.1 acceptance criteria.
 */
export async function GET(): Promise<NextResponse> {
  return NextResponse.json({ ok: true, ts: new Date().toISOString() });
}
