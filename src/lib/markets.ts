/** Names of the markets that a vault can trade. A market that is missing here shows its symbol. */
const MARKET_NAMES: Record<string, string> = {
  BTC: "Bitcoin",
  ETH: "Ethereum",
  SOL: "Solana",
  AVAX: "Avalanche",
};

export const marketName = (symbol: string) => MARKET_NAMES[symbol] ?? symbol;
