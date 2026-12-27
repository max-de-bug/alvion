"use client";

import React from "react";
import { ArrowLeft, ShieldAlert, ShieldCheck } from "lucide-react";
import type { VaultState } from "@/hooks/useVaultState";
import type { SettlementConfig } from "@/lib/settlement";
import { formatUsd } from "@/lib/format";

interface VaultTabProps {
  settlement: SettlementConfig;
  vault: VaultState | undefined;
  /** True if the last attempt to read the contract failed. */
  isUnavailable: boolean;
  onBackToTrade: () => void;
}

const Stat = ({ label, value, hint }: { label: string; value: string; hint: string }) => (
  <div className="bg-[#141B1F] border border-[#212D33] p-4" title={hint}>
    <div className="text-xs text-[#8C9DA6]">{label}</div>
    <div className="text-lg font-mono font-semibold text-white mt-1 tabular-nums">{value}</div>
    <div className="text-[11px] text-[#62707f] mt-1 leading-snug">{hint}</div>
  </div>
);

export const VaultTab: React.FC<VaultTabProps> = ({ settlement, vault, isUnavailable, onBackToTrade }) => (
  <div className="flex flex-col gap-6 max-w-7xl mx-auto w-full text-[var(--t1)]">
    <button
      type="button"
      onClick={onBackToTrade}
      className="inline-flex items-center gap-1.5 text-xs text-[var(--t2)] hover:text-white transition-colors cursor-pointer w-fit"
    >
      <ArrowLeft className="w-3.5 h-3.5 text-[#4ECCA3]" />
      <span>Back to trading</span>
    </button>

    <div className="bg-[#10171A] border border-[#1E272C] p-6 shadow-xl">
      <div className="border-b border-[#1E272C] pb-5">
        <h2 className="text-xl font-bold text-white">USDC vault</h2>
        <p className="text-xs text-[#8C9DA6] mt-1 max-w-2xl leading-relaxed">
          Every trade is against the vault: it pays the wins and keeps the losses. When a trade starts, the vault sets
          aside the most that trade can win, so every winner can always be paid in full. Only Alvion adds money to it.
        </p>
        <p className="text-xs text-[#8C9DA6] mt-2 font-mono break-all">
          {settlement.chainName} ·{" "}
          {settlement.explorerUrl ? (
            <a
              href={`${settlement.explorerUrl}/address/${settlement.vault}`}
              target="_blank"
              rel="noreferrer"
              className="text-[#4ECCA3] hover:underline"
            >
              {settlement.vault}
            </a>
          ) : (
            settlement.vault
          )}
        </p>
      </div>

      {!vault ? (
        <p className="text-sm text-[#8C9DA6] mt-6">
          {isUnavailable ? "The vault can't be read right now. Trying again..." : "Reading the vault..."}
        </p>
      ) : (
        <VaultDetails vault={vault} isUnavailable={isUnavailable} />
      )}
    </div>
  </div>
);

const VaultDetails = ({ vault, isUnavailable }: { vault: VaultState; isUnavailable: boolean }) => {
  const StatusIcon = vault.isSolvent ? ShieldCheck : ShieldAlert;
  return (
    <>
      {isUnavailable && <p className="text-xs text-amber-400 mt-6">The vault can&apos;t be read right now. These numbers may be old.</p>}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mt-6">
        <Stat label="Vault's money" value={formatUsd(vault.liquidityUsdc)} hint="Pays traders' wins" />
        <Stat
          label="Set aside for open trades"
          value={formatUsd(vault.reservedUsdc)}
          hint="The most that the open trades can still win"
        />
        <Stat
          label="Free for new trades"
          value={formatUsd(Math.max(0, vault.liquidityUsdc - vault.reservedUsdc))}
          hint="A new trade needs 9 times its bet of this"
        />
        <Stat label="Stakes of open trades" value={formatUsd(vault.stakesUsdc)} hint="Belong to the traders until their trades end" />
      </div>

      <div className="mt-3 p-4 bg-[#141B1F] border border-[#212D33] flex items-center gap-2.5 text-xs">
        <StatusIcon className={`w-4 h-4 shrink-0 ${vault.isSolvent ? "text-[#4ECCA3]" : "text-rose-400"}`} />
        <span className="text-slate-200">
          {vault.isSolvent
            ? `The contract holds ${formatUsd(vault.heldUsdc)}: every stake and the vault's money, which covers every possible win.`
            : "Warning: the contract does not hold enough USDC for all stakes and possible wins."}
        </span>
      </div>

      <h3 className="text-sm font-bold text-white mt-8 mb-3">Markets</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-xs text-left">
          <thead>
            <tr className="border-b border-[#1E272C] text-[#8C9DA6] font-medium">
              <th className="pb-2 pr-4">Market</th>
              <th className="pb-2 pr-4">Largest boost</th>
              <th className="pb-2 pr-4">Largest bet</th>
              <th className="pb-2 pr-4" title="What traders won in this market, less what they lost">
                Traders&apos; net win
              </th>
              <th className="pb-2 pr-4" title="The market pauses new trades once traders have won this much in it, net">
                Pauses at
              </th>
              <th className="pb-2">New trades</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1E272C]/60 font-mono tabular-nums">
            {Object.values(vault.markets).map((market) => (
              <tr key={market.symbol}>
                <td className="py-2.5 pr-4 font-bold text-white font-sans">{market.symbol}</td>
                <td className="py-2.5 pr-4 text-slate-300">{market.maxLeverage}x</td>
                <td className="py-2.5 pr-4 text-slate-300">{formatUsd(market.maxBetUsdc)}</td>
                <td className="py-2.5 pr-4 text-slate-300">{formatUsd(market.netPayoutUsdc, { sign: true })}</td>
                <td className="py-2.5 pr-4 text-slate-300">{formatUsd(market.maxNetPayoutUsdc)}</td>
                <td className={`py-2.5 font-sans ${market.isActive && market.netPayoutUsdc < market.maxNetPayoutUsdc ? "text-[#4ECCA3]" : "text-amber-400"}`}>
                  {market.isActive && market.netPayoutUsdc < market.maxNetPayoutUsdc ? "open" : "paused"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
};
