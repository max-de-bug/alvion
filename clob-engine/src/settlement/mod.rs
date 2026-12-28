//! Trading on Ink.
//!
//! Traders sign their trades and closes on the website. The engine checks them and sends them to the AlvionPerpVault
//! contract right away, which locks them in for a price that nobody can know yet: that of a second that is still to
//! come. The engine then brings the vault that price, signed by Alvion's price service.
//!
//! It also brings the prices that end a trade: one that lost 90% of its stake, or won the most it can. All
//! transactions are sent one after another, the most urgent first.

pub mod api;
pub mod chain;
pub mod coins;
pub mod contract;
pub mod prices;
mod steps;

use alloy_primitives::{Address, B256, I256, U256};
use alloy_sol_types::{Eip712Domain, SolCall, SolEvent, SolEventInterface};
use chain::{Chain, Receipt};
use contract::{market_key, market_symbol, Multicall3, Vault, MULTICALL3, PRICE_DELAY};
use prices::{decimals_to_show, PriceService, Report, Reports};
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use steps::{next_step, Step};
use tokio::sync::{mpsc, oneshot, Notify, Semaphore};

/// Reading the state takes one request each time.
const REFRESH_EVERY: Duration = Duration::from_secs(2);
/// The price service signs a price every second.
const PRICES_EVERY: Duration = Duration::from_secs(1);
/// Stop trading when the vault was last read longer ago than this.
const MAX_STATE_AGE: Duration = Duration::from_secs(10);
/// While a market has open trades, the vault sees a price of it at least this often, in seconds. Traders who close
/// without the engine get the last one.
const SHOW_PRICE_EVERY: u64 = 300;
/// How many positions to read from the contract in one request.
const POSITIONS_PER_READ: usize = 100;
/// How long a trader waits for a transaction before being told to check again later, and then for the price. The
/// website waits a little longer than both together: TRANSACTION_TIMEOUT_MS in src/lib/engine.ts.
const REPLY_TIMEOUT: Duration = Duration::from_secs(45);
const PRICE_TIMEOUT: Duration = Duration::from_secs(20);
/// How many missed prices to ask the price service for at once.
const MAX_FETCHES: usize = 5;
/// After the price service had no price for a second, wait this long before asking for it again.
const FETCH_AGAIN_AFTER: Duration = Duration::from_secs(5);
/// More than this can't be sent before `REPLY_TIMEOUT`, so further requests are turned down at once.
const MAX_WAITING: u64 = 40;

// ==========================================
// CONFIGURATION
// ==========================================

/// Written by scripts/deploy_ink.mjs
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Deployment {
    pub network: String,
    pub chain_name: String,
    pub chain_id: u64,
    pub rpc_url: String,
    pub explorer_url: String,
    pub vault: Address,
    pub usdc: Address,
    /// Where coins are launched. A vault can do without.
    pub launchpad: Option<Address>,
    /// Those of earlier vaults. People may still have coins from there, and can sell them.
    #[serde(default)]
    pub old_launchpads: Vec<Address>,
    pub markets: Vec<String>,
    /// Where scripts/prices.mjs serves the signed prices.
    pub prices_url: String,
}

impl Deployment {
    /// Finds the deployment to use. ALVION_DEPLOYMENT names the file. It may be left out while there is only one.
    pub fn load() -> Result<(Self, PathBuf), String> {
        let path = match std::env::var("ALVION_DEPLOYMENT") {
            Ok(value) if value == "none" => {
                return Err("the engine needs a vault. To try everything on a local chain: npm run dev:local".into())
            }
            Ok(value) => PathBuf::from(value),
            // The engine is started from the project's root or from clob-engine/
            Err(_) => only_deployment(&["deployments", "../deployments"].map(Path::new))?,
        };
        let text = std::fs::read_to_string(&path).map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
        let deployment = serde_json::from_str(&text).map_err(|e| format!("{} is not valid: {e}", path.display()))?;
        Ok((deployment, path))
    }

    /// The engine's key: SEQUENCER_PRIVATE_KEY, or the file that the deploy script made for the testnet.
    fn private_key(&self, deployment_file: &Path) -> Result<String, String> {
        if let Ok(key) = std::env::var("SEQUENCER_PRIVATE_KEY") {
            return Ok(key);
        }
        let project = deployment_file.parent().and_then(Path::parent).unwrap_or(Path::new("."));
        let file = project.join(format!(".{}.key", self.network));
        std::fs::read_to_string(&file)
            .map_err(|_| format!("Set SEQUENCER_PRIVATE_KEY to the engine's key ({} does not exist)", file.display()))
    }
}

/// The deployment that exists. With two of them, guessing could trade real money by accident.
fn only_deployment(folders: &[&Path]) -> Result<PathBuf, String> {
    let found: Vec<PathBuf> = folders
        .iter()
        .flat_map(|folder| ["ink-mainnet.json", "ink-testnet.json"].map(|file| folder.join(file)))
        .filter(|path| path.exists())
        .collect();
    match found.as_slice() {
        [path] => Ok(path.clone()),
        [] => Err("no vault is deployed yet. Deploy one first: npm run deploy:testnet or npm run deploy:mainnet".into()),
        _ => Err("there is a testnet and a mainnet deployment. Set ALVION_DEPLOYMENT to the file to use".into()),
    }
}

// ==========================================
// WHAT THE ENGINE KNOWS
// ==========================================

/// An open trade, as the contract holds it. Amounts and prices have 6 decimals.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    pub id: u64,
    pub trader: Address,
    pub market: String,
    pub is_long: bool,
    pub leverage: u16,
    pub margin_usdc: u64,
    pub size_usd: u64,
    /// 0 until the vault has it.
    pub entry_price: u64,
    /// The second whose price it opens at.
    pub entry_time: u64,
    /// The second whose price it closes at. 0 until its trader asks to close it.
    pub exit_time: u64,
    /// It is paid out once it has won this many times its stake.
    pub profit_multiple: u8,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Market {
    /// New trades allowed: the owner opened the market, and traders haven't won too much in it.
    pub is_active: bool,
    pub max_leverage: u64,
    pub max_margin_usdc: u64,
    /// The id of the prices that it uses.
    pub feed: B256,
    /// The second of the newest price that the vault has seen.
    pub last_price_at: u64,
}

/// The contract's state at one moment.
#[derive(Default)]
pub struct Snapshot {
    pub markets: HashMap<String, Market>,
    pub vault_liquidity: u64,
    /// The open trades' largest possible wins, which the vault keeps aside.
    pub reserved: u64,
    pub solvency: (bool, u64, u64),
    pub positions: Vec<Position>,
    pub gas_eth: f64,
    /// The timestamp of the latest block.
    pub block_time: u64,
    /// See `State::is_chain_late`.
    is_late: bool,
}

/// Behind one lock, which is never held across an await.
#[derive(Default)]
pub struct State {
    pub snapshot: Snapshot,
    pub refreshed_at: Option<Instant>,
    /// The recent signed prices.
    pub reports: Reports,
    pub queued: u64,
    pub settled: u64,
    pub failed: u64,
    pub last_error: Option<String>,
    /// Stakes of trades that wait to be filled, by trader. Their wallets must still hold them.
    waiting_stakes: HashMap<Address, u64>,
    /// What the vault must set aside for the trades that wait to be filled.
    waiting_reserve: u64,
    /// Trades with a transaction on its way, so that no second one is sent. Once it went through, with the time: the
    /// trade stays busy until the vault was read again after it.
    busy: HashMap<u64, Option<Instant>>,
    /// Trades that a trader has asked to close, in the same way. One request is enough.
    closing: HashMap<u64, Option<Instant>>,
    /// Prices that the engine is asking the price service for: the market and the second.
    fetching: HashSet<(String, u64)>,
    /// Markets whose price is on its way to the vault.
    showing: HashSet<String>,
    /// Who waits for news about a trade.
    listeners: HashMap<u64, Vec<mpsc::UnboundedSender<News>>>,
    /// When each wallet last asked for something that costs only the engine: a withdrawal or an approval.
    favors: HashMap<Address, Instant>,
    /// Hashes of the orders taken so far, with the time after which they can't fill any more.
    used_orders: HashMap<B256, u64>,
}

impl State {
    /// Trades can be placed: the vault and the current prices are known, and the chain's clock is right.
    pub fn is_ready(&self) -> bool {
        self.is_state_fresh()
            && !self.is_chain_late()
            && self.snapshot.markets.keys().any(|market| self.reports.current(market).is_some())
    }

    pub fn is_state_fresh(&self) -> bool {
        self.refreshed_at.is_some_and(|t| t.elapsed() < MAX_STATE_AGE)
    }

    /// True if Ink's clock is so far behind that the price of "in 4 seconds" may be known already.
    pub fn is_chain_late(&self) -> bool {
        self.snapshot.is_late
    }

    /// The time on the chain now. A local test chain may be ahead of the clock, Ink is about a second behind.
    pub fn chain_now(&self) -> u64 {
        let since_read = self.refreshed_at.map_or(0, |t| t.elapsed().as_secs());
        unix_now().max(self.snapshot.block_time + since_read)
    }

    /// The vault's money that no open or waiting trade needs.
    pub fn free_liquidity(&self) -> u64 {
        let s = &self.snapshot;
        s.vault_liquidity.saturating_sub(s.reserved + self.waiting_reserve)
    }

    pub fn waiting_stake(&self, trader: Address) -> u64 {
        self.waiting_stakes.get(&trader).copied().unwrap_or(0)
    }
}

// ==========================================
// TRANSACTIONS
// ==========================================

/// A transaction to send, and who is waiting for it.
struct Job {
    urgency: Urgency,
    to: Address,
    data: Vec<u8>,
    done: Done,
}

/// What goes first. A trade that has to end may recover while it waits, so nobody must be able to hold that up with many
/// small requests or small trades.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Urgency {
    /// Launches, purchases, withdrawals, new trades.
    Request,
    /// Somebody wants out of a trade.
    Close,
    /// What an open trade needs, by its stake.
    Step(u64),
    /// A price that the vault gets to see.
    Price,
}

enum Done {
    /// Somebody waits for the transaction.
    Reply(oneshot::Sender<Result<Receipt, String>>),
    /// The next step of a trade.
    Step { position_id: u64 },
    /// A price that the vault gets to see.
    ShowPrice { market: String },
}

/// What happened to a trade.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum News {
    Priced { price: u64 },
    /// `pnl_usdc` is what the trader won after the fee (+), or lost (-). None: the whole stake.
    Ended { tx: String, pnl_usdc: Option<i64>, price: u64 },
}

pub struct Settlement {
    pub deployment: Deployment,
    pub chain: Chain,
    pub domain: Eip712Domain,
    price_service: PriceService,
    fetches: Semaphore,
    pub state: Mutex<State>,
    jobs: mpsc::UnboundedSender<Job>,
    /// Wakes up the reader, so that a change shows up right away.
    changed: Notify,
}

impl Settlement {
    /// Connects to the deployed vault, and makes sure that this engine may fill its trades.
    pub async fn start(deployment: Deployment, file: &Path) -> Result<Arc<Self>, String> {
        let rpc_url = std::env::var("INK_RPC_URL").unwrap_or_else(|_| deployment.rpc_url.clone());
        let chain = Chain::new(rpc_url, deployment.chain_id, &deployment.private_key(file)?)?;
        let price_service = PriceService::new(&deployment.prices_url)?;
        let domain = contract::domain(deployment.chain_id, deployment.vault);
        let (jobs, queue) = mpsc::unbounded_channel();
        let settlement = Arc::new(Self {
            deployment,
            chain,
            domain,
            price_service,
            fetches: Semaphore::new(MAX_FETCHES),
            state: Mutex::default(),
            jobs,
            changed: Notify::new(),
        });
        settlement.check_contract().await?;
        settlement.check_launchpad().await?;

        let mut open = OpenPositions::default();
        settlement.refresh(&mut open).await?;
        settlement.check_prices().await?;
        tokio::spawn(settlement.clone().send_jobs(queue));
        tokio::spawn(settlement.clone().keep_reading_prices());
        tokio::spawn(settlement.clone().keep_refreshing(open));
        tokio::spawn(settlement.clone().keep_coins_going());
        Ok(settlement)
    }

    async fn check_contract(&self) -> Result<(), String> {
        let (vault, chain) = (self.deployment.vault, &self.chain);
        let id = chain.chain_id().await?;
        if id != self.deployment.chain_id {
            return Err(format!("The RPC is on chain {id}, but the vault is on chain {}", self.deployment.chain_id));
        }
        if chain.read(vault, Vault::DOMAIN_SEPARATORCall {}).await? != self.domain.separator() {
            return Err(format!("The contract at {vault} is an older version. Deploy the current one"));
        }
        if chain.read(vault, Vault::usdcCall {}).await? != self.deployment.usdc {
            return Err(format!("The vault at {vault} uses another USDC than the deployment file says"));
        }
        let sequencer = chain.read(vault, Vault::sequencerCall {}).await?;
        if sequencer != chain.address && chain.read(vault, Vault::ownerCall {}).await? != chain.address {
            return Err(format!("The vault only takes trades from {sequencer}, but the engine's key is {}", chain.address));
        }
        Ok(())
    }

    /// Gets a first price for every market, so that a missing price service shows up at the start.
    async fn check_prices(&self) -> Result<(), String> {
        for (market, feed) in self.feeds() {
            let report = self.price_service.latest(feed).await.map_err(|e| format!("No price for {market}: {e}"))?;
            self.state.lock().unwrap().reports.add(&market, report);
        }
        Ok(())
    }

    fn feeds(&self) -> Vec<(String, B256)> {
        self.state.lock().unwrap().snapshot.markets.iter().map(|(market, m)| (market.clone(), m.feed)).collect()
    }

    fn enqueue(&self, job: Job) {
        self.state.lock().unwrap().queued += 1;
        // Fails only if the sending task is gone, and then the whole process is going down
        let _ = self.jobs.send(job);
    }

    /// Queues a transaction and waits for it.
    pub async fn submit(&self, urgency: Urgency, to: Address, data: Vec<u8>) -> Result<Receipt, String> {
        if urgency == Urgency::Request && self.state.lock().unwrap().queued >= MAX_WAITING {
            return Err("Alvion is very busy. Try again in a minute".to_string());
        }
        let (reply, result) = oneshot::channel();
        self.enqueue(Job { urgency, to, data, done: Done::Reply(reply) });
        match tokio::time::timeout(REPLY_TIMEOUT, result).await {
            Ok(Ok(result)) => result,
            _ => Err("This is taking longer than usual. It may still go through, so check again in a minute".to_string()),
        }
    }

    /// Sends queued transactions, strictly one after another, the most urgent first.
    async fn send_jobs(self: Arc<Self>, mut queue: mpsc::UnboundedReceiver<Job>) {
        let mut waiting = Waiting::default();
        while let Some(job) = waiting.next(&mut queue).await {
            let result = self.chain.send(job.to, &job.data).await;
            {
                let mut state = self.state.lock().unwrap();
                state.queued -= 1;
                match &result {
                    Ok(receipt) => {
                        println!("[SETTLEMENT] Sent: {}", receipt.hash);
                        state.settled += 1;
                    }
                    Err(e) => {
                        eprintln!("[SETTLEMENT] Not done: {e}");
                        state.failed += 1;
                        state.last_error = Some(e.clone());
                    }
                }
                if let Ok(receipt) = &result {
                    state.tell(receipt, self.deployment.vault);
                }
                match &job.done {
                    // After a failure, the next round may try again
                    Done::Step { position_id } if result.is_err() => { state.busy.remove(position_id); }
                    Done::Step { position_id } => { state.busy.insert(*position_id, Some(Instant::now())); }
                    Done::ShowPrice { market } => { state.showing.remove(market); }
                    Done::Reply(_) => {}
                }
            }
            if let Done::Reply(reply) = job.done {
                let _ = reply.send(result);
            }
            self.changed.notify_one();
        }
    }

    /// Waits until the trades and closes that came in are sent. False if that takes longer than a minute.
    pub async fn finish(&self) -> bool {
        for _ in 0..600 {
            let state = self.state.lock().unwrap();
            if state.queued == 0 && state.waiting_stakes.is_empty() && state.busy.values().all(Option::is_some) {
                return true;
            }
            drop(state);
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        false
    }

    // ==========================================
    // READING THE VAULT
    // ==========================================

    async fn keep_refreshing(self: Arc<Self>, mut open: OpenPositions) {
        loop {
            tokio::select! {
                _ = tokio::time::sleep(REFRESH_EVERY) => {}
                _ = self.changed.notified() => {}
            }
            match self.refresh(&mut open).await {
                Ok(()) => self.take_steps(),
                Err(e) => eprintln!("[SETTLEMENT] Could not read the vault: {e}"),
            }
        }
    }

    async fn refresh(&self, open: &mut OpenPositions) -> Result<(), String> {
        let started = Instant::now();
        let newest = {
            let state = self.state.lock().unwrap();
            state.snapshot.markets.keys().filter_map(|market| state.reports.current(market)).map(|r| r.to).max()
        };
        let mut snapshot = self.read_snapshot(open).await?;
        let mut state = self.state.lock().unwrap();
        // A trade placed now is priced PRICE_DELAY after the newest block's time, or a little later. That is only safe
        // while the block's time is about now. The newest report shows the real time: it is a second or two old
        let is_late = newest.is_some_and(|newest| newest + 1 >= snapshot.block_time + PRICE_DELAY);
        if is_late && !state.snapshot.is_late {
            eprintln!("[SETTLEMENT] Ink's clock is behind, so no new trades until it has caught up");
        }
        snapshot.is_late = is_late;
        state.busy.retain(|_, sent_at| sent_at.is_none_or(|at| at > started));
        state.closing.retain(|_, sent_at| sent_at.is_none_or(|at| at > started));
        state.snapshot = snapshot;
        state.refreshed_at = Some(Instant::now());
        Ok(())
    }

    /// Reads everything that the engine needs, normally in a single request.
    async fn read_snapshot(&self, open: &mut OpenPositions) -> Result<Snapshot, String> {
        let vault = self.deployment.vault;
        let mut calls = vec![
            (vault, Vault::totalVaultLiquidityUsdcCall {}.abi_encode()),
            (vault, Vault::totalReservedUsdcCall {}.abi_encode()),
            (vault, Vault::checkSolvencyInvariantCall {}.abi_encode()),
            (vault, Vault::nextPositionIdCall {}.abi_encode()),
            (MULTICALL3, Multicall3::getEthBalanceCall { account: self.chain.address }.abi_encode()),
            (MULTICALL3, Multicall3::getCurrentBlockTimestampCall {}.abi_encode()),
        ];
        for symbol in &self.deployment.markets {
            let market = market_key(symbol);
            calls.push((vault, Vault::marketsCall { market }.abi_encode()));
        }
        let fixed = calls.len();
        let known: Vec<u64> = open.ids.iter().copied().take(POSITIONS_PER_READ).collect();
        calls.extend(known.iter().map(|id| read_position(vault, *id)));

        let results = self.chain.read_many(calls).await?;
        let liquidity = decode::<Vault::totalVaultLiquidityUsdcCall>(&results[0])?;
        let reserved = decode::<Vault::totalReservedUsdcCall>(&results[1])?;
        let solvency = decode::<Vault::checkSolvencyInvariantCall>(&results[2])?;
        let next_id = to_u64(decode::<Vault::nextPositionIdCall>(&results[3])?);
        let gas_wei = decode::<Multicall3::getEthBalanceCall>(&results[4])?;
        let block_time = to_u64(decode::<Multicall3::getCurrentBlockTimestampCall>(&results[5])?);

        let mut markets = HashMap::new();
        for (symbol, result) in self.deployment.markets.iter().zip(&results[6..fixed]) {
            let m = decode::<Vault::marketsCall>(result)?;
            let paid_out_too_much = m.netPayoutUsdc >= I256::try_from(m.maxNetPayoutUsdc).unwrap_or(I256::MAX);
            markets.insert(
                symbol.clone(),
                Market {
                    is_active: m.isActive && !paid_out_too_much,
                    max_leverage: to_u64(m.maxLeverage),
                    max_margin_usdc: to_u64(m.maxMarginUsdc),
                    feed: m.feedId,
                    last_price_at: m.lastPriceAt,
                },
            );
        }

        // Positions that don't fit into the first request, and positions that are new since last time
        let mut positions = decode_positions(&results[fixed..])?;
        let rest: Vec<u64> = open.ids.iter().copied().skip(POSITIONS_PER_READ).chain(open.next_id.max(1)..next_id).collect();
        for ids in rest.chunks(POSITIONS_PER_READ) {
            let results = self.chain.read_many(ids.iter().map(|id| read_position(vault, *id)).collect()).await?;
            positions.extend(decode_positions(&results)?);
        }
        open.next_id = next_id;
        open.ids = positions.iter().map(|p| p.id).collect();

        Ok(Snapshot {
            markets,
            vault_liquidity: to_u64(liquidity),
            reserved: to_u64(reserved),
            solvency: (solvency.isSolvent, to_u64(solvency.totalAssets), to_u64(solvency.totalLiabilities)),
            positions,
            gas_eth: gas_wei.saturating_to::<u128>() as f64 / 1e18,
            block_time,
            is_late: false,
        })
    }

    /// Reads one position straight from the contract. None if it isn't open.
    pub async fn read_position(&self, id: u64) -> Result<Option<Position>, String> {
        let results = self.chain.read_many(vec![read_position(self.deployment.vault, id)]).await?;
        Ok(decode_positions(&results)?.pop())
    }

    // ==========================================
    // PRICES
    // ==========================================

    async fn keep_reading_prices(self: Arc<Self>) {
        let mut timer = tokio::time::interval(PRICES_EVERY);
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut is_failing = false;
        loop {
            timer.tick().await;
            let mut requests = tokio::task::JoinSet::new();
            for (market, feed) in self.feeds() {
                let this = self.clone();
                requests.spawn(async move { (market, this.price_service.latest(feed).await) });
            }
            let mut problem = None;
            while let Some(Ok((market, result))) = requests.join_next().await {
                match result {
                    Ok(report) => self.state.lock().unwrap().reports.add(&market, report),
                    Err(e) => problem = Some(format!("No price for {market}: {e}")),
                }
            }
            match &problem {
                Some(e) if !is_failing => eprintln!("[PRICES] {e}"),
                None if is_failing => println!("[PRICES] All prices are back"),
                _ => {}
            }
            is_failing = problem.is_some();
            if let Some(e) = problem {
                self.state.lock().unwrap().last_error = Some(e);
            }
            self.take_steps();
        }
    }

    /// Asks the price service for the report of one second, which was missed or is long past.
    async fn fetch(self: Arc<Self>, market: String, feed: B256, second: u64) {
        let result = {
            let _permit = self.fetches.acquire().await;
            self.price_service.at(feed, second).await
        };
        if result.is_err() {
            tokio::time::sleep(FETCH_AGAIN_AFTER).await;
        }
        let mut state = self.state.lock().unwrap();
        state.fetching.remove(&(market.clone(), second));
        match result {
            Ok(report) => state.reports.add(&market, report),
            Err(e) => state.last_error = Some(format!("No price for {market}: {e}")),
        }
        drop(state);
        self.take_steps();
    }

    // ==========================================
    // THE NEXT STEP OF EVERY TRADE
    // ==========================================

    /// Sends what the open trades need at the prices known now. Runs after every new price and every read.
    fn take_steps(self: &Arc<Self>) {
        let vault = self.deployment.vault;
        let mut jobs = Vec::new();
        let mut state = self.state.lock().unwrap();
        let now = state.chain_now();
        let State { snapshot, reports, busy, fetching, showing, .. } = &mut *state;
        for p in &snapshot.positions {
            if busy.contains_key(&p.id) {
                continue;
            }
            match next_step(p, reports.of(&p.market), now) {
                Step::Send(data) => {
                    busy.insert(p.id, None);
                    jobs.push(Job { urgency: Urgency::Step(p.margin_usdc), to: vault, data, done: Done::Step { position_id: p.id } });
                }
                Step::Fetch(second) => {
                    let Some(market) = snapshot.markets.get(&p.market) else { continue };
                    if fetching.insert((p.market.clone(), second)) {
                        tokio::spawn(self.clone().fetch(p.market.clone(), market.feed, second));
                    }
                }
                Step::Wait => {}
            }
        }
        for (symbol, market) in &snapshot.markets {
            let Some(Report { to, signed, .. }) = reports.current(symbol) else { continue };
            let has_trades = snapshot.positions.iter().any(|p| p.market == *symbol);
            // While the chain is late, a newer price moves the second at which trades open and close
            let is_due = snapshot.is_late || (has_trades && *to >= market.last_price_at + SHOW_PRICE_EVERY);
            if is_due && *to > market.last_price_at && showing.insert(symbol.clone()) {
                let data = Vault::updatePriceCall { market: market_key(symbol), signedReport: signed.clone() }.abi_encode();
                jobs.push(Job { urgency: Urgency::Price, to: vault, data, done: Done::ShowPrice { market: symbol.clone() } });
            }
        }
        drop(state);
        for job in jobs {
            self.enqueue(job);
        }
    }

    /// Hears what happens to a trade from now on.
    fn listen(&self, position_id: u64) -> mpsc::UnboundedReceiver<News> {
        let (sender, receiver) = mpsc::unbounded_channel();
        let mut state = self.state.lock().unwrap();
        state.listeners.retain(|_, senders| senders.iter().any(|s| !s.is_closed()));
        state.listeners.entry(position_id).or_default().push(sender);
        receiver
    }
}

impl State {
    /// Passes on what a transaction did to trades.
    fn tell(&mut self, receipt: &Receipt, vault: Address) {
        for (id, news) in news_of(receipt, vault) {
            for listener in self.listeners.get(&id).into_iter().flatten() {
                let _ = listener.send(news.clone());
            }
        }
    }
}

/// The jobs that came in, in the order in which they go out.
#[derive(Default)]
struct Waiting {
    jobs: BTreeMap<(Reverse<Urgency>, u64), Job>,
    came: u64,
}

impl Waiting {
    /// The most urgent job, and the oldest of those. Waits for one if there is none. None once no more can come.
    async fn next(&mut self, queue: &mut mpsc::UnboundedReceiver<Job>) -> Option<Job> {
        if self.jobs.is_empty() {
            let job = queue.recv().await?;
            self.add(job);
        }
        while let Ok(job) = queue.try_recv() {
            self.add(job);
        }
        self.jobs.pop_first().map(|(_, job)| job)
    }

    fn add(&mut self, job: Job) {
        self.came += 1;
        self.jobs.insert((Reverse(job.urgency), self.came), job);
    }
}

/// Which positions the reader has to look at.
#[derive(Default)]
struct OpenPositions {
    ids: BTreeSet<u64>,
    /// Everything from here on has not been read yet.
    next_id: u64,
}

fn read_position(vault: Address, id: u64) -> (Address, Vec<u8>) {
    (vault, Vault::positionsCall { id: U256::from(id) }.abi_encode())
}

fn decode<C: SolCall>(result: &Option<Vec<u8>>) -> Result<C::Return, String> {
    let data = result.as_ref().ok_or_else(|| format!("{} failed", C::SIGNATURE))?;
    C::abi_decode_returns(data).map_err(|e| format!("Unexpected answer to {}: {e}", C::SIGNATURE))
}

/// The open ones among these positions. Fails if one can't be read, because a position that the
/// engine forgets about would never be ended.
fn decode_positions(results: &[Option<Vec<u8>>]) -> Result<Vec<Position>, String> {
    let positions: Vec<_> = results.iter().map(decode::<Vault::positionsCall>).collect::<Result<_, _>>()?;
    Ok(positions
        .into_iter()
        .filter(|p| p.isOpen)
        .map(|p| Position {
            id: to_u64(p.positionId),
            trader: p.trader,
            market: market_symbol(p.market),
            is_long: p.isLong,
            leverage: p.leverage,
            margin_usdc: to_u64(p.marginUsdc),
            size_usd: to_u64(p.sizeUsd),
            entry_price: to_u64(p.entryPrice),
            entry_time: p.entryTime,
            exit_time: p.exitTime,
            profit_multiple: p.profitMultiple,
        })
        .collect())
}

/// The id of the trade that this transaction opened.
fn opened(receipt: &Receipt, vault: Address) -> Option<u64> {
    receipt.logs.iter().filter(|(address, ..)| *address == vault).find_map(|(_, topics, data)| {
        let event = Vault::PositionOpened::decode_raw_log(topics.iter().copied(), data).ok()?;
        Some(to_u64(event.positionId))
    })
}

/// What this transaction did to which trades.
fn news_of(receipt: &Receipt, vault: Address) -> Vec<(u64, News)> {
    use Vault::VaultEvents as E;
    let logs = receipt.logs.iter().filter(|(address, ..)| *address == vault);
    logs.filter_map(|(_, topics, data)| match E::decode_raw_log(topics, data).ok()? {
        E::PositionPriced(e) => Some((to_u64(e.positionId), News::Priced { price: to_u64(e.entryPrice) })),
        E::PositionClosed(e) => {
            let pnl_usdc = Some(i64::try_from(e.pnlUsdc).ok()?);
            Some((to_u64(e.positionId), News::Ended { tx: receipt.hash.to_string(), pnl_usdc, price: to_u64(e.exitPrice) }))
        }
        E::PositionLiquidated(e) => {
            Some((to_u64(e.positionId), News::Ended { tx: receipt.hash.to_string(), pnl_usdc: None, price: to_u64(e.price) }))
        }
        E::PositionOpened(_) => None,
    })
    .collect()
}

pub fn unix_now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

fn to_u64(value: U256) -> u64 {
    value.saturating_to()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn what_open_trades_need_goes_first() {
        let (sender, mut queue) = mpsc::unbounded_channel();
        let mut waiting = Waiting::default();
        let add = |urgency, name: &str| {
            let done = Done::ShowPrice { market: name.to_string() };
            assert!(sender.send(Job { urgency, to: Address::ZERO, data: Vec::new(), done }).is_ok());
        };
        for (urgency, name) in [
            (Urgency::Request, "a purchase"),
            (Urgency::Request, "another purchase"),
            (Urgency::Step(1_000_000), "a small trade"),
            (Urgency::Close, "a close"),
            (Urgency::Step(100_000_000), "a large trade"),
        ] {
            add(urgency, name);
        }
        let mut order = Vec::new();
        for i in 0..7 {
            if i == 1 {
                add(Urgency::Price, "a price");
                add(Urgency::Step(100_000_000), "another large trade");
            }
            let Done::ShowPrice { market } = waiting.next(&mut queue).await.unwrap().done else { panic!() };
            order.push(market);
        }
        let expected =
            ["a large trade", "a price", "another large trade", "a small trade", "a close", "a purchase", "another purchase"];
        assert_eq!(order, expected);
        drop(sender);
        assert!(waiting.next(&mut queue).await.is_none());
    }

    #[test]
    fn test_deployment_is_never_guessed() {
        let folder = std::env::temp_dir().join(format!("alvion-deployments-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let [testnet, mainnet] = ["ink-testnet.json", "ink-mainnet.json"].map(|file| folder.join(file));

        assert!(only_deployment(&[&folder]).unwrap_err().contains("no vault is deployed"));
        std::fs::write(&testnet, "{}").unwrap();
        assert_eq!(only_deployment(&[&folder]).unwrap(), testnet);
        std::fs::write(&mainnet, "{}").unwrap();
        assert!(only_deployment(&[&folder]).unwrap_err().contains("ALVION_DEPLOYMENT"));

        std::fs::remove_dir_all(&folder).unwrap();
    }
}
