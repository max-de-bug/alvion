// Tests how the page reads typed amounts and writes coins' prices: npm run test:amounts
import assert from "node:assert/strict";
import { test } from "node:test";
import { formatSmallPrice, readUsd } from "../src/lib/format.ts";

test("reads dollars and cents, with a dot or a comma", () => {
  const amounts = { "5": 5, "37.5": 37.5, "37.50": 37.5, "37,50": 37.5, "37.": 37, "0.05": 0.05, " $2.50 ": 2.5, "1000": 1000 };
  for (const [text, amount] of Object.entries(amounts)) assert.equal(readUsd(text), amount, text);
});

test("refuses an amount that could be read in two ways", () => {
  for (const text of ["1,000", "1.000", "1,000.50", "1.000,50", "1 000", "2.505"]) assert.equal(readUsd(text), null, text);
});

test("refuses what isn't an amount", () => {
  for (const text of ["", " ", "$", ".", ",", "-5", "+5", "1e2", "0x10", "5 USDC", "five", "Infinity"]) {
    assert.equal(readUsd(text), null, JSON.stringify(text));
  }
});

test("shows three digits of a price that is a tiny part of a cent", () => {
  const prices = { 0.000005: "$0.00000500", 0.00000512345: "$0.00000512", 0.25: "$0.250", 12.5: "$12.50", 0: "—" };
  for (const [price, text] of Object.entries(prices)) assert.equal(formatSmallPrice(Number(price)), text);
});
