"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWallet } from "@/hooks/useWallet";
import { isEngineFailure, useSettlement } from "@/hooks/useSettlement";
import { useVaultState } from "@/hooks/useVaultState";
import { useTradingStore } from "@/stores/useTradingStore";
import { formatPercent, formatPrice, formatUsd } from "@/lib/format";
import { MIN_BET_USDC, lossMove, maxPayback, type OpenTrade } from "@/lib/settlement";

/** A market as the page shows it. */
export interface Market {
  symbol: string;
  /** The signed price, which trades open and close at. Undefined while it isn't known. */
  price: number | undefined;
  priceDecimals: number;
  maxLeverage: number;
  maxBetUsdc: number;
  /** False: open trades can still be closed, but no new ones start. */
  isActive: boolean;
}

/** What is happening to a trade because its trader asked for it. */
export type TradeAction = "closing" | "asking" | "forcing";

const NO_TRADES: OpenTrade[] = [];
const BET_STEPS = [1, 5, 10, 25, 50, 100, 250, 500, 1000];

/** The bets to choose from: up to six, the largest that the market takes last. */
export function betOptions(maxBetUsdc: number) {
  const steps = BET_STEPS.filter((step) => step <= maxBetUsdc);
  if (!steps.includes(maxBetUsdc) && maxBetUsdc >= MIN_BET_USDC) steps.push(maxBetUsdc);
  return steps.slice(-6);
}

/** Four boosts, from a hundredth of the market's largest up to it: 10x, 100x, 500x and 1000x. */
export function leverageOptions(maxLeverage: number) {
  const options = [maxLeverage / 100, maxLeverage / 10, maxLeverage / 2, maxLeverage].map((x) => Math.max(1, Math.round(x)));
  return [...new Set(options)];
}

const messageOf = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

export function useTrading() {
  const {
    selectedMarketName, setSelectedMarketName, betUsdc, setBetUsdc, leverage: wantedLeverage, setLeverage,
    activeTab, setActiveTab, notification, notify,
  } = useTradingStore();
  const wallet = useWallet();
  const { address, privateKey, isBackedUp, resetWallet, importWallet: replaceWallet } = wallet;
  const {
    config, status, isEngineOffline, chainAheadMs, client, account, prices, placeTrade, closeTrade, outcomeOf, requestClose,
    forceClose, withdraw, chainTime, sendFromWallet,
  } = useSettlement(address, privateKey);
  const { data: vault, isError: isVaultUnavailable } = useVaultState(config, client);
  const trades = account?.trades ?? NO_TRADES;

  const markets = useMemo<Market[]>(
    () =>
      Object.entries(config?.markets ?? {}).map(([symbol, limits]) => ({
        symbol,
        price: prices[symbol],
        priceDecimals: limits.priceDecimals ?? 2,
        maxLeverage: limits.maxLeverage,
        maxBetUsdc: limits.maxBetUsdc,
        isActive: limits.isActive,
      })),
    [config, prices]
  );

  // What the page shows and trades. What was chosen before, or typed, may not exist in this market
  const market = markets.find((m) => m.symbol === selectedMarketName) ?? markets[0];
  const leverages = leverageOptions(market?.maxLeverage ?? 1);
  const leverage = leverages.includes(wantedLeverage)
    ? wantedLeverage
    : (leverages.filter((option) => option <= wantedLeverage).at(-1) ?? leverages[0]);
  const bets = betOptions(market?.maxBetUsdc ?? MIN_BET_USDC);
  const bet = Math.max(MIN_BET_USDC, Math.min(betUsdc, market?.maxBetUsdc ?? betUsdc));
  /** Each trade sets aside the most it can win. The vault takes no trade that it couldn't pay. */
  const vaultRoomUsdc = isEngineOffline ? 0 : (status?.vault.freeUsdc ?? 0);

  const [pendingSide, setPendingSide] = useState<"up" | "down" | null>(null);
  const [actions, setActions] = useState<Record<string, TradeAction>>({});
  const setAction = useCallback((id: string, action: TradeAction | null) => {
    setActions((current) => {
      const next = { ...current };
      if (action) next[id] = action;
      else delete next[id];
      return next;
    });
  }, []);
  // Trades that their trader closed. Any other trade that ends was ended by its price
  const closedByTrader = useRef(new Set<string>());

  const placeBet = useCallback(
    async (isLong: boolean) => {
      if (!market || pendingSide) return;
      setPendingSide(isLong ? "up" : "down");
      try {
        const opened = await placeTrade({ market: market.symbol, isLong, marginUsdc: bet, leverage });
        const side = isLong ? "UP" : "DOWN";
        const from = opened.entryPrice === null ? ". Your price comes in a moment" : ` from ${formatPrice(opened.entryPrice, market.priceDecimals)}`;
        notify(`You're in: ${market.symbol} ${side}${from}`, "good");
      } catch (error) {
        notify(messageOf(error, "The trade did not go through"), "bad", 10_000);
      } finally {
        setPendingSide(null);
      }
    },
    [bet, leverage, market, notify, pendingSide, placeTrade]
  );

  const takeOut = useCallback(
    async (trade: OpenTrade) => {
      setAction(trade.id, "closing");
      closedByTrader.current.add(trade.id);
      try {
        const { pnlUsdc } = await closeTrade(trade);
        const back = formatUsd(trade.marginUsdc + pnlUsdc);
        notify(
          pnlUsdc >= 0
            ? `You won ${formatUsd(pnlUsdc)}. ${back} is back in your wallet.`
            : `You lost ${formatUsd(-pnlUsdc)}. ${back} is back in your wallet.`,
          pnlUsdc >= 0 ? "good" : "bad",
          8000
        );
      } catch (error) {
        closedByTrader.current.delete(trade.id);
        const message = isEngineFailure(error)
          ? "Alvion can't be reached. You can ask the contract itself to close your trade: use the button on it."
          : messageOf(error, "The trade could not be closed");
        notify(message, "bad", 10_000);
      } finally {
        setAction(trade.id, null);
      }
    },
    [closeTrade, notify, setAction]
  );

  /** Without the engine, first step: the trader's own wallet asks the contract to close the trade. */
  const askToClose = useCallback(
    async (trade: OpenTrade) => {
      setAction(trade.id, "asking");
      try {
        await requestClose(trade);
        notify("Asked. If Alvion doesn't close your trade within 5 minutes, you can close it yourself.", "info", 10_000);
      } catch (error) {
        notify(messageOf(error, "The request did not go through"), "bad", 10_000);
      } finally {
        setAction(trade.id, null);
      }
    },
    [notify, requestClose, setAction]
  );

  /** Without the engine, second step: 5 minutes after asking, the trader closes the trade. */
  const closeMyself = useCallback(
    async (trade: OpenTrade) => {
      setAction(trade.id, "forcing");
      closedByTrader.current.add(trade.id);
      try {
        await forceClose(trade);
        notify("Closed. Your USDC is back in your wallet.", "good");
      } catch (error) {
        notify(messageOf(error, "The trade could not be closed"), "bad", 10_000);
      } finally {
        setAction(trade.id, null);
      }
    },
    [forceClose, notify, setAction]
  );

  // Tells the trader when a trade ended without them: it lost 90% of its stake, or won the most it can
  const lastSeen = useRef<{ address: string; trades: OpenTrade[] } | null>(null);
  useEffect(() => {
    if (!account) return;
    // Another wallet's trades didn't end
    const last = lastSeen.current?.address === address ? lastSeen.current.trades : [];
    lastSeen.current = { address, trades: account.trades };
    const ended = last.filter((trade) => !account.trades.some((t) => t.id === trade.id));
    for (const trade of ended) {
      if (closedByTrader.current.delete(trade.id)) continue;
      void outcomeOf(trade).then((outcome) => {
        const what = `Your ${trade.market} ${trade.isLong ? "UP" : "DOWN"} trade`;
        const stake = trade.marginUsdc;
        if (outcome?.kind === "liquidated") {
          const move = formatPercent(lossMove(trade.leverage));
          notify(`${what} lost its ${formatUsd(stake)}: the price moved ${move} against it.`, "bad", 10_000);
        } else if (outcome?.kind === "closed" && stake + outcome.pnlUsdc >= maxPayback(stake) - 0.000001) {
          notify(`${what} won the most it can! ${formatUsd(maxPayback(stake))} is back in your wallet.`, "good", 10_000);
        } else if (outcome?.kind === "closed") {
          const result = outcome.pnlUsdc >= 0 ? `you won ${formatUsd(outcome.pnlUsdc)}` : `you lost ${formatUsd(-outcome.pnlUsdc)}`;
          const tone = outcome.pnlUsdc >= 0 ? "good" : "bad";
          notify(`${what} was closed: ${result}. ${formatUsd(stake + outcome.pnlUsdc)} is back in your wallet.`, tone, 10_000);
        } else {
          notify(`${what} was closed. Your USDC is in your wallet.`, "info", 8000);
        }
      });
    }
  }, [account, address, notify, outcomeOf]);

  // A new wallet replaces the old key for good, and with it everything that the old wallet holds
  const mayReplaceWallet = useCallback(() => {
    const isEmpty = !!account && account.balance === 0 && account.trades.length === 0;
    if (isBackedUp || isEmpty) return true;
    notify("Save this wallet's key first. It may still hold USDC or open trades.", "bad");
    return false;
  }, [account, isBackedUp, notify]);

  const resetAccount = useCallback(() => {
    if (mayReplaceWallet()) resetWallet();
  }, [mayReplaceWallet, resetWallet]);

  /** Returns false if the key is not valid or the current wallet must stay. */
  const importWallet = useCallback(
    (key: string) => {
      if (!mayReplaceWallet()) return false;
      try {
        replaceWallet(key);
        return true;
      } catch {
        return false;
      }
    },
    [mayReplaceWallet, replaceWallet]
  );

  return {
    // The page
    activeTab,
    setActiveTab,
    notification,
    settlement: config,
    isEngineOffline,
    isRegionBlocked: !!status?.regionBlocked,
    vault,
    isVaultUnavailable,

    // For the launchpad
    client,
    chainTime,
    sendFromWallet,

    // The next trade
    markets,
    market,
    setMarket: setSelectedMarketName,
    bets,
    bet,
    setBet: setBetUsdc,
    leverages,
    leverage,
    setLeverage,
    vaultRoomUsdc,
    pendingSide,
    placeBet,

    // Open trades
    trades,
    prices,
    chainAheadMs,
    actions,
    takeOut,
    askToClose,
    closeMyself,

    // The wallet
    address,
    alias: wallet.alias,
    privateKey,
    walletBalance: account?.balance ?? 0,
    isBackedUp,
    confirmBackup: wallet.confirmBackup,
    importWallet,
    resetAccount,
    withdraw,
  };
}
