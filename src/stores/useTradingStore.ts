import { create } from "zustand";

export type ActiveTab = "trade" | "launchpad" | "vault" | "docs";

export interface Notification {
  text: string;
  tone: "info" | "good" | "bad";
}

interface TradingState {
  selectedMarketName: string;
  /** The stake that was asked for, in USDC. The market's limits can make the trade's stake another. */
  betUsdc: number;
  leverage: number;
  activeTab: ActiveTab;
  notification: Notification | null;

  setSelectedMarketName: (market: string) => void;
  setBetUsdc: (bet: number) => void;
  setLeverage: (leverage: number) => void;
  setActiveTab: (tab: ActiveTab) => void;
  notify: (text: string, tone?: Notification["tone"], durationMs?: number) => void;
}

let notificationTimer: ReturnType<typeof setTimeout> | null = null;

export const useTradingStore = create<TradingState>((set) => ({
  selectedMarketName: "BTC",
  betUsdc: 5,
  leverage: 10,
  activeTab: "trade",
  notification: null,

  setSelectedMarketName: (selectedMarketName) => set({ selectedMarketName }),
  setBetUsdc: (betUsdc) => set({ betUsdc }),
  setLeverage: (leverage) => set({ leverage }),
  setActiveTab: (activeTab) => set({ activeTab }),

  notify: (text, tone = "info", durationMs = 6000) => {
    if (notificationTimer) clearTimeout(notificationTimer);
    set({ notification: { text, tone } });
    notificationTimer = setTimeout(() => {
      set({ notification: null });
      notificationTimer = null;
    }, durationMs);
  },
}));
