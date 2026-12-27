"use client";

import React, { useState } from "react";
import { getAddress, isAddress, isAddressEqual, type Address } from "viem";
import { MIN_WITHDRAWAL_USDC, type SettlementConfig } from "@/lib/settlement";

interface WithdrawFormProps {
  settlement: SettlementConfig;
  address: string;
  balance: number;
  onWithdraw: (to: Address, amount: number) => Promise<string>;
}

/** Sends USDC out of the embedded wallet. The trader signs, and the engine pays the gas. */
export function WithdrawForm({ settlement, address, balance, onWithdraw }: WithdrawFormProps) {
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [message, setMessage] = useState<{ isError: boolean; text: string } | null>(null);

  const fail = (text: string) => setMessage({ isError: true, text });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = to.trim();
    const value = Number(amount);
    if (!isAddress(target)) return fail("That is not a valid address.");
    if (isAddressEqual(target, address as Address)) return fail("That is this wallet's own address.");
    if (!(value >= MIN_WITHDRAWAL_USDC)) return fail(`The smallest withdrawal is ${MIN_WITHDRAWAL_USDC} USDC.`);
    if (value > balance) return fail(`You have ${balance.toFixed(2)} USDC available.`);
    const question = `Send ${value} USDC to\n${getAddress(target)}\non ${settlement.chainName}? This cannot be undone.`;
    if (!window.confirm(question)) return;

    setIsSending(true);
    setMessage(null);
    try {
      await onWithdraw(getAddress(target), value);
      setMessage({ isError: false, text: `Sent ${value} USDC.` });
      setAmount("");
    } catch (error) {
      fail(error instanceof Error ? error.message : "The withdrawal failed.");
    } finally {
      setIsSending(false);
    }
  };

  const field =
    "w-full h-9 px-3 bg-[#090E11] border border-[#212D33] focus:border-[#4ECCA3]/60 rounded-none text-xs text-white font-mono outline-none";

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-3">
      <label className="flex flex-col gap-1.5 text-[11px] font-medium text-[#8C9DA6]">
        Send to
        <input
          value={to}
          onChange={(e) => setTo(e.target.value)}
          placeholder="0x..."
          autoComplete="off"
          spellCheck={false}
          className={field}
        />
      </label>
      <label className="flex flex-col gap-1.5 text-[11px] font-medium text-[#8C9DA6]">
        <span className="flex justify-between">
          Amount (USDC)
          <button
            type="button"
            onClick={() => setAmount(String(Math.floor(balance * 1e6) / 1e6))}
            className="text-[#4ECCA3] hover:underline cursor-pointer"
          >
            Max {balance.toFixed(2)}
          </button>
        </span>
        <input type="number" min="0" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} className={field} />
      </label>
      <p className="text-[10.5px] text-amber-400 leading-relaxed">
        The USDC arrives on {settlement.chainName}. Only use a wallet that you control there. Many exchange deposit
        addresses do not accept it, and the money could be lost.
      </p>
      {message && (
        <p role="status" className={`text-[11px] ${message.isError ? "text-[#F43F5E]" : "text-[#4ECCA3]"}`}>
          {message.text}
        </p>
      )}
      <button
        type="submit"
        disabled={isSending}
        className="h-9 px-4 bg-[#4ECCA3] hover:bg-[#43B892] disabled:opacity-50 text-black font-semibold text-xs rounded-none transition-colors cursor-pointer"
      >
        {isSending ? "Sending..." : "Withdraw"}
      </button>
    </form>
  );
}
