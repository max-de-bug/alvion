// What traders sign, and how the site reads the AlvionPerpVault contract on Ink.
// The messages must match contracts/AlvionPerpVault.sol and clob-engine/src/settlement/contract.rs.
// `node scripts/signing_vectors.mjs` prints a signed example that all three are tested against.
import { parseAbi, type Address, type Hex } from "viem";

export interface MarketLimits {
  maxLeverage: number;
  /** The largest stake for one trade, in USDC. */
  maxBetUsdc: number;
  /** False: trades can be closed, but no new ones opened. */
  isActive: boolean;
  /** How many decimals to show of its price. */
  priceDecimals: number;
}

/** Where trades settle. The engine serves this at /api/settlement. */
export interface SettlementConfig {
  chainId: number;
  chainName: string;
  rpcUrl: string;
  explorerUrl: string;
  vault: Address;
  usdc: Address;
  /** Where coins are launched. A vault can do without. */
  launchpad?: Address | null;
  /** Those of earlier vaults. Their coins can only be sold. */
  oldLaunchpads?: Address[];
  markets: Record<string, MarketLimits>;
}

/** What the engine serves at /api/settlement besides the config. Amounts in USDC, prices in USD. */
export interface EngineStatus {
  config: SettlementConfig;
  /** The signed prices, a second or two old. */
  prices: Record<string, number>;
  vault: { liquidityUsdc: number; reservedUsdc: number; freeUsdc: number };
  /** The chain's time in seconds. Trades are signed with it. */
  serverTime: number;
  pricesAreFresh: boolean;
  /** New trades are not offered where this visitor is. */
  regionBlocked?: boolean;
}

/** USDC amounts, USD sizes and prices all have 6 decimals. */
export const UNIT = 1_000_000;
export const toUnits = (value: number) => BigInt(Math.round(value * UNIT));
export const fromUnits = (value: bigint) => Number(value) / UNIT;

// The contract's rules: constants in contracts/AlvionPerpVault.sol
export const MIN_BET_USDC = 1;
export const MIN_WITHDRAWAL_USDC = 1;
/** The share of a win that goes to the vault. A losing trade pays nothing. */
export const PROFIT_FEE = 0.1;
/** A trade wins at most this many times its stake, before the fee. */
export const MAX_PROFIT_MULTIPLE = 10;
/** A trade ends once it has lost this share of its stake, and the trader loses all of it. */
export const LIQUIDATION_LOSS = 0.9;
/** A trade gets the price of the second this long after the contract locked it in. */
export const PRICE_DELAY_SECONDS = 4;
/** Without the engine: a trader asks to close, and may close the trade themselves this much later. */
export const FORCE_CLOSE_DELAY_SECONDS = 300;

export const ORDER_TYPES = {
  Order: [
    { name: "trader", type: "address" },
    { name: "market", type: "string" },
    { name: "isLong", type: "bool" },
    { name: "marginUsdc", type: "uint256" }, // The stake
    { name: "leverage", type: "uint256" },
    { name: "signedAt", type: "uint256" }, // Unix time in seconds
    { name: "nonce", type: "uint256" }, // Random, so that two equal trades differ
  ],
} as const;

export const CLOSE_TYPES = {
  ClosePosition: [
    { name: "trader", type: "address" },
    { name: "positionId", type: "uint256" },
    { name: "signedAt", type: "uint256" },
  ],
} as const;

/** EIP-3009: a USDC transfer by signature. The engine sends it, so the trader pays no gas. */
export const WITHDRAW_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

/** EIP-2612: lets the vault take USDC without the trader paying gas for an approval. */
export const PERMIT_TYPES = {
  Permit: [
    { name: "owner", type: "address" },
    { name: "spender", type: "address" },
    { name: "value", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const;

export interface OrderMessage {
  trader: Address;
  market: string;
  isLong: boolean;
  marginUsdc: bigint;
  leverage: bigint;
  signedAt: bigint;
  nonce: bigint;
}

type Deployment = Pick<SettlementConfig, "chainId" | "vault" | "usdc">;

export const vaultDomain = ({ chainId, vault }: Pick<Deployment, "chainId" | "vault">) =>
  ({ name: "Alvion Perpetuals", version: "4", chainId, verifyingContract: vault }) as const;

export const usdcDomain = ({ chainId, usdc }: Pick<Deployment, "chainId" | "usdc">) =>
  ({ name: "USDC", version: "2", chainId, verifyingContract: usdc }) as const;

export const vaultAbi = parseAbi([
  "struct Position { uint256 id; address trader; bool isLong; bool isOpen; uint16 leverage; uint64 entryTime; bytes32 market; uint256 marginUsdc; uint256 sizeUsd; uint256 entryPrice; uint64 exitTime; uint128 fallbackPrice; uint8 profitMultiple; }",
  "function getOpenPositions(address trader) view returns (Position[])",
  "function totalVaultLiquidityUsdc() view returns (uint256)",
  "function totalReservedUsdc() view returns (uint256)",
  "function totalLockedMarginUsdc() view returns (uint256)",
  "function checkSolvencyInvariant() view returns (bool isSolvent, uint256 totalAssets, uint256 totalLiabilities)",
  "function markets(bytes32 market) view returns (bool isActive, bytes32 feedId, uint256 maxLeverage, uint256 maxMarginUsdc, uint256 maxNetPayoutUsdc, int256 netPayoutUsdc, uint128 lastPrice, uint64 lastPriceAt)",
  "function requestClose(uint256 positionId)",
  "function forceClose(uint256 positionId) returns (int256 pnlUsdc)",
  "event PositionClosed(uint256 indexed positionId, address indexed trader, int256 pnlUsdc, uint256 exitPrice)",
  "event PositionLiquidated(uint256 indexed positionId, address indexed trader, address indexed liquidator, uint256 price)",
]);

export const usdcAbi = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function nonces(address owner) view returns (uint256)",
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
]);

// --- What a trade can do, in the numbers that a trader sees ---

export interface Trade {
  isLong: boolean;
  entryPrice: number;
  leverage: number;
  /** The stake, in USDC. */
  marginUsdc: number;
}

/** An open trade, as the contract holds it. Its entry price is 0 for the first seconds, until the contract has it. */
export interface OpenTrade extends Trade {
  id: string;
  market: string;
  sizeUsd: number;
  /** The moment whose price it closes at, in milliseconds. 0 until its trader asks to close it. */
  exitAt: number;
}

/** How far the price can move against a trade before it ends, as a share: 0.0009 (0.09%) at 1000x. */
export const lossMove = (leverage: number) => LIQUIDATION_LOSS / leverage;

/** How far the price has to move the trader's way for the largest win: 0.01 (1%) at 1000x. */
export const maxWinMove = (leverage: number) => MAX_PROFIT_MULTIPLE / leverage;

/** The price at which the trade ends and the stake is lost. */
export const liquidationPrice = ({ isLong, entryPrice, leverage }: Omit<Trade, "marginUsdc">) =>
  entryPrice * (isLong ? 1 - lossMove(leverage) : 1 + lossMove(leverage));

/** The price at which the trade has won the most it can, and is paid out. */
export const maxWinPrice = ({ isLong, entryPrice, leverage }: Omit<Trade, "marginUsdc">) =>
  entryPrice * (isLong ? 1 + maxWinMove(leverage) : 1 - maxWinMove(leverage));

/** The most a stake can bring back: itself plus the largest win after the fee. Ten times the stake. */
export const maxPayback = (marginUsdc: number) => marginUsdc * (1 + MAX_PROFIT_MULTIPLE * (1 - PROFIT_FEE));

/**
 * What the trader gets back if the trade closes at this price, as the contract pays it: the stake plus the win
 * after the fee, or what the loss left of the stake.
 */
export function tradeResult(trade: Trade, price: number, profitMultiple = MAX_PROFIT_MULTIPLE): { pnlUsdc: number; paybackUsdc: number } {
  const move = ((price - trade.entryPrice) / trade.entryPrice) * (trade.isLong ? 1 : -1);
  const raw = move * trade.marginUsdc * trade.leverage;
  const pnlUsdc =
    raw > 0
      ? Math.min(raw, trade.marginUsdc * profitMultiple) * (1 - PROFIT_FEE)
      : -Math.min(-raw, trade.marginUsdc);
  return { pnlUsdc, paybackUsdc: trade.marginUsdc + pnlUsdc };
}

export type { Address, Hex };
