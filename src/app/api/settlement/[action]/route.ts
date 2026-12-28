import { NextRequest, NextResponse } from "next/server";
import { TRANSACTION_TIMEOUT_MS, forwardToEngine } from "@/lib/engine";
import { readJson } from "@/lib/requests";

// Closing and withdrawing work from every country: nobody's money is ever locked in
const ACTIONS = ["close", "permit", "withdraw"];

/** Everything a trader signs besides trades. The engine checks the signature and waits for the transaction. */
// Written out, not RouteContext: that type only exists after Next.js has generated .next/types
export async function POST(req: NextRequest, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  if (!ACTIONS.includes(action)) {
    return NextResponse.json({ success: false, error: "Not found" }, { status: 404 });
  }
  const body = await readJson(req);
  if (!body) return NextResponse.json({ success: false, error: "The request is not valid JSON" }, { status: 400 });
  return forwardToEngine(`/api/settlement/${action}`, { method: "POST", body, timeoutMs: TRANSACTION_TIMEOUT_MS });
}
