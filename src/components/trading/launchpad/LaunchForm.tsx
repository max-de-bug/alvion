"use client";

import React, { useId, useState } from "react";
import { ArrowLeft, ImagePlus, Loader2, TriangleAlert } from "lucide-react";
import { Choice } from "../shared/Choice";
import { CoinPicture } from "./CoinPicture";
import { FeeBadge } from "./FeeBadge";
import { FeePicker } from "./FeePicker";
import { PairingBadge } from "./PairingBadge";
import type { Launch } from "@/hooks/useLaunchpad";
import { leverageOptions, type Market } from "@/hooks/useTrading";
import { MAX_ABOUT_BYTES } from "@/lib/coinReviews";
import { aboutProblem } from "@/lib/coinRules";
import { formatPercent, formatUsd, readUsd } from "@/lib/format";
import {
  CREATOR_SHARE, LAUNCH_FEE_USDC, MAX_NAME_BYTES, MAX_SYMBOL, MAX_TRADE_HOURS, MIN_BUY_USDC, MIN_FEE_BPS, MIN_STAKE_USDC,
  START_VALUE_USDC, TRADE_SHARE, cleanText, formatFee, oneIn, type Pairing,
} from "@/lib/launchpad";
import { makePicture } from "@/lib/picture";
import { PROFIT_FEE, lossMove } from "@/lib/settlement";

const STAKES = [5, 10, 25, 50];
/** How much a trade wins before it stops: 1, 3 or 10 times its bet. */
const WINS = [1, 3, 10];

interface LaunchFormProps {
  markets: Market[];
  /** Alvion takes no new coins. */
  isClosed: boolean;
  /** Why a coin can't have this name: the end of "Choose another name: ...". Null if it can. */
  nameProblemOf: (name: string, symbol: string) => string | null;
  walletBalance: number;
  isPending: boolean;
  isEngineOffline: boolean;
  isRegionBlocked: boolean;
  onLaunch: (launch: Launch) => void;
  onDeposit: () => void;
  onBack: () => void;
}

const bytes = (text: string) => new TextEncoder().encode(text).length;

export const LaunchForm: React.FC<LaunchFormProps> = ({
  markets, isClosed, nameProblemOf, walletBalance, isPending, isEngineOffline, isRegionBlocked, onLaunch, onDeposit, onBack,
}) => {
  const open = markets.filter((market) => market.isActive);
  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [about, setAbout] = useState("");
  const [picture, setPicture] = useState<string | null>(null);
  const [pictureProblem, setPictureProblem] = useState<string | null>(null);
  const [isPaired, setIsPaired] = useState(true);
  const [marketName, setMarketName] = useState<string | null>(null);
  const [isLong, setIsLong] = useState(true);
  const [wantedLeverage, setLeverage] = useState(100);
  const [profitMultiple, setProfitMultiple] = useState(3);
  const [stakeUsdc, setStake] = useState(10);
  const [feeBps, setFeeBps] = useState(MIN_FEE_BPS);
  const [firstBuyText, setFirstBuyText] = useState("0");

  const market = open.find((m) => m.symbol === marketName) ?? open[0];
  const leverages = leverageOptions(market?.maxLeverage ?? 1);
  const leverage = leverages.includes(wantedLeverage) ? wantedLeverage : leverages[leverages.length - 1];
  const pairing: Pairing | null = isPaired && market ? { market: market.symbol, isLong, leverage, profitMultiple } : null;
  const firstBuy = readUsd(firstBuyText);
  const isFirstBuyValid = firstBuy !== null && (firstBuy === 0 || firstBuy >= MIN_BUY_USDC);
  const stakes = STAKES.filter((stake) => stake <= (market?.maxBetUsdc ?? 0));
  const stake = stakes.includes(stakeUsdc) ? stakeUsdc : (stakes.at(-1) ?? MIN_STAKE_USDC);
  const total = LAUNCH_FEE_USDC + (pairing ? stake : 0) + (firstBuy ?? 0);
  const refusedName = cleanText(name) ? nameProblemOf(name, symbol) : null;

  const findProblem = () => {
    if (isRegionBlocked) return "Alvion doesn't offer this in your country.";
    if (isEngineOffline) return "Alvion can't be reached right now.";
    if (isClosed) return "Alvion takes no new coins right now.";
    if (!cleanText(name)) return "Give your coin a name.";
    if (bytes(cleanText(name)) > MAX_NAME_BYTES) return "The name is too long.";
    if (refusedName) return `Choose another name: ${refusedName}.`;
    if (!symbol) return "Give your coin a symbol, such as MOON.";
    if (bytes(cleanText(about)) > MAX_ABOUT_BYTES) return "The description is too long.";
    if (aboutProblem(about)) return aboutProblem(about);
    if (isPaired && (!market || stakes.length === 0)) return "No market takes a coin's trades right now. You can launch it without one.";
    if (!isFirstBuyValid) return `Your first purchase is $0, or at least $${MIN_BUY_USDC}.`;
    return null;
  };
  const problem = findProblem();

  const pick = async (file: File | undefined) => {
    if (!file) return;
    try {
      setPicture(await makePicture(file));
      setPictureProblem(null);
    } catch (error) {
      setPictureProblem((error as Error).message);
    }
  };

  return (
    <div className="flex flex-col gap-3 w-full max-w-3xl mx-auto">
      <button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 w-fit text-xs text-[var(--t2)] hover:text-white cursor-pointer">
        <ArrowLeft className="w-3.5 h-3.5 text-[#4ECCA3]" />
        All coins
      </button>

      <Step title="1. Your coin">
        <div className="flex flex-wrap gap-4">
          <label className="relative grid place-items-center w-24 h-24 shrink-0 border border-dashed border-[var(--border-strong)] hover:border-[#4ECCA3] cursor-pointer focus-within:border-[#4ECCA3]" title="Choose a picture">
            {picture ? (
              <CoinPicture symbol={symbol} src={picture} size={94} />
            ) : (
              <span className="flex flex-col items-center gap-1 text-[11px] text-[var(--t2)]"><ImagePlus className="w-5 h-5" />Picture</span>
            )}
            <input type="file" accept="image/*" aria-label="Picture" onChange={(e) => void pick(e.target.files?.[0])} className="absolute inset-0 opacity-0 cursor-pointer" />
          </label>
          <div className="flex-1 min-w-[200px] flex flex-col gap-2">
            <Field label="Name" value={name} onChange={setName} placeholder="Moon Cat" maxLength={MAX_NAME_BYTES} />
            <Field label="Symbol" value={symbol} onChange={(text) => setSymbol(text.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, MAX_SYMBOL))} placeholder="MOON" />
          </div>
        </div>
        {pictureProblem && <p role="status" className="text-[12px] text-[var(--warn)]">{pictureProblem}</p>}
        <Field label="Description (optional)" value={about} onChange={setAbout} placeholder="A cat on its way to the moon" maxLength={MAX_ABOUT_BYTES} />
        {refusedName && <p role="status" className="text-[13px] text-[var(--warn)]">Choose another name: {refusedName}.</p>}
        <p className="text-[12px] text-[var(--t3)]">
          All of this is public. Nobody can change the name and the symbol later. Others see the picture and the description once Alvion has checked
          them.
        </p>
      </Step>

      <Step title="2. Pair it with a trade">
        <div role="radiogroup" aria-label="Trade" className="grid grid-cols-2 gap-1.5">
          <Choice label="With a trade" isSelected={isPaired} onClick={() => setIsPaired(true)} />
          <Choice label="Without" isSelected={!isPaired} onClick={() => setIsPaired(false)} />
        </div>
        {isPaired ? (
          <>
            <Options label="Market">
              {open.map((m) => <Choice key={m.symbol} label={m.symbol} isSelected={m === market} onClick={() => setMarketName(m.symbol)} />)}
            </Options>
            <Options label="Direction">
              <Choice label="UP" isSelected={isLong} onClick={() => setIsLong(true)} />
              <Choice label="DOWN" isSelected={!isLong} onClick={() => setIsLong(false)} />
            </Options>
            <Options label="Boost">
              {leverages.map((option) => <Choice key={option} label={`${option}x`} isSelected={option === leverage} onClick={() => setLeverage(option)} />)}
            </Options>
            <Options label="Cash out when it has won">
              {WINS.map((win) => <Choice key={win} label={`${win}x the bet`} isSelected={win === profitMultiple} onClick={() => setProfitMultiple(win)} />)}
            </Options>
            <Options label="First bet, from you">
              {stakes.map((option) => <Choice key={option} label={`$${option}`} isSelected={option === stake} onClick={() => setStake(option)} />)}
            </Options>
            <p className="text-[13px] leading-relaxed text-[var(--t2)]">
              A win of {formatUsd(stake * profitMultiple * (1 - PROFIT_FEE))} buys {symbol || "your coin"} back over an hour and burns it, which
              lifts its price. About <strong className="text-white">1 in {oneIn(profitMultiple)}</strong> trades gets there. The bet is lost if{" "}
              {market?.symbol} moves {formatPercent(lossMove(leverage))} the other way.
            </p>
            <p className="flex gap-2 p-3 border border-[var(--warn)]/30 bg-[var(--warn-soft)] text-[12px] leading-relaxed text-[var(--t2)]">
              <TriangleAlert className="w-4 h-4 shrink-0 mt-0.5 text-[var(--warn)]" />
              <span>
                On average these trades lose money. A lost bet is gone, also the first one that you pay, but it never lowers the coin&apos;s
                price: only the pot is bet, not the money that people paid for the coin.
              </span>
            </p>
          </>
        ) : (
          <p className="text-[13px] text-[var(--t2)]">Half of the coin&apos;s trading fee buys it back and burns it.</p>
        )}
      </Step>

      <Step title="3. Set the trading fee">
        <FeePicker feeBps={feeBps} isPaired={isPaired} onChange={setFeeBps} />
      </Step>

      <Step title="4. Buy some yourself (optional)">
        <Field label="USDC" value={firstBuyText} onChange={setFirstBuyText} inputMode="decimal" />
        <p className="text-[12px] text-[var(--t3)]">You buy before anyone else can. Everybody sees it.</p>
      </Step>

      <Step title="5. Launch">
        <div className="flex items-center gap-3">
          <CoinPicture symbol={symbol || "?"} src={picture} size={48} />
          <div className="min-w-0">
            <p className="truncate text-[15px] font-bold text-white">{cleanText(name) || "Your coin"} <span className="font-mono text-[12px] font-normal text-[var(--t2)]">{symbol}</span></p>
            <p className="flex flex-wrap gap-2 mt-1"><PairingBadge pairing={pairing} /><FeeBadge feeBps={feeBps} /></p>
          </div>
        </div>
        <ul className="flex flex-col gap-1 text-[13px] text-[var(--t2)] list-disc pl-4">
          <li>1 billion coins, all for sale from the start, together worth {formatUsd(START_VALUE_USDC).replace(".00", "")}. Nobody gets any for free.</li>
          <li>
            {formatFee(feeBps)} fee on every purchase and sale: {formatFee(feeBps, TRADE_SHARE)} {pairing ? "for the coin's next trades" : "to buy it back"},{" "}
            {formatFee(feeBps, CREATOR_SHARE)} for you, the rest for Alvion.
          </li>
          {pairing && <li>When a trade ends, or after {MAX_TRADE_HOURS} hours, the next one starts once {formatUsd(MIN_STAKE_USDC)} is saved.</li>}
        </ul>
        <dl className="flex flex-col gap-1 pt-3 border-t border-[var(--border)] text-[13px] font-mono tabular-nums">
          <Row label="Launch fee" value={LAUNCH_FEE_USDC} />
          {pairing && <Row label="First bet" value={stake} />}
          {!!firstBuy && <Row label="Your first purchase" value={firstBuy} />}
          <Row label="You pay" value={total} isTotal />
        </dl>
        {!problem && total > walletBalance ? (
          <button type="button" onClick={onDeposit} className="h-12 bg-[#4ECCA3] hover:bg-[#43B892] text-black text-[15px] font-bold cursor-pointer">
            Add USDC: you have {formatUsd(walletBalance)}
          </button>
        ) : (
          <button
            type="button"
            disabled={!!problem || isPending}
            onClick={() => onLaunch({ name, symbol, about, picture, feeBps, pairing, stakeUsdc: stake, firstBuyUsdc: firstBuy! })}
            className="flex items-center justify-center gap-2 h-12 bg-[#4ECCA3] hover:bg-[#43B892] text-black text-[15px] font-bold cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
          >
            {isPending && <Loader2 className="w-4 h-4 animate-spin" />}
            {isPending ? "Launching..." : `Launch ${symbol || "your coin"}`}
          </button>
        )}
        {problem && <p role="status" className="text-[13px] text-[var(--warn)]">{problem}</p>}
      </Step>
    </div>
  );
};

const Step = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="flex flex-col gap-3 p-4 border border-[var(--border)] bg-[var(--surface)]">
    <h3 className="text-[14px] font-bold text-white">{title}</h3>
    {children}
  </section>
);

const Options = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div>
    <p className="mb-1.5 text-[12px] text-[var(--t2)]">{label}</p>
    <div role="radiogroup" aria-label={label} className="grid grid-cols-[repeat(auto-fit,minmax(76px,1fr))] gap-1.5">{children}</div>
  </div>
);

const Row = ({ label, value, isTotal = false }: { label: string; value: number; isTotal?: boolean }) => (
  <div className={`flex justify-between ${isTotal ? "text-[15px] font-bold text-white" : "text-[var(--t2)]"}`}>
    <dt className="font-sans">{label}</dt>
    <dd>{formatUsd(value)}</dd>
  </div>
);

function Field({ label, value, onChange, ...input }: { label: string; value: string; onChange: (text: string) => void } & Pick<React.InputHTMLAttributes<HTMLInputElement>, "placeholder" | "maxLength" | "inputMode">) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block mb-1 text-[12px] text-[var(--t2)]">{label}</label>
      {/* 16px, because iPhones zoom in on a field with smaller text */}
      <input
        id={id}
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full h-10 px-3 border border-[var(--border)] focus:border-[#4ECCA3] bg-[var(--bg)] outline-none text-[16px] text-white placeholder:text-[var(--t4)]"
        {...input}
      />
    </div>
  );
}
