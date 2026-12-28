"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronDown, Plus, Wallet, X } from "lucide-react";
import { AlvionBirdLogo } from "@/components/brand/AlvionBirdLogo";
import type { ActiveTab } from "@/stores/useTradingStore";
import type { SettlementConfig } from "@/lib/settlement";
import { formatUsd } from "@/lib/format";

const NAV_TABS: [ActiveTab, string][] = [
  ["trade", "Trade"],
  ["launchpad", "Launchpad"],
  ["vault", "Vault"],
  ["docs", "How it works"],
];

const INK_MAINNET = 57073;

function environmentNotice(settlement: SettlementConfig): string {
  if (settlement.chainId === INK_MAINNET) return "Real money: you can lose everything you bet";
  return `${settlement.chainName}: test money without real value`;
}

interface TradingHeaderProps {
  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab) => void;
  settlement: SettlementConfig;
  walletBalance: number;
  alias: string;
  onOpenAccount: (tab: "deposit" | "account") => void;
}

export const TradingHeader = React.memo<TradingHeaderProps>(function TradingHeader({
  activeTab,
  setActiveTab,
  settlement,
  walletBalance,
  alias,
  onOpenAccount,
}) {
  const [showWarning, setShowWarning] = useState(true);
  const [isScrolled, setIsScrolled] = useState(false);

  useEffect(() => {
    const handleScroll = () => {
      const scrolled = window.scrollY > 8;
      setIsScrolled((prev) => (prev !== scrolled ? scrolled : prev));
    };
    handleScroll();
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  return (
    <div className="w-full flex flex-col">
      {/* Real or test money. It scrolls away with the page */}
      {showWarning && (
        <div
          role="status"
          className="relative z-10 flex items-center justify-center gap-2 border-b border-[var(--border)] bg-[var(--warn-soft)] px-10 py-[6px]"
        >
          <span className="text-[12px] font-semibold tracking-[0.02em] text-[var(--warn)]">{environmentNotice(settlement)}</span>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setShowWarning(false)}
            className="absolute right-2 grid size-[24px] cursor-pointer place-items-center text-[var(--warn)] transition-colors hover:bg-[var(--hover)] focus-visible:outline-none"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <header
        role="banner"
        className={`sticky top-0 z-[60] flex items-center justify-between gap-[14px] px-[12px] sm:px-[20px] h-[var(--header-h)] border-b transition-[background-color,border-color,box-shadow] duration-200 ${
          isScrolled
            ? "bg-[#0a0a0c]/98 border-[#232e34] shadow-lg shadow-black/50 backdrop-blur-md"
            : "bg-[rgba(10,10,12,0.85)] border-[var(--border)] backdrop-blur-md"
        }`}
      >
        <div className="flex items-center gap-[16px] min-w-0">
          <Link
            href="/"
            aria-label="Alvion home"
            className="flex items-center gap-2.5 shrink-0 font-semibold tracking-[-0.01em] text-[var(--t1)] group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--fixed-green)]"
          >
            <AlvionBirdLogo size={28} variant="light" className="transition-transform duration-300 group-hover:scale-110" />
            <span className="hidden sm:inline text-[16px] font-bold tracking-[-0.015em] text-white group-hover:text-[#4ECCA3] transition-colors">
              ALVION
            </span>
          </Link>

          <nav aria-label="Primary" className="hidden md:flex items-center gap-[2px] p-[3px] bg-[var(--surface-3)]">
            {NAV_TABS.filter(([tab]) => tab !== "launchpad" || settlement.launchpad).map(([tab, label]) => (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveTab(tab)}
                aria-current={activeTab === tab ? "page" : undefined}
                className={`inline-flex items-center px-[14px] py-[6px] text-[13px] tracking-[-0.005em] transition-colors cursor-pointer ${
                  activeTab === tab
                    ? "bg-[var(--surface)] text-[var(--t1)] font-semibold shadow-[0_1px_3px_rgba(0,0,0,.25)]"
                    : "text-[var(--t2)] hover:text-[var(--t1)] font-normal"
                }`}
              >
                {label}
              </button>
            ))}
          </nav>
        </div>

        <div className="flex items-center gap-[8px] min-w-0">
          <div
            className="flex items-center gap-1.5 h-[var(--header-ctl-h)] px-3 bg-[var(--surface-3)] border border-[var(--border)] text-[13px] font-mono tabular-nums text-white"
            title="USDC in your wallet"
          >
            <Wallet className="w-3.5 h-3.5 text-[var(--t3)]" />
            {formatUsd(walletBalance)}
          </div>

          <button
            type="button"
            onClick={() => onOpenAccount("deposit")}
            className="flex items-center gap-1.5 h-[var(--header-ctl-h)] px-3.5 bg-[#4ECCA3] hover:bg-[#43B892] text-black font-semibold text-[11.5px] uppercase tracking-wider transition-colors cursor-pointer shrink-0"
            title="Add USDC"
          >
            <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
            <span className="hidden sm:inline">Add USDC</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenAccount("account")}
            className="flex items-center gap-2 h-[var(--header-ctl-h)] px-2.5 bg-[var(--surface-3)] hover:bg-[var(--hover)] border border-[var(--border)] text-xs font-mono text-white transition-colors cursor-pointer shrink-0"
            title="Your wallet: address, key and withdrawals"
          >
            <div className="w-5 h-5 bg-[#1A252B] border border-[#2A3740] flex items-center justify-center font-mono font-bold text-[10px] text-[#4ECCA3]">
              {alias.slice(-2)}
            </div>
            <span className="hidden md:inline font-medium text-[11.5px]">{alias}</span>
            <ChevronDown className="w-3.5 h-3.5 text-[#728087]" />
          </button>
        </div>
      </header>
    </div>
  );
});
