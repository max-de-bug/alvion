"use client";

import React, { useMemo, useState, useSyncExternalStore } from "react";
import { Rocket } from "lucide-react";
import { isAddressEqual, isAddress, type Address, type PublicClient } from "viem";
import { Choice } from "../shared/Choice";
import { CoinCard } from "./CoinCard";
import { CoinPage } from "./CoinPage";
import { LaunchForm } from "./LaunchForm";
import { ReviewList, coinsToReview } from "./ReviewList";
import type { ListedCoin, useLaunchpad } from "@/hooks/useLaunchpad";
import type { Market } from "@/hooks/useTrading";
import { pictureOf, reviewOf } from "@/lib/coinReviews";
import { findUnlisted, newNameProblem } from "@/lib/coinRules";
import type { SettlementConfig } from "@/lib/settlement";

const ORDERS = {
  "Newest": (a: ListedCoin, b: ListedCoin) => b.launchedAt - a.launchedAt,
  "Most valuable": (a: ListedCoin, b: ListedCoin) => b.marketCap - a.marketCap,
  "Most traded": (a: ListedCoin, b: ListedCoin) => b.volumeUsdc - a.volumeUsdc,
};
type View = keyof typeof ORDERS | "Mine" | "To review";

interface LaunchpadTabProps {
  launchpad: ReturnType<typeof useLaunchpad>;
  settlement: SettlementConfig;
  client: PublicClient | null;
  markets: Market[];
  prices: Record<string, number>;
  address: string;
  walletBalance: number;
  /** The chain's clock less this device's. */
  chainAheadMs: number;
  isEngineOffline: boolean;
  isRegionBlocked: boolean;
  /** The coin whose page is open, from the address bar. */
  openCoin: string | null;
  onOpenCoin: (coin: Address | null) => void;
  onDeposit: () => void;
}

// Ages and the end of the chart move on every ten seconds
const everyTenSeconds = (notify: () => void) => {
  const timer = setInterval(notify, 10_000);
  return () => clearInterval(timer);
};
const tenSeconds = () => Math.floor(Date.now() / 10_000) * 10_000;

export const LaunchpadTab: React.FC<LaunchpadTabProps> = ({
  launchpad: { launchpad, coins, isUnavailable, pending, launch, buy, sell, reviews },
  settlement, client, markets, prices, address, walletBalance, chainAheadMs, isEngineOffline, isRegionBlocked, openCoin, onOpenCoin, onDeposit,
}) => {
  const [chosenView, setView] = useState<View>("Newest");
  const [isLaunching, setIsLaunching] = useState(false);
  const now = useSyncExternalStore(everyTenSeconds, tenSeconds, () => 0) + chainAheadMs;
  const { status } = reviews;
  const newCoins = useMemo(() => coins?.filter((coin) => !coin.isOld) ?? [], [coins]);
  /** Why coins aren't listed. Null until it is known what Alvion decided. */
  const unlisted = useMemo(() => {
    if (!coins || !status) return null;
    const old = coins.filter((coin) => coin.isOld).map((coin) => [coin.address, "it belongs to an earlier version of Alvion"] as const);
    return new Map([...findUnlisted(newCoins, status.reviews), ...old]);
  }, [coins, newCoins, status]);
  if (!launchpad) return null;

  const marketPriceOf = (coin: ListedCoin) => (coin.pairing ? prices[coin.pairing.market] : undefined);
  const reviewFor = (coin: ListedCoin) => status ? reviewOf(status.reviews, coin.address) : undefined;
  const isMine = (coin: ListedCoin) => coin.balance > BigInt(0) || isAddressEqual(coin.creator, address as Address);
  const isListed = (coin: ListedCoin) => !!unlisted && !unlisted.has(coin.address);
  const limits = { isEngineOffline, isRegionBlocked, walletBalance, onDeposit };
  const waitNote = isUnavailable || reviews.isUnavailable ? "The coins can't be read right now. Trying again..." : "Reading the coins...";

  if (openCoin) {
    const coin = isAddress(openCoin) ? coins?.find((c) => isAddressEqual(c.address, openCoin)) : undefined;
    if (coin && (isMine(coin) || isListed(coin) || status?.isReviewer)) {
      return (
        <CoinPage
          key={coin.address}
          coin={coin} now={now} marketPrice={marketPriceOf(coin)} settlement={settlement} client={client} address={address}
          review={reviewFor(coin)} unlistedBecause={unlisted?.get(coin.address)} reviews={reviews}
          pending={pending} onBuy={buy} onSell={sell} onBack={() => onOpenCoin(null)} {...limits}
        />
      );
    }
    return (
      <div className="p-10 text-center text-[13px] text-[var(--t2)]">
        <p role="status">{coins && !coin ? "There is no such coin here." : unlisted ? "Alvion doesn't show this coin." : waitNote}</p>
        <button type="button" onClick={() => onOpenCoin(null)} className="mt-3 text-[#4ECCA3] hover:underline cursor-pointer">All coins</button>
      </div>
    );
  }

  if (isLaunching) {
    return (
      <LaunchForm
        markets={markets}
        isClosed={status?.takesLaunches === false}
        nameProblemOf={(name, symbol) => newNameProblem(name, symbol, newCoins, status?.reviews ?? {})}
        isPending={pending === "launch"}
        onBack={() => setIsLaunching(false)}
        onLaunch={async (draft) => {
          const coin = await launch(draft);
          if (!coin) return;
          setIsLaunching(false);
          onOpenCoin(coin);
        }}
        {...limits}
      />
    );
  }

  const view = chosenView === "To review" && !status?.isReviewer ? "Newest" : chosenView;
  const views = [
    ...[...Object.keys(ORDERS), "Mine"].map((option) => ({ option: option as View, label: option })),
    ...(status?.isReviewer ? [{ option: "To review" as const, label: `To review (${coinsToReview(newCoins, status.reviews).length})` }] : []),
  ];
  // Without knowing what was decided, only the visitor's own coins can be shown
  const canShow = !!coins && (!!unlisted || view === "Mine");
  const shown = canShow
    ? coins.filter((coin) => isMine(coin) || (view !== "Mine" && isListed(coin))).sort(ORDERS[view === "Mine" || view === "To review" ? "Newest" : view])
    : [];
  return (
    <div className="flex flex-col gap-3">
      <section className="flex flex-wrap items-center justify-between gap-4 p-5 border border-[var(--border)] bg-[var(--surface)]">
        <div className="max-w-2xl">
          <h2 className="text-[20px] font-bold text-white">Coins that trade</h2>
          <p className="mt-1 text-[13px] leading-relaxed text-[var(--t2)]">
            Launch a coin and pair it with a boosted UP or DOWN trade. Its trading fees pay for the bets. A win buys the coin back and burns it.
            A loss costs only the fees that were saved.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setIsLaunching(true)}
          className="flex items-center gap-2 h-12 px-5 bg-[#4ECCA3] hover:bg-[#43B892] text-black text-[15px] font-bold cursor-pointer"
        >
          <Rocket className="w-4 h-4" />
          Launch a coin
        </button>
      </section>

      <div role="radiogroup" aria-label="Which coins" className="grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-1.5 max-w-3xl">
        {views.map(({ option, label }) => <Choice key={option} label={label} isSelected={view === option} onClick={() => setView(option)} />)}
      </div>

      {view === "To review" && unlisted ? (
        <ReviewList coins={newCoins} unlisted={unlisted} reviews={reviews} now={now} onOpen={onOpenCoin} />
      ) : shown.length > 0 ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((coin) => (
            <CoinCard
              key={coin.address}
              coin={coin} picture={pictureOf(coin.address, reviewFor(coin))} isUnlisted={!!unlisted?.has(coin.address)}
              marketPrice={marketPriceOf(coin)} now={now} onOpen={onOpenCoin}
            />
          ))}
        </div>
      ) : (
        <p role="status" className="p-10 text-center border border-[var(--border)] text-[13px] text-[var(--t2)]">
          {!canShow ? waitNote : view === "Mine" ? "You have no coins yet." : "No coins yet. Launch the first one."}
        </p>
      )}
    </div>
  );
};
