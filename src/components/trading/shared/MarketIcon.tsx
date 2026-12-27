"use client";

import React, { useState } from "react";

const ASSET_LOGOS: Record<string, string> = {
  BTC: "https://assets.coingecko.com/coins/images/1/small/bitcoin.png",
  ETH: "https://assets.coingecko.com/coins/images/279/small/ethereum.png",
  SOL: "https://assets.coingecko.com/coins/images/4128/small/solana.png",
  AVAX: "https://assets.coingecko.com/coins/images/12559/small/Avalanche_Circle_RedWhite_Trans.png",
};

interface MarketIconProps {
  symbol: string;
  size?: number;
  className?: string;
}

// Vercel Best Practice: rerender-memo & isolated rendering
export const MarketIcon = React.memo<MarketIconProps>(function MarketIcon({
  symbol,
  size = 22,
  className = "",
}) {
  const [hasError, setHasError] = useState(false);
  const cleanSymbol = symbol.replace("-PERP", "").replace("-USD", "").replace("-USDCX", "");
  const logoUrl = ASSET_LOGOS[cleanSymbol];

  if (logoUrl && !hasError) {
    return (
      <div
        className={`shrink-0 overflow-hidden rounded-full bg-[#151D22] border border-[#232F36] flex items-center justify-center select-none ${className}`}
        style={{ width: size, height: size }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={logoUrl}
          alt={cleanSymbol}
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          onError={() => setHasError(true)}
          className="w-full h-full object-cover"
        />
      </div>
    );
  }

  // Minimalist fallback badge with 2-letter uppercase symbol
  return (
    <div
      className={`shrink-0 rounded-full bg-[#162026] border border-[#24333D] text-[#8EA2AF] flex items-center justify-center font-mono font-bold select-none ${className}`}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(8, Math.round(size * 0.42)),
      }}
    >
      {cleanSymbol.slice(0, 2)}
    </div>
  );
});

