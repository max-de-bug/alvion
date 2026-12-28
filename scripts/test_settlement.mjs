// Tests trading from end to end on a local chain: deploy script, contract, engine and the website's signatures.
//
//   npm run contract:build && npm run test:settlement
//
// Needs Foundry (anvil and forge), Rust and Node 22.18 or newer. Uses no real network and no real money.
// ENGINE_BIN may point to an engine that is already built. Takes about two minutes: trades wait on purpose.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWalletClient, http, parseSignature } from "viem";
import { deploy, retire } from "./deploy_ink.mjs";
import { account, engineBinary, freePort, privateKey, root, startLocalChain } from "./local_chain.mjs";
import { servePrices } from "./prices.mjs";
import {
  CLOSE_TYPES, ORDER_TYPES, PERMIT_TYPES, WITHDRAW_TYPES, fromUnits, liquidationPrice, maxWinPrice, toUnits, tradeResult,
  usdcAbi, usdcDomain, vaultAbi, vaultDomain,
} from "../src/lib/settlement.ts";

const readJson = (file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "alvion-test-"));
const processes = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const ENGINE_PORT = await freePort(); // So that tests can run at the same time, and next to a local site
const ENGINE = `http://127.0.0.1:${ENGINE_PORT}`;
const BTC = {
  maxLeverage: 1000, maxBetUsd: 100, maxNetPayoutUsd: 100_000,
};

const [owner, engineAccount, alice, bob, carol, dave] = [0, 1, 2, 3, 4, 5].map(account);
const elsewhere = account(9).address;

function start(command, args, options = {}) {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], ...options });
  child.output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (child.output += data));
  child.on("error", (error) => (child.output += error.message));
  processes.push(child);
  return child;
}

async function until(what, check, seconds = 20) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(200)) {
    const result = await Promise.resolve().then(check).catch(() => null);
    if (result) return result;
  }
  throw new Error(`Timed out: ${what}`);
}

/** Big numbers go as text, as the website sends them. */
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

  // --- A local chain that looks like Ink ---
  const { anvil, rpcUrl, chain, node, run, usdc, usdcAbi: mockUsdcAbi, mint, startBlocks, clock } = await startLocalChain({ start });
  let btcPrice = 100_000;
  const setBtcPrice = (price) => (btcPrice = price);
  const pricesKey = privateKey(account(6));
  const startPrices = (port) => servePrices({ symbols: ["BTC"], priceOf: () => btcPrice, privateKey: pricesKey, clock, port, file: path.join(temp, "prices.jsonl") });
  let priceService = await startPrices();
  const balance = async (address) =>
    fromUnits(await node.readContract({ address: usdc, abi: mockUsdcAbi, functionName: "balanceOf", args: [address] }));
  await mint(owner.address, 1_000_000);
  for (const trader of [alice, bob, carol]) await mint(trader.address, 1_000);
  await mint(dave.address, 50);

  // --- The real deploy script ---
  const file = path.join(temp, "deployments", "local.json");
  fs.mkdirSync(path.dirname(file));
  const options = {
    network: "local",
    config: {
      name: "Local test chain", chainId: chain.id, rpcUrl, explorer: "", usdcContract: usdc, markets: { BTC },
      pricesUrl: priceService.url,
    },
    artifact: readJson("artifacts/AlvionPerpVault.json"),
    verifierArtifact: readJson("artifacts/AlvionPriceVerifier.json"),
    account: owner,
    sequencer: engineAccount.address,
    pricesSigner: priceService.signer,
    onDeployed: (d) => fs.writeFileSync(file, JSON.stringify(d)),
    log: () => {},
  };
  const deployment = await deploy({ ...options, deposit: "1000" });
  const vault = deployment.vault;
  const vaultRead = (functionName, ...args) => node.readContract({ address: vault, abi: vaultAbi, functionName, args });
  const positionsOf = (trader) => vaultRead("getOpenPositions", trader.address);
  assert.deepEqual(await vaultRead("checkSolvencyInvariant"), [true, toUnits(1_000), toUnits(1_000)]);
  passed("the deploy script sets up a vault");

  const blockBefore = await node.getBlockNumber({ cacheTime: 0 });
  assert.equal((await deploy({ ...options, previous: deployment })).vault, vault);
  assert.equal(await node.getBlockNumber({ cacheTime: 0 }), blockBefore);
  passed("running it again changes nothing");
  await startBlocks();

  // --- The real engine ---
  const env = {
    ...process.env, ALVION_DEPLOYMENT: file, SEQUENCER_PRIVATE_KEY: privateKey(engineAccount), INK_RPC_URL: rpcUrl, ENGINE_PORT,
  };
  const startEngine = async () => {
    const engine = start(engineBin, [], { env });
    await until("the engine starts", () => {
      assert.equal(engine.exitCode, null, engine.output);
      return api("/api/settlement").then((status) => status.success);
    }, 30);
    return engine;
  };
  const stopEngine = async (engine) => {
    engine.kill("SIGTERM");
    await until("the engine stops", () => engine.exitCode !== null);
    assert.equal(engine.exitCode, 0, engine.output);
  };
  let engine = await startEngine();
  const { config } = await api("/api/settlement");
  assert.equal(config.vault, vault);
  assert.deepEqual(config.markets, { BTC: { maxLeverage: 1000, maxBetUsdc: 100, isActive: true, priceDecimals: 2 } });
  passed("the engine connects to the vault");

  // --- Traders, signing the way the website does ---
  const serverTime = async () => BigInt((await api("/api/settlement")).serverTime);
  const signTrade = async (trader, { isLong = true, margin = 100, leverage = 1000, market = "BTC", signedAt }) => {
    const message = {
      trader: trader.address, market, isLong, marginUsdc: toUnits(margin), leverage: BigInt(leverage),
      signedAt: signedAt ?? (await serverTime()), nonce: BigInt(`0x${randomBytes(8).toString("hex")}`),
    };
    const signature = await trader.signTypedData({ domain: vaultDomain(config), types: ORDER_TYPES, primaryType: "Order", message });
    return {
      trader: trader.address, market, is_long: isLong, margin_usdc: message.marginUsdc, leverage: message.leverage,
      signed_at: message.signedAt, nonce: message.nonce, signature,
    };
  };
  const trade = async (trader, bet = {}) => api("/api/trade", await signTrade(trader, bet));
  const closeTrade = async (trader, positionId, signer = trader) => {
    const message = { trader: trader.address, positionId: BigInt(positionId), signedAt: await serverTime() };
    const signature = await signer.signTypedData({ domain: vaultDomain(config), types: CLOSE_TYPES, primaryType: "ClosePosition", message });
    return api("/api/settlement/close", { position_id: message.positionId, signed_at: message.signedAt, signature });
  };
  const permit = async (trader) => {
    const nonce = await node.readContract({ address: usdc, abi: usdcAbi, functionName: "nonces", args: [trader.address] });
    const message = { owner: trader.address, spender: vault, value: toUnits(10_000), nonce, deadline: (await serverTime()) + 3600n };
    const signature = await trader.signTypedData({ domain: usdcDomain(config), types: PERMIT_TYPES, primaryType: "Permit", message });
    return api("/api/settlement/permit", { ...message, spender: undefined, signature });
  };
  const walletOf = (trader) => createWalletClient({ account: trader, chain, transport: http(rpcUrl) });
  const sendFrom = async (trader, functionName, positionId) =>
    run(await walletOf(trader).writeContract({ address: vault, abi: vaultAbi, functionName, args: [BigInt(positionId)] }));

  assert.equal((await trade(alice)).error_code, "APPROVAL_NEEDED");
  assert.ok((await permit(alice)).success);
  assert.equal((await permit(alice)).error_code, "TOO_SOON"); // The engine pays the gas
  assert.equal(await node.getTransactionCount({ address: alice.address }), 0);
  passed("a trader without gas can approve USDC");

  // The price moves right after the contract locked the trade in. The trade gets the new one, which nobody knew
  const signed = await signTrade(alice, { isLong: true, margin: 100, leverage: 1000 });
  const pending = api("/api/trade", signed);
  const locked = await until("the trade is locked in", async () => (await positionsOf(alice))[0]);
  assert.equal(locked.entryPrice, 0n);
  assert.equal(await balance(alice.address), 900); // So nobody can back out once the price is known
  setBtcPrice(100_050);
  const opened = await pending;
  assert.ok(opened.success, JSON.stringify(opened));
  assert.equal(opened.entryPrice, 100_050e6);
  const [long] = await positionsOf(alice);
  assert.deepEqual(
    [long.id, long.isLong, long.leverage, long.marginUsdc, long.sizeUsd, long.entryPrice],
    [BigInt(opened.positionId), true, 1000, toUnits(100), toUnits(100_000), toUnits(100_050)]
  );
  const { blockNumber } = await node.getTransactionReceipt({ hash: opened.tx });
  assert.equal(long.entryTime, (await node.getBlock({ blockNumber })).timestamp + 4n);
  assert.equal(await balance(alice.address), 900);
  assert.equal(await vaultRead("totalReservedUsdc"), toUnits(900)); // The most it can win, after the fee
  assert.deepEqual(await vaultRead("checkSolvencyInvariant"), [true, toUnits(1_100), toUnits(1_100)]);
  passed("a trade is locked in first, and gets the price of 4 seconds later");

  assert.equal((await api("/api/trade", signed)).error_code, "ALREADY_USED");
  const tampered = await signTrade(alice, {});
  tampered.leverage = 999n;
  assert.equal((await api("/api/trade", tampered)).error_code, "INVALID_SIGNATURE");
  assert.equal((await trade(alice, { leverage: 1001 })).error_code, "LEVERAGE_TOO_HIGH");
  assert.equal((await trade(alice, { margin: 101 })).error_code, "BET_OUT_OF_LIMITS");
  assert.equal((await trade(alice, { margin: 0.5 })).error_code, "BET_OUT_OF_LIMITS");
  assert.equal((await trade(alice, { market: "DOGE" })).error_code, "MARKET_CLOSED");
  assert.equal((await trade(alice, { signedAt: (await serverTime()) - 100n })).error_code, "CLOCK_OFF");
  assert.equal((await trade(dave, { margin: 60 })).error_code, "NOT_ENOUGH_USDC");
  assert.ok((await permit(bob)).success);
  // 900 of the vault's 1000 USDC is set aside for Alice's trade. A bet of 20 would need 180
  assert.equal((await trade(bob, { margin: 20 })).error_code, "VAULT_FULL");
  assert.equal((await positionsOf(alice)).length, 1);
  passed("used, altered, too large and unaffordable trades are refused, and so are those the vault can't cover");

  await deploy({ ...options, previous: deployment, deposit: "100000" });
  await until("the engine sees the deposit", async () => (await api("/api/settlement")).vault.freeUsdc > 100_000);
  passed("the owner can add money to the vault");

  setBtcPrice(100_100);
  assert.equal((await closeTrade(alice, long.id, bob)).error_code, "INVALID_SIGNATURE");
  const replies = await Promise.all([closeTrade(alice, long.id), closeTrade(alice, long.id)]);
  assert.ok(replies.some((reply) => reply.error_code === "ALREADY_CLOSING"), JSON.stringify(replies));
  const closed = replies.find((reply) => reply.success);
  assert.ok(closed, JSON.stringify(replies));
  assert.equal(closed.exitPrice, 100_100e6);
  const expected = tradeResult({ isLong: true, entryPrice: 100_050, leverage: 1000, marginUsdc: 100 }, 100_100);
  assert.ok(Math.abs(fromUnits(BigInt(closed.pnlUsdc)) - expected.pnlUsdc) < 0.001, `${closed.pnlUsdc} ${expected.pnlUsdc}`);
  assert.ok(Math.abs((await balance(alice.address)) - (900 + expected.paybackUsdc)) < 0.001);
  assert.equal((await positionsOf(alice)).length, 0);
  assert.equal((await closeTrade(alice, long.id)).success, false);
  passed("closing pays back the stake and the win less 10%, and only the trader can close");

  // Bob bets on down, Carol on up. Bob's trade ends at 100,090: a 0.09% move is 90% of the stake at 1000x
  setBtcPrice(100_000);
  assert.ok((await permit(carol)).success);
  const [short, up] = await Promise.all([trade(bob, { isLong: false }), trade(carol, { margin: 10 })]);
  assert.ok(short.success && up.success, JSON.stringify([short, up]));
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  assert.ok(near(liquidationPrice({ isLong: false, entryPrice: 100_000, leverage: 1000 }), 100_090));
  assert.ok(near(maxWinPrice({ isLong: true, entryPrice: 100_000, leverage: 1000 }), 101_000));
  await until("the engine sees the trades", async () => (await api("/api/settlement")).vault.reservedUsdc === 990);
  const positions = await api(`/api/positions/${bob.address}`);
  assert.deepEqual(positions.positions.map((p) => [p.id, p.isLong, p.entryPrice]), [[short.positionId, false, 100_000e6]]);

  setBtcPrice(100_080);
  await sleep(4000);
  assert.deepEqual([(await positionsOf(bob)).length, (await positionsOf(carol)).length], [1, 1]);
  setBtcPrice(100_095);
  await until("Bob's trade ends", async () => (await positionsOf(bob)).length === 0);
  assert.equal(await balance(bob.address), 900);
  assert.equal(await balance(engineAccount.address), 5); // What was left of the stake pays for ending the trade
  assert.equal((await positionsOf(carol)).length, 1);
  passed("the engine ends a trade that lost 90% of its stake, and only then");

  setBtcPrice(101_000);
  await until("Carol is paid", async () => (await positionsOf(carol)).length === 0);
  assert.equal(await balance(carol.address), 1_090); // The stake, and 10 times it less the 10% fee
  passed("the engine pays out a trade that won the most it can: 10 times its stake");

  // Without the engine's website: Alice asks the contract to close, and the engine does it
  const [second, third] = await Promise.all([trade(alice, { margin: 20, leverage: 10 }), trade(bob, { margin: 10, leverage: 10 })]);
  assert.ok(second.success && third.success, JSON.stringify([second, third]));
  await sendFrom(alice, "requestClose", second.positionId);
  await until("the engine closes Alice's trade", async () => (await positionsOf(alice)).length === 0);
  passed("a trade whose trader asks the contract to close it is closed by the engine");

  const withdraw = async (trader, to, amount, signer = trader) => {
    const nonce = `0x${randomBytes(32).toString("hex")}`;
    const message = { from: trader.address, to, value: toUnits(amount), validAfter: 0n, validBefore: (await serverTime()) + 3600n, nonce };
    const signature = await signer.signTypedData({ domain: usdcDomain(config), types: WITHDRAW_TYPES, primaryType: "TransferWithAuthorization", message });
    const request = { from: message.from, to, value: message.value, valid_before: message.validBefore, nonce, signature };
    return { ...(await api("/api/settlement/withdraw", request)), request };
  };
  assert.equal((await withdraw(bob, elsewhere, 950)).error_code, "NOT_ENOUGH_USDC");
  assert.equal((await withdraw(bob, elsewhere, 50, alice)).error_code, "INVALID_SIGNATURE");
  assert.equal((await withdraw(bob, vault, 50)).error_code, "MALFORMED");
  const withdrawal = await withdraw(bob, elsewhere, 50);
  assert.ok(withdrawal.success, withdrawal.error);
  assert.deepEqual([await balance(elsewhere), await balance(bob.address)], [50, 840]);
  assert.equal(await node.getTransactionCount({ address: bob.address }), 0);
  assert.equal((await api("/api/settlement/withdraw", withdrawal.request)).error_code, "TOO_SOON");
  passed("a trader can withdraw without gas");

  // Before the market closes, so that a trade is there for later
  const openAgain = async () => {
    await deploy({ ...options, previous: deployment });
    await until("the market opens", async () => (await api("/api/settlement")).config.markets.BTC.isActive);
    const again = await trade(carol, { margin: 10, leverage: 10 });
    assert.ok(again.success, JSON.stringify(again));
    return again;
  };

  // Traders have won 35 USDC net so far. With a limit of 1, the market takes no new trades
  await deploy({ ...options, config: { ...options.config, markets: { BTC: { ...BTC, maxNetPayoutUsd: 1 } } }, previous: deployment });
  await until("the market closes", async () => (await api("/api/settlement")).config.markets.BTC.isActive === false);
  assert.equal((await trade(dave, { margin: 1 })).error_code, "MARKET_CLOSED");
  passed("a market stops taking trades once traders have won its limit");

  assert.equal((await fetch(`${ENGINE}/health`)).status, 200);
  // The price service stops. New trades do too, and a trade that asks to close gets the price of its second later
  const port = Number(new URL(priceService.url).port);
  const fourth = await openAgain();
  priceService.stop();
  await sleep(1500);
  const closing = closeTrade(carol, fourth.positionId);
  await until("trading stops without prices", async () => (await api("/api/settlement")).pricesAreFresh === false);
  assert.equal((await fetch(`${ENGINE}/health`)).status, 503);
  priceService = await startPrices(port);
  await closing; // Its trader may have been told to look again later
  await until("Carol's trade is settled", async () => (await positionsOf(carol)).length === 0);
  await until("trading goes on", async () => (await api("/api/settlement")).pricesAreFresh);
  passed("without prices nothing trades, and what was locked in is settled when they are back");

  // More than 10 seconds after the withdrawal
  assert.equal((await api("/api/settlement/withdraw", withdrawal.request)).error_code, "NOT_DONE");
  assert.equal(await balance(elsewhere), 50);
  passed("a withdrawal can't be carried out a second time");

  await stopEngine(engine);
  assert.match(engine.output, /Stopped/);
  passed("the engine shuts down cleanly");

  // Bob's trade is still open, and the engine is gone. He asks to close, and may do it himself 5 minutes later
  await sendFrom(bob, "requestClose", third.positionId);
  await assert.rejects(sendFrom(bob, "forceClose", third.positionId));
  await node.increaseTime({ seconds: 305 });
  await node.mine({ blocks: 1 });
  await sendFrom(bob, "forceClose", third.positionId);
  assert.equal((await positionsOf(bob)).length, 0);
  assert.equal(await balance(bob.address), 850); // The price didn't move
  const send = {
    from: bob.address, to: elsewhere, value: toUnits(5), validAfter: 0n, validBefore: 2n ** 40n,
    nonce: `0x${randomBytes(32).toString("hex")}`,
  };
  const { r, s, yParity } = parseSignature(
    await bob.signTypedData({ domain: usdcDomain(config), types: WITHDRAW_TYPES, primaryType: "TransferWithAuthorization", message: send })
  );
  const transfer = {
    address: usdc, abi: usdcAbi, functionName: "transferWithAuthorization",
    args: [send.from, send.to, send.value, send.validAfter, send.validBefore, send.nonce, 27 + yParity, r, s],
  };
  await run(await walletOf(bob).writeContract(transfer));
  assert.equal(await balance(elsewhere), 55);
  await assert.rejects(walletOf(bob).writeContract(transfer));
  assert.equal((await vaultRead("checkSolvencyInvariant"))[0], true);
  passed("without the engine, a trader can still close a trade and withdraw, but not twice");

  // The engine comes back after its traders asked to close: it gets their prices from the price service's history
  engine = await startEngine();
  const fifth = await trade(alice, { margin: 10, leverage: 10 });
  assert.ok(fifth.success, JSON.stringify(fifth));
  await stopEngine(engine);
  setBtcPrice(101_000);
  await sleep(1200);
  await sendFrom(alice, "requestClose", fifth.positionId);
  const { exitTime } = (await positionsOf(alice))[0];
  await until("the second has passed", async () => (await clock()) > Number(exitTime) + 1);
  setBtcPrice(50_000);
  await sleep(1500);
  engine = await startEngine();
  await until("the engine closes it", async () => (await positionsOf(alice)).length === 0);
  await until("the engine knows that it did", async () => (await api("/api/settlement")).queued === 0);
  const [event] = await node.getContractEvents({ address: vault, abi: vaultAbi, eventName: "PositionClosed", args: { positionId: BigInt(fifth.positionId) }, fromBlock: 0n });
  assert.equal(event.args.exitPrice, toUnits(101_000));
  passed("after the engine was away, a trade still closes at the price of the second it was locked in for");

  // Another vault is to take this one's place. It has to wait for the trades that are open
  const sixth = await trade(alice, { margin: 10, leverage: 10 });
  assert.ok(sixth.success, JSON.stringify(sixth));
  const replace = () => retire({ config: options.config, previous: deployment, artifact: options.artifact, account: owner, log: () => {} });
  const [ownersBefore, inVault] = [await balance(owner.address), fromUnits(await vaultRead("totalVaultLiquidityUsdc"))];
  await assert.rejects(replace(), /bets of 10 USDC are still open/);
  const back = (await balance(owner.address)) - ownersBefore;
  // The most that Alice can win stays there. Shares are rounded, to a millionth of a dollar or two
  assert.ok(Math.abs(back - (inVault - 90)) < 0.00001, `${back} of ${inVault}`);
  await until("the market closes", async () => (await api("/api/settlement")).config.markets.BTC.isActive === false);
  assert.equal((await trade(dave, { margin: 1 })).error_code, "MARKET_CLOSED");
  assert.ok((await closeTrade(alice, sixth.positionId)).success);
  assert.deepEqual(await replace(), []);
  assert.deepEqual(await vaultRead("checkSolvencyInvariant"), [true, 0n, 0n]);
  assert.deepEqual(await replace(), []); // Nothing is left to do
  passed("a vault that is replaced takes no new trades, waits for the open ones, and gives the owner's money back");

  anvil.kill();
  await until("trading stops", async () => (await api("/api/settlement")).pricesAreFresh === false, 30);
  assert.equal((await trade(dave, { margin: 1, signedAt: 0n })).success, false);
  assert.equal((await fetch(`${ENGINE}/health`)).status, 503);
  await stopEngine(engine);
  passed("the engine stops trading when it can't reach the chain, and its health check fails");
}

function passed(what) {
  console.log(`✓ ${what}`);
}

let failed = false;
try {
  await main();
  console.log("\nTrading works from end to end");
} catch (error) {
  failed = true;
  console.error("\n✗", error);
  for (const p of processes) if (p.output) console.error(`\n--- ${p.spawnfile} ---\n${p.output.slice(-3000)}`);
} finally {
  for (const p of processes) p.kill();
  fs.rmSync(temp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
