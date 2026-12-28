"use client";

import React from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { Pairing } from "@/lib/launchpad";

/** What a coin trades: "BTC UP 100x". */
export const PairingBadge: React.FC<{ pairing: Pairing | null }> = ({ pairing }) => {
  if (!pairing) return <span className="px-1.5 py-0.5 text-[11px] font-bold bg-[var(--surface-3)] text-[var(--t2)]">no trade</span>;
  const Arrow = pairing.isLong ? ArrowUp : ArrowDown;
  return (
    <span
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-bold ${
        pairing.isLong ? "bg-[#4ECCA3]/15 text-[#4ECCA3]" : "bg-[#EB4D5C]/15 text-[#EB4D5C]"
      }`}
    >
      {pairing.market}
      <Arrow aria-hidden className="w-3 h-3 stroke-[3]" />
      {pairing.isLong ? "UP" : "DOWN"} {pairing.leverage}x
    </span>
  );
};
