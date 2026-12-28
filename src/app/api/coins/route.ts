import { NextRequest, NextResponse, connection } from "next/server";
import { readReviews } from "@/lib/coinStore";
import { hasReviewers, isReviewer } from "@/lib/reviewers";

/** What Alvion decided about coins, with the descriptions that it has checked, and whether this visitor's wallet may decide. */
export async function GET(req: NextRequest) {
  await connection();
  const reviews = Object.entries(await readReviews()).map(([coin, review]) => [
    coin, review.state === "shown" ? review : { state: review.state },
  ]);
  return NextResponse.json({
    success: true,
    reviews: Object.fromEntries(reviews),
    isReviewer: isReviewer(req.nextUrl.searchParams.get("address") ?? ""),
    takesLaunches: hasReviewers,
  });
}
