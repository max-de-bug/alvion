// Which names a coin can't have: those of well-known coins, Alvion's own, and offensive ones. The same rules decide which coins
// the site lists, because anyone can also launch one without the site, through the contract.
//
// Rules can't catch everything. So a person looks at every coin as well: see coinReviews.ts.
import { RegExpMatcher, englishDataset, englishRecommendedTransformers, resolveConfusablesTransformer } from "obscenity";
import { reviewOf, type Reviews } from "./coinReviews.ts";
import { cleanText } from "./launchpad.ts";

const { transform: toLatin } = resolveConfusablesTransformer();
/** Digits and signs that stand for letters. An "i" and an "l" look the same, too. */
const LOOKS_LIKE: Record<string, string> = {
  "0": "o", "1": "l", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b", $: "s", "@": "a", "₿": "b", "ξ": "e", i: "l",
};

/** How a text looks at a glance. "Bitcoin", "B1TC0IN" and one with Cyrillic letters become the same. */
export const fold = (text: string) =>
  [...cleanText(text).normalize("NFKD").replace(/\p{M}/gu, "")]
    .map((letter) => String.fromCodePoint(toLatin(letter.codePointAt(0)!) ?? 32).toLowerCase())
    .map((letter) => LOOKS_LIKE[letter] ?? letter)
    .join("");

const wordsIn = (text: string) => fold(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const foldedSet = (words: string) => new Set(words.trim().split(/\s+/).map(fold));

/** Symbols and names, without spaces. A person catches the ones that are missing here. */
const WELL_KNOWN = foldedSet(`
  BTC Bitcoin XBT ETH Ether Ethereum Etherium BNB Binance BinanceCoin SOL Solana XRP Ripple DOGE Dogecoin Doge ADA Cardano TRX Tron
  AVAX Avalanche LINK Chainlink SHIB Shiba ShibaInu TON Toncoin DOT Polkadot SUI HYPE Hyperliquid XLM Stellar HBAR Hedera BCH
  BitcoinCash BSV BitcoinSV LTC Litecoin UNI Uniswap PEPE XMR Monero ETC EthereumClassic APT Aptos NEAR NearProtocol ICP
  InternetComputer ONDO AAVE CRO Cronos TAO Bittensor MNT Mantle OKB VET VeChain POL Polygon MATIC ALGO Algorand ATOM Cosmos ARB
  Arbitrum OP Optimism FIL Filecoin FET RNDR Render WLD Worldcoin SEI KAS Kaspa BONK JUP Jupiter TRUMP MELANIA STX Stacks INJ
  Injective IMX Immutable GRT TheGraph THETA LDO Lido WIF Dogwifhat FLOKI TIA Celestia ENA Ethena PYTH CRV Curve MKR Maker EOS XTZ
  Tezos AXS SAND TheSandbox MANA Decentraland NEO IOTA GALA APE Apecoin PENGU PudgyPenguins FARTCOIN SPX SPX6900 VIRTUAL PENDLE ZEC
  Zcash DASH DYDX GMX SNX COMP Compound SUSHI Sushiswap CAKE Pancakeswap RUNE Thorchain PUMP Pumpfun STRK Starknet ZRO LayerZero
  EIGEN JTO Jito RAY Raydium POPCAT BRETT MOG TURBO BabyDoge SAFEMOON LUNA Terra AERO Aerodrome MORPHO ZORA WLFI ASTER MON Monad
  LINEA SCROLL BASE Coinbase COIN Kraken INK NADO Hookit HKT
  Tether DAI Circle Frax PAXG XAUT WBTC CBBTC LBTC WETH STETH WSTETH WSOL TBTC RETH
`);
/** Words that people add to a well-known name to make a fake of it. A single letter or digit counts too: "Bitcoin 2.0". */
const FILLERS = foldedSet(`
  the on in for of my new original real true genuine token tokens coin coins crypto currency wrapped bridged staked network protocol chain
  v2 v3 airdrop airdrops reward rewards bonus giveaway claim presale ink
`);
const CLAIMS_TO_BE_REAL = foldedSet("official officially verified authentic");

const offensive = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers });
/** What the package's list lacks: whole words, and parts that no harmless word has. */
const OFFENSIVE_WORDS = foldedSet("nazi nazis kkk coon coons spic spics gook gooks paki pakis pedo pedos");
const OFFENSIVE_PARTS = [...foldedSet("hitler swastika holocaust wetback pedophil paedophil")];
/** "f.u.c.k" and "F U C K" are one word. */
const joinSingleLetters = (text: string) =>
  text.replace(/(?<=(?<![\p{L}\p{N}])[\p{L}\p{N}])[^\p{L}\p{N}]+(?=[\p{L}\p{N}](?![\p{L}\p{N}]))/gu, "");

const isOffensive = (text: string) => {
  const words = wordsIn(joinSingleLetters(text));
  return offensive.hasMatch(text) || offensive.hasMatch(joinSingleLetters(text)) || words.some((word) => OFFENSIVE_WORDS.has(word))
    || OFFENSIVE_PARTS.some((part) => words.join("").includes(part));
};
/** Such as pump.fun, https://... or @somebody. */
const hasLink = (text: string) => /[\p{L}\p{N}]\.\p{L}{2}|:\/\/|(^|[^\p{L}\p{N}])@[\p{L}\p{N}]/u.test(cleanText(text));

/** Why a coin can't have this name and symbol: the end of the sentence "Choose another name: ...". Null if it can. */
export function nameProblem(name: string, symbol: string): string | null {
  const words = wordsIn(name);
  const texts = [words.join(""), fold(symbol)];
  if (texts.some((text) => text.includes(fold("alvion")))) return "only Alvion itself may use its name";
  if (hasLink(name)) return "it looks like a link";
  if ([...words, fold(symbol)].some((word) => word.includes("usd"))) return "USD makes it look as if it were worth a dollar";
  if (words.some((word) => CLAIMS_TO_BE_REAL.has(word))) return "no coin here is official";
  const withoutFillers = words.filter((word) => word.length > 1 && !FILLERS.has(word)).join("");
  if ([...texts, withoutFillers].some((text) => WELL_KNOWN.has(text))) return "a well-known coin has this name or symbol";
  if (isOffensive(name) || isOffensive(symbol)) return "it has a word in it that Alvion doesn't show";
  return null;
}

/** Why a coin can't have this description. Null if it can. */
export function aboutProblem(about: string): string | null {
  if (hasLink(about)) return "The description can't have links in it.";
  return isOffensive(about) ? "The description has a word in it that Alvion doesn't show." : null;
}

interface Named {
  address: string;
  name: string;
  symbol: string;
}

/** Names never change, and the list is read again every few seconds. */
const checkedNames = new Map<string, { problem: string | null; looks: string[] }>();
function check({ name, symbol }: Named) {
  const key = `${symbol} ${name}`;
  const checked = checkedNames.get(key)
    ?? { problem: nameProblem(name, symbol), looks: [`name ${wordsIn(name).join("") || name}`, `symbol ${fold(symbol)}`] };
  checkedNames.set(key, checked);
  return checked;
}

/**
 * The coins that the site doesn't list, and why: by address. `coins` are in the order of their launch, because of two with the same
 * name only the first one is listed. What a person decided counts more than the rules.
 */
export function findUnlisted(coins: Named[], reviews: Reviews): Map<string, string> {
  const unlisted = new Map<string, string>();
  const taken = new Set<string>();
  for (const coin of coins) {
    const state = reviewOf(reviews, coin.address)?.state;
    const { problem, looks } = check(coin);
    if (state === "hidden") unlisted.set(coin.address, "Alvion took it off its lists");
    else if (state !== "shown" && problem) unlisted.set(coin.address, problem);
    else if (state !== "shown" && looks.some((look) => taken.has(look))) unlisted.set(coin.address, "an earlier coin has this name or symbol");
    // A name that a person took off the lists stays taken, or its next copy would be listed
    if (state === "hidden" || !unlisted.has(coin.address)) looks.forEach((look) => taken.add(look));
  }
  return unlisted;
}

/** Why the site would not list a new coin with this name. Null if it would. */
export const newNameProblem = (name: string, symbol: string, coins: Named[], reviews: Reviews) =>
  findUnlisted([...coins, { address: "new", name, symbol }], reviews).get("new") ?? null;
