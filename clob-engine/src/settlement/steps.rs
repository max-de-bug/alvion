//! What an open trade needs next, given the signed prices.

use super::contract::{can_liquidate, has_max_profit, raw_pnl, Vault, MAX_PRICE_AGE};
use super::prices::Report;
use super::Position;
use alloy_primitives::U256;
use alloy_sol_types::SolCall;

/// A report this much before the contract's age limit is not used any more: the transaction needs time too.
const AGE_MARGIN: u64 = 15;
/// If the report for a second isn't here this long after it, ask the price service for it.
const REPORT_IS_LATE: u64 = 3;

#[derive(Debug, PartialEq, Eq)]
pub enum Step {
    /// Send this to the vault.
    Send(Vec<u8>),
    /// Ask the price service for the report that covers this second.
    Fetch(u64),
    /// Nothing to do now.
    Wait,
}

/// The next step for a trade. Its opening price comes first. After that every price counts in the order of time,
/// up to the second at which its trader wants out. `reports` are in the order of time, and `now` is the chain's time.
pub fn next_step<'a>(p: &Position, reports: impl Iterator<Item = &'a Report> + Clone, now: u64) -> Step {
    let position_id = U256::from(p.id);
    let covering = |second: u64| reports.clone().find(|r| r.covers(second));
    let wait_for = |second: u64| if now > second + REPORT_IS_LATE { Step::Fetch(second) } else { Step::Wait };

    if p.entry_price == 0 {
        return match covering(p.entry_time) {
            Some(r) => Step::Send(
                Vault::setEntryPriceCall { positionId: position_id, signedReport: r.signed.clone() }.abi_encode(),
            ),
            None => wait_for(p.entry_time),
        };
    }

    let is_usable = |r: &&Report| {
        r.from > p.entry_time && (p.exit_time == 0 || r.to < p.exit_time) && r.to + MAX_PRICE_AGE >= now + AGE_MARGIN
    };
    for r in reports.clone().filter(is_usable) {
        let pnl = raw_pnl(p.is_long, p.entry_price, p.size_usd, r.price);
        let signed = r.signed.clone();
        if can_liquidate(p.margin_usdc, pnl) {
            return Step::Send(Vault::liquidatePositionCall { positionId: position_id, signedReport: signed }.abi_encode());
        }
        if has_max_profit(p.margin_usdc, p.profit_multiple, pnl) {
            return Step::Send(Vault::takeMaxProfitCall { positionId: position_id, signedReport: signed }.abi_encode());
        }
    }

    if p.exit_time == 0 {
        return Step::Wait;
    }
    match covering(p.exit_time) {
        Some(r) => {
            Step::Send(Vault::settleCloseCall { positionId: position_id, signedReport: r.signed.clone() }.abi_encode())
        }
        None => wait_for(p.exit_time),
    }
}

#[cfg(test)]
mod tests {
    use super::super::prices::tests::report;
    use super::*;
    use alloy_primitives::Address;

    const USD: u64 = 1_000_000;
    const T: u64 = 1_800_000_000;

    /// 100 at 1000x on up, opened at second T.
    fn position(entry_price: u64, exit_time: u64) -> Position {
        Position {
            id: 7,
            trader: Address::ZERO,
            market: "BTC".to_string(),
            is_long: true,
            leverage: 1000,
            margin_usdc: 100 * USD,
            size_usd: 100_000 * USD,
            entry_price,
            entry_time: T,
            exit_time,
            profit_multiple: 10,
        }
    }

    /// The function that a step calls, and the last second of the report it brings.
    fn sent(step: Step) -> (&'static str, u64) {
        let Step::Send(data) = step else { panic!("nothing was sent: {step:?}") };
        let (name, signed) = match Vault::VaultCalls::abi_decode(&data).unwrap() {
            Vault::VaultCalls::setEntryPrice(c) => ("open", c.signedReport),
            Vault::VaultCalls::settleClose(c) => ("close", c.signedReport),
            Vault::VaultCalls::liquidatePosition(c) => ("liquidate", c.signedReport),
            Vault::VaultCalls::takeMaxProfit(c) => ("max", c.signedReport),
            _ => panic!("another call"),
        };
        (name, u64::from_be_bytes(signed[..].try_into().unwrap()))
    }

    use alloy_sol_types::SolInterface;

    #[test]
    fn a_new_trade_gets_the_price_of_its_second() {
        let p = position(0, 0);
        let reports = [report(T - 1, T - 1, 1), report(T, T, 2), report(T + 1, T + 1, 3)];
        assert_eq!(sent(next_step(&p, reports.iter(), T + 1)), ("open", T));
        assert_eq!(next_step(&p, reports[..1].iter(), T + 1), Step::Wait, "it is not there yet");
        assert_eq!(next_step(&p, [reports[0].clone(), reports[2].clone()].iter(), T + 4), Step::Fetch(T), "it was missed");
        assert_eq!(sent(next_step(&p, [report(T - 2, T + 5, 2)].iter(), T + 6)), ("open", T + 5), "one report for a gap");
    }

    #[test]
    fn the_first_price_that_ends_a_trade_counts() {
        let p = position(45_000 * USD, 0);
        let (crash, peak) = (44_959 * USD, 45_450 * USD);
        let calm = report(T + 1, T + 1, 45_000 * USD);
        assert_eq!(next_step(&p, [calm.clone()].iter(), T + 2), Step::Wait);
        let both = [calm, report(T + 2, T + 2, crash), report(T + 3, T + 3, peak)];
        assert_eq!(sent(next_step(&p, both.iter(), T + 3)), ("liquidate", T + 2));
        assert_eq!(sent(next_step(&p, both[2..].iter(), T + 3)), ("max", T + 3));
        assert_eq!(next_step(&p, [report(T, T, crash)].iter(), T + 3), Step::Wait, "from before the trade opened");
        assert_eq!(next_step(&p, both.iter(), T + 60), Step::Wait, "too old for the contract");
    }

    #[test]
    fn a_trade_closes_at_the_second_it_was_locked_in_for() {
        let p = position(45_000 * USD, T + 10);
        let crash = 44_959 * USD;
        let exit = report(T + 10, T + 10, 45_010 * USD);
        assert_eq!(next_step(&p, [report(T + 9, T + 9, 45_000 * USD)].iter(), T + 10), Step::Wait);
        assert_eq!(sent(next_step(&p, [exit.clone(), report(T + 11, T + 11, crash)].iter(), T + 12)), ("close", T + 10));
        let before = [report(T + 9, T + 9, crash), exit];
        assert_eq!(sent(next_step(&p, before.iter(), T + 12)), ("liquidate", T + 9), "it ended before");
        assert_eq!(next_step(&p, [].iter(), T + 3600), Step::Fetch(T + 10), "after the engine was away");
    }
}
