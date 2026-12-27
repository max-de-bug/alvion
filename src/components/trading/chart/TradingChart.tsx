"use client";

import React from "react";
import { TradingViewChart } from "./TradingViewChart";

interface TradingChartProps {
  marketName: string;
  className?: string;
}

/** The coin's price over the last minutes. Its size comes from `className`. */
export const TradingChart = React.memo<TradingChartProps>(function TradingChart({ marketName, className = "" }) {
  return (
    <div className={`flex flex-col min-w-0 border border-[#1e272c] bg-[#10171a] overflow-hidden select-none ${className}`}>
      <TradingViewChart marketName={marketName} />
    </div>
  );
});
