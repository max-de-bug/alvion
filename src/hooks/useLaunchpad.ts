"use client";

import { useCallback, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { encodeFunctionData, parseEventLogs, stringToHex, erc20Abi, type Address, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { useCoinReviews } from "@/hooks/useCoinReviews";
import { isEngineFailure, post, randomNonce, readPosition } from "@/hooks/useSettlement";
import { useTradingStore } from "@/stores/useTradingStore";
import { formatCoins, formatUsd } from "@/lib/format";
import {
  LAUNCH_FEE_USDC, PAY_TYPES, SELL_TYPES, buyNonce, cleanText, coinAbi, coinDomain, coinsToNumber, launchNonce, launchpadAbi,
  leastOf, quoteBuy, quoteSell, readCoin, readSwap, readTrade, type Coin, type LaunchOrder, type Pairing,
} from "@/lib/launchpad";
import { fromUnits, toUnits, usdcDomain, vaultAbi, type Hex, type OpenTrade, type SettlementConfig } from "@/lib/settlement";

const COINS_PER_READ = 50;
/** The chart and the lists show this many at most. */
const SWAPS_SHOWN = 1000;
const TRADES_SHOWN = 20;
/** Seconds that a signed purchase, sale or launch can wait. */
const VALID_FOR = 60;

/** A coin with the trade it has open. */
export interface ListedCoin extends Coin {
  /** Null if it has none, or if it ended and the coin hasn't been told yet. */
  trade: OpenTrade | null;
  /** Launched with an earlier vault: it makes no new trades, and can only be sold. */
  isOld: boolean;
}

export interface Launch {
  name: string;
  symbol: string;
  about: string;
  /** A data URL. */
  picture: string | null;
  feeBps: number;
  pairing: Pairing | null;
  stakeUsdc: number;
  firstBuyUsdc: number;
}

export type CoinAction = "launch" | "buy" | "sell";

interface Options {
  config: SettlementConfig | null;
  client: PublicClient | null;
  address: string;
  privateKey: Hex;
  /** Only read all coins while they are shown. */
  isShown: boolean;
  chainTime: () => bigint;
  sendFromWallet: (to: Address, data: Hex) => Promise<string>;
}

const messageOf = (error: unknown) => (error instanceof Error && error.message ? error.message : "It did not go through");

/** The launchpad's coins, read from the contract, and what people do with them, through the engine. */
export function useLaunchpad({ config, client, address, privateKey, isShown, chainTime, sendFromWallet }: Options) {
  const queryClient = useQueryClient();
  const notify = useTradingStore((s) => s.notify);
  const launchpad = config?.launchpad ?? null;
  const [pending, setPending] = useState<CoinAction | null>(null);
  const reviews = useCoinReviews({ address, privateKey, isShown: !!launchpad && isShown, chainTime });

  // All of them, in the order of their launch, and this wallet's from earlier launchpads. The page decides which ones it lists
  const { data: coins, isError: isUnavailable } = useQuery<ListedCoin[]>({
    queryKey: ["coins", launchpad, address],
    enabled: !!launchpad && !!client && isShown,
    refetchInterval: 4000,
    queryFn: async () => {
      const readAll = async (from: Address) => {
        const pad = { address: from, abi: launchpadAbi } as const;
        const count = Number(await client!.readContract({ ...pad, functionName: "coinCount" }));
        const pages = await Promise.all(
          Array.from({ length: Math.ceil(count / COINS_PER_READ) }, (_, page) =>
            client!.readContract({
              ...pad, functionName: "getCoins", args: [BigInt(page * COINS_PER_READ), BigInt(COINS_PER_READ), address as Address],
            })
          )
        );
        return pages.flat().map(readCoin);
      };
      const withTrade = async (coin: Coin) => {
        if (!coin.positionId) return { ...coin, trade: null, isOld: false };
        const open = await client!.readContract({
          address: config!.vault, abi: vaultAbi, functionName: "getOpenPositions", args: [coin.address],
        });
        return { ...coin, trade: open[0] ? readPosition(open[0]) : null, isOld: false };
      };
      const [current, ...earlier] = await Promise.all([launchpad!, ...(config!.oldLaunchpads ?? [])].map(readAll));
      const old = earlier.flat().filter((coin) => coin.balance > BigInt(0)).map((coin) => ({ ...coin, trade: null, isOld: true }));
      return [...old, ...(await Promise.all(current.map(withTrade)))];
    },
  });

  /** Runs one action, and says how it went. Returns undefined if it didn't work. */
  const run = useCallback(
    async <T,>(action: CoinAction, task: () => Promise<T>, done: (result: T) => string): Promise<T | undefined> => {
      setPending(action);
      try {
        const result = await task();
        notify(done(result), "good", 8000);
        return result;
      } catch (error) {
        notify(messageOf(error), "bad", 10_000);
      } finally {
        setPending(null);
        for (const key of ["coins", "coinReviews", "account"]) queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
    [notify, queryClient]
  );

  /** One signature pays, and its nonce holds the rest of the order. */
  const signPayment = useCallback(
    async (to: Address, value: bigint, nonce: Hex) => {
      const account = privateKeyToAccount(privateKey);
      const validBefore = chainTime() + BigInt(VALID_FOR);
      const signature = await account.signTypedData({
        domain: usdcDomain(config!), types: PAY_TYPES, primaryType: "ReceiveWithAuthorization",
        message: { from: account.address, to, value, validAfter: BigInt(0), validBefore, nonce },
      });
      return { valid_before: validBefore, signature };
    },
    [chainTime, config, privateKey]
  );

  /** Returns the new coin's address, or undefined. */
  const launch = useCallback(
    async (l: Launch) => {
      const result = await run(
        "launch",
        async () => {
          const order: LaunchOrder = {
            creator: privateKeyToAccount(privateKey).address,
            name: cleanText(l.name),
            symbol: l.symbol,
            feeBps: l.feeBps,
            pairing: {
              market: stringToHex(l.pairing?.market ?? "", { size: 32 }),
              isLong: l.pairing?.isLong ?? false,
              leverage: l.pairing?.leverage ?? 0,
              profitMultiple: l.pairing?.profitMultiple ?? 0,
            },
            stakeUsdc: toUnits(l.pairing ? l.stakeUsdc : 0),
            firstBuyUsdc: toUnits(l.firstBuyUsdc),
          };
          const salt = randomNonce();
          const cost = toUnits(LAUNCH_FEE_USDC) + order.stakeUsdc + order.firstBuyUsdc;
          const payment = await signPayment(launchpad!, cost, launchNonce(order, salt));
          return post<{ tx: string; coin: Address }>("/api/coins/launch", {
            creator: order.creator, name: order.name, symbol: order.symbol, about: cleanText(l.about), picture: l.picture,
            fee_bps: order.feeBps, market: l.pairing?.market ?? "", is_long: order.pairing.isLong, leverage: order.pairing.leverage,
            profit_multiple: order.pairing.profitMultiple, stake_usdc: order.stakeUsdc, first_buy_usdc: order.firstBuyUsdc,
            salt, ...payment,
          });
        },
        () => `${l.symbol} is live. Share its page so that others can find it.`
      );
      return result?.coin;
    },
    [launchpad, privateKey, run, signPayment]
  );

  const buy = useCallback(
    async (coin: Coin, usdc: number) => {
      const result = await run(
        "buy",
        async () => {
          const value = toUnits(usdc);
          const [minCoins, salt] = [leastOf(quoteBuy(coin, value)), randomNonce()];
          const payment = await signPayment(coin.address, value, buyNonce(minCoins, salt));
          return post<{ coins: string }>("/api/coins/buy", {
            coin: coin.address, buyer: address, usdc_in: value, min_coins: minCoins, salt, ...payment,
          });
        },
        ({ coins }) => `You bought ${formatCoins(coinsToNumber(BigInt(coins)))} ${coin.symbol} for ${formatUsd(usdc)}.`
      );
      return !!result;
    },
    [address, run, signPayment]
  );

  /** Without the engine, the holder's own wallet sells and pays the gas: a coin can always be sold. */
  const sell = useCallback(
    async (coin: Coin, coins: bigint) => {
      const result = await run(
        "sell",
        async () => {
          const account = privateKeyToAccount(privateKey);
          const message = {
            seller: account.address, coins, minUsdc: leastOf(quoteSell(coin, coins)), validBefore: chainTime() + BigInt(VALID_FOR),
            nonce: randomNonce(),
          };
          const signature = await account.signTypedData({
            domain: coinDomain(config!.chainId, coin.address), types: SELL_TYPES, primaryType: "Sell", message,
          });
          try {
            const reply = await post<{ usdc: string }>("/api/coins/sell", {
              coin: coin.address, seller: message.seller, coins, min_usdc: message.minUsdc, valid_before: message.validBefore,
              nonce: message.nonce, signature,
            });
            return BigInt(reply.usdc);
          } catch (error) {
            if (!isEngineFailure(error)) throw error;
          }
          const data = encodeFunctionData({ abi: coinAbi, functionName: "sell", args: [coins, message.minUsdc] });
          const hash = (await sendFromWallet(coin.address, data)) as Hex;
          const { logs } = await client!.getTransactionReceipt({ hash });
          const payments = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs });
          return payments.find((p) => p.args.to === account.address && p.address.toLowerCase() === config!.usdc.toLowerCase())?.args.value ?? message.minUsdc;
        },
        (usdc) => `You sold ${formatCoins(coinsToNumber(coins))} ${coin.symbol}. ${formatUsd(fromUnits(usdc))} is in your wallet.`
      );
      return !!result;
    },
    [chainTime, client, config, privateKey, run, sendFromWallet]
  );

  return { launchpad, coins, isUnavailable, pending, launch, buy, sell, reviews };
}

/** The newest purchases and sales, and the newest trades that ended. Both oldest first, from the coin itself. */
export function useCoinHistory(client: PublicClient | null, coin: Coin) {
  return useQuery({
    queryKey: ["coinHistory", coin.address, coin.swapCount, coin.tradeCount],
    enabled: !!client,
    staleTime: Infinity, // A new one changes the key
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const read = (functionName: "getSwaps" | "getTrades", count: number, shown: number) =>
        client!.readContract({
          address: coin.address, abi: coinAbi, functionName, args: [BigInt(Math.max(0, count - shown)), BigInt(shown)],
        });
      const [swaps, trades] = await Promise.all([
        read("getSwaps", coin.swapCount, SWAPS_SHOWN),
        read("getTrades", coin.tradeCount, TRADES_SHOWN),
      ]);
      return { swaps: swaps.map(readSwap), trades: trades.map(readTrade) };
    },
  });
}
