// Tests how prices are chosen, without a network: npm run test:prices
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { comparePrices, followExchange, followPrices, hyperliquid, middle, nado } from "./quotes.mjs";

const x18 = (price) => `${BigInt(Math.round(price * 100))}${"0".repeat(16)}`;
const nadoMessage = (price, { time = Date.now(), product = 2, ask = price } = {}) =>
  ({ type: "best_bid_offer", timestamp: `${time}000000`, product_id: product, bid_price: x18(price), ask_price: x18(ask) });
const hyperliquidMessage = (price, { time = Date.now(), coin = "BTC" } = {}) =>
  ({ channel: "bbo", data: { coin, time, bbo: [{ px: String(price) }, { px: String(price) }] } });

const real = { WebSocket: globalThis.WebSocket, fetch: globalThis.fetch };
let sockets;
let running;
beforeEach(() => {
  sockets = [];
  running = [];
  globalThis.WebSocket = class {
    sent = [];
    constructor(url) {
      this.url = url;
      sockets.push(this);
    }
    send(text) { this.sent.push(JSON.parse(text)); }
    receive(message) { this.onmessage({ data: JSON.stringify(message) }); }
    close() { this.onclose?.(); }
  };
  globalThis.fetch = async () => { throw new Error("offline"); };
});
afterEach(() => {
  running.forEach((prices) => prices.stop());
  Object.assign(globalThis, real);
});
const follow = async (exchange, symbols = ["BTC"]) => {
  const prices = await followExchange(exchange, { symbols, log: () => {} });
  running.push(prices);
  return prices;
};

test("reads Nado's messages", () => {
  const message = {
    type: "best_bid_offer", timestamp: "1798290234893775344", product_id: 2,
    bid_price: "49277000000000000000000", bid_qty: "1669600000000000000", ask_price: "49278000000000000000000", ask_qty: "1",
  };
  assert.deepEqual(nado.read(message), { symbol: "BTC", time: 1798290234893, bid: 49277, ask: 49278 });
  assert.equal(nado.read({ result: null, id: 2 }), undefined);
});

test("reads Hyperliquid's messages", () => {
  const message = { channel: "bbo", data: { coin: "ETH", time: 5, bbo: [{ px: "1573.3" }, { px: "1573.4" }] } };
  assert.deepEqual(hyperliquid.read(message), { symbol: "ETH", time: 5, bid: 1573.3, ask: 1573.4 });
  assert.equal(hyperliquid.read({ channel: "subscriptionResponse", data: {} }), undefined);
});

test("takes the middle, unless a side is missing or far away", () => {
  assert.equal(middle({ bid: 49277, ask: 49278 }), 49277.5);
  assert.equal(middle({ bid: 0, ask: 49278 }), undefined);
  assert.equal(middle({ bid: 49277, ask: NaN }), undefined);
  assert.equal(middle({ bid: 49277, ask: 1e20 }), undefined, "Nado's way to say that there is no offer");
  assert.equal(middle({ bid: 100, ask: 100.2 }), undefined);
  assert.equal(middle({ bid: 101, ask: 100 }), undefined);
});

test("uses only current quotes, and never goes back to an earlier one", async () => {
  const { priceOf } = await follow(nado);
  const now = Date.now();
  sockets[0].receive(nadoMessage(100, { time: now - 5000 }));
  assert.equal(priceOf("BTC"), undefined, "too old");
  sockets[0].receive(nadoMessage(100, { time: now + 60_000 }));
  assert.equal(priceOf("BTC"), undefined, "from the future");

  const other = await follow(nado);
  sockets[1].receive(nadoMessage(101, { time: now }));
  sockets[1].receive(nadoMessage(100, { time: now - 100 }));
  assert.equal(other.priceOf("BTC"), 101);
  sockets[1].receive(nadoMessage(101, { time: now + 1, ask: 200 }));
  assert.equal(other.priceOf("BTC"), undefined, "the price before the gap is over");
});

test("keeps coins apart", async () => {
  const { priceOf } = await follow(nado, ["BTC", "ETH"]);
  sockets[0].onopen();
  assert.deepEqual(sockets[0].sent.map((message) => message.stream.product_id), [2, 4]);
  sockets[0].receive(nadoMessage(1500, { product: 4 }));
  sockets[0].receive(nadoMessage(60, { product: 8 }));
  assert.deepEqual(["BTC", "ETH", "SOL"].map(priceOf), [undefined, 1500, undefined]);
});

test("refuses a coin that has no product at Nado", async () => {
  await assert.rejects(follow(nado, ["DOGE"]), /Nado has no product for DOGE/);
});

test("asks for a price when the stream has none", async () => {
  globalThis.fetch = async () => Response.json({
    status: "success", data: { timestamp: `${Date.now()}000000`, bids: [[x18(100), "1"]], asks: [[x18(100.02), "1"]] },
  });
  assert.equal((await follow(nado)).priceOf("BTC"), 100.01);
});

test("gives Nado's price only while Hyperliquid agrees", () => {
  const prices = { Nado: 100, Hyperliquid: 100.05 };
  const { priceOf, problemOf } = comparePrices(
    ...Object.keys(prices).map((name) => ({ name, priceOf: () => prices[name] })),
  );
  assert.equal(priceOf("BTC"), 100, "Nado's, not the middle of the two");
  assert.equal(problemOf("BTC"), undefined);
  for (const pushed of [99.9, 100.2]) {
    prices.Nado = pushed;
    assert.equal(priceOf("BTC"), undefined);
    assert.match(problemOf("BTC"), /Nado says .* Hyperliquid says/);
  }
  Object.assign(prices, { Nado: 100, Hyperliquid: undefined });
  assert.equal(priceOf("BTC"), undefined, "nothing to compare with");
  Object.assign(prices, { Nado: undefined, Hyperliquid: 100 });
  assert.equal(priceOf("BTC"), undefined, "Hyperliquid's price is never used instead");
});

test("follows both exchanges", async () => {
  const prices = await followPrices({ symbols: ["BTC"], log: () => {} });
  running.push(prices);
  const socketOf = (host) => sockets.find(({ url }) => url.includes(host));
  socketOf("nado").receive(nadoMessage(100));
  assert.equal(prices.priceOf("BTC"), undefined);
  socketOf("hyperliquid").receive(hyperliquidMessage(100.01));
  assert.equal(prices.priceOf("BTC"), 100);
});
