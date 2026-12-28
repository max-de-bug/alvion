//! The launchpad: launches, purchases and sales that people signed on the website, and the coins' own trades.
//!
//! A coin says itself what it needs next (`nextStep` in contracts/AlvionCoin.sol). The engine only sends it, and starts
//! trades when nobody can know their price yet.

use super::api::{not_enough_usdc, parse_address, parse_number, parse_signature, small, split_signature};
use super::contract::{is_signed_by, market_key, market_symbol, usdc_domain, Vault};
use super::{Settlement, Urgency};
use crate::error::EngineError;
use alloy_primitives::{keccak256, Address, U256};
use alloy_sol_types::{sol, Eip712Domain, SolCall, SolEvent, SolValue};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// How often to ask the coins what they need.
const LOOK_EVERY: Duration = Duration::from_secs(5);
/// After something didn't work for a coin, leave it alone for this long.
const TRY_AGAIN_AFTER: Duration = Duration::from_secs(60);
/// How many coins to ask in one request.
const COINS_PER_READ: u64 = 100;
/// The engine pays the gas, so nobody may sell a coin in thousands of tiny pieces. The website offers sales from 0.50 USDC
/// on (MIN_SALE_USDC in src/lib/launchpad.ts). This leaves room for the price to move.
const MIN_SALE_USDC: U256 = U256::from_limbs([400_000, 0, 0, 0]);

sol! {
    /// EIP-3009, part of USDC: a payment by signature that only the one who is paid can carry out.
    #[derive(Debug)]
    struct ReceiveWithAuthorization {
        address from;
        address to;
        uint256 value;
        uint256 validAfter;
        uint256 validBefore;
        bytes32 nonce;
    }

    #[derive(Debug)]
    struct Sell {
        address seller;
        uint256 coins;
        uint256 minUsdc;
        uint256 validBefore;
        uint256 nonce;
    }

    #[derive(Debug)]
    struct Pairing {
        bytes32 market;
        bool isLong;
        uint16 leverage;
        uint8 profitMultiple;
    }

    #[derive(Debug)]
    struct Launch {
        address creator;
        string name;
        string symbol;
        uint16 feeBps;
        Pairing pairing;
        uint256 stakeUsdc;
        uint256 firstBuyUsdc;
    }

    #[derive(Debug, PartialEq, Eq)]
    enum Step { None, Settle, Start, End }

    interface Launchpad {
        function launchFor(Launch l, uint256 validBefore, uint256 salt, uint8 v, bytes32 r, bytes32 s) external returns (address coin);
        function LAUNCH_FEE_USDC() external view returns (uint256);
        function vault() external view returns (address);
        function usdc() external view returns (address);
        function isCoin(address coin) external view returns (bool);
        function nextSteps(uint256 from, uint256 count) external view returns (address[] list, Step[] steps);

        event CoinLaunched(address indexed coin, address indexed creator, string name, string symbol);

        error LaunchesPaused();
        error OnlyCreator();
        error InvalidText();
        error InvalidFee();
        error InvalidPairing();
        error InvalidStake();
    }

    interface Coin {
        function buyFor(address buyer, uint256 usdcIn, uint256 minCoins, uint256 validBefore, uint256 salt, uint8 v, bytes32 r, bytes32 s) external returns (uint256 coins);
        function sellFor(address seller, uint256 coins, uint256 minUsdc, uint256 validBefore, uint256 nonce, uint8 v, bytes32 r, bytes32 s) external returns (uint256 usdcOut);
        function pairing() external view returns (bytes32 market, bool isLong, uint16 leverage, uint8 profitMultiple);
        function balanceOf(address account) external view returns (uint256);
        function settle() external;
        function endTrade() external;

        event Bought(address indexed buyer, uint256 usdc, uint256 coins);
        event Sold(address indexed seller, uint256 coins, uint256 usdc);

        error BalanceTooLow();
        error BuyTooSmall();
        error NothingToSell();
        error PriceMoved();
        error SellExpired();
        error SellAlreadyUsed();
        error InvalidSellSignature();
        error NoTradeNow();
        error TradeNotOver();
    }
}

/// Whole numbers come as text, so that no digit gets lost. USDC amounts have 6 decimals, coins 18.
#[derive(Debug, Deserialize)]
pub struct LaunchRequest {
    pub creator: String,
    pub name: String,
    pub symbol: String,
    /// What every purchase and sale of the coin costs, in hundredths of a percent.
    pub fee_bps: u16,
    pub market: String,
    pub is_long: bool,
    /// 0 for a coin without a trade.
    pub leverage: u16,
    pub profit_multiple: u8,
    pub stake_usdc: String,
    pub first_buy_usdc: String,
    pub valid_before: String,
    pub salt: String,
    pub signature: String,
}

#[derive(Debug, Deserialize)]
pub struct BuyRequest {
    pub coin: String,
    pub buyer: String,
    pub usdc_in: String,
    pub min_coins: String,
    pub valid_before: String,
    pub salt: String,
    pub signature: String,
}

#[derive(Debug, Deserialize)]
pub struct SellRequest {
    pub coin: String,
    pub seller: String,
    pub coins: String,
    pub min_usdc: String,
    pub valid_before: String,
    pub nonce: String,
    pub signature: String,
}

#[derive(Debug, Serialize)]
pub struct Launched {
    pub tx: String,
    pub coin: String,
}

/// What a purchase or sale came to.
#[derive(Debug, Serialize)]
pub struct Swapped {
    pub tx: String,
    pub coins: String,
    pub usdc: String,
}

impl Settlement {
    pub async fn launch_coin(self: Arc<Self>, request: LaunchRequest) -> Result<Launched, EngineError> {
        let launchpad = self.launchpad()?;
        let creator = parse_address(&request.creator)?;
        let launch = Launch {
            creator,
            name: request.name,
            symbol: request.symbol,
            feeBps: request.fee_bps,
            pairing: Pairing {
                market: market_key(&request.market),
                isLong: request.is_long,
                leverage: request.leverage,
                profitMultiple: request.profit_multiple,
            },
            stakeUsdc: parse_number("stake_usdc", &request.stake_usdc)?,
            firstBuyUsdc: parse_number("first_buy_usdc", &request.first_buy_usdc)?,
        };
        let fee = self.chain.read(launchpad, Launchpad::LAUNCH_FEE_USDCCall {}).await.map_err(EngineError::Internal)?;
        let cost = fee.saturating_add(launch.stakeUsdc).saturating_add(launch.firstBuyUsdc);
        let salt = parse_number("salt", &request.salt)?;
        let payment = Payment {
            from: creator,
            to: launchpad,
            value: cost,
            valid_before: parse_number("valid_before", &request.valid_before)?,
            nonce_of: (launch.clone(), salt).abi_encode_params(),
        };
        let (v, r, s) = self.check_payment(payment, &request.signature).await?;
        let valid_before = parse_number("valid_before", &request.valid_before)?;
        let call = Launchpad::launchForCall { l: launch, validBefore: valid_before, salt, v, r, s }.abi_encode();
        let receipt = self.relay(launchpad, call).await?;
        let coin = receipt.logs.iter().filter(|(address, ..)| *address == launchpad).find_map(|(_, topics, data)| {
            Launchpad::CoinLaunched::decode_raw_log(topics.iter().copied(), data).ok().map(|event| event.coin)
        });
        let coin = coin.ok_or_else(|| EngineError::Internal(format!("Launched in {}, but it could not be read", receipt.hash)))?;
        Ok(Launched { tx: receipt.hash.to_string(), coin: coin.to_string() })
    }

    pub async fn buy_coin(self: Arc<Self>, request: BuyRequest) -> Result<Swapped, EngineError> {
        let coin = self.known_coin(&request.coin, &[self.launchpad()?]).await?;
        let buyer = parse_address(&request.buyer)?;
        let usdc_in = parse_number("usdc_in", &request.usdc_in)?;
        let min_coins = parse_number("min_coins", &request.min_coins)?;
        let valid_before = parse_number("valid_before", &request.valid_before)?;
        let salt = parse_number("salt", &request.salt)?;
        let nonce_of = (min_coins, salt).abi_encode();
        let payment = Payment { from: buyer, to: coin, value: usdc_in, valid_before, nonce_of };
        let (v, r, s) = self.check_payment(payment, &request.signature).await?;
        let call =
            Coin::buyForCall { buyer, usdcIn: usdc_in, minCoins: min_coins, validBefore: valid_before, salt, v, r, s };
        let receipt = self.relay(coin, call.abi_encode()).await?;
        let bought = receipt.logs.iter().filter(|(address, ..)| *address == coin).find_map(|(_, topics, data)| {
            Coin::Bought::decode_raw_log(topics.iter().copied(), data).ok()
        });
        let (coins, usdc) = bought.map_or((min_coins, usdc_in), |e| (e.coins, e.usdc));
        Ok(Swapped { tx: receipt.hash.to_string(), coins: coins.to_string(), usdc: usdc.to_string() })
    }

    pub async fn sell_coin(self: Arc<Self>, request: SellRequest) -> Result<Swapped, EngineError> {
        let coin = self.known_coin(&request.coin, &self.all_launchpads()).await?;
        let sell = Sell {
            seller: parse_address(&request.seller)?,
            coins: parse_number("coins", &request.coins)?,
            minUsdc: parse_number("min_usdc", &request.min_usdc)?,
            validBefore: parse_number("valid_before", &request.valid_before)?,
            nonce: parse_number("nonce", &request.nonce)?,
        };
        let signature = parse_signature(&request.signature)?;
        if !is_signed_by(&sell, &coin_domain(self.deployment.chain_id, coin), &signature, sell.seller) {
            return Err(EngineError::refused("INVALID_SIGNATURE", format!("Not a sale by {}", sell.seller)));
        }
        // Whoever has less can sell all of it
        if sell.minUsdc < MIN_SALE_USDC {
            let balance = self.chain.read(coin, Coin::balanceOfCall { account: sell.seller }).await.map_err(EngineError::Internal)?;
            if sell.coins < balance {
                return Err(EngineError::refused("SALE_TOO_SMALL", "Sell coins for at least 0.50 USDC, or all that you have"));
            }
        }
        let (v, r, s) = split_signature(&signature);
        let (coins, min_usdc) = (sell.coins, sell.minUsdc);
        let call = Coin::sellForCall {
            seller: sell.seller,
            coins,
            minUsdc: min_usdc,
            validBefore: sell.validBefore,
            nonce: sell.nonce,
            v,
            r,
            s,
        };
        let receipt = self.relay(coin, call.abi_encode()).await?;
        let sold = receipt.logs.iter().filter(|(address, ..)| *address == coin).find_map(|(_, topics, data)| {
            Coin::Sold::decode_raw_log(topics.iter().copied(), data).ok()
        });
        let (coins, usdc) = sold.map_or((coins, min_usdc), |e| (e.coins, e.usdc));
        Ok(Swapped { tx: receipt.hash.to_string(), coins: coins.to_string(), usdc: usdc.to_string() })
    }

    fn launchpad(&self) -> Result<Address, EngineError> {
        self.deployment.launchpad.ok_or_else(|| EngineError::refused("NO_LAUNCHPAD", "There is no launchpad here"))
    }

    pub(super) fn all_launchpads(&self) -> Vec<Address> {
        self.deployment.launchpad.iter().chain(&self.deployment.old_launchpads).copied().collect()
    }

    /// The engine only pays gas for coins that were launched here.
    async fn known_coin(&self, text: &str, launchpads: &[Address]) -> Result<Address, EngineError> {
        let coin = parse_address(text)?;
        for launchpad in launchpads {
            if self.chain.read(*launchpad, Launchpad::isCoinCall { coin }).await.map_err(EngineError::Internal)? {
                return Ok(coin);
            }
        }
        Err(EngineError::refused("UNKNOWN_COIN", format!("{coin} was not launched here")))
    }

    /// Checks that this payment is signed and that the wallet has the money. Returns the signature as USDC takes it.
    async fn check_payment(
        &self,
        payment: Payment,
        signature: &str,
    ) -> Result<(u8, alloy_primitives::B256, alloy_primitives::B256), EngineError> {
        let message = ReceiveWithAuthorization {
            from: payment.from,
            to: payment.to,
            value: payment.value,
            validAfter: U256::ZERO,
            validBefore: payment.valid_before,
            nonce: keccak256(&payment.nonce_of),
        };
        let signature = parse_signature(signature)?;
        let domain = usdc_domain(self.deployment.chain_id, self.deployment.usdc);
        if !is_signed_by(&message, &domain, &signature, payment.from) {
            return Err(EngineError::refused("INVALID_SIGNATURE", format!("Not signed by {}", payment.from)));
        }
        let cost = small("the amount", payment.value)?;
        let (balance, _) = self.wallet(payment.from).await.map_err(EngineError::Internal)?;
        // Trades that wait to be filled need their stakes
        let available = balance.saturating_sub(self.state.lock().unwrap().waiting_stake(payment.from));
        if cost > available {
            return Err(not_enough_usdc(cost, available));
        }
        Ok(split_signature(&signature))
    }

    /// Tries it out first, so that what the contract would refuse never takes a place in the queue of transactions.
    /// Then it goes through even if the page is closed.
    async fn relay(self: Arc<Self>, to: Address, data: Vec<u8>) -> Result<super::chain::Receipt, EngineError> {
        self.chain.try_out(to, &data).await.map_err(EngineError::not_sent)?;
        let task = tokio::spawn(async move { self.submit(Urgency::Request, to, data).await });
        task.await.map_err(|e| EngineError::Internal(e.to_string()))?.map_err(EngineError::not_sent)
    }

    // ==========================================
    // THE COINS' OWN TRADES
    // ==========================================

    pub(super) async fn check_launchpad(&self) -> Result<(), String> {
        let Some(launchpad) = self.deployment.launchpad else { return Ok(()) };
        let vault = self.chain.read(launchpad, Launchpad::vaultCall {}).await?;
        let usdc = self.chain.read(launchpad, Launchpad::usdcCall {}).await?;
        if vault != self.deployment.vault || usdc != self.deployment.usdc {
            return Err(format!("The launchpad at {launchpad} belongs to another vault"));
        }
        Ok(())
    }

    /// Does what the coins need, one transaction at a time, so that people's trades never wait behind many coins.
    pub(super) async fn keep_coins_going(self: Arc<Self>) {
        let launchpads = self.all_launchpads();
        if launchpads.is_empty() {
            return;
        }
        let mut resting: HashMap<Address, Instant> = HashMap::new();
        loop {
            tokio::time::sleep(LOOK_EVERY).await;
            resting.retain(|_, since| since.elapsed() < TRY_AGAIN_AFTER);
            for launchpad in &launchpads {
                let steps = match self.coin_steps(*launchpad).await {
                    Ok(steps) => steps,
                    Err(e) => {
                        eprintln!("[LAUNCHPAD] Could not read the coins: {e}");
                        continue;
                    }
                };
                for (coin, step) in steps {
                    if resting.contains_key(&coin) {
                        continue;
                    }
                    if let Err(e) = self.do_step(coin, step).await {
                        eprintln!("[LAUNCHPAD] {coin}: {e}");
                        resting.insert(coin, Instant::now());
                    }
                }
            }
        }
    }

    /// The coins that need something.
    async fn coin_steps(&self, launchpad: Address) -> Result<Vec<(Address, Step)>, String> {
        let mut found = Vec::new();
        for page in 0.. {
            let call = Launchpad::nextStepsCall { from: U256::from(page * COINS_PER_READ), count: U256::from(COINS_PER_READ) };
            let result = self.chain.read(launchpad, call).await?;
            let count = result.list.len() as u64;
            found.extend(result.list.into_iter().zip(result.steps).filter(|(_, step)| *step != Step::None));
            if count < COINS_PER_READ {
                break;
            }
        }
        Ok(found)
    }

    async fn do_step(&self, coin: Address, step: Step) -> Result<(), String> {
        let (to, data) = match step {
            Step::Settle => (coin, Coin::settleCall {}.abi_encode()),
            Step::End => (coin, Coin::endTradeCall {}.abi_encode()),
            Step::Start => {
                let market = market_symbol(self.chain.read(coin, Coin::pairingCall {}).await?.market);
                let state = self.state.lock().unwrap();
                // As for people's trades. It starts once this is over
                if !state.is_ready() || state.reports.current(&market).is_none() {
                    return Ok(());
                }
                (self.deployment.vault, Vault::openPositionOfCall { trader: coin }.abi_encode())
            }
            _ => return Ok(()),
        };
        self.submit(Urgency::Request, to, data).await.map(|_| ())
    }
}

/// A payment that somebody signed. Its nonce is the hash of everything else about the order.
struct Payment {
    from: Address,
    to: Address,
    value: U256,
    valid_before: U256,
    nonce_of: Vec<u8>,
}

/// Every coin has its own, so a signature for one is worth nothing for another.
fn coin_domain(chain_id: u64, coin: Address) -> Eip712Domain {
    super::contract::eip712_domain("Alvion Coin", "1", chain_id, coin)
}

/// Why the launchpad or a coin refused something. None if it wasn't one of them.
pub fn explain(data: &[u8]) -> Option<&'static str> {
    use alloy_sol_types::SolInterface;
    use Coin::CoinErrors as C;
    use Launchpad::LaunchpadErrors as L;
    if let Ok(error) = C::abi_decode(data) {
        return Some(match error {
            C::BalanceTooLow(_) => "You don't have that many coins",
            C::BuyTooSmall(_) => "The smallest purchase is 1 USDC",
            C::NothingToSell(_) => "That is too little to sell",
            C::PriceMoved(_) => "The price moved. Try again",
            C::SellExpired(_) => "This took longer than a minute, so it was not done. Try again",
            C::SellAlreadyUsed(_) => "This sale was already done",
            C::InvalidSellSignature(_) => "The signature is not valid",
            C::NoTradeNow(_) => "This coin can't start a trade now",
            C::TradeNotOver(_) => "This coin's trade has not been open for a day yet",
        });
    }
    L::abi_decode(data).ok().map(|error| match error {
        L::LaunchesPaused(_) => "New launches are paused",
        L::OnlyCreator(_) => "Only its creator can launch this coin",
        L::InvalidText(_) => "The name or symbol is not possible",
        L::InvalidFee(_) => "A coin's fee is 1% to 3%",
        L::InvalidPairing(_) => "This market is not taking trades like that now",
        L::InvalidStake(_) => "The first bet is too small or too big for this market",
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settlement::contract::explain_revert;
    use alloy_sol_types::SolError;

    #[test]
    fn refusals_are_explained() {
        assert_eq!(explain_revert(&Coin::PriceMoved {}.abi_encode()), "The price moved. Try again");
        assert_eq!(explain_revert(&Launchpad::LaunchesPaused {}.abi_encode()), "New launches are paused");
    }
}
