//! Alvion's price service (scripts/prices.mjs): signed prices for every second, which anyone can bring to the vault.
//!
//! The vault only takes the report that covers a trade's own second, so the engine keeps the reports of the last
//! two minutes and asks the service for older ones when it needs them, for example after a restart.

use alloy_primitives::{aliases::U192, Bytes, B256};
use alloy_sol_types::{sol, SolValue};
use serde::Deserialize;
use std::collections::{BTreeMap, HashMap};
use std::time::{Duration, Instant};

/// How long a report stays in memory after it arrived.
const KEEP: Duration = Duration::from_secs(120);
/// A market whose newest report arrived longer ago than this has no current price.
const MAX_AGE: Duration = Duration::from_secs(10);

sol! {
    /// A signed price, in the layout of Chainlink Data Streams' schema V3. Prices have 18 decimals.
    struct ReportV3 {
        bytes32 feedId;
        uint32 validFromTimestamp;
        uint32 observationsTimestamp;
        uint192 nativeFee;
        uint192 linkFee;
        uint32 expiresAt;
        int192 price;
        int192 bid;
        int192 ask;
    }

    struct SignedReport {
        bytes32[3] context;
        bytes report;
        bytes32[] rs;
        bytes32[] ss;
        bytes32 rawVs;
    }
}

/// A signed price. It covers every second between `from` and `to`, usually just one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    pub from: u64,
    pub to: u64,
    /// With 6 decimals, as the vault rounds it.
    pub price: u64,
    /// What the vault passes on to AlvionPriceVerifier.
    pub signed: Bytes,
}

impl Report {
    pub fn covers(&self, second: u64) -> bool {
        self.from <= second && second <= self.to
    }

    /// Reads a signed report. The contract checks the signature, so this doesn't.
    fn decode(signed: Vec<u8>, feed: B256) -> Result<Self, String> {
        let outer = SignedReport::abi_decode_params(&signed).map_err(|e| format!("unexpected report: {e}"))?;
        let report = ReportV3::abi_decode(&outer.report).map_err(|e| format!("unexpected report: {e}"))?;
        if report.feedId != feed {
            return Err(format!("the report is for {}, not {feed}", report.feedId));
        }
        let with_6_decimals = report.price.is_positive().then(|| report.price.into_raw() / U192::from(10u64.pow(12)));
        let price = with_6_decimals.and_then(|p| u64::try_from(p).ok()).filter(|p| *p > 0);
        let price = price.ok_or("the report has no price")?;
        Ok(Self {
            from: report.validFromTimestamp.into(),
            to: report.observationsTimestamp.into(),
            price,
            signed: signed.into(),
        })
    }
}

/// The recent reports of every market, in the order of time.
#[derive(Default)]
pub struct Reports {
    markets: HashMap<String, BTreeMap<u64, (Report, Instant)>>,
}

impl Reports {
    pub fn add(&mut self, market: &str, report: Report) {
        let reports = self.markets.entry(market.to_string()).or_default();
        // Seeing the same one again doesn't make it any newer
        reports.entry(report.to).or_insert_with(|| (report, Instant::now()));
        let newest = reports.keys().next_back().copied();
        reports.retain(|to, (_, arrived)| arrived.elapsed() < KEEP || Some(*to) == newest);
    }

    pub fn of(&self, market: &str) -> impl DoubleEndedIterator<Item = &Report> + Clone {
        self.markets.get(market).into_iter().flat_map(|reports| reports.values().map(|(report, _)| report))
    }

    /// The newest report, unless it arrived too long ago to be the price now.
    pub fn current(&self, market: &str) -> Option<&Report> {
        let (report, arrived) = self.markets.get(market)?.values().next_back()?;
        (arrived.elapsed() < MAX_AGE).then_some(report)
    }
}

/// The price service, which runs next to the engine.
pub struct PriceService {
    http: reqwest::Client,
    url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Answer {
    signed_report: String,
}

impl PriceService {
    pub fn new(url: &str) -> Result<Self, String> {
        let http = reqwest::Client::builder().timeout(Duration::from_secs(4)).build().map_err(|e| e.to_string())?;
        Ok(Self { http, url: url.trim_end_matches('/').to_string() })
    }

    /// The newest report.
    pub async fn latest(&self, feed: B256) -> Result<Report, String> {
        self.get(&format!("/latest?feed={feed}"), feed).await
    }

    /// The report that covers this second.
    pub async fn at(&self, feed: B256, second: u64) -> Result<Report, String> {
        let report = self.get(&format!("/at?feed={feed}&second={second}"), feed).await?;
        if report.covers(second) { Ok(report) } else { Err(format!("the price service has no price for second {second}")) }
    }

    async fn get(&self, path: &str, feed: B256) -> Result<Report, String> {
        let response = self
            .http
            .get(format!("{}{path}", self.url))
            .send()
            .await
            .map_err(|e| format!("the price service at {} is not reachable: {}", self.url, e.without_url()))?;
        let status = response.status();
        if !status.is_success() {
            let reason = response.text().await.unwrap_or_default();
            return Err(format!("the price service answered {status}: {}", reason.chars().take(200).collect::<String>()));
        }
        let answer: Answer = response.json().await.map_err(|e| format!("unreadable answer: {}", e.without_url()))?;
        let signed = hex::decode(answer.signed_report.trim_start_matches("0x")).map_err(|_| "the report is not hex")?;
        Report::decode(signed, feed)
    }
}

/// How many decimals to show: enough to see a trade at 1000x move, as cheaper coins move by smaller amounts.
pub fn decimals_to_show(price: u64) -> u8 {
    match price / 1_000_000 {
        1_000.. => 2,
        100.. => 3,
        10.. => 4,
        1.. => 5,
        0 => 6,
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn report(from: u64, to: u64, price: u64) -> Report {
        Report { from, to, price, signed: Bytes::from(to.to_be_bytes().to_vec()) }
    }

    /// Made by scripts/prices.mjs. The contract test reads the same one: contracts/test/Verifier.t.sol
    #[test]
    fn reads_what_the_price_service_signs() {
        let signed = hex::decode(include_str!("../../testdata/signed_price.hex").trim()).unwrap();
        let feed = "0x00036e61646f3a42544300000000000000000000000000000000000000000000".parse().unwrap();
        let report = Report::decode(signed.clone(), feed).unwrap();
        assert_eq!((report.price, report.from, report.to), (48_207_500_000, 1_799_999_998, 1_800_000_000));
        assert!(Report::decode(signed.clone(), B256::ZERO).is_err(), "another coin");
        assert!(Report::decode(signed[..200].to_vec(), feed).is_err(), "cut short");
    }

    #[test]
    fn keeps_the_newest_price_and_finds_reports_by_time() {
        let mut reports = Reports::default();
        assert!(reports.current("BTC").is_none());
        reports.add("BTC", report(11, 11, 2));
        reports.add("BTC", report(5, 10, 1)); // Came late
        assert_eq!(reports.current("BTC").unwrap().price, 2);
        assert_eq!(reports.of("BTC").find(|r| r.covers(7)).unwrap().price, 1);
        assert_eq!(reports.of("ETH").count(), 0);
    }

    /// The price service still answers when it has no new prices.
    #[test]
    fn an_old_price_does_not_become_current_by_asking_again() {
        let mut reports = Reports::default();
        reports.add("BTC", report(5, 5, 1));
        let Some(long_ago) = Instant::now().checked_sub(MAX_AGE) else { return };
        reports.markets.get_mut("BTC").unwrap().get_mut(&5).unwrap().1 = long_ago;
        reports.add("BTC", report(5, 5, 1));
        assert!(reports.current("BTC").is_none());
        reports.add("BTC", report(6, 9, 1));
        assert!(reports.current("BTC").is_some());
    }

    #[test]
    fn cheaper_coins_show_more_decimals() {
        assert_eq!([48_000, 1_500, 150, 25, 1].map(|usd| decimals_to_show(usd * 1_000_000)), [2, 2, 3, 4, 5]);
    }
}
