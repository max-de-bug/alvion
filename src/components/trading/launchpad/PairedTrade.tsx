"use client";

import React from "react";
import { MarketIcon } from "../shared/MarketIcon";
import type { ListedCoin } from "@/hooks/useLaunchpad";
import { formatPrice, formatUsd } from "@/lib/format";
import { MAX_TRADE_HOURS, MIN_STAKE_USDC, TRADE_SHARE, formatFee, type PastTrade } from "@/lib/launchpad";
import { liquidationPrice, tradeResult } from "@/lib/settlement";

interface PairedTradeProps {
  coin: ListedCoin;
  marketPrice: number | undefined;
  priceDecimals: number;
  pastTrades: PastTrade[];
}

/** The coin's own trade: how it stands, what it waits for, and how earlier ones went. */
export const PairedTrade: React.FC<PairedTradeProps> = ({ coin, marketPrice, priceDecimals, pastTrades }) => {
  const { pairing, trade } = coin;
  if (!pairing) {
    return (
      <Box title="No trade">
        <p>
          This coin doesn&apos;t trade. Half of its {formatFee(coin.feeBps)} fee buys coins back and burns them instead: {formatUsd(coin.boughtBackUsdc)} so far.
        </p>
      </Box>
    );
  }
  const side = `${pairing.market} ${pairing.isLong ? "UP" : "DOWN"} ${pairing.leverage}x`;
  const result = trade && marketPrice && trade.entryPrice > 0 ? tradeResult(trade, marketPrice, pairing.profitMultiple) : null;
  return (
    <Box title="The coin's trade">
      <div className="flex items-center gap-2.5">
        <MarketIcon symbol={pairing.market} size={24} />
        <strong className="text-[14px] text-white">{side}</strong>
        {trade && <span className="ml-auto font-mono tabular-nums">{formatUsd(trade.marginUsdc)} bet</span>}
      </div>
      {trade ? (
        <>
          <p className={`text-[26px] leading-none font-bold font-mono tabular-nums ${(result?.pnlUsdc ?? 0) >= 0 ? "text-[#4ECCA3]" : "text-[#EB4D5C]"}`}>
            {result ? formatUsd(result.pnlUsdc, { sign: true }) : "—"}
          </p>
          <p className="font-mono tabular-nums text-[12px]">
            In at {formatPrice(trade.entryPrice, priceDecimals)} · now {formatPrice(marketPrice, priceDecimals)}
          </p>
          <p>
            It ends when it wins {pairing.profitMultiple}x its bet
            {trade.entryPrice > 0 && <>, when the price reaches {formatPrice(liquidationPrice(trade), priceDecimals)} and the bet is lost,</>} or after {MAX_TRADE_HOURS} hours.
          </p>
        </>
      ) : coin.isOld ? (
        <p>It makes no new trades, because Alvion has a new vault.</p>
      ) : coin.positionId ? (
        <p>Its trade has just ended. Booking the result...</p>
      ) : coin.potUsdc >= MIN_STAKE_USDC ? (
        <p>{formatUsd(coin.potUsdc)} is ready. The next trade starts as soon as the vault has room for it.</p>
      ) : (
        <PotProgress coin={coin} />
      )}
      {trade && <p className="text-[12px]">Saved for the next one: {formatUsd(coin.potUsdc)}</p>}

      <dl className="grid grid-cols-2 gap-2 pt-3 border-t border-[var(--border)]">
        <div>
          <dt className="text-[11px] text-[var(--t3)]">Wins spent on buying back</dt>
          <dd className="font-mono tabular-nums text-white">{formatUsd(coin.boughtBackUsdc)}</dd>
        </div>
        <div>
          <dt className="text-[11px] text-[var(--t3)]">Still to be spent, within an hour</dt>
          <dd className="font-mono tabular-nums text-white">{formatUsd(coin.buybackUsdc)}</dd>
        </div>
      </dl>

      {pastTrades.length > 0 && (
        <div>
          <h4 className="mb-1 text-[11px] text-[var(--t3)]">Earlier trades</h4>
          <ul className="flex flex-col gap-1 font-mono tabular-nums text-[12px]">
            {pastTrades.slice(-5).reverse().map((past) => {
              const pnl = past.payoutUsdc - past.stakeUsdc;
              return (
                <li key={past.id} className="flex justify-between">
                  <span>{formatUsd(past.stakeUsdc)} bet</span>
                  <span className={pnl >= 0 ? "text-[#4ECCA3]" : "text-[#EB4D5C]"}>{formatUsd(pnl, { sign: true })}</span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Box>
  );
};

const PotProgress = ({ coin: { potUsdc, feeBps } }: { coin: ListedCoin }) => (
  <div>
    <p>
      {formatUsd(potUsdc)} of {formatUsd(MIN_STAKE_USDC)} saved for the next trade. Every purchase and sale adds {formatFee(feeBps, TRADE_SHARE)}.
    </p>
    <div aria-hidden className="mt-2 h-2 bg-[var(--surface-3)]">
      <div className="h-full bg-[#4ECCA3]" style={{ width: `${Math.min(100, (potUsdc / MIN_STAKE_USDC) * 100)}%` }} />
    </div>
  </div>
);

const Box = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section aria-label={title} className="flex flex-col gap-3 p-4 border border-[var(--border)] bg-[var(--surface)] text-[13px] leading-relaxed text-[var(--t2)]">
    <h3 className="text-[12px] font-semibold uppercase tracking-wider text-[var(--t3)]">{title}</h3>
    {children}
  </section>
);
