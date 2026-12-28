"use client";

import React from "react";
import type { SettlementConfig } from "@/lib/settlement";
import {
  FORCE_CLOSE_DELAY_SECONDS, LIQUIDATION_LOSS, MAX_PROFIT_MULTIPLE, PRICE_DELAY_SECONDS, PROFIT_FEE, lossMove, maxPayback,
  maxWinMove,
} from "@/lib/settlement";
import { formatPercent, formatUsd } from "@/lib/format";
import { ALVION_SHARE, CREATOR_SHARE, LAUNCH_FEE_USDC, MAX_FEE_BPS, MIN_FEE_BPS, MIN_STAKE_USDC, TRADE_SHARE, formatFee } from "@/lib/launchpad";

const percent = (share: number) => `${Math.round(share * 100)}%`;

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="bg-[#141B1F] border border-[#212D33] p-5">
    <h3 className="font-semibold text-white text-sm mb-2">{title}</h3>
    <div className="text-[13px] text-[#9aa5b1] leading-relaxed space-y-2">{children}</div>
  </section>
);

/** The rules, in plain words. Every number here is the contract's. */
export const HowItWorks: React.FC<{ settlement: SettlementConfig }> = ({ settlement }) => {
  const example = { bet: 10, leverage: 1000 };
  return (
    <div className="flex flex-col gap-4 max-w-4xl mx-auto w-full">
      <div className="bg-[#10171A] border border-[#1E272C] p-6">
        <h2 className="text-xl font-bold text-white">How it works</h2>
        <p className="text-[13px] text-[#9aa5b1] mt-2 leading-relaxed">
          Pick a coin, an amount and a boost. Tap UP if you think the price goes up, DOWN if you think it goes down.
          That&apos;s all.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Section title="Your result">
          <p>
            Your result follows the price, multiplied by your boost. A bet of {formatUsd(example.bet)} at{" "}
            {example.leverage}x moves like {formatUsd(example.bet * example.leverage)} of the coin: each 0.01% that the
            price moves adds or takes {formatUsd(example.bet * example.leverage * 0.0001)}.
          </p>
          <p>Take your money out whenever you like. You get your bet back plus what it won, or minus what it lost.</p>
        </Section>

        <Section title="When a trade ends by itself">
          <p>
            When it has lost {percent(LIQUIDATION_LOSS)} of the bet. Then the whole bet is gone. At {example.leverage}x
            that happens after a move of {formatPercent(lossMove(example.leverage))} against you, which can take seconds.
          </p>
          <p>
            When it has won {MAX_PROFIT_MULTIPLE} times the bet. Then it pays out by itself: {formatUsd(maxPayback(example.bet))}{" "}
            for {formatUsd(example.bet)}, after a move of {formatPercent(maxWinMove(example.leverage))} your way at{" "}
            {example.leverage}x. A trade can&apos;t win more than that.
          </p>
        </Section>

        <Section title="Your price">
          <p>
            Trades open and close at the price of Nado, an exchange on Ink, halfway between its best buy and sell offers. It is
            the one shown next to each coin. There is no spread: the price is the same for UP and DOWN.
          </p>
          <p>
            Alvion compares it with Hyperliquid&apos;s, a much larger exchange. While they are more than 0.1% apart, trades wait
            until they agree again.
          </p>
          <p>
            Your price is the one of about {PRICE_DELAY_SECONDS + 1} seconds after you tap. The contract locks your trade in
            before anybody knows that price, even Alvion. That way nobody can trade on a price that they have already seen.
          </p>
          <p>
            The chart is Binance&apos;s price of the same coin. It can differ a little from Nado&apos;s, which matters at a
            high boost. Go by the numbers on your trade.
          </p>
        </Section>

        <Section title="Fees">
          <p>
            Alvion keeps {percent(PROFIT_FEE)} of what a trade wins. A trade that loses pays nothing extra. Trades have no
            other fees, and you pay no gas: Alvion pays it.
          </p>
        </Section>

        {settlement.launchpad && (
          <Section title="The launchpad">
            <p>
              Anyone can launch a coin for {formatUsd(LAUNCH_FEE_USDC)} and pair it with a boosted trade. Buying a coin raises its
              price and selling lowers it. Each costs a fee of {formatFee(MIN_FEE_BPS)} to {formatFee(MAX_FEE_BPS)}, which the creator chooses at the
              launch and nobody can change. {formatPercent(TRADE_SHARE)} of the fee is saved for the coin&apos;s bets,{" "}
              {formatPercent(CREATOR_SHARE)} goes to its creator and {formatPercent(ALVION_SHARE)} to Alvion.
            </p>
            <p>
              Once {formatUsd(MIN_STAKE_USDC)} is saved, the coin bets it. A win buys coins back over an hour and burns them. A
              loss costs only what was saved, never the money behind the coin. On average the bets lose.
            </p>
            <p>A coin can always be sold, but only for what its pool pays then. That can be much less than you paid.</p>
            <p>
              Alvion looks at every coin&apos;s picture and description before others see them, and takes fakes and offensive coins off its lists.
              It doesn&apos;t check who is behind a coin, or what they plan.
            </p>
          </Section>
        )}

        <Section title="Where your money is">
          <p>
            Your USDC stays in your own wallet on {settlement.chainName} until you trade. The key of that wallet is only in
            this browser, and in the copy that you save.
          </p>
          <p>
            While a trade is open, its bet is in the vault contract. The vault holds its own money too, and sets aside the
            most each open trade can win, so every winner is paid in full. The Vault page shows these numbers, read from
            the contract.
          </p>
        </Section>

        <Section title="If Alvion goes away">
          <p>
            You don&apos;t need Alvion to get your money. Ask the contract itself to close your trade: the button appears on
            it when Alvion can&apos;t be reached. {FORCE_CLOSE_DELAY_SECONDS / 60} minutes later you can close it yourself, at the last price that the contract had when you asked.
            Withdrawing works the same way. Your wallet then needs a little ETH for gas.
          </p>
        </Section>
      </div>

      <section className="bg-[#1d1708] border border-amber-500/30 p-5 text-[13px] text-amber-200/90 leading-relaxed space-y-2">
        <h3 className="font-semibold text-amber-300 text-sm">The risks</h3>
        <p>
          High boosts lose money fast. Most bets at high leverage end with the bet lost. Only bet what you can afford to
          lose completely.
        </p>
        <p>
          Alvion signs the prices itself, and is on the other side of your trade. On Ink, the contract refuses any price
          that is more than 1% away from Chainlink&apos;s public one. Within that 1% you have to trust Alvion, and at a high
          boost much less than 1% decides a trade.
        </p>
        <p>The contracts have not been audited yet. A mistake in them, or in the prices, could lose the money in them.</p>
      </section>
    </div>
  );
};
