"use client";

import React from "react";

/** One of a few options in a radiogroup. */
export function Choice({
  label,
  isSelected,
  isDisabled = false,
  title,
  onClick,
}: {
  label: string;
  isSelected: boolean;
  isDisabled?: boolean;
  title?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={isSelected}
      disabled={isDisabled}
      title={title}
      onClick={onClick}
      className={`h-10 text-[14px] font-semibold font-mono tabular-nums border transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-35 ${
        isSelected
          ? "border-[#4ECCA3] bg-[#4ECCA3]/15 text-white"
          : "border-[var(--border)] bg-[var(--surface-3)] text-[var(--t2)] hover:text-white hover:bg-[var(--hover)]"
      }`}
    >
      {label}
    </button>
  );
}
