// Deploys the vault and its launchpad to Ink, or updates what is already there.
//
//   npm run contract:build                   Compile the contracts
//   npm run deploy:testnet                   Deploy it. Later: apply changes made in contracts/deploy-config.json
//   npm run deploy:testnet -- --deposit 90   Also put 90 USDC into the vault. Each open trade keeps 9 times its bet
//                                            there, so 90 USDC lets $10 of bets be open at once
//   npm run deploy:testnet -- --new          Replace the vault, for example after changing the contract. It closes the old one, and
//                                            takes your money out of it. While trades are open there, it stops: run it again later
//   npm run deploy:testnet -- --check        Only compare the settings with the chain. Needs no key, sends nothing
//   npm run deploy:mainnet                   The same check for mainnet
//   npm run deploy:mainnet -- --real-money   Really deploy to mainnet, or change what is there
//
// Alvion signs the prices itself (scripts/prices.mjs). contracts/AlvionPriceVerifier.sol checks them, and compares them
// with the market's guard: one of Chainlink's free price feeds on Ink. Those on Ink Sepolia can be a day old, so there it
// only checks the signature. To replace a stolen price key, run the command with the new key's address in PRICES_SIGNER_ADDRESS.
//
// The testnet key is made on the first run and kept in .ink-testnet.key, which git ignores.
// Mainnet has real money: it needs DEPLOYER_PRIVATE_KEY and the addresses of two other keys: SEQUENCER_ADDRESS for the
// engine and PRICES_SIGNER_ADDRESS for the price service.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  createPublicClient, createWalletClient, defineChain, domainSeparator, encodeDeployData, formatEther, formatUnits,
  getAddress, http, isAddressEqual, keccak256, parseAbi, parseUnits, stringToHex, zeroAddress,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { feedIdOf } from "./prices.mjs";
import { followPrices } from "./quotes.mjs";

// As in contracts/AlvionPerpVault.sol
const MAX_LEVERAGE = 1000;
const MAX_PAYOUT_MULTIPLE = 9; // A trade can win 9 times its stake, so the vault sets that much aside for it
const VAULT_DOMAIN = { name: "Alvion Perpetuals", version: "4" };
const GUARD_ABI = parseAbi([
  "function description() view returns (string)",
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80, int256 answer, uint256, uint256 updatedAt, uint80)",
]);
// As in contracts/AlvionPriceVerifier.sol
const MAX_GUARD_AGE = 2 * 3600;
const MAX_DIFFERENCE = 0.01;
const LAUNCHPAD_ABI = parseAbi([
  "function paused() view returns (bool)",
  "function setPaused(bool paused)",
  "function coinCount() view returns (uint256)",
]);
const USDC_ABI = parseAbi([
  "function decimals() view returns (uint8)",
  "function DOMAIN_SEPARATOR() view returns (bytes32)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address, address) view returns (uint256)",
  "function approve(address, uint256) returns (bool)",
]);

const INK_MAINNET = 57073;
const usd = (value) => parseUnits(String(value), 6);

async function connect({ config, account }) {
  const chain = defineChain({
    id: config.chainId,
    name: config.name,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [config.rpcUrl] } },
  });
  const client = createPublicClient({ chain, transport: http(), pollingInterval: 1000 });
  const wallet = createWalletClient({ account, chain, transport: http() });

  const confirm = async (hash) => {
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`Transaction ${hash} failed`);
    return receipt;
  };
  const write = async (contract, functionName, args) => {
    const { request } = await client.simulateContract({ ...contract, functionName, args, account });
    return confirm(await wallet.writeContract(request));
  };

  if ((await client.getChainId()) !== config.chainId) throw new Error(`${config.rpcUrl} is not chain ${config.chainId}`);
  return { client, wallet, confirm, write };
}

/** This script, the engine and the website only know the current version of the vault. */
async function isCurrentVersion({ client, config, vault }) {
  const domain = { ...VAULT_DOMAIN, chainId: config.chainId, verifyingContract: vault.address };
  const separator = await client.readContract({ ...vault, functionName: "DOMAIN_SEPARATOR" }).catch(() => null);
  return separator === domainSeparator({ domain });
}

/**
 * Closes a vault that a new one will replace: no new trades or coins there, and its money back in the owner's wallet. Stops while
 * trades are open, because the website and the engine would lose sight of them. Safe to run again.
 * Returns the launchpads whose coins people may still have, for the new deployment.
 */
export async function retire({ config, previous, artifact, account, log = console.log }) {
  const { client, write } = await connect({ config, account });
  const vault = { address: previous.vault, abi: artifact.abi };
  const read = (functionName, args = []) => client.readContract({ ...vault, functionName, args });
  if (!(await isCurrentVersion({ client, config, vault }))) {
    throw new Error(`The vault ${vault.address} is of a version that this script doesn't know. Close it with the version that deployed it`);
  }

  for (const symbol of previous.markets) {
    const key = stringToHex(symbol, { size: 32 });
    const m = named(vault.abi, "markets", await read("markets", [key]));
    if (m.isActive) await write(vault, "configureMarket", [key, m.feedId, m.maxLeverage, m.maxMarginUsdc, m.maxNetPayoutUsdc, false]);
  }
  const launchpad = previous.launchpad && { address: previous.launchpad, abi: LAUNCHPAD_ABI };
  if (launchpad && !(await client.readContract({ ...launchpad, functionName: "paused" }))) await write(launchpad, "setPaused", [true]);
  log(`Old vault: ${vault.address}. It takes no new trades any more`);

  // What is set aside for open trades has to stay
  const [liquidity, reserved, shares, allShares] = await Promise.all([
    read("totalVaultLiquidityUsdc"), read("totalReservedUsdc"), read("lpShares", [account.address]), read("totalVaultShares"),
  ]);
  const freeShares = liquidity === 0n ? 0n : ((liquidity - reserved) * allShares) / liquidity;
  const mine = shares < freeShares ? shares : freeShares;
  if (mine > 0n) {
    await write(vault, "withdrawLiquidity", [mine]);
    log(`  ${formatUnits((mine * liquidity) / allShares, 6)} USDC from it is back in your wallet. Put it into the new one with --deposit`);
  }
  const bets = await read("totalLockedMarginUsdc");
  if (bets > 0n) {
    throw new Error(`Trades with bets of ${formatUnits(bets, 6)} USDC are still open there. Keep the prices, the engine and the site running until they have ended, then run this again`);
  }

  const hasCoins = launchpad && (await client.readContract({ ...launchpad, functionName: "coinCount" })) > 0n;
  return [...(hasCoins ? [previous.launchpad] : []), ...(previous.oldLaunchpads ?? [])];
}

/**
 * Makes the chain match `config`. Safe to run again: it only sends the transactions that are missing.
 * `onDeployed` receives the deployment before the markets are set up, so that a failure later loses nothing.
 * Without `launchpadArtifact` there will be no launchpad. `oldLaunchpads` come from `retire`.
 */
export async function deploy({ network, config, artifact, verifierArtifact, launchpadArtifact, account, sequencer, pricesSigner, previous, oldLaunchpads = [], deposit, onDeployed, log = console.log }) {
  const { client, wallet, confirm, write } = await connect({ config, account });
  const usdc = { address: config.usdcContract, abi: USDC_ABI };
  await checkUsdc(client, usdc, config);
  checkLimits(config);
  if (!previous) await checkGuards(client, config); // Later only new ones: a stolen key must be replaceable at any time

  // Each run needs about 10M gas at most. Ask for more, in case the price rises
  const balance = await client.getBalance({ address: account.address });
  const needed = neededWei(await client.getGasPrice());
  log(`Deployer: ${account.address} with ${formatEther(balance)} ETH`);
  if (balance < needed) {
    throw new Error(`Send at least ${formatEther(needed)} ETH on ${config.name} to ${account.address}, then run this again`);
  }

  let deployment = previous;
  if (deployment) {
    log(`Vault: ${deployment.vault} (already deployed)`);
    if (!(await isCurrentVersion({ client, config, vault: { address: deployment.vault, abi: artifact.abi } }))) {
      throw new Error("That vault is an older version, which the engine and the website can't use. Deploy a new one with --new");
    }
    if (deployment.codeHash !== keccak256(artifact.bytecode)) {
      log("  Note: the contract has changed since then. Use --new to deploy the current version");
    }
  } else {
    if (!pricesSigner) throw new Error("Which key signs the prices?");
    const { contractAddress } = await confirm(
      await wallet.deployContract({ abi: verifierArtifact.abi, bytecode: verifierArtifact.bytecode, args: [pricesSigner] })
    );
    const verifier = getAddress(contractAddress);
    const args = [config.usdcContract, verifier, sequencer];
    const hash = await wallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode, args });
    const receipt = await confirm(hash);
    deployment = {
      network,
      chainName: config.name,
      chainId: config.chainId,
      rpcUrl: config.rpcUrl,
      explorerUrl: config.explorer,
      vault: getAddress(receipt.contractAddress),
      usdc: config.usdcContract,
      verifier,
      oldLaunchpads,
      pricesUrl: config.pricesUrl,
      markets: Object.keys(config.markets),
      owner: account.address,
      txHash: hash,
      blockNumber: Number(receipt.blockNumber),
      deployedAt: new Date().toISOString(),
      codeHash: keccak256(artifact.bytecode),
    };
    onDeployed?.(deployment);
    log(`Vault: ${deployment.vault} (new, ${receipt.gasUsed} gas)`);
  }

  const vault = { address: deployment.vault, abi: artifact.abi };
  const read = (functionName, args = []) => client.readContract({ ...vault, functionName, args });

  const owner = await read("owner");
  if (!isAddressEqual(owner, account.address)) throw new Error(`Only the vault's owner, ${owner}, can change it`);
  if (!isAddressEqual(await read("sequencer"), sequencer)) await write(vault, "setSequencer", [sequencer]);
  log(`Engine: ${sequencer}`);

  const verifier = { address: await read("verifier"), abi: verifierArtifact.abi };
  const signer = await client.readContract({ ...verifier, functionName: "signer" });
  if (pricesSigner && !isAddressEqual(signer, pricesSigner)) await write(verifier, "setSigner", [pricesSigner]);
  log(`Prices: signed by ${pricesSigner ?? signer}, checked by ${verifier.address}`);
  for (const [symbol, { guard = zeroAddress }] of Object.entries(config.markets)) {
    const [exists, current] = await client.readContract({ ...verifier, functionName: "feeds", args: [feedIdOf(symbol)] });
    if (!exists) {
      if (previous) await checkGuards(client, { ...config, markets: { [symbol]: config.markets[symbol] } });
      await write(verifier, "addFeed", [feedIdOf(symbol), guard]);
    } else if (!isAddressEqual(current, guard)) throw new Error(`${symbol} has the guard ${current}, which can't change. Deploy a new vault with --new`);
  }

  for (const [symbol, market] of Object.entries(config.markets)) await setUpMarket({ symbol, market, read, write, vault, log });
  deployment = { ...deployment, markets: Object.keys(config.markets) };
  onDeployed?.(deployment);

  // Alvion's fees from coins go to whoever deploys it, until they call setFeeReceiver
  if (launchpadArtifact && !deployment.launchpad) {
    const { contractAddress } = await confirm(
      await wallet.deployContract({ abi: launchpadArtifact.abi, bytecode: launchpadArtifact.bytecode, args: [config.usdcContract, vault.address] })
    );
    deployment = { ...deployment, launchpad: getAddress(contractAddress) };
    onDeployed?.(deployment);
  }
  if (deployment.launchpad) {
    const isPaused = await client.readContract({ address: deployment.launchpad, abi: LAUNCHPAD_ABI, functionName: "paused" });
    log(`Launchpad: ${deployment.launchpad}${isPaused ? " (paused, so it takes no new coins)" : ""}`);
  }

  if (deposit) {
    const amount = usd(deposit);
    const held = await client.readContract({ ...usdc, functionName: "balanceOf", args: [account.address] });
    if (held < amount) throw new Error(`${account.address} has ${formatUnits(held, 6)} USDC, not ${deposit}`);
    const allowed = await client.readContract({ ...usdc, functionName: "allowance", args: [account.address, vault.address] });
    if (allowed < amount) await write(usdc, "approve", [vault.address, amount]);
    await write(vault, "depositLiquidity", [amount]);
    log(`Deposited ${deposit} USDC`);
  }
  const liquidity = await read("totalVaultLiquidityUsdc");
  log(`Vault liquidity: ${formatUnits(liquidity, 6)} USDC`);
  const largest = Math.max(...Object.values(config.markets).map((market) => market.maxBetUsd));
  const trades = liquidity / usd(largest * MAX_PAYOUT_MULTIPLE);
  log(trades > 0n
    ? `  Each trade sets ${MAX_PAYOUT_MULTIPLE} times its bet aside, so ${trades} bets of $${largest} can be open at once`
    : `  Each trade sets ${MAX_PAYOUT_MULTIPLE} times its bet aside. Add at least ${largest * MAX_PAYOUT_MULTIPLE} USDC with --deposit, or nobody can bet $${largest}`);
  return deployment;
}

/** Compares the settings with the chain. Only reads, so it needs no key and costs nothing. */
export async function check({ config, artifact, verifierArtifact, launchpadArtifact, log = console.log }) {
  const client = createPublicClient({ transport: http(config.rpcUrl) });
  if ((await client.getChainId()) !== config.chainId) throw new Error(`${config.rpcUrl} is not chain ${config.chainId}`);
  await checkUsdc(client, { address: config.usdcContract, abi: USDC_ABI }, config);
  log(`✓ ${config.usdcContract} is Circle's USDC`);
  checkLimits(config);

  const guards = await checkGuards(client, config);
  const symbols = Object.keys(config.markets);
  const { priceOf, problemOf, stop } = await followPrices({ symbols, log });
  stop();
  for (const [symbol, market] of Object.entries(config.markets)) {
    const price = priceOf(symbol);
    if (!price) throw new Error(`${symbol} has no price: ${problemOf(symbol)}`);
    const guard = guards[symbol];
    const difference = guard && Math.abs(price / guard - 1);
    if (difference > MAX_DIFFERENCE) throw new Error(`${symbol} is at $${price}, but its guard says $${guard}`);
    const compared = guard ? `${(difference * 100).toFixed(2)}% from its guard` : "without a guard";
    log(`✓ ${symbol.padEnd(5)} $${price}, ${compared}, ${describe(market)}`);
  }

  const owner = "0x000000000000000000000000000000000000dEaD"; // Any address will do for an estimate
  const data = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode, args: [config.usdcContract, owner, owner] });
  const verifierData = encodeDeployData({ abi: verifierArtifact.abi, bytecode: verifierArtifact.bytecode, args: [owner] });
  const launchpadData = encodeDeployData({ abi: launchpadArtifact.abi, bytecode: launchpadArtifact.bytecode, args: [config.usdcContract, owner] });
  const [gasPrice, ...gas] = await Promise.all([
    client.getGasPrice(), ...[data, verifierData, launchpadData].map((data) => client.estimateGas({ account: owner, data })),
  ]);
  const total = gas.reduce((sum, amount) => sum + amount, 0n);
  log(`✓ Deploying takes ${total} gas. Have at least ${formatEther(neededWei(gasPrice))} ETH ready for it and the setup`);
}

/** The website lets traders approve USDC by signature, which only works if the token is the one we expect. */
async function checkUsdc(client, usdc, config) {
  const domain = { name: "USDC", version: "2", chainId: config.chainId, verifyingContract: usdc.address };
  const [decimals, separator] = await Promise.all([
    client.readContract({ ...usdc, functionName: "decimals" }),
    client.readContract({ ...usdc, functionName: "DOMAIN_SEPARATOR" }),
  ]);
  if (decimals !== 6 || separator !== domainSeparator({ domain })) throw new Error(`${usdc.address} is not Circle's USDC`);
}

/** Every guard must be the right coin's and have a recent price. Returns the prices. Mainnet needs a guard everywhere. */
async function checkGuards(client, config) {
  const prices = {};
  const now = Number((await client.getBlock()).timestamp);
  for (const [symbol, { guard }] of Object.entries(config.markets)) {
    if (!guard) {
      if (config.chainId === INK_MAINNET) throw new Error(`${symbol} has no guard. With real money every market needs one`);
      continue;
    }
    const read = (functionName) => client.readContract({ address: guard, abi: GUARD_ABI, functionName });
    const [description, decimals, [, answer, , updatedAt]] = await Promise.all([read("description"), read("decimals"), read("latestRoundData")]);
    if (description !== `${symbol} / USD`) throw new Error(`The guard of ${symbol} is for ${description}. Correct contracts/deploy-config.json`);
    if (now - Number(updatedAt) > MAX_GUARD_AGE) throw new Error(`The guard of ${symbol} has had no new price for ${now - Number(updatedAt)} seconds`);
    prices[symbol] = Number(formatUnits(answer, decimals));
  }
  return prices;
}

/** The limits in contracts/deploy-config.json, checked before anything is sent. */
function checkLimits(config) {
  for (const [symbol, market] of Object.entries(config.markets)) {
    const wrong = (what) => { throw new Error(`${symbol}: ${what}. Correct contracts/deploy-config.json`); };
    if (!Number.isInteger(market.maxLeverage) || market.maxLeverage < 1 || market.maxLeverage > MAX_LEVERAGE) {
      wrong(`maxLeverage must be a whole number from 1 to ${MAX_LEVERAGE}`);
    }
    if (!(market.maxBetUsd >= 1)) wrong("maxBetUsd must be at least 1");
    if (!(market.maxNetPayoutUsd >= 0)) wrong("maxNetPayoutUsd must be 0 or more");
  }
}

const describe = (market) =>
  `up to ${market.maxLeverage}x, bets up to $${market.maxBetUsd}, closes after traders win $${market.maxNetPayoutUsd} net`;

async function setUpMarket({ symbol, market, read, write, vault, log }) {
  const key = stringToHex(symbol, { size: 32 });
  const isActive = market.active ?? true;
  const limits = [BigInt(market.maxLeverage), usd(market.maxBetUsd), usd(market.maxNetPayoutUsd)];

  const state = named(vault.abi, "markets", await read("markets", [key]));
  const isNew = state.maxLeverage === 0n;
  const feedId = feedIdOf(symbol);
  if (!isNew && state.feedId.toLowerCase() !== feedId) {
    throw new Error(`${symbol} gets its price from ${state.feedId}, which can't change. Deploy a new vault with --new`);
  }
  const isUpToDate = !isNew && state.isActive === isActive && state.maxLeverage === limits[0]
    && state.maxMarginUsdc === limits[1] && state.maxNetPayoutUsdc === limits[2];
  if (!isUpToDate) await write(vault, "configureMarket", [key, feedId, ...limits, isActive]);

  log(`  ${symbol.padEnd(5)} ${describe(market)}${isActive ? "" : " (closed)"}`);
}

/** viem returns the fields of a public mapping as a list. This gives them their names back. */
function named(abi, functionName, values) {
  const { outputs } = abi.find((item) => item.type === "function" && item.name === functionName);
  return Object.fromEntries(outputs.map((output, i) => [output.name, values[i]]));
}

/** Twice what a deployment needs, and never less than 0.0002 ETH: Ink also charges for Ethereum's fees, which vary. */
const neededWei = (gasPrice) => {
  const wei = gasPrice * 20_000_000n;
  const least = 200_000_000_000_000n;
  return wei > least ? wei : least;
};

// ==========================================
// COMMAND LINE
// ==========================================

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const readJson = (file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
  const { values: flags, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      deposit: { type: "string" },
      new: { type: "boolean", default: false },
      check: { type: "boolean", default: false },
      "real-money": { type: "boolean", default: false },
    },
  });
  const [network] = positionals;
  const config = readJson("contracts/deploy-config.json").networks[network];
  if (!config?.markets) throw new Error("Which network? ink-testnet or ink-mainnet");

  const isTestnet = network.endsWith("-testnet");
  const artifact = readJson("artifacts/AlvionPerpVault.json");
  const verifierArtifact = readJson("artifacts/AlvionPriceVerifier.json");
  const launchpadArtifact = readJson("artifacts/AlvionLaunchpad.json");
  if (flags.check || (!isTestnet && !flags["real-money"])) {
    console.log(`${config.name}: checking the settings. Nothing is sent`);
    await check({ config, artifact, verifierArtifact, launchpadArtifact });
    if (!isTestnet) console.log("Add --real-money to deploy. The contracts have not been audited");
    return;
  }

  const account = privateKeyToAccount(deployerKey(root, network, isTestnet));
  const sequencer = process.env.SEQUENCER_ADDRESS ?? (isTestnet ? account.address : undefined);
  if (!sequencer) throw new Error("Set SEQUENCER_ADDRESS to the engine's wallet. It should not be the owner's");
  if (!isTestnet && isAddressEqual(sequencer, account.address)) {
    throw new Error("On mainnet the engine needs its own wallet. Its key is on a server, and the owner's controls the vault");
  }

  // Whoever has this key can sign false prices, so nothing else should be possible with it. Later runs may leave it out
  const pricesSigner = process.env.PRICES_SIGNER_ADDRESS ?? (isTestnet ? account.address : undefined);
  if (!isTestnet && pricesSigner && [account.address, sequencer].some((other) => isAddressEqual(other, pricesSigner))) {
    throw new Error("On mainnet the price service needs a key of its own, not the owner's or the engine's");
  }

  const file = path.join("deployments", `${network}.json`);
  const save = (deployment) => fs.writeFileSync(path.join(root, file), JSON.stringify(deployment, null, 2) + "\n");
  const exists = fs.existsSync(path.join(root, file));
  if (!pricesSigner && (!exists || flags.new)) throw new Error("Set PRICES_SIGNER_ADDRESS to the address of the key that signs the prices");

  console.log(config.name + (isTestnet ? "" : ": REAL MONEY, and these contracts have not been audited"));
  const isReplacing = exists && flags.new;
  let oldLaunchpads;
  if (isReplacing) {
    oldLaunchpads = await retire({ config, previous: readJson(file), artifact, account });
    fs.copyFileSync(path.join(root, file), path.join(root, "deployments", `${network}-${Date.now()}.json`));
  }
  await deploy({
    network,
    config,
    artifact,
    verifierArtifact,
    launchpadArtifact,
    account,
    sequencer,
    pricesSigner,
    previous: exists && !flags.new ? readJson(file) : undefined,
    oldLaunchpads,
    deposit: flags.deposit,
    onDeployed: save,
  });
  console.log(`Saved ${file}. Start the prices with npm run prices:${isTestnet ? "testnet" : "mainnet"}, then the engine with npm run engine`);
}

function deployerKey(root, network, isTestnet) {
  const fromEnv = process.env.DEPLOYER_PRIVATE_KEY;
  if (fromEnv) return fromEnv.startsWith("0x") ? fromEnv : `0x${fromEnv}`;
  if (!isTestnet) throw new Error("Set DEPLOYER_PRIVATE_KEY");
  const file = path.join(root, `.${network}.key`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, generatePrivateKey(), { mode: 0o600 });
  return fs.readFileSync(file, "utf8").trim();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`\n${error.shortMessage ?? error.message}`);
    process.exit(1);
  });
}
