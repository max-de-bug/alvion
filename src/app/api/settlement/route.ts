import { NextRequest, NextResponse, connection } from "next/server";
import { callEngine, engineOffline } from "@/lib/engine";
import { isRegionBlocked } from "@/lib/region";

/** Which vault trades settle on, its prices and the chain's time, and whether this visitor may start trades. */
export async function GET(req: NextRequest) {
  await connection();
  try {
    const { status, data } = await callEngine("/api/settlement");
    return NextResponse.json({ ...data, regionBlocked: isRegionBlocked(req.headers) }, { status });
  } catch {
    return engineOffline();
  }
}
