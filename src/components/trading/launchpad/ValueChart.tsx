"use client";

import React, { useMemo, useState } from "react";
import { formatShortUsd } from "@/lib/format";
import { START_VALUE_USDC, type Swap } from "@/lib/launchpad";

const [WIDTH, HEIGHT] = [800, 260];
const PADDING = 12;

/** What 1 billion coins were worth after each purchase and sale, over time. */
export const ValueChart: React.FC<{ swaps: Swap[]; launchedAt: number; valueNow: number; now: number; isComplete: boolean }> = ({
  swaps,
  launchedAt,
  valueNow,
  now,
  isComplete,
}) => {
  const [hovered, setHovered] = useState<number | null>(null);
  const { points, path, lines } = useMemo(() => {
    const data = [
      ...(isComplete ? [{ at: launchedAt, value: START_VALUE_USDC }] : []),
      ...swaps.map(({ at, value }) => ({ at, value })),
      { at: now, value: valueNow },
    ];
    const values = data.map((p) => p.value);
    const [low, high] = [Math.min(...values), Math.max(...values)];
    const margin = Math.max((high - low) * 0.1, high * 0.005);
    const [bottom, top] = [Math.max(0, low - margin), high + margin];
    const [first, last] = [data[0].at, Math.max(data[data.length - 1].at, data[0].at + 1)];
    const x = (at: number) => ((at - first) / (last - first)) * WIDTH;
    const y = (value: number) => PADDING + (1 - (value - bottom) / (top - bottom)) * (HEIGHT - 2 * PADDING);
    const points = data.map((p) => ({ ...p, x: x(p.at), y: y(p.value) }));
    return {
      points,
      // A price stays as it is until somebody buys or sells, so the line has steps
      path: points.map((p, i) => (i === 0 ? `M${p.x},${p.y}` : `H${p.x}V${p.y}`)).join(""),
      lines: [0.2, 0.5, 0.8].map((share) => ({ value: bottom + (top - bottom) * share, y: y(bottom + (top - bottom) * share) })),
    };
  }, [isComplete, launchedAt, now, swaps, valueNow]);

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * WIDTH;
    setHovered(Math.max(0, points.findLastIndex((p) => p.x <= x)));
  };
  const point = hovered === null ? null : points[Math.min(hovered, points.length - 1)];

  return (
    <div
      role="img"
      aria-label={`Value of 1 billion coins since ${new Date(points[0].at).toLocaleString()}: from ${formatShortUsd(points[0].value)} to ${formatShortUsd(valueNow)}`}
      className="relative h-[260px] border border-[var(--border)] bg-[var(--surface)] touch-pan-y"
      onPointerMove={onMove}
      onPointerDown={onMove}
      onPointerLeave={() => setHovered(null)}
    >
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" className="absolute inset-0 w-full h-full">
        {lines.map((line) => (
          <line key={line.y} x1={0} x2={WIDTH} y1={line.y} y2={line.y} stroke="var(--border)" vectorEffect="non-scaling-stroke" />
        ))}
        <path d={path} fill="none" stroke="#4ECCA3" strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        {point && <line x1={point.x} x2={point.x} y1={0} y2={HEIGHT} stroke="var(--border-strong)" vectorEffect="non-scaling-stroke" />}
      </svg>
      {lines.map((line) => (
        <span key={line.y} className="absolute left-2 -translate-y-full text-[11px] font-mono tabular-nums text-[var(--t3)] pointer-events-none" style={{ top: `${(line.y / HEIGHT) * 100}%` }}>
          {formatShortUsd(line.value)}
        </span>
      ))}
      {point && (
        <>
          <span
            className="absolute w-2 h-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#4ECCA3] ring-2 ring-[var(--surface)] pointer-events-none"
            style={{ left: `${(point.x / WIDTH) * 100}%`, top: `${(point.y / HEIGHT) * 100}%` }}
          />
          <span
            className={`absolute top-2 px-2.5 py-1.5 border border-[var(--border-strong)] bg-[var(--bg)] text-[12px] whitespace-nowrap pointer-events-none ${point.x > WIDTH / 2 ? "-translate-x-full -ml-2" : "ml-2"}`}
            style={{ left: `${(point.x / WIDTH) * 100}%` }}
          >
            <span className="block font-mono font-semibold tabular-nums text-white">{formatShortUsd(point.value)}</span>
            <span className="block text-[11px] text-[var(--t2)]">{new Date(point.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</span>
          </span>
        </>
      )}
    </div>
  );
};
