"use client";

import React from "react";
import { MarketIcon } from "../shared/MarketIcon";
import { formatPrice } from "@/lib/format";
import { marketName } from "@/lib/markets";
import type { Market } from "@/hooks/useTrading";

interface CoinPickerProps {
  markets: Market[];
  selected: string | undefined;
  onSelect: (symbol: string) => void;
}

/** Step 1: the coin. Each shows the price that trades in it open and close at. */
export const CoinPicker = React.memo<CoinPickerProps>(function CoinPicker({ markets, selected, onSelect }) {
  return (
    <div role="radiogroup" aria-label="Coin" className="flex gap-2 overflow-x-auto pb-1">
      {markets.map((market) => {
        const isSelected = market.symbol === selected;
        return (
          <button
            key={market.symbol}
            type="button"
            role="radio"
            aria-checked={isSelected}
            aria-label={marketName(market.symbol)}
            onClick={() => onSelect(market.symbol)}
            className={`flex items-center gap-2.5 shrink-0 pl-2.5 pr-3.5 py-2 border transition-colors cursor-pointer ${
              isSelected
                ? "border-[#4ECCA3] bg-[#4ECCA3]/10"
                : "border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)]"
            }`}
          >
            <MarketIcon symbol={market.symbol} size={28} />
            <span className="flex flex-col items-start leading-tight">
              <span className="text-[14px] font-bold text-white">{market.symbol}</span>
              <span className="text-[12px] font-mono tabular-nums text-[var(--t2)]">
                {formatPrice(market.price, market.priceDecimals)}
              </span>
            </span>
            {!market.isActive && <span className="text-[11px] font-semibold text-[var(--warn)]">paused</span>}
          </button>
        );
      })}
    </div>
  );
});
