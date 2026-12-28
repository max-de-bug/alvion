"use client";

import { useCallback, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BaseError, bytesToHex, createPublicClient, createWalletClient, encodeFunctionData, hexToBigInt, hexToString, http,
  isAddressEqual, parseSignature, stringToHex, zeroAddress, type Address,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  CLOSE_TYPES, ORDER_TYPES, PERMIT_TYPES, UNIT, WITHDRAW_TYPES, fromUnits, toUnits, usdcAbi, usdcDomain, vaultAbi,
  vaultDomain, type EngineStatus, type Hex, type OpenTrade, type SettlementConfig,
} from "@/lib/settlement";

const CONFIG_KEY = "alvion_settlement"; // The last known vault, so that traders can get out without the engine
const NO_PRICES: Record<string, number> = {};
/** The engine could not do it, although nothing is wrong with the request. */
const ENGINE_FAILURES = ["ENGINE_OFFLINE", "INTERNAL_ENGINE_ERROR"];

interface Account {
  /** USDC in the trader's wallet. */
  balance: number;
  trades: OpenTrade[];
  /** The last prices that the vault has seen. Used while the engine is away. */
  prices: Record<string, number>;
  /** How far the chain's clock is ahead of this device's, in milliseconds. */
  chainAheadMs: number;
}

export interface Bet {
  market: string;
  isLong: boolean;
  marginUsdc: number;
  leverage: number;
}

export interface Opened {
  tx: string;
  positionId: string;
  /** Null if the price takes longer than usual. The trade is open anyway. */
  entryPrice: number | null;
}

/** How a trade ended that its trader didn't close: it lost 90% of its stake, or the contract closed it. */
export type Outcome = { kind: "liquidated" } | { kind: "closed"; pnlUsdc: number };

export interface Closed {
  tx: string;
  /** What the trade won after the fee (+), or lost (-). */
  pnlUsdc: number;
  exitPrice: number;
}

/** Sends numbers as text, so that none of the signed digits gets lost. */
export async function post<T>(url: string, body: unknown): Promise<T> {
  const data = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body, (_, value) => (typeof value === "bigint" ? value.toString() : value)),
  })
    .then((res) => res.json())
    .catch(() => {
      throw new SettlementError("Alvion's server is not reachable", "ENGINE_OFFLINE");
    });
  if (!data.success) throw new SettlementError(data.error ?? "The request failed", data.error_code);
  return data as T;
}

export class SettlementError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

/** True if the engine could not do something that the trader's own wallet still can. */
export const isEngineFailure = (error: unknown) =>
  error instanceof SettlementError && ENGINE_FAILURES.includes(error.code ?? "");

function lastKnownConfig(): SettlementConfig | null {
  try {
    return JSON.parse(localStorage.getItem(CONFIG_KEY) ?? "null");
  } catch {
    return null;
  }
}

export const randomNonce = () => hexToBigInt(bytesToHex(crypto.getRandomValues(new Uint8Array(8))));

/** An open trade as the page shows it, from what the contract returns. */
export const readPosition = (p: {
  id: bigint; market: Hex; isLong: boolean; leverage: number; marginUsdc: bigint; sizeUsd: bigint; entryPrice: bigint; exitTime: bigint;
}): OpenTrade => ({
  id: p.id.toString(),
  market: hexToString(p.market, { size: 32 }),
  isLong: p.isLong,
  leverage: p.leverage,
  marginUsdc: fromUnits(p.marginUsdc),
  sizeUsd: fromUnits(p.sizeUsd),
  entryPrice: fromUnits(p.entryPrice),
  exitAt: Number(p.exitTime) * 1000,
});

/** Trading on the deployed vault. `config` is null until the engine has told which vault that is. */
export function useSettlement(address: string, privateKey: Hex) {
  const queryClient = useQueryClient();
  const [savedConfig] = useState(lastKnownConfig);

  // Prices, the chain's time and the vault's room for new trades, from the engine every 2 seconds
  const { data: status = null, isError: isEngineOffline } = useQuery<EngineStatus & { receivedAt: number }>({
    queryKey: ["engineStatus"],
    queryFn: async () => {
      const data = await (await fetch("/api/settlement")).json();
      // Throwing keeps the last known status
      if (!data.success || !data.enabled) throw new Error(data.error ?? "The engine runs without a vault");
      try {
        localStorage.setItem(CONFIG_KEY, JSON.stringify(data.config));
      } catch {
        // Only needed when the engine is offline
      }
      return { ...data, receivedAt: Date.now() };
    },
    refetchInterval: 2000,
    retry: false,
  });
  const config = status?.config ?? savedConfig;

  const client = useMemo(
    () => (config ? createPublicClient({ transport: http(config.rpcUrl, { batch: { wait: 20 } }) }) : null),
    [config]
  );

  // The trader's USDC and open trades, from the contract itself
  const { data: account = null } = useQuery<Account>({
    queryKey: ["account", config?.vault, address],
    enabled: !!config && !!client,
    refetchInterval: 3000,
    queryFn: async () => {
      const [vault, usdc, trader] = [config!.vault, config!.usdc, address as Address];
      const symbols = Object.keys(config!.markets);
      const [block, balance, open, ...markets] = await Promise.all([
        client!.getBlock(),
        client!.readContract({ address: usdc, abi: usdcAbi, functionName: "balanceOf", args: [trader] }),
        client!.readContract({ address: vault, abi: vaultAbi, functionName: "getOpenPositions", args: [trader] }),
        ...symbols.map((symbol) =>
          client!
            .readContract({ address: vault, abi: vaultAbi, functionName: "markets", args: [stringToHex(symbol, { size: 32 })] })
            .catch(() => null)
        ),
      ]);
      return {
        balance: fromUnits(balance),
        // A block's time is in whole seconds, and a quiet chain's latest block may be old: then the device's counts
        chainAheadMs: Math.max(0, Number(block.timestamp) * 1000 - Date.now()),
        prices: Object.fromEntries(
          symbols.flatMap((symbol, i) => {
            const lastPrice = markets[i]?.[6];
            return lastPrice ? [[symbol, fromUnits(lastPrice)]] : [];
          })
        ),
        trades: open.map(readPosition),
      };
    },
  });

  // The engine's prices are newer. Without it, the contract's last ones show about where trades stand
  const prices = (!isEngineOffline && status?.pricesAreFresh ? status.prices : account?.prices) ?? NO_PRICES;

  const refresh = useCallback(() => {
    for (const key of ["account", "engineStatus", "vaultState", "coins"]) queryClient.invalidateQueries({ queryKey: [key] });
  }, [queryClient]);

  /** The chain's time now, in seconds. Device clocks are often off. */
  const chainTime = useCallback(() => {
    const local = Date.now() / 1000;
    const chain = status ? status.serverTime + (Date.now() - status.receivedAt) / 1000 : local;
    return BigInt(Math.floor(chain));
  }, [status]);

  /** Lets the vault take USDC from this wallet, up to what the wallet holds now. Needs no gas. */
  const approveUsdc = useCallback(
    async (atLeastUsdc: number) => {
      const owner = privateKeyToAccount(privateKey);
      const usdc = { address: config!.usdc, abi: usdcAbi, args: [owner.address] } as const;
      const [balance, nonce] = await Promise.all([
        client!.readContract({ ...usdc, functionName: "balanceOf" }),
        client!.readContract({ ...usdc, functionName: "nonces" }),
      ]);
      const value = balance > toUnits(atLeastUsdc) ? balance : toUnits(atLeastUsdc);
      const message = { owner: owner.address, spender: config!.vault, value, nonce, deadline: chainTime() + BigInt(600) };
      const signature = await owner.signTypedData({ domain: usdcDomain(config!), types: PERMIT_TYPES, primaryType: "Permit", message });
      await post("/api/settlement/permit", { owner: message.owner, value, nonce, deadline: message.deadline, signature });
    },
    [chainTime, client, config, privateKey]
  );

  /** Opens a trade. The contract locks it in at once, and it gets the price of a few seconds later. */
  const placeTrade = useCallback(
    async ({ market, isLong, marginUsdc, leverage }: Bet): Promise<Opened> => {
      if (!config || !status || isEngineOffline) {
        throw new SettlementError("Alvion is not reachable right now, so no new trades can start", "ENGINE_OFFLINE");
      }
      const trader = privateKeyToAccount(privateKey);
      const signed = async () => {
        const message = {
          trader: trader.address, market, isLong, marginUsdc: toUnits(marginUsdc), leverage: BigInt(leverage),
          signedAt: chainTime(), nonce: randomNonce(),
        };
        const signature = await trader.signTypedData({ domain: vaultDomain(config), types: ORDER_TYPES, primaryType: "Order", message });
        return {
          trader: trader.address, market, is_long: isLong, margin_usdc: message.marginUsdc, leverage: message.leverage,
          signed_at: message.signedAt, nonce: message.nonce, signature,
        };
      };
      type Reply = { tx: string; positionId: number; entryPrice: number | null };
      const reply = await post<Reply>("/api/trade", await signed()).catch(async (error) => {
        if (!(error instanceof SettlementError) || error.code !== "APPROVAL_NEEDED") throw error;
        await approveUsdc(marginUsdc);
        // The engine takes each signed trade only once, and this one is a few seconds old now
        return post<Reply>("/api/trade", await signed());
      });
      refresh();
      return { tx: reply.tx, positionId: String(reply.positionId), entryPrice: reply.entryPrice === null ? null : reply.entryPrice / UNIT };
    },
    [approveUsdc, chainTime, config, isEngineOffline, privateKey, refresh, status]
  );

  /** Closes a trade through the engine, at the price of a few seconds from now. */
  const closeTrade = useCallback(
    async (trade: OpenTrade): Promise<Closed> => {
      if (!config) throw new SettlementError("The vault is not known yet");
      const trader = privateKeyToAccount(privateKey);
      const message = { trader: trader.address, positionId: BigInt(trade.id), signedAt: chainTime() };
      const signature = await trader.signTypedData({ domain: vaultDomain(config), types: CLOSE_TYPES, primaryType: "ClosePosition", message });
      type Reply = { tx: string; pnlUsdc: number; exitPrice: number };
      try {
        const reply = await post<Reply>("/api/settlement/close", {
          position_id: message.positionId, signed_at: message.signedAt, signature,
        });
        return { tx: reply.tx, pnlUsdc: reply.pnlUsdc / UNIT, exitPrice: reply.exitPrice / UNIT };
      } finally {
        refresh();
      }
    },
    [chainTime, config, privateKey, refresh]
  );

  /** How a trade that is no longer open ended, from the contract's events. Null if that can't be read. */
  const outcomeOf = useCallback(
    async (trade: OpenTrade): Promise<Outcome | null> => {
      if (!client || !config) return null;
      try {
        // It ended a moment ago, so the last few hundred blocks hold it
        const latest = await client.getBlockNumber();
        const blocks = { fromBlock: latest > BigInt(300) ? latest - BigInt(300) : BigInt(0), toBlock: latest };
        const positionId = BigInt(trade.id);
        const [liquidated, closed] = await Promise.all([
          client.getContractEvents({ address: config.vault, abi: vaultAbi, eventName: "PositionLiquidated", args: { positionId }, ...blocks }),
          client.getContractEvents({ address: config.vault, abi: vaultAbi, eventName: "PositionClosed", args: { positionId }, ...blocks }),
        ]);
        if (liquidated.length > 0) return { kind: "liquidated" };
        const pnl = closed.at(-1)?.args.pnlUsdc;
        return pnl === undefined ? null : { kind: "closed", pnlUsdc: fromUnits(pnl) };
      } catch {
        return null;
      }
    },
    [client, config]
  );

  /** Sends a transaction from the trader's own wallet, which pays the gas. For when the engine is away. */
  const sendFromWallet = useCallback(
    async (to: Address, data: Hex): Promise<string> => {
      const account = privateKeyToAccount(privateKey);
      if ((await client!.getBalance({ address: account.address })) === BigInt(0)) {
        throw new SettlementError(
          `Your wallet needs a little ETH on ${config!.chainName} to pay for this itself. Send some to it, then try again.`
        );
      }
      try {
        const wallet = createWalletClient({ account, transport: http(config!.rpcUrl) });
        const hash = await wallet.sendTransaction({ chain: null, to, data });
        const receipt = await client!.waitForTransactionReceipt({ hash });
        if (receipt.status !== "success") throw new SettlementError(`The contract refused it (transaction ${hash})`);
        return hash;
      } catch (error) {
        throw error instanceof BaseError ? new SettlementError(error.shortMessage) : error;
      } finally {
        refresh();
      }
    },
    [client, config, privateKey, refresh]
  );

  /**
   * Without the engine: asks the contract to close a trade. The engine closes it within seconds if it runs.
   * Otherwise the trader may close it with `forceClose` 5 minutes later.
   */
  const requestClose = useCallback(
    (trade: OpenTrade) =>
      sendFromWallet(config!.vault, encodeFunctionData({ abi: vaultAbi, functionName: "requestClose", args: [BigInt(trade.id)] })),
    [config, sendFromWallet]
  );

  const forceClose = useCallback(
    (trade: OpenTrade) =>
      sendFromWallet(config!.vault, encodeFunctionData({ abi: vaultAbi, functionName: "forceClose", args: [BigInt(trade.id)] })),
    [config, sendFromWallet]
  );

  /** Sends USDC to another address. Without the engine, the trader's own wallet sends it and pays the gas. */
  const withdraw = useCallback(
    async (to: Address, amount: number): Promise<string> => {
      if (!config) throw new SettlementError("The vault is not known yet");
      if ([config.vault, config.usdc, zeroAddress].some((address) => isAddressEqual(address, to))) {
        throw new SettlementError("USDC sent to this address would be lost");
      }
      const trader = privateKeyToAccount(privateKey);
      const now = Math.max(Math.floor(Date.now() / 1000), Number(chainTime()));
      const message = {
        from: trader.address,
        to,
        value: toUnits(amount),
        validAfter: BigInt(0),
        validBefore: BigInt(now + 600),
        nonce: bytesToHex(crypto.getRandomValues(new Uint8Array(32))),
      };
      const signature = await trader.signTypedData({
        domain: usdcDomain(config), types: WITHDRAW_TYPES, primaryType: "TransferWithAuthorization", message,
      });
      const { from, value, validAfter, validBefore, nonce } = message;
      try {
        const reply = await post<{ tx: string }>("/api/settlement/withdraw", {
          from, to, value, valid_before: validBefore, nonce, signature,
        });
        refresh();
        return reply.tx;
      } catch (error) {
        if (!isEngineFailure(error)) throw error;
      }
      const { r, s, yParity } = parseSignature(signature);
      return sendFromWallet(
        config.usdc,
        encodeFunctionData({
          abi: usdcAbi,
          functionName: "transferWithAuthorization",
          args: [from, to, value, validAfter, validBefore, nonce, 27 + yParity, r, s],
        })
      );
    },
    [chainTime, config, privateKey, refresh, sendFromWallet]
  );

  return {
    config,
    status,
    isEngineOffline,
    chainAheadMs: account?.chainAheadMs ?? 0,
    client,
    account,
    prices,
    placeTrade,
    closeTrade,
    outcomeOf,
    requestClose,
    forceClose,
    withdraw,
    chainTime,
    sendFromWallet,
  };
}
