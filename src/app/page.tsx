"use client";

import React, { Suspense, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { useLaunchpad } from "@/hooks/useLaunchpad";
import { useTrading } from "@/hooks/useTrading";
import type { ActiveTab } from "@/stores/useTradingStore";
import {
  EngineConnecting,
  EngineOfflineNotice,
  NotificationToast,
  TradingChart,
  TradingFooter,
  TradingHeader,
} from "@/components/trading";
import { BetPanel, CoinPicker, TradeCard } from "@/components/trading/simple";
import { formatPrice } from "@/lib/format";

// Loaded when they are opened, so that the trading screen comes up first
const VaultTab = dynamic(() => import("@/components/trading/portfolio/VaultTab").then((m) => m.VaultTab), { ssr: false });
const LaunchpadTab = dynamic(() => import("@/components/trading/launchpad/LaunchpadTab").then((m) => m.LaunchpadTab), { ssr: false });
const HowItWorks = dynamic(() => import("@/components/trading/portfolio/HowItWorks").then((m) => m.HowItWorks), {
  ssr: false,
});
const AccountModal = dynamic(() => import("@/components/trading/modals/AccountModal").then((m) => m.AccountModal), {
  ssr: false,
});

const noSubscription = () => () => {};

/**
 * The account and its key are kept in the browser, so the server can't know them. Drawing the page only there
 * avoids showing a placeholder account first.
 */
export default function Home() {
  const isBrowser = useSyncExternalStore(noSubscription, () => true, () => false);
  return isBrowser ? <TradingPage /> : <div className="min-h-screen bg-[var(--bg)]" />;
}

function TradingPage() {
  const t = useTrading();
  const [accountTab, setAccountTab] = useState<"deposit" | "account" | null>(null);
  // Every coin has a link of its own: /?coin=0x...
  const openCoin = useSearchParams().get("coin");
  const activeTab: ActiveTab = openCoin ? "launchpad" : t.activeTab;
  const launchpad = useLaunchpad({ ...t, config: t.settlement, isShown: activeTab === "launchpad" });

  const setOpenCoin = (coin: string | null) => {
    t.setActiveTab("launchpad"); // Where the browser's back button leads
    window.history.pushState(null, "", coin ? `/?coin=${coin}` : "/");
  };
  const openTab = (tab: ActiveTab) => {
    t.setActiveTab(tab);
    if (openCoin) window.history.pushState(null, "", "/");
  };

  if (!t.settlement) return <EngineConnecting isOffline={t.isEngineOffline} />;
  const settlement = t.settlement;
  const decimalsOf = (symbol: string) => settlement.markets[symbol]?.priceDecimals ?? 2;

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--t1)] flex flex-col font-sans selection:bg-[#4ECCA3] selection:text-black">
      <TradingHeader
        activeTab={activeTab}
        setActiveTab={openTab}
        settlement={settlement}
        walletBalance={t.walletBalance}
        alias={t.alias}
        onOpenAccount={setAccountTab}
      />
      {t.isEngineOffline && <EngineOfflineNotice chainName={settlement.chainName} />}
      <NotificationToast notification={t.notification} />

      <main className="flex-1 flex flex-col min-w-0">
        {activeTab === "trade" ? (
          <div className="flex-1 grid gap-3 p-3 lg:grid-cols-[minmax(0,1fr)_380px]">
            <section aria-label="Price" className="flex flex-col gap-3 min-w-0">
              <CoinPicker markets={t.markets} selected={t.market?.symbol} onSelect={t.setMarket} />
              {t.market && (
                <>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <p className="flex items-baseline gap-3">
                      <span className="text-[13px] text-[var(--t2)]">{t.market.symbol} now</span>
                      <span className="text-[28px] font-bold font-mono tabular-nums text-white">
                        {formatPrice(t.market.price, t.market.priceDecimals)}
                      </span>
                    </p>
                    <p className="text-[11px] text-[var(--t3)]">
                      Trades use Nado&apos;s price, shown here. The chart is Binance&apos;s.
                    </p>
                  </div>
                  <TradingChart marketName={t.market.symbol} className="h-[46vh] min-h-[300px] lg:h-auto lg:flex-1 lg:min-h-[520px]" />
                </>
              )}
            </section>

            <aside aria-label="Trade" className="flex flex-col gap-3">
              <BetPanel
                market={t.market}
                bets={t.bets}
                bet={t.bet}
                onBetChange={t.setBet}
                leverages={t.leverages}
                leverage={t.leverage}
                onLeverageChange={t.setLeverage}
                walletBalance={t.walletBalance}
                vaultRoomUsdc={t.vaultRoomUsdc}
                pendingSide={t.pendingSide}
                onPlace={t.placeBet}
                isEngineOffline={t.isEngineOffline}
                isRegionBlocked={t.isRegionBlocked}
                onDeposit={() => setAccountTab("deposit")}
              />
              {t.trades.length > 0 && (
                <section aria-label="Your trades" className="flex flex-col gap-2">
                  <h2 className="text-[12px] font-semibold uppercase tracking-wider text-[var(--t3)] mt-1">Your trades</h2>
                  {t.trades.map((trade) => (
                    <TradeCard
                      key={trade.id}
                      trade={trade}
                      price={t.prices[trade.market]}
                      priceDecimals={decimalsOf(trade.market)}
                      action={t.actions[trade.id]}
                      isEngineOffline={t.isEngineOffline}
                      chainAheadMs={t.chainAheadMs}
                      onTakeOut={t.takeOut}
                      onAskToClose={t.askToClose}
                      onCloseMyself={t.closeMyself}
                    />
                  ))}
                </section>
              )}
            </aside>
          </div>
        ) : activeTab === "launchpad" ? (
          <div className="p-3 max-w-7xl mx-auto w-full">
            <Suspense fallback={<p className="p-8 text-center text-xs text-[var(--t3)]">Loading the launchpad...</p>}>
              <LaunchpadTab
                launchpad={launchpad}
                settlement={settlement}
                client={t.client}
                markets={t.markets}
                prices={t.prices}
                address={t.address}
                walletBalance={t.walletBalance}
                chainAheadMs={t.chainAheadMs}
                isEngineOffline={t.isEngineOffline}
                isRegionBlocked={t.isRegionBlocked}
                openCoin={openCoin}
                onOpenCoin={setOpenCoin}
                onDeposit={() => setAccountTab("deposit")}
              />
            </Suspense>
          </div>
        ) : activeTab === "vault" ? (
          <div className="p-3 max-w-7xl mx-auto w-full">
            <Suspense fallback={<p className="p-8 text-center text-xs text-[var(--t3)]">Loading the vault...</p>}>
              <VaultTab
                settlement={settlement}
                vault={t.vault}
                isUnavailable={t.isVaultUnavailable}
                onBackToTrade={() => t.setActiveTab("trade")}
              />
            </Suspense>
          </div>
        ) : (
          <div className="p-3 max-w-7xl mx-auto w-full">
            <Suspense fallback={<p className="p-8 text-center text-xs text-[var(--t3)]">Loading...</p>}>
              <HowItWorks settlement={settlement} />
            </Suspense>
          </div>
        )}
      </main>

      <TradingFooter onOpenTab={openTab} hasLaunchpad={!!settlement.launchpad} settlementName={settlement.chainName} />

      {accountTab && (
        <AccountModal
          isOpen
          onClose={() => setAccountTab(null)}
          initialTab={accountTab}
          address={t.address}
          alias={t.alias}
          settlement={settlement}
          walletBalance={t.walletBalance}
          privateKey={t.privateKey}
          importWallet={t.importWallet}
          isBackedUp={t.isBackedUp}
          confirmBackup={t.confirmBackup}
          withdraw={t.withdraw}
          resetAccount={t.resetAccount}
        />
      )}
    </div>
  );
}
