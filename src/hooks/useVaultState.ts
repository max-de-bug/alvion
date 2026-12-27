"use client";

import { useQuery } from "@tanstack/react-query";
import { stringToHex, type PublicClient } from "viem";
import { fromUnits, vaultAbi, type SettlementConfig } from "@/lib/settlement";

export interface VaultMarket {
  symbol: string;
  isActive: boolean;
  maxLeverage: number;
  maxBetUsdc: number;
  /** What traders have won in this market, less what they lost. */
  netPayoutUsdc: number;
  /** The market takes no new trades once traders have won this much in it, net. */
  maxNetPayoutUsdc: number;
}

export interface VaultState {
  /** The owner's money, which pays traders' wins. */
  liquidityUsdc: number;
  /** The most that the open trades can still win. The vault keeps it aside, so every winner is paid. */
  reservedUsdc: number;
  /** The stakes of open trades. */
  stakesUsdc: number;
  /** All USDC that the contract holds. */
  heldUsdc: number;
  /** The contract's own check: it holds every stake and its own money, and that money covers every possible win. */
  isSolvent: boolean;
  markets: Record<string, VaultMarket>;
}

/** The vault as the contract itself reports it. */
export function useVaultState(config: SettlementConfig | null, client: PublicClient | null) {
  return useQuery<VaultState>({
    queryKey: ["vaultState", config?.vault],
    enabled: !!config && !!client,
    refetchInterval: 15_000,
    queryFn: async () => {
      const vault = { address: config!.vault, abi: vaultAbi } as const;
      const [liquidity, reserved, stakes, [isSolvent, held], ...markets] = await Promise.all([
        client!.readContract({ ...vault, functionName: "totalVaultLiquidityUsdc" }),
        client!.readContract({ ...vault, functionName: "totalReservedUsdc" }),
        client!.readContract({ ...vault, functionName: "totalLockedMarginUsdc" }),
        client!.readContract({ ...vault, functionName: "checkSolvencyInvariant" }),
        ...Object.keys(config!.markets).map(async (symbol): Promise<VaultMarket> => {
          const [isActive, , maxLeverage, maxBet, maxNetPayout, netPayout] = await client!.readContract({
            ...vault,
            functionName: "markets",
            args: [stringToHex(symbol, { size: 32 })],
          });
          return {
            symbol,
            isActive,
            maxLeverage: Number(maxLeverage),
            maxBetUsdc: fromUnits(maxBet),
            netPayoutUsdc: fromUnits(netPayout),
            maxNetPayoutUsdc: fromUnits(maxNetPayout),
          };
        }),
      ]);
      return {
        liquidityUsdc: fromUnits(liquidity),
        reservedUsdc: fromUnits(reserved),
        stakesUsdc: fromUnits(stakes),
        heldUsdc: fromUnits(held),
        isSolvent,
        markets: Object.fromEntries(markets.map((market) => [market.symbol, market])),
      };
    },
  });
}
