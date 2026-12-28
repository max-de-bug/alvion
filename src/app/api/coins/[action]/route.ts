import { NextRequest, NextResponse } from "next/server";
import { MAX_ABOUT_BYTES } from "@/lib/coinReviews";
import { aboutProblem, nameProblem } from "@/lib/coinRules";
import { isHidden, parsePicture, saveDetails } from "@/lib/coinStore";
import { TRANSACTION_TIMEOUT_MS, callEngine, engineOffline, forwardToEngine } from "@/lib/engine";
import { cleanText } from "@/lib/launchpad";
import { isRegionBlocked } from "@/lib/region";
import { readJson } from "@/lib/requests";
import { hasReviewers } from "@/lib/reviewers";

// Selling works from every country and for every coin: nobody's money is ever locked in
const ACTIONS = ["launch", "buy", "sell"];

const refuse = (error: string, error_code: string, status = 400) =>
  NextResponse.json({ success: false, error, error_code }, { status });

/** Passes a signed launch, purchase or sale of a coin on. The engine checks it and waits for the transaction. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  if (!ACTIONS.includes(action)) return refuse("Not found", "NOT_FOUND", 404);
  if (action !== "sell" && isRegionBlocked(req.headers)) {
    return refuse("Alvion doesn't offer this in your country", "REGION_BLOCKED", 451);
  }
  const body = await readJson(req);
  if (!body?.signature) return refuse("This must be signed", "MALFORMED");
  if (action === "launch") return launch(body);
  if (action === "buy" && (await isHidden(String(body.coin)).catch(() => false))) {
    return refuse("Alvion doesn't offer this coin any more. If you have some, you can still sell them", "COIN_HIDDEN", 403);
  }
  return forwardToEngine(`/api/coins/${action}`, { method: "POST", body, timeoutMs: TRANSACTION_TIMEOUT_MS });
}

/** The picture and the description stay here. The engine only gets what goes on the chain for good. */
async function launch({ about: aboutText = "", picture: pictureUrl = null, ...order }: Record<string, unknown>) {
  if (!hasReviewers) {
    console.error("[COINS] The site takes no launches. Set REVIEWERS to the wallets that check new coins: see the README");
    return refuse("Alvion takes no new coins right now", "LAUNCHES_CLOSED", 503);
  }
  const problem = nameProblem(String(order.name), String(order.symbol));
  if (problem) return refuse(`Choose another name: ${problem}`, "NAME_REFUSED");
  const about = cleanText(String(aboutText));
  const wrongAbout = Buffer.byteLength(about) > MAX_ABOUT_BYTES ? "The description is too long" : aboutProblem(about);
  if (wrongAbout) return refuse(wrongAbout, "DESCRIPTION_REFUSED");
  const picture = parsePicture(pictureUrl);
  if (pictureUrl && !picture) return refuse("The picture must be a small JPEG", "PICTURE_REFUSED");

  const reply = await callEngine("/api/coins/launch", { method: "POST", body: order, timeoutMs: TRANSACTION_TIMEOUT_MS }).catch(() => null);
  if (!reply) return engineOffline();
  if (reply.data.success && (about || picture)) {
    // The coin exists already. Without its details it only has a name
    await saveDetails(String(reply.data.coin), about, picture).catch((error) => console.error(`[COINS] ${reply.data.coin} lost its picture:`, error));
  }
  return NextResponse.json(reply.data, { status: reply.status });
}
