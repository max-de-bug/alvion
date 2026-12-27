"use client";

import React, { useState } from "react";

interface WalletBackupProps {
  privateKey: string;
  /** Returns false if this is not the wallet's key. */
  confirmBackup: (key: string) => boolean;
}

/** The key exists only in this browser. Ask for a copy, and have it pasted back to be sure that it was saved. */
export function WalletBackup({ privateKey, confirmBackup }: WalletBackupProps) {
  const [copied, setCopied] = useState(false);
  const [pasted, setPasted] = useState("");
  const [isWrong, setIsWrong] = useState(false);

  const handleConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    setIsWrong(!confirmBackup(pasted));
  };

  return (
    <form onSubmit={handleConfirm} className="p-3.5 bg-[#12181C] border border-amber-500/40 flex flex-col gap-2.5 text-[11.5px] leading-relaxed">
      <b className="text-white">Save your wallet key before you add money</b>
      <span className="text-[#8C9DA6]">
        The key is stored only in this browser. If you clear your browser data without a copy, the money in the wallet is
        lost, and nobody can recover it. Anyone who gets the key can take the money, so never share it.
      </span>
      <button
        type="button"
        onClick={async () => {
          await navigator.clipboard.writeText(privateKey);
          setCopied(true);
        }}
        className="h-9 px-4 bg-[#1A252B] text-amber-300 hover:bg-[#233139] border border-amber-500/40 font-semibold text-xs cursor-pointer"
      >
        {copied ? "Copied. Now save it in a password manager" : "1. Copy the key"}
      </button>
      <label className="flex flex-col gap-1.5 text-[11px] text-[#8C9DA6]">
        2. Paste it here from where you saved it
        <input
          type="password"
          value={pasted}
          onChange={(e) => setPasted(e.target.value)}
          autoComplete="off"
          className="w-full h-9 px-3 bg-[#090E11] border border-[#212D33] focus:border-[#4ECCA3]/60 text-xs text-white font-mono outline-none"
        />
      </label>
      {isWrong && <span role="alert" className="text-[#F43F5E]">That is not the key of this wallet.</span>}
      <button type="submit" className="h-9 px-4 bg-[#4ECCA3] hover:bg-[#43B892] text-black font-semibold text-xs cursor-pointer">
        I saved it. Show the deposit address
      </button>
    </form>
  );
}
