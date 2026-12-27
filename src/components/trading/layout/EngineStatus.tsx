"use client";

import React from "react";
import { Loader2, TriangleAlert } from "lucide-react";

/** Shown until the site has learned from the engine which vault it trades on. */
export const EngineConnecting: React.FC<{ isOffline: boolean }> = ({ isOffline }) => (
  <main className="min-h-screen flex flex-col items-center justify-center gap-4 p-6 text-center bg-[var(--bg)] text-[var(--t1)]">
    {isOffline ? (
      <>
        <TriangleAlert className="w-8 h-8 text-[var(--warn)]" />
        <h1 className="text-lg font-bold">Trading is not available right now</h1>
        <p role="status" className="text-sm text-[var(--t2)] max-w-md">
          Alvion&apos;s trading engine can&apos;t be reached. This page keeps trying and opens on its own.
        </p>
      </>
    ) : (
      <>
        <Loader2 className="w-8 h-8 text-[#4ECCA3] animate-spin" />
        <p role="status" className="text-sm text-[var(--t2)]">Connecting to Alvion...</p>
      </>
    )}
  </main>
);

/** Shown when the engine goes away while the vault is known. Traders can still get their money out. */
export const EngineOfflineNotice: React.FC<{ chainName: string }> = ({ chainName }) => (
  <div
    role="alert"
    className="flex items-center justify-center gap-2 px-4 py-2 border-b border-[var(--border)] bg-[var(--warn-soft)] text-[var(--warn)] text-[12px] text-center"
  >
    <TriangleAlert className="w-4 h-4 shrink-0" />
    <span>
      No new trades: Alvion can&apos;t be reached. You can still close your trades and withdraw through the contract
      itself. Your wallet then needs a little ETH on {chainName} for gas.
    </span>
  </div>
);
