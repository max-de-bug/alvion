//! Requests from traders: trades, closes, USDC approvals and withdrawals, each signed by the trader.
//!
//! Everything is checked here first, so that the engine doesn't pay gas for what the contract would refuse.

use super::contract::{
    self, is_signed_by, max_payout, ClosePosition, Order, Permit, TransferWithAuthorization, Usdc, Vault, MAX_DELAY,
    MIN_MARGIN_USDC,
};
use super::{decimals_to_show, decode, opened, News, Position, Settlement, State, Urgency, PRICE_TIMEOUT};
use crate::error::EngineError;
use alloy_primitives::{Address, B256, U256};
use alloy_sol_types::{SolCall, SolStruct};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::mpsc::UnboundedReceiver;

/// How far the time at which something was signed may be from the chain's. Device clocks are often off.
const CLOCK_TOLERANCE: u64 = 20;
const MIN_WITHDRAWAL_USDC: u64 = 1_000_000;
const FAVOR_INTERVAL: Duration = Duration::from_secs(10);

/// Whole numbers come as text, so that no digit gets lost. USDC amounts have 6 decimals.
#[derive(Debug, Deserialize)]
pub struct TradeRequest {
    pub trader: String,
    pub market: String,
    pub is_long: bool,
    pub margin_usdc: String,
    pub leverage: String,
    pub signed_at: String,
    pub nonce: String,
    pub signature: String,
}

#[derive(Debug, Deserialize)]
pub struct CloseRequest {
    pub position_id: String,
    pub signed_at: String,
    pub signature: String,
}

#[derive(Debug, Deserialize)]
pub struct PermitRequest {
    pub owner: String,
    pub value: String,
    pub nonce: String,
    pub deadline: String,
    pub signature: String,
}

#[derive(Debug, Deserialize)]
pub struct WithdrawRequest {
    pub from: String,
    pub to: String,
    pub value: String,
    pub valid_before: String,
    pub nonce: String,
    pub signature: String,
}

/// A transaction that went through.
#[derive(Debug, Serialize)]
pub struct Sent {
    pub tx: String,
}

/// A trade that is locked in.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    pub tx: String,
    pub position_id: u64,
    /// None if its price takes longer than usual. The trade is open anyway.
    pub entry_price: Option<u64>,
}

/// A trade that ended.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Closed {
    pub tx: String,
    /// What the trader won after the fee (+), or lost (-).
    pub pnl_usdc: i64,
    pub exit_price: u64,
}

impl Settlement {
    /// Locks a signed trade in, and waits for its price: that of a second that is still to come.
    pub async fn trade(self: Arc<Self>, request: TradeRequest) -> Result<Opened, EngineError> {
        let trader = parse_address(&request.trader)?;
        let order = Order {
            trader,
            market: request.market.clone(),
            isLong: request.is_long,
            marginUsdc: parse_number("margin_usdc", &request.margin_usdc)?,
            leverage: parse_number("leverage", &request.leverage)?,
            signedAt: parse_number("signed_at", &request.signed_at)?,
            nonce: parse_number("nonce", &request.nonce)?,
        };
        let signature = parse_signature(&request.signature)?;
        if !is_signed_by(&order, &self.domain, &signature, trader) {
            return Err(EngineError::refused("INVALID_SIGNATURE", format!("Not signed by {trader} for this vault")));
        }
        let (margin, leverage) = (small("margin_usdc", order.marginUsdc)?, small("leverage", order.leverage)?);
        let signed_at = small("signed_at", order.signedAt)?;
        self.check_trade(&order.market, margin, leverage)?;

        // The contract takes the stake from the trader's wallet when the trade fills
        let (balance, allowance) = self.wallet(trader).await.map_err(EngineError::Internal)?;
        let reserve = max_payout(margin);
        {
            let mut state = self.state.lock().unwrap();
            let now = state.chain_now();
            check_clock(signed_at, now)?;
            // Taken even if a check below fails: the website signs a new order for each try
            if !state.take_order(order.eip712_signing_hash(&self.domain), signed_at + MAX_DELAY, now) {
                return Err(EngineError::refused("ALREADY_USED", "This trade was already placed"));
            }
            let needed = state.waiting_stake(trader) + margin;
            if balance < needed {
                return Err(not_enough_usdc(margin, balance.saturating_sub(needed - margin)));
            }
            if allowance < needed {
                let message = format!("The vault may take {} USDC from your wallet. Approve more", allowance as f64 / 1e6);
                return Err(EngineError::refused("APPROVAL_NEEDED", message));
            }
            if reserve > state.free_liquidity() {
                let message = "The vault can't take more trades right now. Try a smaller amount or wait a little";
                return Err(EngineError::refused("VAULT_FULL", message));
            }
            *state.waiting_stakes.entry(trader).or_default() += margin;
            state.waiting_reserve += reserve;
        }

        // From here on the trade goes through even if the trader closes the page: they signed it
        let this = self.clone();
        let task = tokio::spawn(async move {
            let call = Vault::openPositionCall { order, signature: signature.into() };
            let result = this.submit(Urgency::Request, this.deployment.vault, call.abi_encode()).await;
            let mut state = this.state.lock().unwrap();
            if let Some(waiting) = state.waiting_stakes.get_mut(&trader) {
                *waiting = waiting.saturating_sub(margin);
            }
            state.waiting_stakes.retain(|_, stake| *stake > 0);
            state.waiting_reserve = state.waiting_reserve.saturating_sub(reserve);
            result
        });
        let receipt = task.await.map_err(|e| EngineError::Internal(e.to_string()))?.map_err(EngineError::not_sent)?;
        let position_id = opened(&receipt, self.deployment.vault)
            .ok_or_else(|| EngineError::Internal(format!("The trade opened in {}, but it could not be read", receipt.hash)))?;
        // Its price is still to come, so nothing was missed
        let mut news = self.listen(position_id);
        let entry_price = match wait_for(&mut news, PRICE_TIMEOUT, |_| true).await {
            Some(News::Priced { price }) => Some(price),
            _ => None,
        };
        Ok(Opened { tx: receipt.hash.to_string(), position_id, entry_price })
    }

    /// What the contract will check about a new trade, from the latest state.
    fn check_trade(&self, market: &str, margin: u64, leverage: u64) -> Result<(), EngineError> {
        let state = self.state.lock().unwrap();
        if !state.is_state_fresh() || state.is_chain_late() || state.reports.current(market).is_none() {
            // An unknown market has no price either, but that is not the engine's fault
            if state.snapshot.markets.contains_key(market) {
                return Err(EngineError::Internal("There is no current price, so trading is paused".to_string()));
            }
        }
        let limits = state.snapshot.markets.get(market).filter(|m| m.is_active);
        let limits = limits.ok_or_else(|| EngineError::refused("MARKET_CLOSED", format!("{market} is not taking new trades")))?;
        if leverage == 0 || leverage > limits.max_leverage {
            return Err(EngineError::refused("LEVERAGE_TOO_HIGH", format!("{market} goes up to {}x", limits.max_leverage)));
        }
        if margin < MIN_MARGIN_USDC || margin > limits.max_margin_usdc {
            let message = format!("A trade in {market} is 1 to {} USDC", limits.max_margin_usdc as f64 / 1e6);
            return Err(EngineError::refused("BET_OUT_OF_LIMITS", message));
        }
        Ok(())
    }

    /// Asks the vault to close a trade whose trader signed that they want out, and waits for the result.
    pub async fn close(self: Arc<Self>, request: CloseRequest) -> Result<Closed, EngineError> {
        let id = small("position_id", parse_number("position_id", &request.position_id)?)?;
        let known = self.state.lock().unwrap().snapshot.positions.iter().find(|p| p.id == id).cloned();
        let position = match known {
            Some(position) => position,
            // It may have opened since the last read
            None => self.read_position(id).await.map_err(EngineError::Internal)?.ok_or_else(|| {
                EngineError::refused("POSITION_CLOSED", "This trade is closed already")
            })?,
        };
        let message = ClosePosition {
            trader: position.trader,
            positionId: U256::from(id),
            signedAt: parse_number("signed_at", &request.signed_at)?,
        };
        let signature = parse_signature(&request.signature)?;
        if !is_signed_by(&message, &self.domain, &signature, position.trader) {
            let message = "Only the trader who made this trade can close it";
            return Err(EngineError::refused("INVALID_SIGNATURE", message));
        }
        {
            let mut state = self.state.lock().unwrap();
            check_clock(small("signed_at", message.signedAt)?, state.chain_now())?;
            if position.exit_time > 0 || state.closing.contains_key(&id) {
                return Err(EngineError::refused("ALREADY_CLOSING", "This trade is closing already"));
            }
            state.closing.insert(id, None);
        }

        let mut news = self.listen(id);
        let this = self.clone();
        let call = Vault::requestCloseForCall { close: message, signature: signature.into() }.abi_encode();
        // Goes on even if the trader closes the page
        let task = tokio::spawn(async move {
            let result = this.submit(Urgency::Close, this.deployment.vault, call).await;
            let mut state = this.state.lock().unwrap();
            match &result {
                Ok(_) => state.closing.insert(id, Some(Instant::now())),
                Err(_) => state.closing.remove(&id), // They may try again
            };
            drop(state);
            result
        });
        let sent = task.await.map_err(|e| EngineError::Internal(e.to_string()))?;
        // If it could not be sent, the price may have ended the trade a moment before. Then the news is here already
        let patience = if sent.is_ok() { PRICE_TIMEOUT } else { Duration::ZERO };
        match (wait_for(&mut news, patience, |n| matches!(n, News::Ended { .. })).await, sent) {
            (Some(News::Ended { tx, pnl_usdc, price }), _) => {
                let pnl_usdc = pnl_usdc.unwrap_or(-(position.margin_usdc as i64));
                Ok(Closed { tx, pnl_usdc, exit_price: price })
            }
            (_, Err(e)) => Err(EngineError::not_sent(e)),
            _ => Err(EngineError::refused("STILL_CLOSING", "Your trade is closing. Its price takes longer than usual")),
        }
    }

    /// Sends USDC from a trader's wallet to any address. The trader signs it, and the engine pays the gas.
    pub async fn withdraw(&self, request: WithdrawRequest) -> Result<Sent, EngineError> {
        let from = parse_address(&request.from)?;
        let message = TransferWithAuthorization {
            from,
            to: parse_address(&request.to)?,
            value: parse_number("value", &request.value)?,
            validAfter: U256::ZERO,
            validBefore: parse_number("valid_before", &request.valid_before)?,
            nonce: request.nonce.parse().map_err(|_| malformed("the nonce must be 32 bytes of hex"))?,
        };
        let signature = parse_signature(&request.signature)?;
        let domain = contract::usdc_domain(self.deployment.chain_id, self.deployment.usdc);
        if !is_signed_by(&message, &domain, &signature, from) {
            return Err(EngineError::refused("INVALID_SIGNATURE", format!("Not a withdrawal by {from}")));
        }
        // USDC sent to one of these contracts could never be recovered
        let ours = [Address::ZERO, self.deployment.vault, self.deployment.usdc];
        if ours.contains(&message.to) || self.all_launchpads().contains(&message.to) {
            return Err(malformed("USDC sent to this address would be lost"));
        }
        if message.value < U256::from(MIN_WITHDRAWAL_USDC) {
            return Err(malformed("the smallest withdrawal is 1 USDC"));
        }

        let (balance, _) = self.wallet(from).await.map_err(EngineError::Internal)?;
        {
            let mut state = self.state.lock().unwrap();
            let available = balance.saturating_sub(state.waiting_stake(from));
            if message.value > U256::from(available) {
                return Err(not_enough_usdc(message.value.saturating_to(), available));
            }
            state.do_favor(from)?;
        }
        let (v, r, s) = split_signature(&signature);
        let call = Usdc::transferWithAuthorizationCall {
            from,
            to: message.to,
            value: message.value,
            validAfter: message.validAfter,
            validBefore: message.validBefore,
            nonce: message.nonce,
            v,
            r,
            s,
        };
        self.sent(self.deployment.usdc, call.abi_encode()).await
    }

    /// Lets the vault take USDC from a trader who signed an approval but holds no ETH for gas.
    pub async fn permit(&self, request: PermitRequest) -> Result<Sent, EngineError> {
        let owner = parse_address(&request.owner)?;
        let message = Permit {
            owner,
            spender: self.deployment.vault,
            value: parse_number("value", &request.value)?,
            nonce: parse_number("nonce", &request.nonce)?,
            deadline: parse_number("deadline", &request.deadline)?,
        };
        let signature = parse_signature(&request.signature)?;
        let domain = contract::usdc_domain(self.deployment.chain_id, self.deployment.usdc);
        if !is_signed_by(&message, &domain, &signature, owner) {
            return Err(EngineError::refused("INVALID_SIGNATURE", format!("Not an approval by {owner}")));
        }
        // The engine pays the gas, so only do it for wallets that can trade
        let (balance, _) = self.wallet(owner).await.map_err(EngineError::Internal)?;
        if balance < MIN_MARGIN_USDC {
            return Err(not_enough_usdc(MIN_MARGIN_USDC, balance));
        }
        self.state.lock().unwrap().do_favor(owner)?;
        let (v, r, s) = split_signature(&signature);
        let call = Usdc::permitCall {
            owner,
            spender: message.spender,
            value: message.value,
            deadline: message.deadline,
            v,
            r,
            s,
        };
        self.sent(self.deployment.usdc, call.abi_encode()).await
    }

    async fn sent(&self, to: Address, data: Vec<u8>) -> Result<Sent, EngineError> {
        let receipt = self.submit(Urgency::Request, to, data).await.map_err(EngineError::not_sent)?;
        Ok(Sent { tx: receipt.hash.to_string() })
    }

    /// USDC in the trader's wallet, and how much of it the vault may take.
    pub async fn wallet(&self, trader: Address) -> Result<(u64, u64), String> {
        let (usdc, vault) = (self.deployment.usdc, self.deployment.vault);
        let results = self
            .chain
            .read_many(vec![
                (usdc, Usdc::balanceOfCall { account: trader }.abi_encode()),
                (usdc, Usdc::allowanceCall { owner: trader, spender: vault }.abi_encode()),
            ])
            .await?;
        let balance = decode::<Usdc::balanceOfCall>(&results[0])?;
        let allowance = decode::<Usdc::allowanceCall>(&results[1])?;
        Ok((balance.saturating_to(), allowance.saturating_to()))
    }

    pub fn positions(&self, trader: Address) -> Vec<Position> {
        let state = self.state.lock().unwrap();
        state.snapshot.positions.iter().filter(|p| p.trader == trader).cloned().collect()
    }

    /// What the website needs to sign and to show, and how the engine is doing.
    pub fn status(&self) -> serde_json::Value {
        let state = self.state.lock().unwrap();
        let (d, s) = (&self.deployment, &state.snapshot);
        let usd = |units: u64| units as f64 / 1e6;
        let markets: serde_json::Map<_, _> = s
            .markets
            .iter()
            .map(|(symbol, m)| {
                let limits = json!({
                    "maxLeverage": m.max_leverage,
                    "maxBetUsdc": usd(m.max_margin_usdc),
                    "isActive": m.is_active,
                    "priceDecimals": state.reports.of(symbol).next_back().map_or(2, |r| decimals_to_show(r.price)),
                });
                (symbol.clone(), limits)
            })
            .collect();
        let prices: serde_json::Map<_, _> =
            s.markets.keys().filter_map(|m| Some((m.clone(), json!(usd(state.reports.current(m)?.price))))).collect();
        json!({
            "success": true,
            "enabled": true,
            "config": {
                "chainId": d.chain_id,
                "chainName": d.chain_name,
                "rpcUrl": d.rpc_url, // The public one. INK_RPC_URL may hold a private key.
                "explorerUrl": d.explorer_url,
                "vault": d.vault.to_string(),
                "usdc": d.usdc.to_string(),
                "launchpad": d.launchpad.map(|address| address.to_string()),
                "oldLaunchpads": d.old_launchpads.iter().map(|address| address.to_string()).collect::<Vec<_>>(),
                "markets": markets,
            },
            "prices": prices,
            "vault": {
                "liquidityUsdc": usd(s.vault_liquidity),
                "reservedUsdc": usd(s.reserved),
                "freeUsdc": usd(state.free_liquidity()),
            },
            "serverTime": state.chain_now(),
            "engine": self.chain.address.to_string(),
            "engineGasEth": s.gas_eth,
            "pricesAreFresh": state.is_ready(),
            "queued": state.queued,
            "settled": state.settled,
            "failed": state.failed,
            "lastError": state.last_error,
        })
    }
}

impl State {
    /// False if this order was taken before.
    fn take_order(&mut self, hash: B256, valid_until: u64, now: u64) -> bool {
        self.used_orders.retain(|_, until| *until >= now);
        self.used_orders.insert(hash, valid_until).is_none()
    }

    /// Withdrawals and approvals cost nobody anything but the engine, which pays the gas. So each wallet gets one at a time.
    fn do_favor(&mut self, wallet: Address) -> Result<(), EngineError> {
        self.favors.retain(|_, at| at.elapsed() < FAVOR_INTERVAL);
        if self.favors.contains_key(&wallet) {
            return Err(EngineError::refused("TOO_SOON", "You did something like this a moment ago. Try again in 10 seconds"));
        }
        self.favors.insert(wallet, Instant::now());
        Ok(())
    }
}

/// The next news that `is_wanted`. None if it takes too long.
async fn wait_for(
    news: &mut UnboundedReceiver<News>,
    patience: Duration,
    is_wanted: impl Fn(&News) -> bool,
) -> Option<News> {
    let search = async {
        while let Some(next) = news.recv().await {
            if is_wanted(&next) {
                return Some(next);
            }
        }
        None
    };
    tokio::time::timeout(patience, search).await.ok().flatten()
}

fn check_clock(signed_at: u64, now: u64) -> Result<(), EngineError> {
    if signed_at + CLOCK_TOLERANCE < now || signed_at > now + CLOCK_TOLERANCE {
        return Err(EngineError::refused("CLOCK_OFF", "The time on your device is off. Set it right and try again"));
    }
    Ok(())
}

pub(super) fn not_enough_usdc(needed: u64, available: u64) -> EngineError {
    let message = format!("You need {} USDC, and have {} USDC", needed as f64 / 1e6, available as f64 / 1e6);
    EngineError::refused("NOT_ENOUGH_USDC", message)
}

/// The form in which USDC takes a 65-byte signature.
pub(super) fn split_signature(signature: &[u8]) -> (u8, B256, B256) {
    let v = if signature[64] < 27 { signature[64] + 27 } else { signature[64] };
    (v, B256::from_slice(&signature[..32]), B256::from_slice(&signature[32..64]))
}

fn malformed(what: &str) -> EngineError {
    EngineError::refused("MALFORMED", what)
}

pub(super) fn parse_address(text: &str) -> Result<Address, EngineError> {
    text.parse().map_err(|_| malformed(&format!("'{text}' is not an address")))
}

pub(super) fn parse_number(name: &str, text: &str) -> Result<U256, EngineError> {
    U256::from_str_radix(text, 10).map_err(|_| malformed(&format!("{name} must be a whole number")))
}

pub(super) fn small(name: &str, value: U256) -> Result<u64, EngineError> {
    u64::try_from(value).map_err(|_| malformed(&format!("{name} is too big")))
}

pub(super) fn parse_signature(text: &str) -> Result<Vec<u8>, EngineError> {
    hex::decode(text.trim_start_matches("0x"))
        .ok()
        .filter(|bytes| bytes.len() == 65)
        .ok_or_else(|| malformed("the signature must be 65 bytes of hex"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signing_times_far_from_the_chains_are_refused() {
        let now = 1_800_000_000;
        assert!(check_clock(now - CLOCK_TOLERANCE, now).is_ok());
        assert!(check_clock(now + CLOCK_TOLERANCE, now).is_ok());
        assert_eq!(check_clock(now - CLOCK_TOLERANCE - 1, now).unwrap_err().code(), "CLOCK_OFF");
        assert_eq!(check_clock(now + CLOCK_TOLERANCE + 1, now).unwrap_err().code(), "CLOCK_OFF");
        // There must still be time to send it before the contract's limit
        assert!(CLOCK_TOLERANCE + 30 < MAX_DELAY);
    }

    #[tokio::test]
    async fn news_that_came_before_waiting_is_found() {
        let (sender, mut news) = tokio::sync::mpsc::unbounded_channel();
        let ended = News::Ended { tx: "0x1".to_string(), pnl_usdc: None, price: 2 };
        let is_end = |n: &News| matches!(n, News::Ended { .. });
        assert_eq!(wait_for(&mut news, Duration::ZERO, is_end).await, None);
        sender.send(News::Priced { price: 1 }).unwrap();
        sender.send(ended.clone()).unwrap();
        assert_eq!(wait_for(&mut news, Duration::ZERO, is_end).await, Some(ended));
    }

    #[test]
    fn an_order_is_taken_once() {
        let mut state = State::default();
        let hash = B256::repeat_byte(1);
        assert!(state.take_order(hash, 100, 50));
        assert!(!state.take_order(hash, 100, 60));
        assert!(state.take_order(hash, 200, 101), "forgotten once it can't fill any more");
    }
}
