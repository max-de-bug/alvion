<p align="center">
  <img src="public/alvion-logo.svg" width="110" height="110" alt="Alvion Logo" />
</p>

<h1 align="center">Alvion</h1>

<p align="center">
  <strong>Bet on crypto going up or down, with up to 1000x, settled on Ink</strong>
</p>

<p align="center">
  <a href="#go-live-on-mainnet"><img src="https://img.shields.io/badge/Audit-not%20yet-1A242A?style=flat" alt="Not audited" /></a>
</p>

---

## Table of Contents

- [What It Is](#what-it-is)
- [The Rules](#the-rules)
- [The Launchpad](#the-launchpad)
- [How It Fits Together](#how-it-fits-together)
- [Run It Locally](#run-it-locally)
- [Run It on the Testnet](#run-it-on-the-testnet)
- [Go Live on Mainnet](#go-live-on-mainnet)
- [Settings](#settings)
- [Tests](#tests)
- [Security](#security)
- [License](#license)

---

## What It Is

A trader picks a coin, an amount and a boost, and taps **UP** or **DOWN**. That is the whole screen: the coins, a
chart, a few buttons and the open trades.

- Every trade is against one USDC vault, at **Nado's price**, with no spread.
- The price is the one of **about 5 seconds after the tap**. The contract locks the trade in before anybody knows that
  price, so nobody can trade on a price that they have already seen.
- A trade ends by itself when it has lost 90% of its bet, or won 10 times it. The trader can take the money out at any
  time before.
- Alvion keeps **10% of a win** and nothing of a loss. Traders pay no gas: the engine pays it.
- Traders' USDC stays in their own wallet until they trade. The wallet's key is only in their browser.

## The Rules

Every number here is a constant in [`AlvionPerpVault.sol`](./contracts/AlvionPerpVault.sol), or a setting of the
market in [`deploy-config.json`](./contracts/deploy-config.json).

| | Rule |
| :--- | :--- |
| Boost | Up to 1000x. Configured: 1000x on BTC and ETH. The testnet also has SOL and AVAX at 100x |
| Bet | 1 USDC up to the market's largest bet. Configured: 100 USDC |
| Price | Halfway between the best bid and offer on [Nado](https://nado.xyz), signed by Alvion for one exact second. No spread |
| First price check | Alvion signs no price while Nado's is more than 0.1% away from Hyperliquid's |
| Second price check | On mainnet the contract refuses a price that is more than 1% away from Chainlink's free price feed on Ink |
| Which second | 4 seconds after the block that locks the trade in. The same when a trade closes |
| Signed trades | Valid for 60 seconds. Each opens one trade at most |
| Fee | 10% of a win. Nothing on a loss |
| Largest win | 10 times the bet before the fee, so the trader gets 10 times the bet back. Then the trade ends |
| Lost bet | At a loss of 90% the trade ends and the whole bet is lost. What the price left of it, at most 10%, pays whoever ended the trade |
| Vault's reserve | Each open trade sets aside the most it can win: 9 times its bet. The vault takes no trade it couldn't pay |
| Payout limit | A market takes no new trades once traders have won its limit in it, net. Configured: 5,000 USDC on mainnet |
| Without Alvion | The trader asks the contract to close (`requestClose`). 5 minutes later they may close the trade themselves (`forceClose`), at the last price that the contract had when they asked |

At 1000x, a move of 0.09% against the trader loses the bet and a move of 1% their way wins 10 times it.

## The Launchpad

Anyone can launch a coin for 1 USDC and pair it with a leveraged trade, such as BTC UP 100x. The coin's own trading fees pay for
the bets. The rules are constants in [`AlvionCoin.sol`](./contracts/AlvionCoin.sol) and
[`AlvionLaunchpad.sol`](./contracts/AlvionLaunchpad.sol).

| | Rule |
| :--- | :--- |
| Coins | 1 billion, all for sale from the start, together worth 5,000 USDC. Nobody can make more, pause them or change them |
| Name and symbol | On the chain, for good. The site refuses those of well-known coins, and offensive ones |
| Picture and description | Only on the site's server. Others see them once a person at Alvion has allowed it |
| Price | Set by the coin's own pool: each purchase raises it, each sale lowers it. The last coin can always be sold |
| Smallest amounts | A purchase of 1 USDC. On the site, a sale of 0.50 USDC, or of all that somebody has |
| Fee | 1% to 3% of each purchase and sale. The creator sets it at the launch, and nobody can change it later. Half is for the coin's bets, 30% for its creator, 20% for Alvion. A coin without a trade buys itself back with its half |
| Pairing | Market, UP or DOWN, boost, and at which win to cash out (1 to 10 times the bet). The creator picks them once |
| Bets | One at a time, with everything saved: 5 USDC up to the market's largest bet. The first one is the creator's |
| End of a bet | At a loss of 90%, at the chosen win, or after a day |
| A win | The bet goes back to the pot. The rest buys coins back over an hour and burns them |
| A loss | The bet is gone. The coins' price doesn't change, because the money that people paid for them is never bet |
| Room | Coins' trades leave half of the vault's money free for people's trades |
| Pot that can't be used | After 7 days in which no trade could start, it buys coins back instead |

On average the bets lose money: the price is as likely to go one way as the other, and the vault keeps 10% of a win.

Coins belong to one vault for good. Once [a new vault](#replace-the-vault) has taken its place, their holders still see them on the
site, but can only sell them. The owner can stop new launches with `setPaused` and move Alvion's fees with `setFeeReceiver`,
but has no power over a coin.

### Fakes and offensive coins

Anyone can launch a coin, even without the site, and nobody can take it or its name off the chain again. So the site decides
which coins it shows, in two steps:

1. **Rules, at once**. The site refuses the names and symbols of well-known coins, everything with `USD` or `Alvion` in it,
   links, words such as "official", and offensive words, also when they are written with other letters. It doesn't list coins
   that were launched past it with such a name, and of two coins with the same name it lists only the first. The rules are in
   [`src/lib/coinRules.ts`](./src/lib/coinRules.ts).
2. **A person**. Set `REVIEWERS` to the addresses of the wallets on this site that may decide. Their Launchpad has one more
   choice, **To review**, with every coin that nobody has decided about. They show it, show only its name, or hide it. Until then
   nobody else sees its picture and description. Hiding a coin deletes both.

The rules know only English words, and not every well-known name. A person has to catch the rest, so look at the new
coins at least once a day. Without `REVIEWERS`, the site takes no launches.

Those who have a coin that isn't listed, and its creator, still see it and can sell it. Nobody can buy it on the site.

## How It Fits Together

1. The trader's wallet, which lives in the browser, signs the trade (EIP-712) and the site's API passes it to the
   engine.
2. The engine checks it and sends it to the vault contract on Ink at once. From then on nobody can change or cancel it.
3. The trade gets the price of 4 seconds later. The price service signs Nado's price of every second. The engine
   brings the one of exactly that second to the vault, which has it checked by a second contract: is it signed with
   the right key, and close to Chainlink's free feed? Anyone else may bring it too: only one report fits.
4. Closing works the same way: locked in first, priced 4 seconds later.
5. The engine looks at the prices every second, and ends trades that lost 90% or won 10 times their bet.
6. The browser reads balances and open trades from the chain itself, not from the engine.

The engine pays the gas of all this: about 2 cents for a trade from opening to closing (December 2026). Traders approve
USDC and withdraw it with a signature, so they need no ETH, and Alvion needs no
[paymaster](https://docs.inkonchain.com/build/paymaster-integration). Ink's public one would charge the gas to the
trader, in USDC. It could help in one case, which isn't built: a trader without ETH who wants out while Alvion is down.

| Folder | What it is |
| :--- | :--- |
| [`contracts/`](./contracts) | The vault contract, the contract that checks the prices, the launchpad and its coins, and their Foundry tests |
| [`clob-engine/`](./clob-engine) | The engine. It checks each signed trade, locks it in, brings it its price, and ends trades that lost 90% or won 10 times their bet. The folder keeps its old name |
| [`src/`](./src) | The site: the trading screen, the Launchpad, the Vault page and How it works |
| [`scripts/`](./scripts) | The price service, deploying, the local chain, and the end-to-end tests |

### The prices

Trades get the price of Nado, an exchange on Ink. Its order book isn't on the chain, so
[`scripts/prices.mjs`](./scripts/prices.mjs) reads Nado's public stream and signs one price for every second. This costs
nothing.

Nado is small: in December 2026 it traded about $90 million of BTC a day, and Hyperliquid $2.6 billion. So somebody could
trade here and then push Nado's price. That is why [`scripts/quotes.mjs`](./scripts/quotes.mjs) compares each price with
Hyperliquid's, and lets none through while they are more than 0.1% apart. Hyperliquid's price is never used instead.
A quote older than 2 seconds isn't used either. So if one of the two can't be reached, there are no prices, and
nothing trades until it is back. A new coin needs its Nado product number in that file.

Whoever has the signing key could sign false prices. So [`AlvionPriceVerifier.sol`](./contracts/AlvionPriceVerifier.sol)
compares each one with the *guard* of its market: a Chainlink price feed on Ink that any contract may read for free, and
that Alvion doesn't control. In a day of December 2026, honest prices were at most 0.8% away from it, so the limit is 1%.
In a crash, an honest price may have to wait up to a minute for the guard to catch up. Of Alvion's four
coins, Chainlink has such a feed on Ink only for BTC and ETH, so mainnet has only those two. RedStone has a free one for
SOL, but it keeps no earlier prices, and the contract can't work without them yet. What this can't prevent is under
[What you have to trust](#what-you-have-to-trust).

## Run It Locally

One command starts a local chain that works like Ink, deploys the vault with the testnet's markets, and starts the
engine and the site. Prices follow the real ones. Nothing in it is real money, and it needs no account
anywhere.

Needs [Foundry](https://getfoundry.sh) (anvil and forge), Rust and Node 22.18 or newer. On NixOS:
`nix-shell -p nodejs_22 cargo rustc gcc foundry`.

```bash
npm ci
npm run dev:local
```

Open the site that it prints. To get test money, click **Add USDC**, save the wallet's key when the site asks, then
copy the wallet's address and paste it into the terminal. It sends 10,000 test USDC and 1 test ETH. Every visitor may review new
coins there. Each start is a new, empty chain. Ctrl+C stops everything.

## Run It on the Testnet

The testnet is Ink Sepolia. It works like mainnet, with two differences: your testnet key signs the prices, and they are
not compared with a guard. The price feeds there can go a day without an update, which is too slow for that.

1. **Compile and deploy the vault**. The first run creates a wallet in `.ink-testnet.key` (ignored by git) and tells
   you its address:
   ```bash
   npm run contract:build
   npm run deploy:testnet
   ```
   Send that address some Ink Sepolia ETH for gas from one of
   [these faucets](https://docs.inkonchain.com/tools/faucets), then run `npm run deploy:testnet` again.

2. **Fund the vault**. Each open trade needs 9 times its bet in the vault, so nobody can trade while it is empty. Only
   the wallet that owns the vault can deposit. Send test USDC to the same address with
   [Circle's faucet](https://faucet.circle.com) (choose Ink, 20 USDC at a time), then:
   ```bash
   npm run deploy:testnet -- --deposit 18    # Room for $2 of open bets
   ```

3. **Start the prices, the engine and the site**, each in a terminal of its own. The engine finds the deployment by
   itself:
   ```bash
   npm run prices:testnet
   npm run engine
   REVIEWERS=anyone npm run dev    # Every visitor may review new coins. Works only with "dev"
   ```
   The wallet in the browser needs test USDC too: click **Add USDC** and send some to the address there.

## Go Live on Mainnet

> **The contracts have not been audited.** A mistake in them can lose all the money they hold. Have them audited
> ([AUDIT.md](./AUDIT.md) has what an auditor needs), run it on the testnet for a few weeks, and get legal advice: bets with high
> leverage against the house may count as gambling or as derivatives where your users live, and so may the coins that make them.

1. **Check that you may use the prices**. Nado's and Hyperliquid's are public and free, but nobody has checked yet
   whether their terms allow a product like this one. Nado's
   [API terms](https://docs.nado.xyz/developer-resources/api-sdk-terms-of-use) were only a placeholder in December 2026, so
   ask Nado. Ask your lawyer about it too.

2. **Check the settings**. This compares them with the real chain, and today's prices with their guards. It needs
   no wallet and sends nothing:
   ```bash
   npm run contract:build
   npm run deploy:mainnet
   ```

3. **Prepare three wallets**, each with a new key:
   - The *owner* controls the vault, its money and who signs the prices. Never put its key on a server.
   - The *engine* wallet only sends trades and prices, and pays gas.
   - The *price* wallet only signs prices. It needs no money, but its key is the most dangerous one on the server.

   Send ETH on Ink to the first two: the check prints how much the owner needs, and 0.01 ETH lasts the engine for about
   900 trades. The owner also needs the USDC for the deposit.

4. **Deploy**. Enter the owner's key without saving it in your shell's history:
   ```bash
   read -rs DEPLOYER_PRIVATE_KEY && export DEPLOYER_PRIVATE_KEY
   export SEQUENCER_ADDRESS=0x...       # The engine wallet's address
   export PRICES_SIGNER_ADDRESS=0x...   # The price wallet's address
   npm run deploy:mainnet -- --real-money
   npm run deploy:mainnet -- --real-money --deposit 9000
   unset DEPLOYER_PRIVATE_KEY
   ```
   Traders' wins are paid from the deposit. 9,000 USDC leaves room for ten open bets of 100 USDC. Start with an amount
   that you can afford to lose.

5. **Run the price service, the engine and the site on one server**, from the project's folder, all restarted
   automatically. The first two listen only on 127.0.0.1. They need the settings below. Give each its own file, such as a
   systemd `EnvironmentFile`, and its own user, so that a break-in at the site doesn't reach the price key. Never
   type a key on the command line.
   ```bash
   # The price service: npm run prices:mainnet
   PRICES_PRIVATE_KEY=0x...
   ```
   ```bash
   # The engine: npm run engine
   ALVION_DEPLOYMENT=deployments/ink-mainnet.json
   SEQUENCER_PRIVATE_KEY=0x...
   INK_RPC_URL=https://...
   ```
   ```bash
   # The site: npm run build, then npm run start
   REVIEWERS=0x...   # Your wallet on the site: click your trader name there. It checks new coins
   ```
   The RPC is your own: the public one refuses many requests.
   - Run only **one** engine and one price service for a vault.
   - Keep the server's clock synchronized. If it is more than 2 seconds off, there are no prices.
   - Keep the folder `prices-history`. Trades that were locked in before a restart get their price from it.
   - Keep the folder `coins-data`, and back it up. Coins' pictures and descriptions are only there, and so is which coins you
     have hidden.
   - Put the site behind HTTPS, with a limit on requests for each visitor.
   - Stop the engine with `SIGTERM`. It then sends the trades that came in before it exits.
   - The engine sends one transaction after another, which is enough for about 20 openings and closings a minute.
     More than that wait in line. What open trades need goes first, so that nobody can hold up the end of a trade.

6. **Block countries if your lawyer says so**. Set `BLOCKED_COUNTRIES` for the site, for example `US,GB`. Visitors from
   there can't start trades, but can still close them and withdraw. The country comes from Cloudflare's or Vercel's
   header, so visitors must reach the site only through one of them: without the header, every visitor counts as
   blocked, and anyone who reaches the server directly could send a false one.

7. **Watch it**. `http://127.0.0.1:8080/health` fails when there are no prices, when the chain can't be read, when Ink's
   clock is behind, when the engine is out of gas, or when the vault holds less than it owes. Set an alarm on it, and
   see [what an outage costs](#what-you-have-to-trust). `engineGasEth` in `http://127.0.0.1:8080/api/settlement` is the
   engine's ETH: refill it before it runs out.

### Replace the vault

Nobody can change a contract once it is on the chain. So a new version of the vault means a new vault, with a new launchpad:

```bash
npm run contract:build
npm run deploy:mainnet -- --real-money --new --deposit 9000    # With the owner's key, as above
```

1. The old vault takes no new trades and its launchpad no new coins, and the owner gets the vault's free money back.
2. While trades are open there, it stops. Keep the prices, the engine and the site running, and run it again later. Coins' trades
   end within a day, but people can keep theirs open for as long as they like. If you can't wait for the last ones,
   move `deployments/ink-mainnet.json` to another folder and deploy without `--new`. Their traders then have to close them through
   the contract itself, and the site no longer shows the old coins either.
3. It deploys the new vault. Restart the engine and the site.

On the testnet it is `npm run deploy:testnet -- --new`.

### If the price key is stolen

Stop the engine first, so that no new trade starts. Then name a new key, with the owner's. The old one is worthless as
soon as this is through:

```bash
read -rs DEPLOYER_PRIVATE_KEY && export DEPLOYER_PRIVATE_KEY
export SEQUENCER_ADDRESS=0x...       # As before
export PRICES_SIGNER_ADDRESS=0x...   # The new price wallet's address
npm run deploy:mainnet -- --real-money
unset DEPLOYER_PRIVATE_KEY
```

Start the price service with the new key, and then the engine.

## Settings

Each market in [`contracts/deploy-config.json`](./contracts/deploy-config.json) has these. Run the deploy command again
to apply changes.

| Setting | Meaning |
| :--- | :--- |
| `guard` | The [Chainlink price feed](https://docs.chain.link/data-feeds/price-feeds/addresses) on Ink that the market's prices are compared with. Required on mainnet, and fixed once the market exists |
| `maxLeverage` | The largest boost, 1 to 1000 |
| `maxBetUsd` | The largest bet, in USDC |
| `maxNetPayoutUsd` | The market takes no new trades once traders have won this much in it, net |
| `active` | Optional, `true` if left out. `false` stops new trades in the market. Open trades can still be closed |

| Environment variable | Purpose |
| :--- | :--- |
| `ALVION_DEPLOYMENT` | The engine's deployment file. Needed once there is both a testnet and a mainnet one |
| `SEQUENCER_PRIVATE_KEY` | The engine's key. Without it, the engine reads its network's key file, such as `.ink-testnet.key` |
| `PRICES_PRIVATE_KEY` | The key that signs the prices. On the testnet, the price service reads `.ink-testnet.key` without it |
| `SEQUENCER_ADDRESS`, `PRICES_SIGNER_ADDRESS` | For deploying to mainnet: the addresses of the engine's and the price service's keys |
| `INK_RPC_URL` | The engine's RPC. Default: the public one, which refuses many requests. Browsers always use the public one |
| `ENGINE_PORT` | Where the engine listens, always on 127.0.0.1. Default: `8080` |
| `ENGINE_URL` | Where the site finds the engine. Default: `http://127.0.0.1:8080` |
| `BLOCKED_COUNTRIES` | Countries where the site starts no trades, as ISO codes: `US,GB` |
| `REVIEWERS` | Who [checks new coins](#fakes-and-offensive-coins) on the site: addresses of their wallets there, with commas between them. Without any, the site takes no launches |
| `COINS_DIR` | Where the site keeps coins' pictures and descriptions, and what was decided about them. Default: the folder `coins-data` |
| `ENGINE_BIN` | For `dev:local`, `test:settlement` and `test:launchpad`: an engine that is already built |

## Tests

```bash
npx tsc --noEmit                                  # The site's types
npm run lint                                      # The site's code
cargo test --manifest-path clob-engine/Cargo.toml # The engine, including that it reads signed trades like the site and the contract
forge test                                        # The contracts. Needs Foundry
FOUNDRY_PROFILE=deploy forge test                 # The same, compiled as they are deployed, which takes minutes
npm run test:amounts                              # How the page reads typed amounts, and writes coins' prices
npm run test:prices                               # Which prices are used, and which are refused
npm run test:coins                                # Which coins' names are refused, and how pictures wait for a person
npm run test:settlement                           # Contract, engine and deploy script together on a local chain
npm run test:launchpad                            # The same for launching, buying and selling coins, and for their trades
```

The contract's and the engine's tests read the same signed price, made by the price service. `test:settlement` opens, closes and ends
trades through the real engine: it checks the price and the fee, a lost bet, the largest win, the payout limit,
withdrawals, missing prices, and the way out without the engine. It takes about two minutes, because trades wait on
purpose.

## Security

1. **The vault can always pay**. After anything that moves money, the contract checks that it holds every open bet plus
   its own money, and that its own money covers every open trade's largest win. Otherwise the transaction fails.
2. **Traders keep their money**. Their USDC stays in their wallet until a trade opens, and goes back to it when the trade
   closes. Their key is kept in the browser and never sent to a server. The site loads no scripts from other sites. The
   owner can take only the vault's free money, never a bet or what is set aside for a win.
3. **Nobody trades on a known price**. A trade is locked in first, and gets the price of 4 seconds later. Ink's blocks
   carry a time up to a second in the past, and the price of a second can be up to a second older than it, so 4
   seconds is the least that is safe. Don't make `PRICE_DELAY` shorter, and don't take prices from Hyperliquid's
   `allMids`: they can be more than 10 seconds old.
4. **Nothing is locked in**. Without the engine, traders close their trades through the contract itself, and withdraw
   with their own wallet. They then need a little ETH for gas. Coins can be sold the same way.
5. **Every coin is backed**. A coin's contract holds the USDC that its pool, its pot and its unpaid fees add up to, so every
   holder could sell. Only the pot is ever bet. A signature for a launch, a purchase or a sale holds all its details, works
   once and only for a minute.

### What you have to trust

- **Alvion, for the prices**. It signs them and is on the other side of every trade. The contract only refuses prices
  that are more than 1% away from Chainlink's feed, and at 1000x a move of 0.09% already decides a trade.
- **Whoever can get at the price key**. With it, somebody could make their own trades win the most they can. A
  market stops new trades once traders have won its payout limit, but trades that are open by then can still win. In the
  worst case that is everything in the vault. So deposit little, keep the limits low, and protect that key.
- **Nado**, for the prices to be right. The comparison with Hyperliquid limits what pushing Nado's price can bring, but
  doesn't prevent it: a push of less than 0.1% passes, and at 1000x that can decide a trade.
- **Hyperliquid and Chainlink**, to be there for the comparisons. If a guard ever stops, its market does
  too: open trades can then only be closed as if Alvion were gone, and you have to deploy a new vault.
- **The engine**, to be there. Only somebody who gets the signed prices can price trades. While the engine is
  down, no trade starts, and none ends by its price. Trades that were already locked in get the price of their second
  when it is back. But a trader who asked to close, and waited 5 minutes, can leave at the last price that the contract
  had. If the market has moved since, that price can be better for them, and the vault pays the difference, up to the
  trade's largest win. So an outage of more than 5 minutes can cost the vault money.
- **The engine**, to be quick. It could hold a signed trade back for up to 60 seconds. It can't change the trade, and
  can't know the price that it will get.
- **The owner**, who sets the markets' limits and names the engine's wallet and the price key.

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

<p align="center">
  <sub>Engineered with precision.</sub>
</p>
