"use client";

import React, { useState } from "react";

/** A coin's picture, or its first letters if there is none to show. */
export const CoinPicture = React.memo<{ symbol: string; src: string | null | undefined; size: number }>(function CoinPicture({ symbol, src, size }) {
  const [broken, setBroken] = useState<string | null>(null);
  const box = "shrink-0 border border-[var(--border)] bg-[var(--surface-3)] select-none";
  if (src && src !== broken) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt="" width={size} height={size} onError={() => setBroken(src)} className={`${box} object-cover`} style={{ width: size, height: size }} />;
  }
  return (
    <span aria-hidden className={`${box} grid place-items-center font-mono font-bold text-[var(--t2)]`} style={{ width: size, height: size, fontSize: size * 0.32 }}>
      {symbol.slice(0, 3)}
    </span>
  );
});
