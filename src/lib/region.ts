// Where new trades are not offered. Which countries that has to be is a legal question, not a technical one.
//
// BLOCKED_COUNTRIES lists them as ISO 3166 codes, for example "US,GB". The country comes from the host: Vercel
// and Cloudflare send it with every request. It is only reliable behind one of them, because anybody can send
// these headers to a server that is reached directly. Closing trades and withdrawing work everywhere: nobody's
// money is ever locked in.

const blocked = new Set(
  (process.env.BLOCKED_COUNTRIES ?? "")
    .split(",")
    .map((code) => code.trim().toUpperCase())
    .filter(Boolean)
);

/** True if this request comes from a country where new trades are not offered. */
export function isRegionBlocked(headers: Headers): boolean {
  if (blocked.size === 0) return false;
  const country = (headers.get("x-vercel-ip-country") ?? headers.get("cf-ipcountry") ?? "").toUpperCase();
  // Unknown, or Tor (T1): blocked too, or anybody could get around the list
  return !country || country === "XX" || country === "T1" || blocked.has(country);
}
