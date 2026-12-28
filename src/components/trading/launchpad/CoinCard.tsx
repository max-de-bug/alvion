"use client";

import React from "react";
import type { Address } from "viem";
import { CoinPicture } from "./CoinPicture";
import { FeeBadge } from "./FeeBadge";
import { PairingBadge } from "./PairingBadge";
import type { ListedCoin } from "@/hooks/useLaunchpad";
import { formatAge, formatPercent, formatShortUsd, formatUsd } from "@/lib/format";
import { tradeResult } from "@/lib/settlement";

interface CoinCardProps {
  coin: ListedCoin;
  picture: string | null;
  /** Others don't see it. */
  isUnlisted: boolean;
  /** The price of the market that the coin trades. */
  marketPrice: number | undefined;
  now: number;
  onOpen: (coin: Address) => void;
}

export const CoinCard = React.memo<CoinCardProps>(function CoinCard({ coin, picture, isUnlisted, marketPrice, now, onOpen }) {
  const result =
    coin.trade && coin.pairing && marketPrice && coin.trade.entryPrice > 0
      ? tradeResult(coin.trade, marketPrice, coin.pairing.profitMultiple).pnlUsdc
      : null;
  return (
    <button
      type="button"
      onClick={() => onOpen(coin.address)}
      className="flex flex-col gap-3 p-4 text-left border border-[var(--border)] bg-[var(--surface)] hover:border-[#4ECCA3]/50 transition-colors cursor-pointer min-w-0"
    >
      <span className="flex items-center gap-3 min-w-0 w-full">
        <CoinPicture symbol={coin.symbol} src={picture} size={48} />
        <span className="flex flex-col min-w-0 gap-1">
          <span className="flex items-baseline gap-2 min-w-0">
            <span className="truncate text-[15px] font-bold text-white">{coin.name}</span>
            <span className="shrink-0 text-[12px] font-mono text-[var(--t2)]">{coin.symbol}</span>
          </span>
          <span className="flex flex-wrap items-center gap-2">
            <PairingBadge pairing={coin.pairing} />
            <FeeBadge feeBps={coin.feeBps} />
            {isUnlisted && <span className="px-1.5 py-0.5 text-[11px] font-bold bg-[var(--warn-soft)] text-[var(--warn)]">not listed</span>}
          </span>
        </span>
      </span>
      <span className="grid grid-cols-3 gap-2 w-full text-[13px] font-mono tabular-nums text-white">
        <Fact label="Market cap">{formatShortUsd(coin.marketCap)}</Fact>
        <Fact label="Traded">{formatShortUsd(coin.volumeUsdc)}</Fact>
        <Fact label="Burned">{formatPercent(coin.burnedShare)}</Fact>
      </span>
      <span className="flex items-center justify-between gap-2 w-full pt-2 border-t border-[var(--border)] text-[12px] text-[var(--t2)]">
        <span>
          {coin.trade ? (
            <>
              In a {formatUsd(coin.trade.marginUsdc)} trade
              {result !== null && (
                <span className={`ml-1.5 font-mono tabular-nums ${result >= 0 ? "text-[#4ECCA3]" : "text-[#EB4D5C]"}`}>{formatUsd(result, { sign: true })}</span>
              )}
            </>
          ) : coin.isOld ? (
            "It makes no new trades"
          ) : coin.pairing ? (
            <>{formatUsd(coin.potUsdc)} saved for its next trade</>
          ) : (
            "Its fees buy it back"
          )}
        </span>
        <span className="shrink-0 text-[var(--t3)]" title="Launched">{formatAge(now - coin.launchedAt)}</span>
      </span>
    </button>
  );
});

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <span className="flex flex-col">
    <span className="font-sans text-[11px] text-[var(--t3)]">{label}</span>
    {children}
  </span>
);
