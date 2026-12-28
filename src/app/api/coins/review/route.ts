import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { DECISIONS } from "@/lib/coinReviews";
import { decide, readDetails } from "@/lib/coinStore";
import { readJson } from "@/lib/requests";
import { isByReviewer, type ReviewRequest } from "@/lib/reviewers";

const isRequest = (body: Partial<ReviewRequest> | null): body is ReviewRequest =>
  !!body && (body.action === "read" || DECISIONS.some((decision) => decision === body.action))
  && typeof body.coin === "string" && isAddress(body.coin, { strict: false })
  && typeof body.signed_at === "number" && typeof body.signature === "string";

/** For reviewers only: shows them what a coin's creator wrote and drew, or carries out what they decided about it. */
export async function POST(req: NextRequest) {
  const body = await readJson(req);
  if (!isRequest(body)) return NextResponse.json({ success: false, error: "The request is not valid" }, { status: 400 });
  if (!(await isByReviewer(body))) {
    return NextResponse.json({ success: false, error: "Only Alvion's reviewers can do this", error_code: "NOT_A_REVIEWER" }, { status: 403 });
  }
  const { action, coin } = body;
  if (action === "read") return NextResponse.json({ success: true, details: await readDetails(coin) });
  await decide(coin, action);
  return NextResponse.json({ success: true });
}
