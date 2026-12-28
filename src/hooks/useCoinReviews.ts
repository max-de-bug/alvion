"use client";

import { useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { privateKeyToAccount } from "viem/accounts";
import { post } from "@/hooks/useSettlement";
import { useTradingStore } from "@/stores/useTradingStore";
import { reviewMessage, type Decision, type Details, type Review, type Reviews } from "@/lib/coinReviews";
import type { Hex } from "@/lib/settlement";

interface Status {
  reviews: Reviews;
  /** This wallet may decide about coins. */
  isReviewer: boolean;
  /** False: there is nobody to check new coins, so the site takes none. */
  takesLaunches: boolean;
}

interface Options {
  address: string;
  privateKey: Hex;
  isShown: boolean;
  chainTime: () => bigint;
}

export type CoinReviews = ReturnType<typeof useCoinReviews>;

/** What Alvion decided about coins. It isn't on the chain, so it comes from the site's server. */
export function useCoinReviews({ address, privateKey, isShown, chainTime }: Options) {
  const queryClient = useQueryClient();
  const notify = useTradingStore((s) => s.notify);
  const [deciding, setDeciding] = useState<string | null>(null);

  const { data: status = null, isError: isUnavailable } = useQuery<Status>({
    queryKey: ["coinReviews", address],
    enabled: isShown,
    refetchInterval: 15_000,
    queryFn: async () => {
      const data = await (await fetch(`/api/coins?address=${address}`)).json();
      if (!data.success) throw new Error("The reviews can't be read");
      return data;
    },
  });

  /** The server listens only to reviewers, so their wallet signs what they ask for. */
  const ask = useCallback(
    async <T,>(action: Decision | "read", coin: string) => {
      const signedAt = Number(chainTime());
      const signature = await privateKeyToAccount(privateKey).signMessage({ message: reviewMessage(action, coin, signedAt) });
      return post<T>("/api/coins/review", { action, coin, signed_at: signedAt, signature });
    },
    [chainTime, privateKey]
  );

  const decide = useCallback(
    async (coin: { address: string; symbol: string }, decision: Decision) => {
      setDeciding(coin.address);
      try {
        await ask(decision, coin.address);
        notify(decision === "hide" ? `${coin.symbol} is off the lists.` : `Everyone can see ${coin.symbol} now.`, "good");
      } catch (error) {
        notify((error as Error).message, "bad", 10_000);
      } finally {
        await queryClient.invalidateQueries({ queryKey: ["coinReviews"] });
        setDeciding(null);
      }
    },
    [ask, notify, queryClient]
  );

  return { status, isUnavailable, deciding, decide, ask };
}

/** For reviewers: what a coin's creator wrote and drew, also before anybody has decided about it. */
export const useCoinDetails = (coin: string, review: Review | undefined, ask: CoinReviews["ask"]) =>
  useQuery({
    queryKey: ["coinDetails", coin, review?.state],
    enabled: !!review, // Otherwise nothing was saved for this coin
    staleTime: Infinity,
    queryFn: async () => (await ask<{ details: Details }>("read", coin)).details,
  });
