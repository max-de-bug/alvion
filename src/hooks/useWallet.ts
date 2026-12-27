"use client";

import { useState, useCallback } from "react";
import {
  getOrCreateEmbeddedWallet, importEmbeddedWallet, isWalletBackedUp, markWalletBackedUp, resetEmbeddedWallet,
} from "@/lib/embeddedWallet";

/** The wallet that is kept in this browser. Only for code that runs there. */
export function useWallet() {
  const [wallet, setWallet] = useState(getOrCreateEmbeddedWallet);
  const [isBackedUp, setIsBackedUp] = useState(() => isWalletBackedUp(wallet.address));

  const resetWallet = useCallback(() => {
    setWallet(resetEmbeddedWallet());
    setIsBackedUp(false);
  }, []);

  /** Throws if the key is not valid. */
  const importWallet = useCallback((key: string) => {
    setWallet(importEmbeddedWallet(key));
    setIsBackedUp(true);
  }, []);

  /** The user proves that they saved the key by pasting it back. */
  const confirmBackup = useCallback(
    (key: string) => {
      const matches = key.trim().toLowerCase().replace(/^0x/, "") === wallet.privateKey.slice(2).toLowerCase();
      if (matches) {
        markWalletBackedUp(wallet.address);
        setIsBackedUp(true);
      }
      return matches;
    },
    [wallet]
  );

  return { ...wallet, isBackedUp, resetWallet, importWallet, confirmBackup };
}
