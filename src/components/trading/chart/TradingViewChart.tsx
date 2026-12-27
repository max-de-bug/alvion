"use client";

import React from "react";

interface TradingViewChartProps {
  marketName: string;
  className?: string;
}

/** Where the widget's own script would point its frame. Building it here keeps that script out of the page. */
function chartUrl(symbol: string) {
  const settings = {
    autosize: true,
    width: "100%",
    height: "100%",
    symbol,
    interval: "1", // One-minute candles: at high leverage, minutes are what matter
    timezone: "Etc/UTC",
    theme: "dark",
    style: "1", // Candlesticks
    enable_publishing: false,
    allow_symbol_change: false,
    hide_side_toolbar: true,
    withdateranges: false,
    save_image: false,
    backgroundColor: "#10171a",
    gridColor: "rgba(255, 255, 255, 0.035)",
    overrides: {
      "mainSeriesProperties.candleStyle.upColor": "#4ECCA3",
      "mainSeriesProperties.candleStyle.downColor": "#EB4D5C",
      "mainSeriesProperties.candleStyle.borderUpColor": "#4ECCA3",
      "mainSeriesProperties.candleStyle.borderDownColor": "#EB4D5C",
      "mainSeriesProperties.candleStyle.wickUpColor": "#4ECCA3",
      "mainSeriesProperties.candleStyle.wickDownColor": "#EB4D5C",
    },
  };
  return `https://www.tradingview-widget.com/embed-widget/advanced-chart/?locale=en#${encodeURIComponent(JSON.stringify(settings))}`;
}

/** Binance's chart of the same coin. It runs in a frame of its own, because traders' keys are in this page. */
export const TradingViewChart = React.memo<TradingViewChartProps>(function TradingViewChart({ marketName, className = "" }) {
  const symbol = `BINANCE:${marketName}USDT`;
  const url = chartUrl(symbol);

  return (
    <div className={`relative w-full flex-1 min-h-0 overflow-hidden bg-[#10171a] ${className}`}>
      <iframe
        key={url}
        src={url}
        title={`Price chart of ${marketName}`}
        sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        className="absolute inset-0 w-full h-full border-0"
      />
    </div>
  );
});
