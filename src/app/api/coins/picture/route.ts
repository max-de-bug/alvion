import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { readShownPicture } from "@/lib/coinStore";

/** A coin's picture, once Alvion has checked it. Browsers keep it for five minutes: it may have to be taken down. */
export async function GET(req: NextRequest) {
  const coin = req.nextUrl.searchParams.get("coin") ?? "";
  const picture = isAddress(coin, { strict: false }) ? await readShownPicture(coin) : null;
  if (!picture) return new NextResponse(null, { status: 404 });
  return new NextResponse(new Uint8Array(picture), {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=300" },
  });
}
