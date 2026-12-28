//! What the engine needs to know about the AlvionPerpVault contract: its ABI, the messages that
//! traders sign, its rules and what its errors mean. Must match contracts/AlvionPerpVault.sol.

use alloy_primitives::{Address, Signature, B256, U256};
use alloy_sol_types::{sol, Eip712Domain, Revert, SolError, SolInterface, SolStruct};

sol! {
    /// A trade, as its trader signed it.
    #[derive(Debug, PartialEq, Eq)]
    struct Order {
        address trader;
        string market;
        bool isLong;
        uint256 marginUsdc;
        uint256 leverage;
        uint256 signedAt;
        uint256 nonce;
    }

    /// A trader's request to close one of their trades. The contract calls this struct Close.
    #[derive(Debug, PartialEq, Eq)]
    struct ClosePosition {
        address trader;
        uint256 positionId;
        uint256 signedAt;
    }

    /// EIP-3009, part of USDC: a transfer by signature, so that withdrawing needs no gas.
    #[derive(Debug)]
    struct TransferWithAuthorization {
        address from;
        address to;
        uint256 value;
        uint256 validAfter;
        uint256 validBefore;
        bytes32 nonce;
    }

    /// EIP-2612, part of USDC: an approval by signature.
    #[derive(Debug)]
    struct Permit {
        address owner;
        address spender;
        uint256 value;
        uint256 nonce;
        uint256 deadline;
    }

    interface Vault {
        function openPosition(Order order, bytes signature) external returns (uint256 positionId);
        function openPositionOf(address trader) external returns (uint256 positionId);
        function requestCloseFor(ClosePosition close, bytes signature) external;
        function setEntryPrice(uint256 positionId, bytes signedReport) external;
        function settleClose(uint256 positionId, bytes signedReport) external returns (int256 pnlUsdc);
        function takeMaxProfit(uint256 positionId, bytes signedReport) external returns (int256 pnlUsdc);
        function liquidatePosition(uint256 positionId, bytes signedReport) external;
        function updatePrice(bytes32 market, bytes signedReport) external;

        event PositionOpened(uint256 indexed positionId, address indexed trader, bytes32 indexed market, bool isLong, uint256 marginUsdc, uint256 leverage, uint256 sizeUsd, uint256 entryTime);
        event PositionPriced(uint256 indexed positionId, address indexed trader, uint256 entryPrice);
        event PositionClosed(uint256 indexed positionId, address indexed trader, int256 pnlUsdc, uint256 exitPrice);
        event PositionLiquidated(uint256 indexed positionId, address indexed trader, address indexed liquidator, uint256 price);

        function owner() external view returns (address);
        function sequencer() external view returns (address);
        function usdc() external view returns (address);
        function DOMAIN_SEPARATOR() external view returns (bytes32);
        function markets(bytes32 market) external view returns (bool isActive, bytes32 feedId, uint256 maxLeverage, uint256 maxMarginUsdc, uint256 maxNetPayoutUsdc, int256 netPayoutUsdc, uint128 lastPrice, uint64 lastPriceAt);
        function totalVaultLiquidityUsdc() external view returns (uint256);
        function totalReservedUsdc() external view returns (uint256);
        function checkSolvencyInvariant() external view returns (bool isSolvent, uint256 totalAssets, uint256 totalLiabilities);
        function nextPositionId() external view returns (uint256);
        function positions(uint256 id) external view returns (uint256 positionId, address trader, bool isLong, bool isOpen, uint16 leverage, uint64 entryTime, bytes32 market, uint256 marginUsdc, uint256 sizeUsd, uint256 entryPrice, uint64 exitTime, uint128 fallbackPrice, uint8 profitMultiple);

        error OnlySequencer();
        error Unauthorized();
        error InvalidSignature();
        error TooEarly();
        error RequestExpired();
        error OrderAlreadyUsed();
        error CloseNotRequested();
        error UnknownMarket();
        error MarketInactive();
        error InvalidLeverage();
        error InvalidMargin();
        error InvalidProfitMultiple();
        error PayoutLimitReached();
        error VaultFull();
        error PositionNotOpen();
        error AlreadyPriced();
        error NotPricedYet();
        error PositionHealthy();
        error MaxProfitNotReached();
        error WrongReport();
        error OraclePriceUnavailable();
    }

    interface Usdc {
        function balanceOf(address account) external view returns (uint256);
        function allowance(address owner, address spender) external view returns (uint256);
        function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external;
        function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s) external;
    }

    /// Deployed at the same address on Ink Sepolia and Ink. Runs many reads in one request.
    interface Multicall3 {
        struct Call3 { address target; bool allowFailure; bytes callData; }
        struct Result { bool success; bytes returnData; }
        function aggregate3(Call3[] calls) external payable returns (Result[] results);
        function getEthBalance(address account) external view returns (uint256);
        function getCurrentBlockTimestamp() external view returns (uint256);
    }
}

pub const MULTICALL3: Address = alloy_primitives::address!("0xcA11bde05977b3631167028862bE2a173976CA11");

// The contract's rules
pub const MIN_MARGIN_USDC: u64 = 1_000_000;
/// Seconds from locking a trade in to the second that prices it.
pub const PRICE_DELAY: u64 = 4;
/// Seconds a signed request stays valid.
pub const MAX_DELAY: u64 = 60;
/// Seconds a price can still end a trade by itself.
pub const MAX_PRICE_AGE: u64 = 60;
pub const MAX_PROFIT_MULTIPLE: u64 = 10;
pub const PROFIT_FEE_BPS: u64 = 1_000;
pub const LIQUIDATION_LOSS_BPS: u64 = 9_000;
const BPS: u64 = 10_000;

/// The most a person's trade with this stake can win after the fee. The vault sets it aside when the trade opens.
pub fn max_payout(margin_usdc: u64) -> u64 {
    let profit = margin_usdc * MAX_PROFIT_MULTIPLE;
    profit - profit * PROFIT_FEE_BPS / BPS
}

/// Profit or loss of a trade at this price, before its limits and the fee, as the contract computes it.
pub fn raw_pnl(is_long: bool, entry_price: u64, size_usd: u64, price: u64) -> i128 {
    let pnl = (price as i128 - entry_price as i128) * size_usd as i128 / entry_price.max(1) as i128;
    if is_long { pnl } else { -pnl }
}

/// True once a trade has lost LIQUIDATION_LOSS_BPS of its stake, so that anyone may end it.
pub fn can_liquidate(margin_usdc: u64, pnl: i128) -> bool {
    let left = margin_usdc as i128 + pnl;
    left * BPS as i128 <= margin_usdc as i128 * (BPS - LIQUIDATION_LOSS_BPS) as i128
}

/// True once a trade has won the most it can, so that anyone may pay it out.
pub fn has_max_profit(margin_usdc: u64, profit_multiple: u8, pnl: i128) -> bool {
    pnl >= margin_usdc as i128 * profit_multiple as i128
}

pub fn domain(chain_id: u64, vault: Address) -> Eip712Domain {
    eip712_domain("Alvion Perpetuals", "4", chain_id, vault)
}

pub fn usdc_domain(chain_id: u64, usdc: Address) -> Eip712Domain {
    eip712_domain("USDC", "2", chain_id, usdc)
}

pub fn eip712_domain(name: &'static str, version: &'static str, chain_id: u64, contract: Address) -> Eip712Domain {
    Eip712Domain::new(Some(name.into()), Some(version.into()), Some(U256::from(chain_id)), Some(contract), None)
}

/// Did `signer` sign this message for our contract?
pub fn is_signed_by<T: SolStruct>(message: &T, domain: &Eip712Domain, signature: &[u8], signer: Address) -> bool {
    let hash: B256 = message.eip712_signing_hash(domain);
    signature.len() == 65
        && Signature::from_raw(signature)
            .and_then(|s| s.recover_address_from_prehash(&hash))
            .is_ok_and(|recovered| recovered == signer)
}

/// Markets are identified on-chain by their symbol, padded with zeros.
pub fn market_key(symbol: &str) -> B256 {
    let mut key = B256::ZERO;
    let len = symbol.len().min(32);
    key[..len].copy_from_slice(&symbol.as_bytes()[..len]);
    key
}

pub fn market_symbol(key: B256) -> String {
    String::from_utf8_lossy(&key[..]).trim_end_matches('\0').to_string()
}

/// Explains why the contract refused a transaction, in words a trader can act on.
pub fn explain_revert(data: &[u8]) -> String {
    use Vault::VaultErrors as E;
    if let Ok(error) = E::abi_decode(data) {
        return match error {
            E::OnlySequencer(_) => "The engine's key is not the vault's sequencer",
            E::Unauthorized(_) => "Only the trader who made this trade can close it",
            E::InvalidSignature(_) => "The signature is not valid",
            E::TooEarly(_) => "It is too early for this",
            E::RequestExpired(_) => "This took longer than a minute, so it was not done. Try again",
            E::OrderAlreadyUsed(_) => "This trade was already placed",
            E::CloseNotRequested(_) => "The trader did not ask to close this trade",
            E::UnknownMarket(_) => "This market does not exist",
            E::MarketInactive(_) => "This market is not taking new trades",
            E::InvalidLeverage(_) => "Too much leverage for this market",
            E::InvalidMargin(_) => "The amount is too small or too big for this market",
            E::InvalidProfitMultiple(_) => "A trade can't win that much",
            E::PayoutLimitReached(_) => "This market is paused for now",
            E::VaultFull(_) => "The vault can't take more trades right now. Try a smaller amount",
            E::PositionNotOpen(_) => "This trade is already closed",
            E::AlreadyPriced(_) => "This trade has its price already",
            E::NotPricedYet(_) => "This trade is still waiting for its opening price",
            E::PositionHealthy(_) => "The trade has not lost enough to end it",
            E::MaxProfitNotReached(_) => "The trade has not won the most it can yet",
            E::WrongReport(_) => "This price is for another moment",
            E::OraclePriceUnavailable(_) => "The oracle has no price right now",
        }
        .to_string();
    }
    if let Some(words) = super::coins::explain(data) {
        return words.to_string();
    }
    match Revert::abi_decode(data).ok().map(|revert| revert.reason) {
        Some(reason) if reason.contains("exceeds allowance") => "The vault may not spend enough of the trader's USDC".to_string(),
        Some(reason) if reason.contains("exceeds balance") => "Not enough USDC in the trader's wallet".to_string(),
        Some(reason) if reason.contains("authorization is expired") => {
            "This took longer than a minute, so it was not done. Try again".to_string()
        }
        Some(reason) => reason,
        None => format!("The contract refused (0x{})", hex::encode(&data[..data.len().min(4)])),
    }
}

/// The example that `node scripts/signing_vectors.mjs` prints. The website, the contract and the engine
/// all have to agree on it.
#[cfg(test)]
pub mod vectors {
    use super::*;
    use alloy_primitives::{address, hex};

    /// Publicly known test account (Anvil's second one).
    pub const PRIVATE_KEY: &str = "59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
    pub const TRADER: Address = address!("0x70997970C51812dc3A010C7d01b50e0d17dc79C8");
    pub const VAULT: Address = address!("0x5FbDB2315678afecb367f032d93F642f64180aa3");
    const ORDER_SIGNATURE: [u8; 65] = hex!("6fa00e15d0f7dc3f8a647e0452365ab2fb5eb578bf17aeeb09c2e5c814ccf1c0439bdb4cd267768dec5a0ba4ccd8418be0a184dd41da2ca9b99ea475d896e79d1c");
    const CLOSE_SIGNATURE: [u8; 65] = hex!("835bf890a19916b8cabd391cba64406d0aa9edbaa18463819653251da1de7b4f310620f988de0b437dbb30cf809186cb8223e285d0eae9869a28a0f2b43eaeea1c");

    pub fn order() -> Order {
        Order {
            trader: TRADER,
            market: "BTC".to_string(),
            isLong: true,
            marginUsdc: U256::from(100_000_000u64),
            leverage: U256::from(1000),
            signedAt: U256::from(1_800_000_000u64),
            nonce: U256::from(1),
        }
    }

    #[test]
    fn order_hash_and_signature_match_the_website() {
        let domain = domain(763_373, VAULT);
        let hash = order().eip712_signing_hash(&domain);
        assert_eq!(hash.0, hex!("c0f828772f9e960ee681d17be7a061e3813567793f5e348400e182b89ec2d808"));
        assert!(is_signed_by(&order(), &domain, &ORDER_SIGNATURE, TRADER));
    }

    #[test]
    fn close_hash_and_signature_match_the_website() {
        let domain = domain(763_373, VAULT);
        let close = ClosePosition { trader: TRADER, positionId: U256::from(7), signedAt: U256::from(1_800_000_000u64) };
        assert_eq!(
            close.eip712_signing_hash(&domain).0,
            hex!("a9e7d6a00a12aca4c280392fd5d67c74df47a045ff38d97c525f089fd48d0c50")
        );
        assert!(is_signed_by(&close, &domain, &CLOSE_SIGNATURE, TRADER));
    }

    #[test]
    fn a_changed_order_or_a_foreign_signature_is_refused() {
        let ours = domain(763_373, VAULT);
        let mut bigger = order();
        bigger.marginUsdc += U256::from(1);
        assert!(!is_signed_by(&bigger, &ours, &ORDER_SIGNATURE, TRADER));
        assert!(!is_signed_by(&order(), &ours, &ORDER_SIGNATURE, VAULT), "another signer");
        assert!(!is_signed_by(&order(), &domain(57_073, VAULT), &ORDER_SIGNATURE, TRADER), "another chain");
        assert!(!is_signed_by(&order(), &domain(763_373, TRADER), &ORDER_SIGNATURE, TRADER), "another vault");
        assert!(!is_signed_by(&order(), &ours, &ORDER_SIGNATURE[..64], TRADER), "cut short");
        assert!(!is_signed_by(&order(), &ours, &[], TRADER), "empty");
    }

    #[test]
    fn market_keys_match_the_contract() {
        assert_eq!(market_symbol(market_key("AVAX")), "AVAX");
        assert_eq!(market_key("BTC")[..4], *b"BTC\0");
    }

    #[test]
    fn reverts_are_explained() {
        assert_eq!(explain_revert(&Vault::VaultFull {}.abi_encode()), "The vault can't take more trades right now. Try a smaller amount");
        let usdc = Revert::from("ERC20: transfer amount exceeds balance").abi_encode();
        assert_eq!(explain_revert(&usdc), "Not enough USDC in the trader's wallet");
        assert_eq!(explain_revert(&[]), "The contract refused (0x)");
    }

    /// The same numbers as contracts/test/Positions.t.sol.
    #[test]
    fn trade_limits_match_the_contract() {
        let (entry, size, margin) = (45_000_000_000, 100_000_000_000, 100_000_000); // 100 at 1000x
        assert_eq!(max_payout(margin), 900_000_000);
        assert!(!can_liquidate(margin, raw_pnl(true, entry, size, 44_959_600_000)), "10.22 left");
        assert!(can_liquidate(margin, raw_pnl(true, entry, size, 44_959_500_000)), "10 left");
        assert!(!has_max_profit(margin, 10, raw_pnl(true, entry, size, 45_449_900_000)), "just below +1%");
        assert!(has_max_profit(margin, 10, raw_pnl(true, entry, size, 45_450_000_000)), "+1%");
        assert!(has_max_profit(margin, 10, raw_pnl(false, entry, size, 44_550_000_000)), "-1% for a short");
        assert!(has_max_profit(margin, 3, raw_pnl(true, entry, size, 45_135_000_000)), "+0.3% for a coin that stops at 3x");
    }
}
