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
