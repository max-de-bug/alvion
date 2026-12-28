"use client";

import React from "react";
import { formatFee } from "@/lib/launchpad";

/** What every purchase and sale of a coin costs: "1.5% fee". */
export const FeeBadge: React.FC<{ feeBps: number }> = ({ feeBps }) => (
  <span className="px-1.5 py-0.5 text-[11px] font-bold bg-[var(--surface-3)] text-[var(--t2)] whitespace-nowrap">{formatFee(feeBps)} fee</span>
);
