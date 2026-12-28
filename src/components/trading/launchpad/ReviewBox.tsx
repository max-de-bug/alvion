"use client";

import React from "react";
import { Loader2 } from "lucide-react";
import { CoinPicture } from "./CoinPicture";
import { useCoinDetails, type CoinReviews } from "@/hooks/useCoinReviews";
import type { ListedCoin } from "@/hooks/useLaunchpad";
import type { Decision, Review } from "@/lib/coinReviews";

const STANDS = {
  waiting: "Nobody at Alvion has decided about this coin yet.",
  shown: "Everyone can see this coin.",
  hidden: "Alvion took this coin off its lists. Only those who have it, and its creator, still see it.",
};

interface ReviewBoxProps {
  coin: ListedCoin;
  review: Review | undefined;
  /** Why the site doesn't list it. */
  unlistedBecause: string | undefined;
  reviews: CoinReviews;
}

/** For Alvion's reviewers: what the creator of a coin wrote and drew, and what others get to see of it. */
export const ReviewBox: React.FC<ReviewBoxProps> = ({ coin, review, unlistedBecause, reviews: { ask, decide, deciding } }) => {
  const { data: details, error, isLoading } = useCoinDetails(coin.address, review, ask);
  const state = review?.state ?? "waiting";
  const hasDetails = !!details && (!!details.picture || !!details.about);

  const button = (decision: Decision, label: string, title: string) => (
    <button
      type="button"
      title={title}
      disabled={!!deciding || isLoading}
      onClick={() => void decide(coin, decision)}
      className={`flex-1 h-10 px-2 text-[13px] font-bold cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
        decision === "hide" ? "bg-[#EB4D5C] hover:bg-[#D94352] text-black" : "border border-[#4ECCA3]/60 bg-[#4ECCA3]/15 hover:bg-[#4ECCA3]/25 text-white"
      }`}
    >
      {label}
    </button>
  );

  return (
    <section aria-label={`Review ${coin.symbol}`} className="flex flex-col gap-3 p-4 border border-[#4ECCA3]/30 bg-[var(--surface)] text-[13px] leading-relaxed text-[var(--t2)]">
      <p>
        {STANDS[state]}
        {state === "waiting" && unlistedBecause && <strong className="text-[var(--warn)]"> Not on the lists: {unlistedBecause}.</strong>}
      </p>
      {hasDetails && (
        <div className="flex gap-3">
          {details.picture && <CoinPicture symbol={coin.symbol} src={details.picture} size={160} />}
          {details.about && <p className="min-w-0 text-white break-words">{details.about}</p>}
        </div>
      )}
      {isLoading && <p role="status">Loading its picture and description...</p>}
      {error && <p role="status" className="text-[var(--warn)]">{error.message}</p>}
      <div className="flex gap-1.5">
        {button("show", hasDetails ? "Show it all" : "Show", "Everyone sees the coin, and what is above")}
        {hasDetails && button("nameOnly", "Name only", "Everyone sees the coin, but its picture and description are deleted")}
        {state !== "hidden" && button("hide", "Hide", "Off the lists. Its picture and description are deleted")}
        {deciding === coin.address && <Loader2 aria-label="Saving" className="w-4 h-4 my-3 animate-spin" />}
      </div>
    </section>
  );
};
