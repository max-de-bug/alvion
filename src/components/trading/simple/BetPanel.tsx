"use client";

import React, { useId, useState } from "react";
import { ArrowDown, ArrowUp, Loader2, TriangleAlert } from "lucide-react";
import { formatPercent, formatUsd, readUsd } from "@/lib/format";
import { MIN_BET_USDC, PRICE_DELAY_SECONDS, PROFIT_FEE, lossMove, maxPayback, maxWinMove } from "@/lib/settlement";
import type { Market } from "@/hooks/useTrading";

interface BetPanelProps {
  market: Market | undefined;
  bets: number[];
  bet: number;
  onBetChange: (bet: number) => void;
  leverages: number[];
  leverage: number;
  onLeverageChange: (leverage: number) => void;
  walletBalance: number;
  /** The vault's money that no open trade needs. */
  vaultRoomUsdc: number;
  pendingSide: "up" | "down" | null;
  onPlace: (isLong: boolean) => void;
  isEngineOffline: boolean;
  isRegionBlocked: boolean;
  onDeposit: () => void;
}

/** The most a bet can win after the fee. The vault sets it aside when the trade opens. */
const reserveFor = (bet: number) => maxPayback(bet) - bet;

/** $5 instead of $5.00, but $2.50. */
const shortUsd = (value: number) => formatUsd(value).replace(".00", "");

/** Steps 2 to 4: how much, how strong, and up or down. */
export const BetPanel = React.memo<BetPanelProps>(function BetPanel({
  market,
  bets,
  bet,
  onBetChange,
  leverages,
  leverage,
  onLeverageChange,
  walletBalance,
  vaultRoomUsdc,
  pendingSide,
  onPlace,
  isEngineOffline,
  isRegionBlocked,
  onDeposit,
}) {
  const symbol = market?.symbol ?? "";
  const betHintId = useId();
  // The text of the bet's field while someone types in it. Null shows the bet itself
  const [draft, setDraft] = useState<string | null>(null);
  const typedBet = draft === null ? bet : readUsd(draft);
  // An amount that the market doesn't take comes back as another bet. Nothing can be placed until the two agree
  const isBetValid = typedBet === bet;

  // Why the buttons can't be used right now, most important first
  const blocker = isRegionBlocked
    ? "Alvion doesn't take new trades in your country. You can still close trades and withdraw."
    : isEngineOffline
      ? "Alvion can't be reached, so no new trades can start. Open trades can still be closed."
      : !market?.isActive
        ? `${symbol} is paused for new trades. Open trades in it can still be closed.`
        : !market.price
          ? "Waiting for the price..."
          : !isBetValid || walletBalance < bet
            ? null // Shown under the bet's field, or with a button to add USDC
            : reserveFor(bet) > vaultRoomUsdc
              ? "The vault can't cover a bet this big right now. Pick a smaller one."
              : null;
  const needsUsdc = !blocker && isBetValid && walletBalance < bet;
  const canPlace = !blocker && isBetValid && !needsUsdc && !pendingSide;

  return (
    <section aria-label="New trade" className="flex flex-col gap-4 p-4 border border-[var(--border)] bg-[var(--surface)]">
      <div>
        <h2 className="text-[12px] font-semibold uppercase tracking-wider text-[var(--t3)] mb-2">How much?</h2>
        <div role="radiogroup" aria-label="Bet" className="grid grid-cols-3 gap-1.5">
          {bets.map((option) => (
            <Choice
              key={option}
              label={shortUsd(option)}
              isSelected={option === typedBet}
              isDisabled={reserveFor(option) > vaultRoomUsdc && !isEngineOffline}
              title={reserveFor(option) > vaultRoomUsdc ? "The vault can't cover a bet this big right now" : undefined}
              onClick={() => {
                setDraft(null);
                onBetChange(option);
              }}
            />
          ))}
        </div>
        <BetField
          text={draft ?? bet.toFixed(2).replace(".00", "")}
          isSelected={isBetValid && !bets.includes(bet)}
          isInvalid={!isBetValid}
          hintId={betHintId}
          onType={(text) => {
            setDraft(text);
            const amount = readUsd(text);
            if (amount !== null) onBetChange(amount);
          }}
          onLeave={() => {
            if (isBetValid) setDraft(null);
          }}
        />
        {isBetValid ? (
          <p id={betHintId} className="mt-1.5 text-[12px] text-[var(--t3)]">
            You have <span className="font-mono tabular-nums text-[var(--t2)]">{formatUsd(walletBalance)}</span>
          </p>
        ) : (
          <p id={betHintId} role="status" className="mt-1.5 text-[12px] text-[var(--warn)]">
            Type an amount from {shortUsd(MIN_BET_USDC)} to {shortUsd(market?.maxBetUsdc ?? MIN_BET_USDC)}, such as 2.50.
          </p>
        )}
      </div>

      <div>
        <h2 className="text-[12px] font-semibold uppercase tracking-wider text-[var(--t3)] mb-2">Boost</h2>
        <div role="radiogroup" aria-label="Boost" className="grid grid-cols-4 gap-1.5">
          {leverages.map((option) => (
            <Choice
              key={option}
              label={`${option}x`}
              isSelected={option === leverage}
              onClick={() => onLeverageChange(option)}
            />
          ))}
        </div>
      </div>

      <p className="text-[13px] leading-relaxed text-[var(--t2)]">
        If {symbol} goes your way by <strong className="text-[#4ECCA3]">{formatPercent(maxWinMove(leverage))}</strong>,
        you get{" "}
        <strong className="text-[#4ECCA3]">{isBetValid ? formatUsd(maxPayback(bet)) : `${maxPayback(1)} times your bet`}</strong>{" "}
        back. If it goes the other way by{" "}
        <strong className="text-[var(--fixed-red)]">{formatPercent(lossMove(leverage))}</strong>, you lose your{" "}
        <strong className="text-[var(--fixed-red)]">{isBetValid ? formatUsd(bet) : "whole bet"}</strong>.
      </p>

      <div className="grid grid-cols-2 gap-2">
        <SideButton isLong label="UP" hint="price goes up" isPending={pendingSide === "up"} isDisabled={!canPlace} onClick={onPlace} />
        <SideButton isLong={false} label="DOWN" hint="price goes down" isPending={pendingSide === "down"} isDisabled={!canPlace} onClick={onPlace} />
      </div>

      {pendingSide && (
        <p role="status" className="text-[12px] text-[var(--t2)]">
          Setting your price. It is the price of a few seconds from now, which nobody knows yet.
        </p>
      )}
      {blocker && (
        <p role="status" className="text-[13px] text-[var(--warn)]">
          {blocker}
        </p>
      )}
      {needsUsdc && (
        <div className="flex items-center justify-between gap-3 text-[13px] text-[var(--warn)]">
          <span>Add USDC to your wallet to play.</span>
          <button
            type="button"
            onClick={onDeposit}
            className="shrink-0 px-3 py-1.5 bg-[#4ECCA3] hover:bg-[#43B892] text-black text-[12px] font-semibold cursor-pointer"
          >
            Add USDC
          </button>
        </div>
      )}

      <div className="flex gap-2 p-3 border border-[var(--warn)]/30 bg-[var(--warn-soft)] text-[12px] leading-relaxed text-[var(--t2)]">
        <TriangleAlert className="w-4 h-4 shrink-0 mt-0.5 text-[var(--warn)]" />
        <span>
          Very risky. At {leverage}x a move of {formatPercent(lossMove(leverage))} against you loses your whole bet
          {leverage >= 100 ? ", often within seconds" : ""}. Only bet what you can afford to lose. Alvion keeps {PROFIT_FEE * 100}% of a win and nothing of a
          loss. Your price is set about {PRICE_DELAY_SECONDS + 1} seconds after you tap.
        </span>
      </div>
    </section>
  );
});

function Choice({
  label,
  isSelected,
  isDisabled = false,
  title,
  onClick,
}: {
  label: string;
  isSelected: boolean;
  isDisabled?: boolean;
  title?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={isSelected}
      disabled={isDisabled}
      title={title}
      onClick={onClick}
      className={`h-10 text-[14px] font-semibold font-mono tabular-nums border transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-35 ${
        isSelected
          ? "border-[#4ECCA3] bg-[#4ECCA3]/15 text-white"
          : "border-[var(--border)] bg-[var(--surface-3)] text-[var(--t2)] hover:text-white hover:bg-[var(--hover)]"
      }`}
    >
      {label}
    </button>
  );
}

/** The bet as text, so that any amount can be typed. */
function BetField({
  text,
  isSelected,
  isInvalid,
  hintId,
  onType,
  onLeave,
}: {
  text: string;
  /** The bet is an amount that has no button. */
  isSelected: boolean;
  isInvalid: boolean;
  hintId: string;
  onType: (text: string) => void;
  onLeave: () => void;
}) {
  return (
    <label
      className={`mt-1.5 flex items-center gap-1.5 h-10 px-3 border bg-[var(--bg)] transition-colors cursor-text ${
        isInvalid
          ? "border-[var(--warn)]"
          : isSelected
            ? "border-[#4ECCA3]"
            : "border-[var(--border)] focus-within:border-[#4ECCA3]/60"
      }`}
    >
      <span aria-hidden="true" className="text-[16px] font-mono text-[var(--t3)]">
        $
      </span>
      {/* 16px, because iPhones zoom in on a field with smaller text */}
      <input
        inputMode="decimal"
        enterKeyHint="done"
        autoComplete="off"
        value={text}
        aria-invalid={isInvalid}
        aria-describedby={hintId}
        onChange={(e) => onType(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={onLeave}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        className="flex-1 min-w-0 bg-transparent outline-none text-[16px] font-semibold font-mono tabular-nums text-white"
      />
      <span className="shrink-0 text-[12px] text-[var(--t2)]">or type an amount</span>
    </label>
  );
}

function SideButton({
  isLong,
  label,
  hint,
  isPending,
  isDisabled,
  onClick,
}: {
  isLong: boolean;
  label: string;
  hint: string;
  isPending: boolean;
  isDisabled: boolean;
  onClick: (isLong: boolean) => void;
}) {
  const Arrow = isLong ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      disabled={isDisabled}
      onClick={() => onClick(isLong)}
      className={`flex flex-col items-center justify-center gap-0.5 h-[84px] text-black transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
        isLong ? "bg-[#4ECCA3] hover:bg-[#43B892]" : "bg-[#EB4D5C] hover:bg-[#D94352]"
      }`}
    >
      <span className="flex items-center gap-1.5 text-[22px] font-extrabold tracking-wide">
        {isPending ? <Loader2 className="w-6 h-6 animate-spin" /> : <Arrow className="w-6 h-6 stroke-[3]" />}
        {label}
      </span>
      <span className="text-[11px] font-semibold opacity-75">{isPending ? "setting your price..." : hint}</span>
    </button>
  );
}
