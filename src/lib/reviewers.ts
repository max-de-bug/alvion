// Who at Alvion looks at new coins, and decides which names, pictures and descriptions the site shows.
//
// REVIEWERS lists the addresses of their wallets on this site, with commas between them. Without any, the site takes no launches,
// because nobody could take a bad coin down. REVIEWERS=anyone lets every visitor decide, to try it out. That only counts in
// development, never on a real server.
import { recoverMessageAddress, type Hex } from "viem";
import { REVIEW_VALID_FOR, reviewMessage, type Decision } from "./coinReviews.ts";

const wallets = (process.env.REVIEWERS ?? "").split(",").map((address) => address.trim().toLowerCase()).filter(Boolean);
const isAnyone = wallets.includes("anyone") && process.env.NODE_ENV !== "production";

export const hasReviewers = isAnyone || wallets.some((address) => /^0x[0-9a-f]{40}$/.test(address));

export const isReviewer = (address: string) => isAnyone || wallets.includes(address.toLowerCase());

export interface ReviewRequest {
  action: Decision | "read";
  coin: string;
  /** Unix time in seconds. */
  signed_at: number;
  signature: Hex;
}

/** True if one of the reviewers signed this, and just now. */
export async function isByReviewer({ action, coin, signed_at, signature }: ReviewRequest) {
  if (!(Math.abs(Date.now() / 1000 - signed_at) <= REVIEW_VALID_FOR)) return false;
  const address = await recoverMessageAddress({ message: reviewMessage(action, coin, signed_at), signature }).catch(() => null);
  return !!address && isReviewer(address);
}
