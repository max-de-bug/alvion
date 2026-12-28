"use client";

import React, { useState } from "react";
import { Loader2 } from "lucide-react";
import { Choice } from "../shared/Choice";
import type { CoinAction, ListedCoin } from "@/hooks/useLaunchpad";
import { formatCoins, formatUsd, readUsd } from "@/lib/format";
import { MIN_BUY_USDC, MIN_SALE_USDC, SLIPPAGE, coinsToNumber, formatFee, quoteBuy, quoteSell } from "@/lib/launchpad";
import { fromUnits, toUnits } from "@/lib/settlement";

const AMOUNTS = [5, 20, 100];
const SHARES = [25, 50, 100];

interface SwapPanelProps {
  coin: ListedCoin;
  isUnlisted: boolean;
  walletBalance: number;
  pending: CoinAction | null;
  isEngineOffline: boolean;
  isRegionBlocked: boolean;
  onBuy: (coin: ListedCoin, usdc: number) => Promise<boolean>;
  onSell: (coin: ListedCoin, coins: bigint) => Promise<boolean>;
  onDeposit: () => void;
}

export const SwapPanel: React.FC<SwapPanelProps> = ({ coin, isUnlisted, walletBalance, pending, isEngineOffline, isRegionBlocked, onBuy, onSell, onDeposit }) => {
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [text, setText] = useState("20");
  const [share, setShare] = useState(100);

  const usdc = readUsd(text);
  const isAmountValid = usdc !== null && usdc >= MIN_BUY_USDC && usdc <= 1_000_000;
  const coins = (coin.balance * BigInt(share)) / BigInt(100);
  const hasCoins = coin.balance > BigInt(0);
  const saleUsdc = fromUnits(quoteSell(coin, coins));
  // A sale's quote is what is left after the fee
  const feeUsdc = side === "buy" ? ((isAmountValid ? usdc : 0) * coin.feeBps) / 10_000 : (saleUsdc * coin.feeBps) / (10_000 - coin.feeBps);
  const needsUsdc = side === "buy" && isAmountValid && usdc > walletBalance;
  const findBlocker = () => {
    if (side === "sell") {
      if (!hasCoins) return `You have no ${coin.symbol} yet.`;
      if (share < 100 && saleUsdc < MIN_SALE_USDC) return `That is less than ${formatUsd(MIN_SALE_USDC)}. Sell all of them, or a larger part.`;
      return null;
    }
    if (isRegionBlocked) return "Alvion doesn't offer this in your country. You can still sell coins that you have.";
    if (isUnlisted) return "Alvion doesn't list this coin, so nobody can buy it here. You can still sell what you have.";
    if (isEngineOffline) return "Alvion can't be reached, so nothing can be bought. You can still sell: your wallet then pays a little ETH for gas.";
    return null;
  };
  const blocker = findBlocker();
  const canGo = !blocker && !pending && !needsUsdc && (side === "sell" || isAmountValid);

  return (
    <section aria-label="Buy or sell" className="flex flex-col gap-3 p-4 border border-[var(--border)] bg-[var(--surface)]">
      <div role="radiogroup" aria-label="Buy or sell" className="grid grid-cols-2 gap-1.5">
        <Choice label="Buy" isSelected={side === "buy"} onClick={() => setSide("buy")} />
        <Choice label="Sell" isSelected={side === "sell"} onClick={() => setSide("sell")} />
      </div>

      {side === "buy" ? (
        <>
          <label className={`flex items-center gap-1.5 h-11 px-3 border bg-[var(--bg)] cursor-text ${isAmountValid ? "border-[var(--border)] focus-within:border-[#4ECCA3]" : "border-[var(--warn)]"}`}>
            <span aria-hidden className="text-[16px] font-mono text-[var(--t3)]">$</span>
            <input
              aria-label="USDC to spend"
              inputMode="decimal"
              autoComplete="off"
              value={text}
              onChange={(e) => setText(e.target.value)}
              className="flex-1 min-w-0 bg-transparent outline-none text-[16px] font-semibold font-mono tabular-nums text-white"
            />
          </label>
          <div className="grid grid-cols-3 gap-1.5">
            {AMOUNTS.map((amount) => (
              <Choice key={amount} label={`$${amount}`} isSelected={usdc === amount} onClick={() => setText(String(amount))} />
            ))}
          </div>
          <p className="text-[13px] text-[var(--t2)]">
            {isAmountValid ? (
              <>You get about <strong className="text-white">{formatCoins(coinsToNumber(quoteBuy(coin, toUnits(usdc))))} {coin.symbol}</strong>.</>
            ) : (
              <span className="text-[var(--warn)]">Type an amount from ${MIN_BUY_USDC}, such as 2.50.</span>
            )}{" "}
            You have {formatUsd(walletBalance)}.
          </p>
        </>
      ) : (
        <>
          <div role="radiogroup" aria-label="How much to sell" className="grid grid-cols-3 gap-1.5">
            {SHARES.map((option) => (
              <Choice key={option} label={option === 100 ? "All" : `${option}%`} isSelected={share === option} onClick={() => setShare(option)} />
            ))}
          </div>
          {hasCoins && (
            <p className="text-[13px] text-[var(--t2)]">
              {formatCoins(coinsToNumber(coins))} {coin.symbol} for about <strong className="text-white">{formatUsd(saleUsdc)}</strong>.
            </p>
          )}
        </>
      )}

      {needsUsdc ? (
        <button type="button" onClick={onDeposit} className="h-12 bg-[#4ECCA3] hover:bg-[#43B892] text-black text-[15px] font-bold cursor-pointer">
          Add USDC
        </button>
      ) : (
        <button
          type="button"
          disabled={!canGo}
          onClick={() => void (side === "buy" ? onBuy(coin, usdc!) : onSell(coin, coins))}
          className={`flex items-center justify-center gap-2 h-12 text-black text-[15px] font-bold transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
            side === "buy" ? "bg-[#4ECCA3] hover:bg-[#43B892]" : "bg-[#EB4D5C] hover:bg-[#D94352]"
          }`}
        >
          {pending === side && <Loader2 className="w-4 h-4 animate-spin" />}
          {side === "buy" ? `Buy ${coin.symbol}` : `Sell ${coin.symbol}`}
        </button>
      )}
      {blocker && <p role="status" className="text-[13px] text-[var(--warn)]">{blocker}</p>}
      <p className="text-[12px] text-[var(--t3)]">
        {formatFee(coin.feeBps)} fee{feeUsdc > 0 && ` (${formatUsd(feeUsdc)})`}, included above. If the price moves more than {SLIPPAGE * 100}% before it
        goes through, nothing happens.
      </p>
    </section>
  );
};
