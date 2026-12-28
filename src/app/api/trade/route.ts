import { NextRequest, NextResponse } from "next/server";
import { TRANSACTION_TIMEOUT_MS, forwardToEngine } from "@/lib/engine";
import { isRegionBlocked } from "@/lib/region";
import { readJson } from "@/lib/requests";

/** Passes a signed trade on. The engine checks the signature, the limits and the trader's USDC, then fills it. */
export async function POST(req: NextRequest) {
  if (isRegionBlocked(req.headers)) {
    return NextResponse.json(
      { success: false, error: "Alvion doesn't take new trades in your country", error_code: "REGION_BLOCKED" },
      { status: 451 }
    );
  }
  const body = await readJson(req);
  if (!body?.signature) return NextResponse.json({ success: false, error: "Trades must be signed" }, { status: 400 });
  return forwardToEngine("/api/trade", { method: "POST", body, timeoutMs: TRANSACTION_TIMEOUT_MS });
}
