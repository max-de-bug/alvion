# For the auditor

Alvion takes bets on crypto prices with up to 1000x leverage, against one USDC vault on Ink. Its launchpad sells coins whose
trading fees make such bets by themselves. [README.md](./README.md) has every rule. This page says what to look at, what is
known already, and how to run the tests.

Nothing is deployed on Ink yet, and nobody outside the project has reviewed the code.

## Scope

| Contract | Lines | What it does |
| :--- | ---: | :--- |
| [`AlvionPerpVault.sol`](./contracts/AlvionPerpVault.sol) | 608 | Holds the money, opens and closes trades |
| [`AlvionPriceVerifier.sol`](./contracts/AlvionPriceVerifier.sol) | 182 | Checks a price's signature, and compares it with a Chainlink feed |
| [`AlvionCoin.sol`](./contracts/AlvionCoin.sol) | 545 | A coin: ERC-20, its own exchange, and its own trades in the vault |
| [`AlvionLaunchpad.sol`](./contracts/AlvionLaunchpad.sol) | 202 | Launches coins as minimal proxies (EIP-1167) |
| [`interfaces/`](./contracts/interfaces) | 275 | Types, events and errors |

Solidity 0.8.24, `cancun`, optimizer with 200 runs and `via_ir` (the profile `deploy` in [`foundry.toml`](./foundry.toml)). No
libraries, no upgradable contracts, no inheritance except interfaces. The contracts call only USDC, the Chainlink feeds, and
each other.

Two programs outside the chain matter as much, because they decide which prices exist and when they arrive:

- [`scripts/prices.mjs`](./scripts/prices.mjs) and [`scripts/quotes.mjs`](./scripts/quotes.mjs), 339 lines: make and sign the prices.
- [`clob-engine/src/settlement/`](./clob-engine/src/settlement): checks signed requests, and sends every transaction.

## Who can do what

| Who | Can | Can't |
| :--- | :--- | :--- |
| Vault's owner | Set the markets' limits, stop new trades, deposit, withdraw free money, name the engine | Touch stakes or what is set aside for wins, change the fee, the delay or the verifier, close somebody's trade |
| Verifier's owner | Replace the key that signs prices, add a feed with its guard | Change or remove a guard |
| Launchpad's owner | Stop new launches, choose who receives Alvion's fees | Anything about a coin that exists |
| A coin's creator | At the launch, set its name, its trading fee (1% to 3%) and what it trades. Receive 30% of the fee | Change any of it later, or touch the coin's other money |
| Engine (`sequencer`, a key on a server) | Place trades that people signed, start coins' trades, show the vault a price | Change or cancel a trade, or know the price it will get |
| Price signer (a key on a server) | Sign any price up to 1% away from the guard | Sign one from more than an hour ahead of Ink's clock |
| Anyone | Bring the signed price that opens, closes or ends a trade, send a close that its trader signed, book a coin's trade, end it after a day | |

The first three are one wallet, whose key is not on a server. There is no multisig and no timelock yet.

## What must always hold

The tests check all of this at random too: [`Solvency.t.sol`](./contracts/test/Solvency.t.sol) and
[`Launchpad.t.sol`](./contracts/test/Launchpad.t.sol).

1. The vault holds at least `totalVaultLiquidityUsdc + totalLockedMarginUsdc`, and `totalVaultLiquidityUsdc` is at least
   `totalReservedUsdc`. Every function that moves money checks this at its end.
2. `totalReservedUsdc` is the sum of all open trades' largest wins, and `totalLockedMarginUsdc` the sum of their stakes.
3. A trade opens and closes at the price of a second that is at least `PRICE_DELAY` (4 seconds) after the block that locked it in, and
   after every price that the vault has seen. Only the report that covers this second is accepted.
4. A trade loses at most its stake, and wins at most `profitMultiple` times its stake, less 10%.
5. One signature opens one trade, launches one coin, or makes one purchase or sale, with exactly what was signed.
6. Everybody can get out without Alvion: `requestClose`, and `forceClose` five minutes later. Coins can always be sold.
7. A coin's contract holds at least `poolUsdc - VIRTUAL_USDC + potUsdc + buybackUsdc + creatorDue + alvionDue`.
8. `poolUsdc * pool coins` of a coin never falls, nobody can mint, and the pool's money is never staked. So a coin's price falls only when
   somebody sells.
9. A coin's fee is the one that its creator signed, from 1% to 3%, for as long as the coin exists. Of each purchase and sale it takes
   exactly that, rounded down, and its three parts add up to it.

## Where to look hardest

- **Knowing a price in advance**. At 1000x, knowing a move of 0.1% doubles a stake. See `_nextPriceTime`, `_readReportFor`,
  `_readReportDuring`, and Ink's block times: up to a second in the past, and further behind after an outage.
- **`fallbackPrice`**. `forceClose` uses the last price that the vault had when the trader asked. Whoever can stop the engine from
  settling for five minutes gets that price, however old it is.
- **`_collect` in `AlvionCoin`**. It takes the USDC that isn't accounted for as the payout of the trade that ended. So `_sync` has to run
  before any other USDC arrives.
- **`openPositionOf`**. The vault asks the coin what it wants to trade, and the coin changes its own state in that call.
- **`_roundAt` in `AlvionPriceVerifier`**. It searches Chainlink's rounds, whose numbers jump when a feed gets a new version.
- **The nonces of EIP-3009**. A launch or a purchase is one signed USDC payment. The rest of the order is only in its nonce.

## Known, and accepted for now

- **Alvion signs the prices** and is on the other side of every trade. The guard only refuses what is more than 1% off, and at 1000x 0.09%
  decides a trade. Whoever steals that key can win up to what the vault holds.
- **An outage can cost the vault money**. See `fallbackPrice` above. The loss is at most what is set aside for the trade.
- **The engine sends one transaction after another**, about one per second. What open trades need goes first, the largest stake ahead. In a
  crash with very many open trades, the last ones still end late.
- **Relaying is free for users**, so the engine's gas can be wasted. One wallet gets one approval or withdrawal per 10 seconds, and small sales of a
  coin must be of everything that somebody has. Opening and closing 1 USDC trades costs the operator a few cents each time. The website
  needs a limit on requests for each visitor in front of it.
- **USDC can freeze an address**. If it is a trader's, their trade can't pay out and its reserve stays set aside until the trade
  loses its stake. If it is a coin's, that coin stops. Circle can also pause or upgrade USDC.
- **Coins' wins count toward a market's payout limit**, which stops new trades for everyone.
- **A coin is bound to one vault for good**. After a new vault takes its place, it makes no new bets.
- **Buybacks are public**. A win is spent over an hour, and whoever buys in that hour shares in it.
- **USDC sent straight to a coin** counts as a win of its next trade, and helps its holders.
- **Names on the chain stay**. The website doesn't list fakes and offensive ones ([README](./README.md#fakes-and-offensive-coins)).

## What we have checked ourselves

In December 2026, by those who wrote the code, so it doesn't replace your review.

- **Reading everything while looking for ways to cheat**. Corrected since then:
  - `launch()` let anyone name somebody else as a coin's creator.
  - The engine sent transactions in the order in which they came. With many tiny requests, a trader could hold up the end of their losing
    trade until the price had recovered, or until `forceClose` gave them an old one. Now the most urgent go first.
  - Approvals, requests to close and tiny sales could waste the engine's gas without a limit.
  - Coins' pictures and descriptions would have been on the chain for good. Now they are only on the site's server, and a person
    looks at them first.
  - A coin's books relied on USDC never calling anyone back. That is so on Ink today: the only foreign code that USDC runs is a smart
    wallet's check of its own signature, in a static call. But Circle can change USDC, so coins now have a lock like the vault's.
- **Breaking one rule at a time**. We removed or changed 113 checks and formulas in copies of the contracts, one by one, and ran the
  tests. They notice every one of them. For five, we first had to write a test.
- **Trading at random**. 65,536 random actions on the contracts as they are deployed, half of them on the vault alone and half with coins. The
  rules above held after each of them, and no action failed that must always work. A normal test run makes 8,192.
- **`forge lint` and Slither 0.11.6**. 96 and 58 remarks, without Slither's informational ones. We went through each. The last correction above
  came from there. What is left is mostly about USDC being called before the state is final, casts of numbers that are small enough, and
  `block.timestamp`.

## Running it

Needs [Foundry](https://getfoundry.sh) and Node 22.18 or newer, and Rust for the last two.

```bash
npm ci
forge test                          # The contracts
FOUNDRY_PROFILE=deploy forge test   # The same, compiled as they are deployed. Takes about five minutes
npm run test:prices                 # Which prices are signed, and which are refused
npm run test:settlement             # Everything together on a local chain: about two minutes
npm run test:launchpad
npm run dev:local                   # The whole site on a local chain, with test money
```
