"use client";

import React, { useSyncExternalStore } from "react";
import NumberFlow from "@number-flow/react";
import { ArrowDown, ArrowUp, Loader2 } from "lucide-react";
import { MarketIcon } from "../shared/MarketIcon";
import { formatPrice, formatUsd } from "@/lib/format";
import {
  FORCE_CLOSE_DELAY_SECONDS, LIQUIDATION_LOSS, MAX_PROFIT_MULTIPLE, PROFIT_FEE, liquidationPrice, maxWinPrice, tradeResult,
  type OpenTrade,
} from "@/lib/settlement";
import type { TradeAction } from "@/hooks/useTrading";

interface TradeCardProps {
  trade: OpenTrade;
  /** The market's price now. Undefined while it isn't known. */
  price: number | undefined;
  priceDecimals: number;
  action: TradeAction | undefined;
  isEngineOffline: boolean;
  /** How far the chain's clock is ahead of this device's. The contract counts the 5 minutes by the chain's. */
  chainAheadMs: number;
  onTakeOut: (trade: OpenTrade) => void;
  onAskToClose: (trade: OpenTrade) => void;
  onCloseMyself: (trade: OpenTrade) => void;
}

/** The largest win, after the fee, as a multiple of the stake. */
const MAX_WIN_MULTIPLE = MAX_PROFIT_MULTIPLE * (1 - PROFIT_FEE);

/**
 * Where the result is between losing the stake (0%) and the largest win (100%). Losses and wins have halves of
 * their own, because a trade can win far more than it can lose.
 */
function progress(pnlUsdc: number, marginUsdc: number) {
  const share = pnlUsdc / marginUsdc;
  const position = share < 0 ? 50 * (1 + share / LIQUIDATION_LOSS) : 50 + (50 * share) / MAX_WIN_MULTIPLE;
  return Math.min(100, Math.max(0, position));
}

// One clock for every countdown on the page, which ticks only while something shows one
let now = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  now = Date.now();
  timer ??= setInterval(() => {
    now = Date.now();
    listeners.forEach((notify) => notify());
  }, 1000);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}
const useNow = () => useSyncExternalStore(subscribe, () => now, () => 0);

const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** An open trade: how it stands, and the way out. */
export const TradeCard = React.memo<TradeCardProps>(function TradeCard({
  trade,
  price,
  priceDecimals,
  action,
  isEngineOffline,
  chainAheadMs,
  onTakeOut,
  onAskToClose,
  onCloseMyself,
}) {
  const hasEntryPrice = trade.entryPrice > 0;
  const result = price && hasEntryPrice ? tradeResult(trade, price) : null;
  const isWinning = (result?.pnlUsdc ?? 0) >= 0;
  const Arrow = trade.isLong ? ArrowUp : ArrowDown;
  const color = isWinning ? "text-[#4ECCA3]" : "text-[var(--fixed-red)]";

  return (
    <article className="flex flex-col gap-3 p-4 border border-[var(--border)] bg-[var(--surface)]">
      <header className="flex items-center gap-2.5">
        <MarketIcon symbol={trade.market} size={24} />
        <span className="text-[14px] font-bold text-white">{trade.market}</span>
        <span
          className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[11px] font-bold ${
            trade.isLong ? "bg-[#4ECCA3]/15 text-[#4ECCA3]" : "bg-[#EB4D5C]/15 text-[#EB4D5C]"
          }`}
        >
          <Arrow className="w-3 h-3 stroke-[3]" />
          {trade.isLong ? "UP" : "DOWN"}
        </span>
        <span className="ml-auto text-[12px] font-mono tabular-nums text-[var(--t2)]">
          {formatUsd(trade.marginUsdc)} × {trade.leverage}x
        </span>
      </header>

      <div>
        <div className={`text-[30px] leading-none font-bold font-mono tabular-nums ${color}`}>
          {result ? (
            <NumberFlow
              value={result.pnlUsdc}
              locales="en-US"
              format={{ style: "currency", currency: "USD", signDisplay: "exceptZero", minimumFractionDigits: 2, maximumFractionDigits: 2 }}
            />
          ) : (
            "—"
          )}
        </div>
        <p className="mt-1.5 text-[12px] text-[var(--t2)]">
          {result ? <>Take it out now and you get {formatUsd(result.paybackUsdc)} back</> : hasEntryPrice ? "Waiting for the price..." : "You're in. Setting your price..."}
        </p>
      </div>

      <div aria-hidden className="flex flex-col gap-1">
        <div className="relative h-2 bg-[var(--surface-3)]">
          <div className="absolute inset-y-0 left-0 w-1/2 bg-gradient-to-r from-[#EB4D5C]/40 to-transparent" />
          <div className="absolute inset-y-0 right-0 w-1/2 bg-gradient-to-l from-[#4ECCA3]/40 to-transparent" />
          <div className="absolute inset-y-[-3px] left-1/2 w-px bg-[var(--border-strong)]" />
          {result && (
            <div
              className="absolute top-1/2 w-3 h-3 -translate-x-1/2 -translate-y-1/2 bg-white transition-[left] duration-500"
              style={{ left: `${progress(result.pnlUsdc, trade.marginUsdc)}%` }}
            />
          )}
        </div>
        <div className="flex justify-between text-[11px] font-mono tabular-nums text-[var(--t3)]">
          <span>lose all at {formatPrice(hasEntryPrice ? liquidationPrice(trade) : undefined, priceDecimals)}</span>
          <span>win {MAX_PROFIT_MULTIPLE}x at {formatPrice(hasEntryPrice ? maxWinPrice(trade) : undefined, priceDecimals)}</span>
        </div>
      </div>

      <p className="text-[12px] text-[var(--t3)] font-mono tabular-nums">
        In at {formatPrice(hasEntryPrice ? trade.entryPrice : undefined, priceDecimals)} · now {formatPrice(price, priceDecimals)}
      </p>

      <WayOut
        trade={trade}
        action={action}
        isEngineOffline={isEngineOffline}
        chainAheadMs={chainAheadMs}
        onTakeOut={onTakeOut}
        onAskToClose={onAskToClose}
        onCloseMyself={onCloseMyself}
      />
    </article>
  );
});

/** Through Alvion while it runs. Without it: ask the contract, then close the trade yourself 5 minutes later. */
function WayOut({
  trade,
  action,
  isEngineOffline,
  chainAheadMs,
  onTakeOut,
  onAskToClose,
  onCloseMyself,
}: Omit<TradeCardProps, "price" | "priceDecimals">) {
  // While Alvion closes it, the contract has the request too. The button stays until the result is there
  if (trade.exitAt > 0 && action !== "closing") {
    return (
      <AskedToClose
        trade={trade}
        action={action}
        isEngineOffline={isEngineOffline}
        chainAheadMs={chainAheadMs}
        onCloseMyself={onCloseMyself}
      />
    );
  }
  if (isEngineOffline) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-[12px] leading-relaxed text-[var(--warn)]">
          Alvion can&apos;t be reached. Ask the contract itself to close this trade. Your wallet pays a little ETH for
          gas.
        </p>
        <ActionButton isBusy={action === "asking"} busyLabel="Asking..." onClick={() => onAskToClose(trade)}>
          Ask the contract to close
        </ActionButton>
      </div>
    );
  }
  return (
    <ActionButton isBusy={action === "closing"} busyLabel="Setting your price..." onClick={() => onTakeOut(trade)}>
      Take my money out
    </ActionButton>
  );
}

function AskedToClose({
  trade,
  action,
  isEngineOffline,
  chainAheadMs,
  onCloseMyself,
}: Pick<TradeCardProps, "trade" | "action" | "isEngineOffline" | "chainAheadMs" | "onCloseMyself">) {
  const deviceNow = useNow();
  const now = deviceNow > 0 ? deviceNow + chainAheadMs : 0;
  const mayCloseAt = trade.exitAt + FORCE_CLOSE_DELAY_SECONDS * 1000;
  if (now >= mayCloseAt) {
    return (
      <ActionButton isBusy={action === "forcing"} busyLabel="Closing..." onClick={() => onCloseMyself(trade)}>
        Close it myself
      </ActionButton>
    );
  }
  const seconds = Math.max(0, Math.ceil((mayCloseAt - now) / 1000));
  const wait = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return (
    <p role="status" className="text-[12px] leading-relaxed text-[var(--t2)]">
      You asked to close this trade at {time(trade.exitAt)}.{" "}
      {isEngineOffline ? "Alvion can't be reached right now. " : "Alvion closes it in a moment. "}
      {now > 0 && <>If it doesn&apos;t, you can close it yourself in {wait}.</>}
    </p>
  );
}

function ActionButton({
  isBusy,
  busyLabel,
  onClick,
  children,
}: {
  isBusy: boolean;
  busyLabel: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={isBusy}
      onClick={onClick}
      className="flex items-center justify-center gap-2 h-11 border border-[var(--border-strong)] bg-[var(--surface-3)] hover:bg-[var(--hover)] text-[14px] font-semibold text-white transition-colors cursor-pointer disabled:cursor-wait disabled:opacity-70"
    >
      {isBusy && <Loader2 className="w-4 h-4 animate-spin" />}
      {isBusy ? busyLabel : children}
    </button>
  );
}
