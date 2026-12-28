// How the page writes amounts and prices, and reads typed amounts.

/** $1,234.56, or −$1,234.56. With `sign`, gains get a plus: +$1.20. */
export function formatUsd(value: number, { sign = false } = {}) {
  const amount = Math.abs(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const isZero = amount === "0.00";
  const prefix = value < 0 && !isZero ? "−" : sign && value > 0 && !isZero ? "+" : "";
  return `${prefix}$${amount}`;
}

/** A price with this many decimals, or a dash while it isn't known. */
export function formatPrice(value: number | undefined, decimals = 2) {
  if (!value || !(value > 0)) return "—";
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}

/** A share as a percentage, with no more digits than it needs: 0.0009 is 0.09%. */
export const formatPercent = (share: number) => `${Number((share * 100).toPrecision(3))}%`;

/**
 * The dollars that someone typed, or null if that isn't clear. Both 37.50 and 37,50 work. 1,000 doesn't: it is a
 * thousand to some people and one to others.
 */
export function readUsd(text: string) {
  const amount = text.trim().replace(/^\$/, "").replace(",", ".");
  return /^\d+(\.\d{0,2})?$/.test(amount) ? Number(amount) : null;
}

/** A coin's price. Most cost a tiny part of a cent, so this shows three digits after the zeros: $0.00000512. */
export function formatSmallPrice(value: number) {
  if (!(value > 0)) return "—";
  if (value >= 1) return formatUsd(value);
  const decimals = Math.min(18, 2 - Math.floor(Math.log10(value)));
  return `$${value.toFixed(decimals)}`;
}

/** A number of coins, short: 1.23M. */
export const formatCoins = (value: number) =>
  value.toLocaleString("en-US", value < 1000 ? { maximumFractionDigits: 2 } : { notation: "compact", maximumFractionDigits: 2 });

/** A larger amount, short: $12.3K. */
export const formatShortUsd = (value: number) =>
  value < 1000
    ? formatUsd(value)
    : value.toLocaleString("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 });

/** How long ago, short: "5m". */
export function formatAge(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
