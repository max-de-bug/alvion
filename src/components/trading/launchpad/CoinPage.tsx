"use client";

import React, { useState } from "react";
import { ArrowLeft, Check, Link2, TriangleAlert } from "lucide-react";
import type { PublicClient } from "viem";
import { CoinPicture } from "./CoinPicture";
import { FeeBadge } from "./FeeBadge";
import { PairedTrade } from "./PairedTrade";
import { PairingBadge } from "./PairingBadge";
import { ReviewBox } from "./ReviewBox";
import { SwapPanel } from "./SwapPanel";
import { ValueChart } from "./ValueChart";
import type { CoinReviews } from "@/hooks/useCoinReviews";
import { useCoinHistory, type CoinAction, type ListedCoin } from "@/hooks/useLaunchpad";
import { pictureOf, type Review } from "@/lib/coinReviews";
import { formatAge, formatPercent, formatShortUsd, formatSmallPrice, formatUsd } from "@/lib/format";
import { CREATOR_SHARE, formatFee } from "@/lib/launchpad";
import type { SettlementConfig } from "@/lib/settlement";

interface CoinPageProps {
  coin: ListedCoin;
  now: number;
  marketPrice: number | undefined;
  settlement: SettlementConfig;
  client: PublicClient | null;
  address: string;
  review: Review | undefined;
  /** Why Alvion doesn't list it. Undefined if it does. */
  unlistedBecause: string | undefined;
  reviews: CoinReviews;
  walletBalance: number;
  pending: CoinAction | null;
  isEngineOffline: boolean;
  isRegionBlocked: boolean;
  onBuy: (coin: ListedCoin, usdc: number) => Promise<boolean>;
  onSell: (coin: ListedCoin, coins: bigint) => Promise<boolean>;
  onDeposit: () => void;
  onBack: () => void;
}

export const CoinPage: React.FC<CoinPageProps> = ({ coin, now, marketPrice, settlement, client, address, review, unlistedBecause, reviews, onBack, ...swap }) => {
  const { data: history } = useCoinHistory(client, coin);
  const swaps = history?.swaps ?? [];
  const isCreator = coin.creator.toLowerCase() === address.toLowerCase();
  const decimals = (coin.pairing && settlement.markets[coin.pairing.market]?.priceDecimals) || 2;

  return (
    <div className="flex flex-col gap-3">
      <button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 w-fit text-xs text-[var(--t2)] hover:text-white cursor-pointer">
        <ArrowLeft className="w-3.5 h-3.5 text-[#4ECCA3]" />
        All coins
      </button>
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex flex-col gap-3 min-w-0">
          {reviews.status?.isReviewer && <ReviewBox coin={coin} review={review} unlistedBecause={unlistedBecause} reviews={reviews} />}
          <header className="flex flex-wrap items-center gap-4 p-4 border border-[var(--border)] bg-[var(--surface)]">
            <CoinPicture symbol={coin.symbol} src={pictureOf(coin.address, review)} size={72} />
            <div className="flex-1 min-w-[180px]">
              <h2 className="text-[20px] font-bold text-white break-words">
                {coin.name} <span className="text-[14px] font-mono font-normal text-[var(--t2)]">{coin.symbol}</span>
              </h2>
              <div className="flex flex-wrap items-center gap-2 mt-1 text-[12px] text-[var(--t3)]">
                <PairingBadge pairing={coin.pairing} />
                <FeeBadge feeBps={coin.feeBps} />
                <span>launched {formatAge(now - coin.launchedAt)} {now - coin.launchedAt < 60_000 ? "" : "ago "}by {isCreator ? "you" : `${coin.creator.slice(0, 6)}…${coin.creator.slice(-4)}`}</span>
              </div>
              {review?.about && <p className="mt-2 text-[13px] text-[var(--t2)] break-words">{review.about}</p>}
              {isCreator && review?.state === "waiting" && (
                <p className="mt-2 text-[12px] text-[var(--t3)]">Your picture and description appear here once Alvion has checked them.</p>
              )}
              {unlistedBecause && <p className="mt-2 text-[13px] text-[var(--warn)]">Alvion doesn&apos;t list this coin: {unlistedBecause}.</p>}
            </div>
            <CopyLink />
          </header>

          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-px border border-[var(--border)] bg-[var(--border)]">
            <Stat label="Market cap" value={formatShortUsd(coin.marketCap)} />
            <Stat label="Price" value={formatSmallPrice(coin.price)} />
            <Stat label="Traded" value={formatShortUsd(coin.volumeUsdc)} />
            <Stat label="Burned" value={formatPercent(coin.burnedShare)} />
          </dl>
          <ValueChart swaps={swaps} launchedAt={coin.launchedAt} valueNow={coin.price * 1e9} now={now} isComplete={swaps.length === coin.swapCount} />
          <Activity swaps={swaps} now={now} address={address} symbol={coin.symbol} />
        </div>

        <aside className="flex flex-col gap-3">
          <SwapPanel coin={coin} isUnlisted={!!unlistedBecause} {...swap} />
          <PairedTrade coin={coin} marketPrice={marketPrice} priceDecimals={decimals} pastTrades={history?.trades ?? []} />
          {isCreator && (
            <p className="p-4 border border-[#4ECCA3]/30 bg-[#4ECCA3]/5 text-[13px] text-[var(--t2)]">
              You launched this coin. You get {formatFee(coin.feeBps, CREATOR_SHARE)} of everything that is bought and sold:{" "}
              <strong className="text-white">{formatUsd(coin.creatorUsdc)}</strong> so far. It is sent to your wallet from $1 on.
            </p>
          )}
          <p className="flex gap-2 p-3 border border-[var(--warn)]/30 bg-[var(--warn-soft)] text-[12px] leading-relaxed text-[var(--t2)]">
            <TriangleAlert className="w-4 h-4 shrink-0 mt-0.5 text-[var(--warn)]" />
            <span>
              Anyone can launch a coin. Alvion doesn&apos;t know who is behind it, or what they plan. It is worth only what others pay for it, and
              most end near zero. Never spend more than you can lose.
            </span>
          </p>
          <p className="text-[11px] font-mono text-[var(--t3)] break-all">
            {settlement.explorerUrl ? (
              <a href={`${settlement.explorerUrl}/address/${coin.address}`} target="_blank" rel="noreferrer" className="hover:text-[#4ECCA3]">{coin.address}</a>
            ) : (
              coin.address
            )}
          </p>
          <a
            href={`mailto:support@alvion.exchange?subject=${encodeURIComponent(`Report the coin ${coin.symbol}`)}&body=${encodeURIComponent(`${window.location.origin}/?coin=${coin.address}\n\nWhat is wrong with it:\n`)}`}
            className="w-fit text-[12px] text-[var(--t3)] hover:text-white underline underline-offset-2"
          >
            Report this coin: it is offensive, or pretends to be something else
          </a>
        </aside>
      </div>
    </div>
  );
};

const Stat = ({ label, value }: { label: string; value: string }) => (
  <div className="p-3 bg-[var(--surface)]">
    <dt className="text-[11px] text-[var(--t3)]">{label}</dt>
    <dd className="text-[15px] font-mono font-semibold tabular-nums text-white">{value}</dd>
  </div>
);

function CopyLink() {
  const [isCopied, setIsCopied] = useState(false);
  const Icon = isCopied ? Check : Link2;
  return (
    <button
      type="button"
      onClick={() =>
        void navigator.clipboard.writeText(window.location.href).then(() => {
          setIsCopied(true);
          setTimeout(() => setIsCopied(false), 2000);
        }, () => {})
      }
      className="flex items-center gap-1.5 h-9 px-3 border border-[var(--border)] bg-[var(--surface-3)] hover:bg-[var(--hover)] text-[12px] text-white cursor-pointer"
    >
      <Icon className="w-3.5 h-3.5" />
      {isCopied ? "Copied" : "Copy link"}
    </button>
  );
}

function Activity({ swaps, now, address, symbol }: { swaps: { at: number; isBuy: boolean; usdc: number; value: number; who: string }[]; now: number; address: string; symbol: string }) {
  if (swaps.length === 0) return <p className="p-4 border border-[var(--border)] bg-[var(--surface)] text-[13px] text-[var(--t2)]">Nobody has bought {symbol} yet. Be the first.</p>;
  return (
    <section aria-label="Purchases and sales" className="p-4 border border-[var(--border)] bg-[var(--surface)] overflow-x-auto">
      <table className="w-full text-[12px] text-left font-mono tabular-nums">
        <thead className="font-sans text-[11px] text-[var(--t3)]">
          <tr>
            <th className="pb-2 pr-3 font-normal">Purchases and sales</th>
            <th className="pb-2 pr-3 font-normal text-right">USDC</th>
            <th className="pb-2 pr-3 font-normal text-right" title="What 1 billion coins were worth after it">Value after</th>
            <th className="pb-2 pr-3 font-normal text-right">Who</th>
            <th className="pb-2 font-normal text-right">Age</th>
          </tr>
        </thead>
        <tbody className="text-[var(--t2)]">
          {swaps.slice(-30).reverse().map((swap, i) => (
            <tr key={swaps.length - i} className="border-t border-[var(--border)]">
              <td className={`py-1.5 pr-3 font-sans font-semibold ${swap.isBuy ? "text-[#4ECCA3]" : "text-[#EB4D5C]"}`}>{swap.isBuy ? "Bought" : "Sold"}</td>
              <td className="py-1.5 pr-3 text-right text-white">{formatUsd(swap.usdc)}</td>
              <td className="py-1.5 pr-3 text-right">{formatShortUsd(swap.value)}</td>
              <td className="py-1.5 pr-3 text-right">{address.toLowerCase().endsWith(swap.who) ? "you" : `…${swap.who.slice(-4)}`}</td>
              <td className="py-1.5 text-right">{formatAge(now - swap.at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
