"use client";

import React, { useRef } from "react";
import { formatUsd } from "@/lib/format";
import { ALVION_SHARE, CREATOR_SHARE, MAX_FEE_BPS, MIN_FEE_BPS, MIN_STAKE_USDC, TRADE_SHARE, formatFee } from "@/lib/launchpad";

const STEP_BPS = 10;
const MARKS_BPS = [100, 150, 200, 250, 300];

/** Where the middle of the slider's handle is at a fee. The handle is 20px wide, and never leaves the slider. */
const middleOf = (feeBps: number) => `calc(10px + ${(feeBps - MIN_FEE_BPS) / (MAX_FEE_BPS - MIN_FEE_BPS)} * (100% - 20px))`;
const wholeUsd = (value: number) => formatUsd(Math.round(value)).replace(".00", "");

interface FeePickerProps {
  feeBps: number;
  /** Half of the fee is for the coin's bets. Without a trade, it buys the coin back. */
  isPaired: boolean;
  onChange: (feeBps: number) => void;
}

/** Lets a coin's creator set its fee, and shows what it brings and what it costs. */
export const FeePicker: React.FC<FeePickerProps> = ({ feeBps, isPaired, onChange }) => {
  const slider = useRef<HTMLInputElement>(null);
  const fee = feeBps / 10_000;
  const parts = [
    { label: isPaired ? "The coin's bets" : "Buying it back", share: TRADE_SHARE, color: "border-[#4ECCA3]" },
    { label: "You", share: CREATOR_SHARE, color: "border-[#4ECCA3]/50" },
    { label: "Alvion", share: ALVION_SHARE, color: "border-[var(--t3)]" },
  ];
  return (
    <>
      <p className="text-[13px] text-[var(--t2)]">Everybody pays this fee when they buy or sell your coin. You can&apos;t change it later.</p>

      <div>
        {/* The fee, above the handle. It stops at the ends of the slider: it is 56px wide */}
        <div aria-hidden className="relative h-9">
          <span
            className="absolute w-14 -translate-x-1/2 bg-[#4ECCA3] text-center text-[16px] leading-8 font-bold font-mono tabular-nums text-black"
            style={{ left: `clamp(28px, ${middleOf(feeBps)}, 100% - 28px)` }}
          >
            {(fee * 100).toFixed(1)}%
          </span>
        </div>
        <input
          ref={slider}
          type="range"
          aria-label="Trading fee"
          aria-valuetext={formatFee(feeBps)}
          min={MIN_FEE_BPS}
          max={MAX_FEE_BPS}
          step={STEP_BPS}
          value={feeBps}
          onChange={(e) => onChange(Number(e.target.value))}
          className="slider"
          style={{ "--filled": middleOf(feeBps) } as React.CSSProperties}
        />
        {/* Shortcuts. Then the slider has the focus, so that the arrow keys go on from there */}
        <div className="relative h-6 text-[12px] font-mono tabular-nums">
          {MARKS_BPS.map((mark) => (
            <button
              key={mark}
              type="button"
              tabIndex={-1}
              onClick={() => {
                onChange(mark);
                slider.current?.focus();
              }}
              className={`absolute h-6 -translate-x-1/2 cursor-pointer hover:text-white ${mark === feeBps ? "text-white" : "text-[var(--t2)]"}`}
              style={{ left: middleOf(mark) }}
            >
              {formatFee(mark)}
            </button>
          ))}
        </div>
        <div className="flex justify-between text-[12px] text-[var(--t2)]">
          <span>Cheaper for buyers</span>
          <span>{isPaired ? "More bets" : "More buying back"}</span>
        </div>
      </div>

      <div className="pt-3 border-t border-[var(--border)]">
        <p className="flex justify-between text-[12px] text-[var(--t2)]">
          From every $1,000 of trading
          <span className="font-mono tabular-nums text-white">{formatUsd(1_000 * fee)}</span>
        </p>
        <dl className="flex gap-0.5 mt-2">
          {parts.map(({ label, share, color }) => (
            <div key={label} className={`pt-1.5 border-t-8 ${color}`} style={{ flex: share }}>
              <dt className="text-[12px] text-[var(--t2)]">{label}</dt>
              <dd className="text-[15px] font-semibold font-mono tabular-nums text-white">{formatUsd(1_000 * fee * share)}</dd>
            </div>
          ))}
        </dl>
      </div>

      <dl className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-px border border-[var(--border)] bg-[var(--border)]">
        {isPaired && (
          <Effect label={`The fees pay for another $${MIN_STAKE_USDC} bet after every`} value={`${wholeUsd(MIN_STAKE_USDC / (fee * TRADE_SHARE))} of trading`} />
        )}
        <Effect label="Buying for $100 and selling again costs" value={`${formatUsd(100 * (1 - (1 - fee) ** 2))} in fees`} />
      </dl>
    </>
  );
};

const Effect = ({ label, value }: { label: string; value: string }) => (
  <div className="p-3 bg-[var(--surface)]">
    <dt className="text-[12px] text-[var(--t2)]">{label}</dt>
    <dd className="text-[14px] font-semibold tabular-nums text-white">{value}</dd>
  </div>
);
