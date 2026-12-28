// Tests the launchpad from end to end on a local chain: deploy script, contracts, engine and the website's signatures.
//
//   npm run contract:build && npm run test:launchpad
//
// Needs the same as npm run test:settlement, and takes about a minute. Uses no real network and no real money.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stringToHex } from "viem";
import { deploy, retire } from "./deploy_ink.mjs";
import { account, engineBinary, freePort, privateKey, root, startLocalChain } from "./local_chain.mjs";
import { servePrices } from "./prices.mjs";
import { fromUnits, toUnits, usdcDomain, vaultAbi } from "../src/lib/settlement.ts";
import {
  PAY_TYPES, SELL_TYPES, buyNonce, coinAbi, coinDomain, launchNonce, launchpadAbi, quoteBuy, quoteSell, readCoin, readSwap,
  readTrade,
} from "../src/lib/launchpad.ts";

const ENGINE_PORT = await freePort(); // So that tests can run at the same time, and next to a local site
const ENGINE = `http://127.0.0.1:${ENGINE_PORT}`;
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "alvion-launchpad-"));
const processes = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const passed = (what) => console.log(`✓ ${what}`);
const [owner, engineAccount, alice, bob] = [0, 1, 2, 3].map(account);

function start(command, args, options = {}) {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], ...options });
  child.output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (child.output += data));
  processes.push(child);
  return child;
}

async function until(what, check, seconds = 30) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(200)) {
    const result = await Promise.resolve().then(check).catch(() => null);
    if (result) return result;
  }
  throw new Error(`Timed out: ${what}`);
}

async function api(route, body) {
  const res = await fetch(ENGINE + route, body && {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body, (_, value) => (typeof value === "bigint" ? value.toString() : value)),
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { success: false, error: `${res.status}: ${text}` };
  }
}

async function main() {
  const engineBin = engineBinary();
  const { rpcUrl, chain, node, usdc, usdcAbi, mint, startBlocks, clock } = await startLocalChain({ start });
  let btcPrice = 100_000;
  const prices = await servePrices({ symbols: ["BTC"], priceOf: () => btcPrice, privateKey: privateKey(account(6)), clock });
  await mint(owner.address, 100_000);
  for (const person of [alice, bob]) await mint(person.address, 1_000);

  const file = path.join(temp, "local.json");
  const options = {
    network: "local",
    config: {
      name: "Local test chain", chainId: chain.id, rpcUrl, explorer: "", usdcContract: usdc, pricesUrl: prices.url,
      markets: { BTC: { maxLeverage: 1000, maxBetUsd: 100, maxNetPayoutUsd: 100_000 } },
    },
    artifact: readJson("artifacts/AlvionPerpVault.json"),
    verifierArtifact: readJson("artifacts/AlvionPriceVerifier.json"),
    launchpadArtifact: readJson("artifacts/AlvionLaunchpad.json"),
    account: owner,
    sequencer: engineAccount.address,
    pricesSigner: prices.signer,
    onDeployed: (d) => fs.writeFileSync(file, JSON.stringify(d)),
    log: () => {},
  };
  const deployment = await deploy({ ...options, deposit: "100000" });
  assert.equal((await deploy({ ...options, previous: deployment })).launchpad, deployment.launchpad);
  await startBlocks();
  const startEngine = async () => {
    const engine = start(engineBin, [], {
      env: {
        ...process.env, ALVION_DEPLOYMENT: file, SEQUENCER_PRIVATE_KEY: privateKey(engineAccount), INK_RPC_URL: rpcUrl, ENGINE_PORT,
      },
    });
    const status = await until("the engine starts", async () => {
      const reply = await api("/api/settlement");
      return reply.success && reply;
    });
    return { engine, config: status.config };
  };
  const stopEngine = async (engine) => {
    engine.kill("SIGTERM");
    await until("the engine stops", () => engine.exitCode !== null);
    assert.equal(engine.exitCode, 0, engine.output);
  };
  const { engine, config } = await startEngine();
  assert.deepEqual([config.launchpad, config.oldLaunchpads], [deployment.launchpad, []]);
  passed("the deploy script sets up a launchpad once, and the engine finds it");

  // --- People, signing the way the website does ---
  const read = (address, abi, functionName, ...args) => node.readContract({ address, abi, functionName, args });
  const balance = async (person) => fromUnits(await read(usdc, usdcAbi, "balanceOf", person.address));
  const coinOf = async (index, person) =>
    readCoin((await read(config.launchpad, launchpadAbi, "getCoins", BigInt(index), 1n, person.address))[0]);
  const serverTime = async () => BigInt((await api("/api/settlement")).serverTime);
  const salt = () => BigInt(`0x${randomBytes(8).toString("hex")}`);
  const pay = async (person, to, value, nonce) => {
    const validBefore = (await serverTime()) + 60n;
    const message = { from: person.address, to, value, validAfter: 0n, validBefore, nonce };
    const signature = await person.signTypedData({ domain: usdcDomain(config), types: PAY_TYPES, primaryType: "ReceiveWithAuthorization", message });
    return { valid_before: validBefore, signature };
  };
  const launch = async (person, { feeBps = 100, leverage = 100, profitMultiple = 3, stake = 10, firstBuy = 0, symbol = "MOON" } = {}) => {
    const order = {
      creator: person.address, name: "Moon Cat 🐱", symbol, feeBps,
      pairing: { market: stringToHex(leverage ? "BTC" : "", { size: 32 }), isLong: leverage > 0, leverage, profitMultiple },
      stakeUsdc: toUnits(stake), firstBuyUsdc: toUnits(firstBuy),
    };
    const s = salt();
    return {
      creator: order.creator, name: order.name, symbol, fee_bps: feeBps, market: leverage ? "BTC" : "",
      is_long: leverage > 0, leverage, profit_multiple: profitMultiple, stake_usdc: order.stakeUsdc, first_buy_usdc: order.firstBuyUsdc,
      salt: s, ...(await pay(person, config.launchpad, toUnits(1 + stake + firstBuy), launchNonce(order, s))),
    };
  };
  const buy = async (person, coin, usd, minCoins = quoteBuy(coin, toUnits(usd))) => {
    const s = salt();
    const payment = await pay(person, coin.address, toUnits(usd), buyNonce(minCoins, s));
    return { coin: coin.address, buyer: person.address, usdc_in: toUnits(usd), min_coins: minCoins, salt: s, ...payment };
  };
  const sell = async (person, coin, coins, minUsdc = quoteSell(coin, coins)) => {
    const message = { seller: person.address, coins, minUsdc, validBefore: (await serverTime()) + 60n, nonce: salt() };
    const signature = await person.signTypedData({ domain: coinDomain(config.chainId, coin.address), types: SELL_TYPES, primaryType: "Sell", message });
    return { coin: coin.address, seller: message.seller, coins, min_usdc: minUsdc, valid_before: message.validBefore, nonce: message.nonce, signature };
  };

  // --- Launching ---
  const order = await launch(alice, { firstBuy: 20 });
  for (const change of [{ leverage: 101 }, { name: "Another name" }, { creator: bob.address }, { fee_bps: 300 }]) {
    assert.equal((await api("/api/coins/launch", { ...order, ...change })).error_code, "INVALID_SIGNATURE");
  }
  const launched = await api("/api/coins/launch", order);
  assert.ok(launched.success, JSON.stringify(launched));
  assert.equal((await api("/api/coins/launch", order)).success, false);
  let coin = await coinOf(0, alice);
  assert.equal(coin.address, launched.coin);
  assert.deepEqual([coin.name, coin.symbol, coin.creator, coin.feeBps], ["Moon Cat 🐱", "MOON", alice.address, 100]);
  assert.deepEqual(coin.pairing, { market: "BTC", isLong: true, leverage: 100, profitMultiple: 3 });
  assert.equal(await balance(alice), 1_000 - 31);
  assert.ok(coin.balance > 0n);
  passed("one signature launches a coin with its first bet and the creator's first purchase");

  const refused = async (changes) => (await api("/api/coins/launch", await launch(bob, changes))).error;
  assert.match(await refused({ stake: 4 }), /first bet is too small/);
  assert.match(await refused({ leverage: 1001 }), /not taking trades like that/);
  assert.match(await refused({ symbol: "moon" }), /name or symbol/);
  assert.match(await refused({ feeBps: 99 }), /fee is 1% to 3%/);
  assert.match(await refused({ feeBps: 301 }), /fee is 1% to 3%/);
  assert.match(await refused({ firstBuy: 5_000 }), /You need 5011 USDC/);
  passed("launches outside the limits are refused");

  // --- The engine starts the coin's trade ---
  const tradeOf = async () => (await read(config.vault, vaultAbi, "getOpenPositions", coin.address))[0];
  const opened = await until("the coin's trade opens", async () => {
    const position = await tradeOf();
    return position?.entryPrice > 0n && position;
  });
  assert.deepEqual([opened.isLong, opened.leverage, opened.profitMultiple, opened.marginUsdc], [true, 100, 3, toUnits(10.1)]);
  assert.equal(await read(config.vault, vaultAbi, "totalReservedUsdc"), toUnits(27.27));
  passed("the engine opens the coin's trade with its pot, and gives it its price");

  // --- Buying and selling ---
  coin = await coinOf(0, bob);
  const wanted = quoteBuy(coin, toUnits(200));
  const purchase = await buy(bob, coin, 200);
  assert.equal((await api("/api/coins/buy", { ...purchase, min_coins: 1n })).error_code, "INVALID_SIGNATURE");
  const bought = await api("/api/coins/buy", purchase);
  assert.ok(bought.success, JSON.stringify(bought));
  assert.equal(BigInt(bought.coins), wanted);
  assert.equal(await balance(bob), 800);
  assert.equal((await api("/api/coins/buy", purchase)).success, false);
  assert.match((await api("/api/coins/buy", await buy(bob, coin, 10, wanted))).error, /price moved/);
  assert.equal((await api("/api/coins/buy", await buy(bob, { ...coin, address: alice.address }, 10))).error_code, "UNKNOWN_COIN");
  assert.equal((await api("/api/coins/buy", await buy(bob, coin, 900))).error_code, "NOT_ENOUGH_USDC");
  passed("one signature buys exactly what the website shows, once");

  coin = await coinOf(0, bob);
  const half = coin.balance / 2n;
  const sale = await sell(bob, coin, half);
  assert.equal((await api("/api/coins/sell", { ...sale, min_usdc: 0n })).error_code, "INVALID_SIGNATURE");
  const sold = await api("/api/coins/sell", sale);
  assert.ok(sold.success, JSON.stringify(sold));
  assert.equal(BigInt(sold.usdc), quoteSell(coin, half));
  assert.match((await api("/api/coins/sell", sale)).error, /already done/);
  assert.match((await api("/api/coins/sell", await sell(bob, coin, coin.balance))).error, /don't have that many/);
  assert.equal((await api("/api/coins/sell", await sell(bob, coin, coin.balance / 1_000n))).error_code, "SALE_TOO_SMALL");
  assert.equal(await node.getTransactionCount({ address: bob.address }), 0);
  const swaps = (await read(coin.address, coinAbi, "getSwaps", 0n, 10n)).map(readSwap);
  assert.deepEqual(swaps.map((s) => s.isBuy), [true, true, false]);
  assert.equal(swaps[1].usdc, 200);
  passed("one signature sells, without gas, and the history shows it");

  // --- The trade wins three times its stake ---
  btcPrice = 103_100;
  await until("the trade is paid out and booked", async () => (await coinOf(0, bob)).tradeCount === 1);
  coin = await coinOf(0, bob);
  const [won] = (await read(coin.address, coinAbi, "getTrades", 0n, 1n)).map(readTrade);
  assert.deepEqual([won.id, won.stakeUsdc, won.payoutUsdc], [String(opened.id), 10.1, 37.37]);
  assert.ok(Math.abs(coin.buybackUsdc + coin.boughtBackUsdc - 27.27) < 1e-6);
  await until("the next trade opens", tradeOf);
  passed("a win goes to buying coins back, and the next trade starts by itself");

  const jumped = (await serverTime()) + 3_700n;
  await node.increaseTime({ seconds: 3_700 });
  await until("the engine sees the new time", async () => (await serverTime()) >= jumped);
  await until("the coins are bought back", async () => (await coinOf(0, bob)).boughtBackUsdc > 27);
  coin = await coinOf(0, bob);
  assert.ok(coin.burnedShare > 0.003 && coin.price > swaps[2].value / 1e9);
  passed("an hour later the coins are bought back and burned, and the price is higher");

  // --- A coin that doesn't trade, with the highest fee ---
  const plain = await api("/api/coins/launch", await launch(bob, { feeBps: 300, leverage: 0, profitMultiple: 0, stake: 0, symbol: "PLAIN" }));
  assert.ok(plain.success, JSON.stringify(plain));
  let plainCoin = await coinOf(1, bob);
  assert.deepEqual([plainCoin.pairing, plainCoin.feeBps], [null, 300]);
  const plainWanted = quoteBuy(plainCoin, toUnits(100));
  const plainBought = await api("/api/coins/buy", await buy(bob, plainCoin, 100));
  assert.ok(plainBought.success, JSON.stringify(plainBought));
  assert.equal(BigInt(plainBought.coins), plainWanted);
  plainCoin = await coinOf(1, bob);
  assert.ok(Math.abs(plainCoin.buybackUsdc + plainCoin.boughtBackUsdc - 1.5) < 1e-6); // Half of the $3
  assert.equal(plainCoin.creatorUsdc, 0.9); // 30% of it
  const plainWorth = quoteSell(plainCoin, plainCoin.balance);
  const plainSold = await api("/api/coins/sell", await sell(bob, plainCoin, plainCoin.balance));
  assert.ok(plainSold.success, JSON.stringify(plainSold));
  const plainGain = BigInt(plainSold.usdc) - plainWorth; // The coin buys itself back every second, which lifts its price
  assert.ok(plainGain >= 0n && plainGain < toUnits(0.01), String(plainGain));
  passed("a coin can do without a trade, and its creator chooses its fee");

  // All that somebody has can always be sold, however little it is worth
  const last = await api("/api/coins/sell", await sell(bob, coin, coin.balance, 1n));
  assert.ok(last.success, JSON.stringify(last));
  assert.equal((await coinOf(0, bob)).balance, 0n);
  assert.equal((await read(config.vault, vaultAbi, "checkSolvencyInvariant"))[0], true);
  passed("every coin can be sold, down to the last one");

  // --- A new vault takes the place of this one, with a launchpad of its own ---
  const replace = () => retire({ config: options.config, previous: deployment, artifact: options.artifact, account: owner, log: () => {} });
  await assert.rejects(replace(), /are still open there/); // The coin's trade
  assert.match(await refused({ symbol: "LATE" }), /paused/);
  btcPrice = 90_000;
  await until("the coin's trade is lost and booked", async () => (await coinOf(0, alice)).tradeCount === 2);
  const oldLaunchpads = await replace();
  assert.deepEqual(oldLaunchpads, [deployment.launchpad]);
  assert.equal(await read(config.vault, vaultAbi, "totalVaultLiquidityUsdc"), 0n);
  assert.ok((await balance(owner)) > 99_900); // It had put 100,000 in, and the coin won 27 of them
  await stopEngine(engine);
  const replacement = await deploy({ ...options, oldLaunchpads, deposit: "1000" });
  const { engine: newEngine, config: newConfig } = await startEngine();
  assert.notEqual(newConfig.launchpad, deployment.launchpad);
  assert.deepEqual([newConfig.vault, newConfig.oldLaunchpads], [replacement.vault, [deployment.launchpad]]);

  coin = await coinOf(0, alice); // `config` is still the old one
  assert.equal((await api("/api/coins/buy", await buy(bob, coin, 10))).error_code, "UNKNOWN_COIN");
  const lastSale = await api("/api/coins/sell", await sell(alice, coin, coin.balance));
  assert.ok(lastSale.success, JSON.stringify(lastSale));
  assert.equal((await coinOf(0, alice)).balance, 0n);
  passed("after a new vault took its place, coins of the old launchpad can still be sold, but not bought");
  await stopEngine(newEngine);
}

let failed = false;
try {
  await main();
  console.log("\nThe launchpad works from end to end");
} catch (error) {
  failed = true;
  console.error("\n✗", error);
  for (const p of processes) if (p.output) console.error(`\n--- ${p.spawnfile} ---\n${p.output.slice(-3000)}`);
} finally {
  for (const p of processes) p.kill();
  fs.rmSync(temp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
