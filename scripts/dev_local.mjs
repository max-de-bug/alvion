// Runs Alvion on a local chain with test money, for development. Nothing in it is real.
//
//   npm run dev:local
//
// It starts a new chain that works like Ink, deploys the vault and the launchpad there with the testnet's markets from
// contracts/deploy-config.json, and starts the engine and the site. Prices follow the real ones. To get test money,
// paste a wallet address into the terminal. Each start is a new, empty chain. Ctrl+C stops everything.
//
// Needs Foundry (anvil and forge), Rust and Node 22.18 or newer. On NixOS: nix-shell -p nodejs_22 cargo rustc gcc foundry
// ENGINE_BIN may point to an engine that is already built. PORT sets the site's port.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { getAddress, isAddress, parseEther } from "viem";
import { deploy } from "./deploy_ink.mjs";
import { account, engineBinary, privateKey, root, startLocalChain } from "./local_chain.mjs";
import { servePrices } from "./prices.mjs";
import { followPrices } from "./quotes.mjs";

const ENGINE_PORT = process.env.ENGINE_PORT ?? "8080"; // The engine reads the same setting
const ENGINE_URL = `http://127.0.0.1:${ENGINE_PORT}`;
const VAULT_USDC = 100_000;
const GIFT_USDC = 10_000;
const GIFT_ETH = "1";
// Only if there are no real prices at the start
const FALLBACK_PRICES = { BTC: 100_000, ETH: 3_000, SOL: 150, AVAX: 25 };
// The site's routine requests: several every second
const ROUTINE = /^\s*(GET|POST) \/api\/\S* 200 in /;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
const children = [];
let temp;
let stopping = false;

/** Starts a process in a group of its own: Ctrl+C reaches only this script, which stops them in the right order. */
function start(name, command, args, options = {}) {
  const child = spawn(command, args, { cwd: root, detached: true, stdio: ["ignore", "pipe", "pipe"], ...options });
  child.recent = [];
  for (const stream of [child.stdout, child.stderr]) {
    readline.createInterface({ input: stream }).on("line", (line) => {
      child.recent = [...child.recent.slice(-50), line];
      if (!ROUTINE.test(line)) console.log(`[${name}] ${line}`);
    });
  }
  child.on("error", (error) => fail(`${name} could not start: ${error.message}`));
  child.on("exit", (code, signal) => fail(`${name} stopped (${signal ?? `exit code ${code}`})`));
  children.push(child);
  return child;
}

const isRunning = (child) => child.pid !== undefined && child.exitCode === null && child.signalCode === null;
const signal = (child, name) => {
  try {
    process.kill(-child.pid, name); // The whole group: the site has processes of its own
  } catch {
    // Already gone
  }
};

/** The site first and the chain last, so that the engine can still settle what it has matched. */
async function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const child of [...children].reverse().filter(isRunning)) {
    const exited = new Promise((resolve) => child.once("exit", () => resolve(true)));
    signal(child, "SIGTERM");
    if (!(await Promise.race([exited, sleep(15_000)]))) signal(child, "SIGKILL");
  }
  if (temp) fs.rmSync(temp, { recursive: true, force: true });
  process.exit(code);
}

function fail(message) {
  if (stopping) return;
  console.error(`\n✗ ${message}`);
  void stop(1);
}

process.on("exit", () => children.filter(isRunning).forEach((child) => signal(child, "SIGKILL")));

function need(tool) {
  try {
    execFileSync(tool, ["--version"], { stdio: "ignore" });
  } catch {
    throw new Error(`${tool} is missing. On NixOS, start a shell that has it: nix-shell -p nodejs_22 cargo rustc gcc foundry`);
  }
}

const isInUse = (port) =>
  new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => resolve(!socket.destroy())).once("error", () => resolve(false));
  });

async function waitFor(what, check, seconds) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end && !stopping; await sleep(250)) {
    const result = await Promise.resolve().then(check).catch(() => null);
    if (result) return result;
  }
  throw new Error(`${what} did not start within ${seconds} seconds`);
}

let queue = Promise.resolve();
/** Gifts are sent from the same account, so one transaction has to wait for the other. */
function inTurn(task) {
  const result = queue.then(task);
  queue = result.catch(() => {});
  return result;
}

async function give(local, text) {
  if (!isAddress(text)) return console.log("That is not a wallet address. It starts with 0x and has 42 characters.");
  const address = getAddress(text);
  await inTurn(() => local.mint(address, GIFT_USDC));
  await local.node.setBalance({ address, value: parseEther(GIFT_ETH) });
  console.log(`✓ ${address} got ${GIFT_USDC.toLocaleString("en-US")} test USDC, and has ${GIFT_ETH} test ETH for gas`);
}

async function main() {
  for (const tool of ["anvil", "forge", ...(process.env.ENGINE_BIN ? [] : ["cargo"])]) need(tool);
  const next = path.join(root, "node_modules/.bin/next");
  if (!fs.existsSync(next)) throw new Error("The site's packages are missing. Run npm ci first");
  if (await isInUse(ENGINE_PORT)) throw new Error(`Port ${ENGINE_PORT} is in use. Stop the engine that runs there first`);
  const engineBin = engineBinary();

  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(name, () => {
      if (stopping) {
        children.filter(isRunning).forEach((child) => signal(child, "SIGKILL")); // Pressed again: don't wait
        process.exit(1);
      }
      console.log("\nStopping...");
      void stop(0);
    });
  }
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "alvion-local-"));

  console.log("Starting a local chain...");
  const local = await startLocalChain({ start: (command, args) => start("chain", command, args) });
  const { markets } = readJson("contracts/deploy-config.json").networks["ink-testnet"];
  const symbols = Object.keys(markets);
  const { priceOf, problemOf } = await followPrices({ symbols });
  const isOffline = !symbols.some(priceOf);
  if (isOffline) console.log("Prices stand still at made-up values. Start this again to follow the real ones");
  const pricesAccount = account(2);
  const { url: pricesUrl } = await servePrices({
    symbols, priceOf: isOffline ? (symbol) => FALLBACK_PRICES[symbol] : priceOf, problemOf,
    privateKey: privateKey(pricesAccount), clock: local.clock,
  });

  const [owner, engineAccount] = [account(0), account(1)];
  await local.mint(owner.address, VAULT_USDC);
  const file = path.join(temp, "local.json");
  const { vault } = await deploy({
    network: "local",
    config: {
      name: "Local test chain", chainId: local.chain.id, rpcUrl: local.rpcUrl, explorer: "", usdcContract: local.usdc, markets,
      pricesUrl,
    },
    artifact: readJson("artifacts/AlvionPerpVault.json"),
    verifierArtifact: readJson("artifacts/AlvionPriceVerifier.json"),
    launchpadArtifact: readJson("artifacts/AlvionLaunchpad.json"),
    account: owner,
    sequencer: engineAccount.address,
    pricesSigner: pricesAccount.address,
    deposit: String(VAULT_USDC),
    onDeployed: (deployment) => fs.writeFileSync(file, JSON.stringify(deployment)),
    log: () => {},
  });

  await local.startBlocks();

  start("engine", engineBin, [], {
    env: { ...process.env, ALVION_DEPLOYMENT: file, SEQUENCER_PRIVATE_KEY: privateKey(engineAccount), INK_RPC_URL: local.rpcUrl },
  });
  await waitFor("The engine", async () => (await (await fetch(`${ENGINE_URL}/api/settlement`)).json()).enabled, 60);
  const site = start("site", next, ["dev"], { env: { ...process.env, ENGINE_URL, COINS_DIR: path.join(temp, "coins"), REVIEWERS: "anyone" } });
  // It took 97 seconds on a computer whose hard disk was busy
  const url = await waitFor("The site", () => site.recent.join("\n").match(/Local:\s+(http\S+)/)?.[1], 240);

  console.log(`
Alvion runs on a local test chain. Nothing in it is real money.
  Site:   ${url}
  Vault:  ${vault}, with ${VAULT_USDC.toLocaleString("en-US")} test USDC
  Chain:  ${local.rpcUrl} (chain ${local.chain.id})

To get test money, open the site, click your trader name at the top right, copy the wallet address and paste it
here. On the Launchpad you are also the one who checks new coins, under "To review". Ctrl+C stops everything.
`);
  for await (const line of readline.createInterface({ input: process.stdin, terminal: false })) {
    if (!line.trim()) continue;
    await give(local, line.trim()).catch((error) => console.log(`No test money was sent: ${error.shortMessage ?? error.message}`));
  }
}

main().catch((error) => fail(error.shortMessage ?? error.message));
