"use client";

import React from "react";
import { MessageSquareText, ShieldCheck } from "lucide-react";
import { AlvionBirdLogo } from "@/components/brand/AlvionBirdLogo";
import type { ActiveTab } from "@/stores/useTradingStore";

interface TradingFooterProps {
  onOpenTab: (tab: ActiveTab) => void;
  hasLaunchpad: boolean;
  /** The chain that trades settle on. */
  settlementName: string;
}

export const TradingFooter = React.memo<TradingFooterProps>(function TradingFooter({
  onOpenTab,
  hasLaunchpad,
  settlementName,
}) {
  // On a phone these are the only way between the pages
  const links: [ActiveTab, string][] = [["trade", "Trade"], ["launchpad", "Launchpad"], ["vault", "Vault"], ["docs", "How it works"]];
  return (
    <footer
      role="contentinfo"
      className="flex items-center justify-between gap-4 mx-3 mb-3 px-5 py-3 rounded-none border border-[var(--border)] bg-[var(--surface)] text-[var(--t1)] select-none"
    >
      {/* Left: Brand & chain */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <AlvionBirdLogo size={18} variant="light" className="opacity-90" />
          <span className="text-[12px] font-semibold tracking-[-0.01em] text-[var(--t1)]">
            © 2026 Alvion
          </span>
        </div>

        <span className="text-[var(--border-strong)]">|</span>

        {/* Chain & Settlement Engine */}
        <div className="hidden md:flex items-center gap-1.5 text-[11px] text-[var(--t3)] font-mono">
          <ShieldCheck className="w-3.5 h-3.5 text-[var(--fixed-green)]" />
          <span>{settlementName}</span>
        </div>

        {links.filter(([tab]) => tab !== "launchpad" || hasLaunchpad).map(([tab, label]) => (
          <React.Fragment key={tab}>
            <span className="hidden md:inline text-[var(--border-strong)]">|</span>
            <button
              type="button"
              onClick={() => onOpenTab(tab)}
              className="text-[11px] font-mono text-[var(--t3)] hover:text-[#4ECCA3] transition-colors cursor-pointer"
            >
              {label}
            </button>
          </React.Fragment>
        ))}
      </div>

      {/* Right: Quick Links */}
      <div className="flex items-center gap-2">
        <a
          href="mailto:support@alvion.exchange"
          title="Contact & Feedback"
          className="grid size-[28px] place-items-center rounded-none text-[var(--t3)] hover:text-[var(--t1)] hover:bg-[var(--hover)] transition-colors cursor-pointer"
        >
          <MessageSquareText className="w-3.5 h-3.5" />
        </a>
      </div>
    </footer>
  );
});
