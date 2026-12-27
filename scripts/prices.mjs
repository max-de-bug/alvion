// Alvion's price service. It signs one price for every second. They are Nado's, compared with Hyperliquid's: see
// scripts/quotes.mjs. The engine brings them to the vault, where contracts/AlvionPriceVerifier.sol checks the signature
// and compares the price with a feed on Ink.
//
//   npm run prices:testnet     For the vault on Ink Sepolia. Signs with the testnet key
//   npm run prices:mainnet     For the vault on Ink. Needs PRICES_PRIVATE_KEY
//
// Keep it running next to the engine, and run only one for a vault. Whoever has its key can sign false prices.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient, encodeAbiParameters, encodePacked, http as rpc, isAddressEqual, keccak256, pad, parseAbi,
  parseAbiParameters, parseUnits, stringToHex, toHex,
} from "viem";
import { privateKeyToAccount, sign } from "viem/accounts";
import { followPrices } from "./quotes.mjs";

const KEEP_SECONDS = 86_400; // Of history, so that trades from before a restart or an outage still get their price

/** The layout of a report, the same as Chainlink Data Streams' schema V3. */
const REPORT_TYPE =
  "bytes32 feedId, uint32 validFrom, uint32 observedAt, uint192 nativeFee, uint192 linkFee, uint32 expiresAt, int192 price, int192 bid, int192 ask";
const SIGNED_REPORT_TYPE = "bytes32[3] context, bytes report, bytes32[] rs, bytes32[] ss, bytes32 rawVs";
const CONTEXT = [pad("0x01"), pad("0x00"), pad("0x00")];

/** The id of a coin's price in reports and in the vault. The first two bytes name the layout. */
export const feedIdOf = (symbol) => `0x0003${stringToHex(`nado:${symbol}`, { size: 30 }).slice(2)}`;

/** Signs the price of every second from `from` to `to`. */
export async function signReport({ symbol, price, from, to, privateKey }) {
  const units = parseUnits(price.toFixed(8), 18);
  const fields = [feedIdOf(symbol), from, to, 0n, 0n, to + 30 * 86_400, units, units, units];
  const report = encodeAbiParameters(parseAbiParameters(REPORT_TYPE), fields);
  const hash = keccak256(encodePacked(["bytes32", "bytes32[3]"], [keccak256(report), CONTEXT]));
  const { r, s, yParity } = await sign({ hash, privateKey });
  const signatures = [[r], [s], pad(toHex(yParity, { size: 1 }), { dir: "right" })];
  return encodeAbiParameters(parseAbiParameters(SIGNED_REPORT_TYPE), [CONTEXT, report, ...signatures]);
}

/**
 * The prices of the last day, one coin at a time in the order of time. Each is { from, to, price } and starts where the
 * one before it ended, so every second has exactly one price. With a `file`, they are written there first.
 */
function openHistory(symbols, file) {
  const history = new Map(symbols.map((symbol) => [symbol, []]));
  const line = (symbol, { from, to, price }) => JSON.stringify([symbol, from, to, price]) + "\n";
  let written = 0;
  /** Writes the file again without what is too old, or was cut off when the computer stopped. */
  const rewrite = () => {
    const lines = [...history].flatMap(([symbol, reports]) => reports.map((report) => line(symbol, report)));
    fs.writeFileSync(`${file}.new`, lines.join(""));
    fs.renameSync(`${file}.new`, file);
    written = lines.length;
  };
  if (file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    for (const text of fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n") : []) {
      try {
        const [symbol, from, to, price] = JSON.parse(text);
        history.get(symbol)?.push({ from, to, price });
      } catch {
        // The last line, cut off
      }
    }
    rewrite();
  }
  return {
    of: (symbol) => history.get(symbol),
    add(symbol, report) {
      if (file) fs.appendFileSync(file, line(symbol, report));
      const reports = history.get(symbol);
      reports.push(report);
      while (reports[0].to < report.to - KEEP_SECONDS) reports.shift();
      if (file && ++written > 2 * KEEP_SECONDS * history.size) rewrite();
    },
  };
}

/**
 * Signs and serves prices at a local port. `priceOf(symbol)` gives the price now, or nothing if it isn't known.
 * Then `problemOf(symbol)` may say why.
 * `clock` gives the time in seconds. A second gets its price when it is over. If there is none, the next price covers
 * it too: that one is newer, so nobody can have known it any earlier.
 */
export async function servePrices({ symbols, priceOf, problemOf, privateKey, port = 0, clock = () => Date.now() / 1000, file, log = console.log }) {
  let history;
  const server = http.createServer(async (req, res) => {
    const [status, body] = await answer(new URL(req.url, "http://localhost")).catch((error) => [500, { error: error.message }]);
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  });
  // First of all, because a second service for the same vault fails here
  await new Promise((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
  history = openHistory(symbols, file);

  let isBusy = false;
  const missing = new Set();
  const record = async () => {
    if (isBusy) return;
    isBusy = true;
    try {
      const to = Math.floor(await clock()) - 1;
      for (const symbol of symbols) {
        // The very first price covers the month before it, for trades that waited while there was no history
        const last = history.of(symbol).at(-1)?.to ?? to - 30 * 86_400;
        if (to <= last) continue;
        const price = priceOf(symbol);
        if (price > 0) history.add(symbol, { from: last + 1, to, price });
        if (price > 0 ? missing.delete(symbol) : to > last + 3 && !missing.has(symbol) && missing.add(symbol)) {
          log(price > 0 ? `${symbol} has a price again` : `${symbol} can't be traded: ${problemOf?.(symbol) ?? "it has no current price"}`);
        }
      }
    } catch (error) {
      log(`No price was recorded: ${error.message}`);
    } finally {
      isBusy = false;
    }
  };
  await record();
  const timer = setInterval(record, 50);

  async function answer(url) {
    const symbol = symbols.find((s) => feedIdOf(s) === url.searchParams.get("feed")?.toLowerCase());
    if (!symbol) return [404, { error: "unknown feed" }];
    const reports = history?.of(symbol) ?? [];
    let report;
    if (url.pathname === "/latest") report = reports.at(-1);
    else if (url.pathname === "/at") {
      const second = Number(url.searchParams.get("second"));
      report = reports.findLast((r) => r.from <= second && second <= r.to);
    } else return [404, { error: "unknown path" }];
    if (!report) return [404, { error: "no price for this second yet" }];
    return [200, { signedReport: await signReport({ symbol, ...report, privateKey }) }];
  }

  return {
    url: `http://127.0.0.1:${server.address().port}`,
    signer: privateKeyToAccount(privateKey).address,
    stop: () => {
      clearInterval(timer);
      server.close();
      server.closeAllConnections();
    },
  };
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const network = process.argv[2];
  if (!["ink-testnet", "ink-mainnet"].includes(network)) throw new Error("Which network? ink-testnet or ink-mainnet");
  const isTestnet = network === "ink-testnet";
  const deploymentFile = path.join(root, "deployments", `${network}.json`);
  if (!fs.existsSync(deploymentFile)) throw new Error(`Deploy the vault first: npm run deploy:${isTestnet ? "testnet" : "mainnet"}`);
  const { markets, pricesUrl, verifier, rpcUrl } = JSON.parse(fs.readFileSync(deploymentFile, "utf8"));

  let privateKey = process.env.PRICES_PRIVATE_KEY;
  if (!privateKey && !isTestnet) throw new Error("Set PRICES_PRIVATE_KEY to the key that signs the prices");
  privateKey ??= fs.readFileSync(path.join(root, `.${network}.key`), "utf8").trim();
  if (!privateKey.startsWith("0x")) privateKey = `0x${privateKey}`;

  const { address } = privateKeyToAccount(privateKey);
  const signer = await createPublicClient({ transport: rpc(process.env.INK_RPC_URL ?? rpcUrl) }).readContract({
    address: verifier, abi: parseAbi(["function signer() view returns (address)"]), functionName: "signer",
  });
  if (!isAddressEqual(signer, address)) throw new Error(`The vault takes prices signed by ${signer}, but this key is ${address}`);

  const { priceOf, problemOf } = await followPrices({ symbols: markets });
  const file = path.join(root, "prices-history", `${network}.jsonl`);
  const { url } = await servePrices({ symbols: markets, priceOf, problemOf, privateKey, port: Number(new URL(pricesUrl).port), file });
  console.log(`Prices for ${markets.join(", ")} at ${url}, signed by ${address}. Ctrl+C stops them`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.code === "EADDRINUSE" ? "The port is in use. Is the price service running already?" : error.shortMessage ?? error.message);
    process.exit(1);
  });
}
