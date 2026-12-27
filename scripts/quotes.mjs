// Where Alvion's prices come from. Trades get Nado's price. Hyperliquid's is only compared with it: it has far more
// trading, so it is harder to move. Both are public and free. scripts/prices.mjs signs what this file lets through.
import { formatUnits } from "viem";

/**
 * Milliseconds. An older quote is not used, and then the second has no price. This is what makes it impossible to
 * trade on a known price: a trade gets the price of 4 seconds after its block, which must not be older than the trade.
 * The exchanges' own times are used. Hyperliquid's allMids has none and can be over 10 seconds old, so never use that.
 */
const MAX_QUOTE_AGE = 2000;
/**
 * How far Nado's price may be from Hyperliquid's. At 1000x a move of 0.09% decides a trade, so somebody could trade here
 * and then push Nado's price. In three days of December 2026, BTC and ETH were further apart in under 0.5% of minutes.
 */
export const MAX_DIFFERENCE = 0.001;
/** Between the best bid and offer. In a wider gap, a small order is enough to move the middle. */
const MAX_SPREAD = 0.001;

const getJson = async (url, options) => {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`status ${res.status}`);
  return res.json();
};

// An exchange says how to subscribe to a coin's best bid and offer, how to read a message of the stream (nothing if it
// is about something else), and how to ask for a coin once. A quote is { symbol, time, bid, ask }, with milliseconds.
// Without a bid or an offer, that one is 0 or missing, or on Nado a very large number.

const NADO_URL = "api.prod.nado.xyz/gateway/v1";
/** Nado's numbers of its perps, from https://api.prod.nado.xyz/gateway/v1/symbols. They never change. */
const NADO_PRODUCTS = { BTC: 2, ETH: 4, SOL: 8, AVAX: 64 };
const fromX18 = (text = "0") => Number(formatUnits(BigInt(text), 18));
const fromNanoseconds = (text) => Number(BigInt(text) / 1_000_000n);

export const nado = {
  name: "Nado",
  ws: `wss://${NADO_URL}/subscribe`,
  has: (symbol) => Object.hasOwn(NADO_PRODUCTS, symbol),
  subscription: (symbol) => ({
    method: "subscribe", stream: { type: "best_bid_offer", product_id: NADO_PRODUCTS[symbol] }, id: NADO_PRODUCTS[symbol],
  }),
  read(message) {
    if (message.type !== "best_bid_offer") return;
    const symbol = Object.keys(NADO_PRODUCTS).find((s) => NADO_PRODUCTS[s] === message.product_id);
    return { symbol, time: fromNanoseconds(message.timestamp), bid: fromX18(message.bid_price), ask: fromX18(message.ask_price) };
  },
  async ask(symbol) {
    const { status, data, error } = await getJson(
      `https://${NADO_URL}/query?type=market_liquidity&product_id=${NADO_PRODUCTS[symbol]}&depth=1`,
    );
    if (status !== "success") throw new Error(error ?? `status ${status}`);
    return { symbol, time: fromNanoseconds(data.timestamp), bid: fromX18(data.bids[0]?.[0]), ask: fromX18(data.asks[0]?.[0]) };
  },
};

export const hyperliquid = {
  name: "Hyperliquid",
  ws: "wss://api.hyperliquid.xyz/ws",
  has: () => true, // It answers with an error for a coin that it doesn't have
  subscription: (symbol) => ({ method: "subscribe", subscription: { type: "bbo", coin: symbol } }),
  read({ channel, data }) {
    if (channel !== "bbo") return;
    const [bid, ask] = data.bbo;
    return { symbol: data.coin, time: data.time, bid: Number(bid?.px), ask: Number(ask?.px) };
  },
  async ask(symbol) {
    const { time, levels: [[bid], [ask]] } = await getJson("https://api.hyperliquid.xyz/info", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "l2Book", coin: symbol }),
    });
    return { symbol, time, bid: Number(bid?.px), ask: Number(ask?.px) };
  },
};

/** The middle between the best bid and offer, or nothing if one is missing or they are too far apart. */
export function middle({ bid, ask }) {
  const price = (bid + ask) / 2;
  return bid > 0 && ask >= bid && (ask - bid) / price <= MAX_SPREAD ? Number(price.toFixed(8)) : undefined;
}

/**
 * Follows the prices of one exchange. Quotes arrive over a WebSocket. A coin that got none for a second is asked for,
 * which also bridges the time in which the connection is lost.
 */
export async function followExchange(exchange, { symbols, log = console.log }) {
  const unknown = symbols.filter((symbol) => !exchange.has(symbol));
  if (unknown.length) throw new Error(`${exchange.name} has no product for ${unknown.join(", ")} in scripts/quotes.mjs`);

  const quotes = {};
  const take = (quote) => {
    if (!quote || !symbols.includes(quote.symbol) || quotes[quote.symbol]?.time > quote.time) return;
    quotes[quote.symbol] = { time: quote.time, price: middle(quote) }; // Even without a price: the last one is over
  };
  const age = (symbol) => Date.now() - (quotes[symbol]?.time ?? 0);
  const ask = async (symbol) => take(await exchange.ask(symbol));

  let socket;
  let heardAt;
  let isStopped = false;
  const connect = () => {
    heardAt = Date.now();
    const current = (socket = new WebSocket(exchange.ws));
    current.onopen = () => symbols.forEach((symbol) => current.send(JSON.stringify(exchange.subscription(symbol))));
    current.onmessage = ({ data }) => {
      heardAt = Date.now();
      take(exchange.read(JSON.parse(data)));
    };
    current.onerror = () => {}; // onclose follows
    current.onclose = () => {
      if (current === socket && !isStopped) setTimeout(() => !isStopped && current === socket && connect(), 1000);
    };
  };
  connect();
  await Promise.all(symbols.map((symbol) =>
    ask(symbol).catch((error) => log(`${exchange.name} did not answer for ${symbol} yet: ${error.message}`))));
  const timer = setInterval(() => {
    for (const symbol of symbols) if (age(symbol) > 1000) ask(symbol).catch(() => {}); // Seen in the missing prices
    if (Date.now() - heardAt > 10_000) {
      socket.close(); // It is dead without having told us
      connect();
    }
  }, 1000);
  return {
    name: exchange.name,
    priceOf: (symbol) => (Math.abs(age(symbol)) <= MAX_QUOTE_AGE ? quotes[symbol].price : undefined),
    stop: () => {
      isStopped = true;
      clearInterval(timer);
      socket.close();
    },
  };
}

/** The price of `source`, but only while `check` has one too and they agree. `problemOf` says why there is none. */
export function comparePrices(source, check) {
  const look = (symbol) => {
    const price = source.priceOf(symbol);
    const other = check.priceOf(symbol);
    if (!price) return { problem: `${source.name} has no current price` };
    if (!other) return { problem: `${check.name} has no current price to compare with` };
    if (Math.abs(price / other - 1) > MAX_DIFFERENCE) {
      return { problem: `${source.name} says $${price}, but ${check.name} says $${other}` };
    }
    return { price };
  };
  return { priceOf: (symbol) => look(symbol).price, problemOf: (symbol) => look(symbol).problem };
}

/** Follows the prices that trades get: Nado's, compared with Hyperliquid's. */
export async function followPrices({ symbols, log = console.log }) {
  const [source, check] = await Promise.all([nado, hyperliquid].map((exchange) => followExchange(exchange, { symbols, log })));
  return {
    ...comparePrices(source, check),
    stop: () => {
      source.stop();
      check.stop();
    },
  };
}
