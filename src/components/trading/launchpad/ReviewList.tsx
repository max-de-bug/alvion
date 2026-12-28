"use client";

import React from "react";
import type { Address } from "viem";
import { PairingBadge } from "./PairingBadge";
import { ReviewBox } from "./ReviewBox";
import type { CoinReviews } from "@/hooks/useCoinReviews";
import type { ListedCoin } from "@/hooks/useLaunchpad";
import { reviewOf, type Reviews } from "@/lib/coinReviews";
import { formatAge } from "@/lib/format";

/** So many at once: each one has a picture. */
const AT_ONCE = 12;

/** The coins that nobody at Alvion has decided about. */
export const coinsToReview = (coins: ListedCoin[], reviews: Reviews) =>
  coins.filter((coin) => (reviewOf(reviews, coin.address)?.state ?? "waiting") === "waiting");

interface ReviewListProps {
  /** In the order of their launch. */
  coins: ListedCoin[];
  unlisted: Map<string, string>;
  reviews: CoinReviews;
  now: number;
  onOpen: (coin: Address) => void;
}

/** For Alvion's reviewers: the coins that wait for a decision, the oldest first, and those that were taken off the lists. */
export const ReviewList: React.FC<ReviewListProps> = ({ coins, unlisted, reviews, now, onOpen }) => {
  const known = reviews.status?.reviews ?? {};
  const waiting = coinsToReview(coins, known);
  const hidden = coins.filter((coin) => reviewOf(known, coin.address)?.state === "hidden").reverse();

  const list = (shown: ListedCoin[]) => (
    <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {shown.map((coin) => (
        <li key={coin.address} className="flex flex-col">
          <button type="button" onClick={() => onOpen(coin.address)} className="flex flex-wrap items-center gap-2 p-3 text-left border border-b-0 border-[#4ECCA3]/30 bg-[var(--surface-3)] hover:bg-[var(--hover)] cursor-pointer">
            <strong className="min-w-0 break-words text-[15px] text-white">{coin.name}</strong>
            <span className="text-[12px] font-mono text-[var(--t2)]">{coin.symbol}</span>
            <PairingBadge pairing={coin.pairing} />
            <span className="ml-auto text-[12px] text-[var(--t3)]">{formatAge(now - coin.launchedAt)}</span>
          </button>
          <ReviewBox coin={coin} review={reviewOf(known, coin.address)} unlistedBecause={unlisted.get(coin.address)} reviews={reviews} />
        </li>
      ))}
    </ul>
  );

  return (
    <div className="flex flex-col gap-3">
      <p className="max-w-3xl text-[13px] leading-relaxed text-[var(--t2)]">
        Others see a coin&apos;s picture and description only after you have chosen to show them. Its name is listed at once, unless it breaks a rule.
        Hide what is offensive, or pretends to be somebody else&apos;s. &quot;Name only&quot; and &quot;Hide&quot; delete the picture and the description for good.
      </p>
      {waiting.length > 0 ? list(waiting.slice(0, AT_ONCE)) : <p role="status" className="p-10 text-center border border-[var(--border)] text-[13px] text-[var(--t2)]">Nothing is waiting for you.</p>}
      {waiting.length > AT_ONCE && <p className="text-[13px] text-[var(--t2)]">{waiting.length - AT_ONCE} more come after these.</p>}
      {hidden.length > 0 && (
        <details className="border border-[var(--border)] bg-[var(--surface)]">
          <summary className="p-4 text-[13px] font-semibold text-white cursor-pointer">Taken off the lists ({hidden.length})</summary>
          <div className="p-3 pt-0">{list(hidden)}</div>
        </details>
      )}
    </div>
  );
};
