// The launchpad's coins: what people sign to launch, buy and sell them, and how the site reads them from Ink.
// Must match contracts/AlvionCoin.sol, contracts/AlvionLaunchpad.sol and clob-engine/src/settlement/coins.rs.
import { encodeAbiParameters, hexToString, keccak256, parseAbi, parseAbiParameters, type Address, type Hex } from "viem";
import { formatPercent } from "./format.ts";
import { LIQUIDATION_LOSS, fromUnits } from "./settlement.ts";

const PAIRING = "struct Pairing { bytes32 market; bool isLong; uint16 leverage; uint8 profitMultiple; }";
const LAUNCH =
  "struct Launch { address creator; string name; string symbol; uint16 feeBps; Pairing pairing; uint256 stakeUsdc; uint256 firstBuyUsdc; }";
const INFO =
  "struct Info { address coin; string name; string symbol; address creator; uint64 launchedAt; uint16 feeBps; Pairing pairing; uint256 positionId; uint256 potUsdc; uint256 buybackUsdc; uint256 boughtBackUsdc; uint256 poolUsdc; uint256 poolCoins; uint256 supply; uint256 volumeUsdc; uint256 creatorUsdc; uint256 swapCount; uint256 tradeCount; uint256 balance; }";

export const launchpadAbi = parseAbi([
  PAIRING,
  INFO,
  "function coinCount() view returns (uint256)",
  "function getCoins(uint256 from, uint256 count, address holder) view returns (Info[])",
]);

export const coinAbi = parseAbi([
  "function getSwaps(uint256 from, uint256 count) view returns (uint256[])",
  "function getTrades(uint256 from, uint256 count) view returns (uint256[])",
  "function balanceOf(address account) view returns (uint256)",
  "function sell(uint256 coins, uint256 minUsdc) returns (uint256 usdcOut)",
]);

// The contracts' rules
const E18 = BigInt(10) ** BigInt(18);
export const SUPPLY = BigInt(1_000_000_000) * E18;
/** What all coins together are worth at the start. */
export const START_VALUE_USDC = 5_000;
export const MIN_BUY_USDC = 1;
/** Alvion pays the gas of sales, so smaller ones must be of all the coins that somebody has. The engine checks it, not the contract. */
export const MIN_SALE_USDC = 0.5;
export const LAUNCH_FEE_USDC = 1;
/** The smallest stake of a coin's trade, and so the smallest first one. */
export const MIN_STAKE_USDC = 5;
/** What every purchase and sale of a coin costs, in hundredths of a percent. Its creator chooses it once. */
export const MIN_FEE_BPS = 100;
export const MAX_FEE_BPS = 300;
/** The parts of that fee: for the coin's bets, its creator and Alvion. */
export const TRADE_SHARE = 0.5;
export const CREATOR_SHARE = 0.3;
export const ALVION_SHARE = 0.2;
/** A coin's fee, or a part of it, as people read it: 150 is 1.5%. */
export const formatFee = (feeBps: number, share = 1) => formatPercent((feeBps * share) / 10_000);
export const MAX_TRADE_HOURS = 24;
export const MAX_NAME_BYTES = 32;
export const MAX_SYMBOL = 10;

/** EIP-3009: a payment that only the one who is paid can carry out. Its nonce is the hash of the rest of the order. */
export const PAY_TYPES = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export const SELL_TYPES = {
  Sell: [
    { name: "seller", type: "address" },
    { name: "coins", type: "uint256" },
    { name: "minUsdc", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "uint256" },
  ],
} as const;

export const coinDomain = (chainId: number, coin: Address) =>
  ({ name: "Alvion Coin", version: "1", chainId, verifyingContract: coin }) as const;

export interface LaunchOrder {
  creator: Address;
  name: string;
  symbol: string;
  feeBps: number;
  pairing: { market: Hex; isLong: boolean; leverage: number; profitMultiple: number };
  stakeUsdc: bigint;
  firstBuyUsdc: bigint;
}

const LAUNCH_PARAMETERS = parseAbiParameters(["Launch launch, uint256 salt", LAUNCH, PAIRING]);
export const launchNonce = (launch: LaunchOrder, salt: bigint) => keccak256(encodeAbiParameters(LAUNCH_PARAMETERS, [launch, salt]));

const BUY_PARAMETERS = parseAbiParameters("uint256 minCoins, uint256 salt");
export const buyNonce = (minCoins: bigint, salt: bigint) => keccak256(encodeAbiParameters(BUY_PARAMETERS, [minCoins, salt]));

// --- Coins, in the numbers that people see ---

/** What a coin trades with its fees. */
export interface Pairing {
  market: string;
  isLong: boolean;
  leverage: number;
  /** Each trade is paid out once it has won this many times its stake, before the fee. */
  profitMultiple: number;
}

export interface Coin {
  address: Address;
  name: string;
  symbol: string;
  creator: Address;
  /** In milliseconds. */
  launchedAt: number;
  /** What every purchase and sale costs, in hundredths of a percent. */
  feeBps: number;
  /** Null: this coin doesn't trade. */
  pairing: Pairing | null;
  /** The trade that is open or has just ended. Null if there is none. */
  positionId: string | null;
  potUsdc: number;
  buybackUsdc: number;
  boughtBackUsdc: number;
  /** The pool, exactly. Purchases and sales are computed from it. */
  poolUsdc: bigint;
  poolCoins: bigint;
  /** In USDC. */
  price: number;
  /** What all coins that are left are worth at this price. */
  marketCap: number;
  /** The share of all coins that was bought back and is gone. */
  burnedShare: number;
  volumeUsdc: number;
  creatorUsdc: number;
  swapCount: number;
  tradeCount: number;
  /** This visitor's coins, exactly. */
  balance: bigint;
}

type Info = {
  coin: Address; name: string; symbol: string; creator: Address; launchedAt: bigint; feeBps: number;
  pairing: { market: Hex; isLong: boolean; leverage: number; profitMultiple: number };
  positionId: bigint; potUsdc: bigint; buybackUsdc: bigint; boughtBackUsdc: bigint; poolUsdc: bigint; poolCoins: bigint;
  supply: bigint; volumeUsdc: bigint; creatorUsdc: bigint; swapCount: bigint; tradeCount: bigint; balance: bigint;
};

export const coinsToNumber = (coins: bigint) => Number(coins) / 1e18;

/** Names come from strangers. Without this they could hide text, turn it around, or run over the page. */
export const cleanText = (text: string) =>
  text.replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}]/gu, "").replace(/\p{M}{3,}/gu, "").replace(/\s+/g, " ").trim();

export function readCoin(info: Info): Coin {
  const price = fromUnits(info.poolUsdc) / coinsToNumber(info.poolCoins);
  return {
    address: info.coin,
    name: cleanText(info.name) || info.symbol,
    symbol: info.symbol,
    creator: info.creator,
    launchedAt: Number(info.launchedAt) * 1000,
    feeBps: info.feeBps,
    pairing: info.pairing.leverage === 0
      ? null
      : { ...info.pairing, market: hexToString(info.pairing.market, { size: 32 }) },
    positionId: info.positionId === BigInt(0) ? null : info.positionId.toString(),
    potUsdc: fromUnits(info.potUsdc),
    buybackUsdc: fromUnits(info.buybackUsdc),
    boughtBackUsdc: fromUnits(info.boughtBackUsdc),
    poolUsdc: info.poolUsdc,
    poolCoins: info.poolCoins,
    price,
    marketCap: price * coinsToNumber(info.supply),
    burnedShare: 1 - coinsToNumber(info.supply) / coinsToNumber(SUPPLY),
    volumeUsdc: fromUnits(info.volumeUsdc),
    creatorUsdc: fromUnits(info.creatorUsdc),
    swapCount: Number(info.swapCount),
    tradeCount: Number(info.tradeCount),
    balance: info.balance,
  };
}

type Pool = Pick<Coin, "poolUsdc" | "poolCoins" | "feeBps">;
const BPS = BigInt(10_000);
const feeOn = (amount: bigint, { feeBps }: Pool) => (amount * BigInt(feeBps)) / BPS;

/** The coins that this much USDC buys now, after the fee. */
export function quoteBuy(pool: Pool, usdc: bigint) {
  const usdcIn = usdc - feeOn(usdc, pool);
  return (pool.poolCoins * usdcIn) / (pool.poolUsdc + usdcIn);
}

/** The USDC that these coins sell for now, after the fee. */
export function quoteSell(pool: Pool, coins: bigint) {
  const gross = (pool.poolUsdc * coins) / (pool.poolCoins + coins);
  return gross - feeOn(gross, pool);
}

/** How much less than the quote people accept, because others may buy or sell first. */
export const SLIPPAGE = 0.03;
export const leastOf = (quote: bigint) => (quote * BigInt(Math.round((1 - SLIPPAGE) * 10_000))) / BPS;

export interface Swap {
  /** In milliseconds. */
  at: number;
  isBuy: boolean;
  usdc: number;
  /** What 1 billion coins were worth right after it. */
  value: number;
  /** The end of the trader's address. */
  who: string;
}

const bits = (word: bigint, from: number, count: number) => (word >> BigInt(from)) & ((BigInt(1) << BigInt(count)) - BigInt(1));

export const readSwap = (word: bigint): Swap => ({
  at: Number(bits(word, 216, 40)) * 1000,
  isBuy: bits(word, 208, 8) === BigInt(1),
  usdc: fromUnits(bits(word, 144, 64)),
  value: fromUnits(bits(word, 48, 96)),
  who: bits(word, 0, 48).toString(16).padStart(12, "0"),
});

export interface PastTrade {
  id: string;
  stakeUsdc: number;
  payoutUsdc: number;
  at: number;
}

export const readTrade = (word: bigint): PastTrade => ({
  id: (word >> BigInt(168)).toString(),
  stakeUsdc: fromUnits(bits(word, 104, 64)),
  payoutUsdc: fromUnits(bits(word, 40, 64)),
  at: Number(bits(word, 0, 40)) * 1000,
});

/**
 * About one in how many trades reaches this win before it loses its stake. The price is as likely to go up as down, so
 * the chance is that of a fair game: what can be lost, divided by all that can be won or lost.
 */
export const oneIn = (profitMultiple: number) => Math.round((profitMultiple + LIQUIDATION_LOSS) / LIQUIDATION_LOSS);
