// Tests which coins the launchpad refuses and lists, and how their pictures wait for a person: npm run test:coins
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { account } from "./local_chain.mjs";
import { aboutProblem, findUnlisted, nameProblem, newNameProblem } from "../src/lib/coinRules.ts";
import { MAX_PICTURE_BYTES, MAX_PICTURE_SIDE, reviewMessage } from "../src/lib/coinReviews.ts";

const [reviewer, stranger] = [account(0), account(1)];
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "alvion-coins-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
// Both read their settings when they are loaded
process.env.COINS_DIR = path.join(temp, "coins");
process.env.REVIEWERS = `0x1111111111111111111111111111111111111111, ${reviewer.address}`;
const store = await import("../src/lib/coinStore.ts");
const { hasReviewers, isByReviewer, isReviewer } = await import("../src/lib/reviewers.ts");

test("refuses the names of well-known coins, however they are written", () => {
  const fakes = [
    ["Bitcoin", "MOON"], ["Moon", "BTC"], ["Moon", "BITCOIN"], ["bit coin", "X"], ["B1TC0IN", "X"], ["Вitсоіn", "X"], ["ВТС", "X"],
    ["𝗕𝗶𝘁𝗰𝗼𝗶𝗻", "X"], ["ᴇᴛʜᴇʀᴇᴜᴍ", "X"], ["Bit\u200Bcoin", "X"], ["B̶i̶t̶coin", "X"], ["₿itcoin", "X"], ["Ξthereum", "X"], ["🅱🅸🆃🅲🅾🅸🅽", "X"],
    ["Wrapped Bitcoin", "X"], ["The Real Solana", "X"], ["Bitcoin 2.0", "X"], ["Bitcoin Airdrop", "X"], ["Pepe on Ink", "X"], ["Moon", "S0L"],
    ["Moon", "LNK"], ["Dogecoin", "X"], ["Nado", "X"], ["Moon", "INK"], ["Tether", "X"],
  ];
  for (const [name, symbol] of fakes) assert.match(nameProblem(name, symbol) ?? "", /well-known coin/, `${name} ${symbol}`);
});

test("refuses what pretends to be a dollar, official, a link or Alvion", () => {
  const cases = {
    dollar: [["Moon", "USDX"], ["Moon", "SUSD"], ["Moon", "MYUSDT"], ["USD Moon", "X"], ["Moon", "U5DT"]],
    official: [["Official Moon Cat", "X"], ["Moon Cat (Verified)", "X"]],
    link: [["moon.fun", "X"], ["https://moon", "X"], ["@mooncat", "X"], ["Moon by @cat", "X"], ["me@moon.xyz", "X"]],
    "only Alvion": [["Alvion", "X"], ["ALVI0N Token", "X"], ["Аlvіоn", "X"], ["Moon", "ALVION"], ["Moon", "ALVIONX"], ["A l v i o n", "X"]],
  };
  for (const [reason, names] of Object.entries(cases)) {
    for (const [name, symbol] of names) assert.ok(nameProblem(name, symbol)?.includes(reason), `${name} ${symbol}: ${nameProblem(name, symbol)}`);
  }
});

test("refuses offensive words, also in pieces or with other letters", () => {
  for (const name of ["fuck", "F U C K", "fUcKcoin", "f.u.c.k this", "fücking cat", "Hitler Coin", "H1tler", "Nazi Cat", "N@zi", "KKK", "porn", "Pedo"]) {
    assert.match(nameProblem(name, "X") ?? "", /a word in it/, name);
  }
  assert.match(nameProblem("Moon", "NAZI"), /a word in it/);
  assert.match(aboutProblem("a fucking cat"), /a word in it/);
  assert.match(aboutProblem("Claim it at moon.xyz"), /links/);
});

test("lets ordinary names through", () => {
  const names = [
    ["Moon Cat 🐱", "MOON"], ["Bitcoin Pizza Cat", "PIZZA"], ["Doge Cat", "DOGECAT"], ["Raccoon", "RACC"], ["Japan", "JPN"], ["Grape", "GRAPE"],
    ["Therapist", "THERAPY"], ["Titanic", "TITAN"], ["Peacock", "PEA"], ["Classic Bass", "BASS"], ["Котик", "KOTYK"], ["Слава Україні", "UA"],
    ["月の猫", "NEKO"], ["Mr. Whiskers", "MRW"], ["BTC UP 100x", "BTCUP"], ["Real Moon", "RMOON"], ["Night Owl", "OWL"], ["🚀🚀🚀", "ROCKET"],
    ["Pushkin", "PUSH"], ["Essex", "ESSEX"], ["Coin of the Moon", "COTM"], ["Vote 4 Pedro", "PEDRO"], ["1000", "THOUSAND"],
  ];
  for (const [name, symbol] of names) assert.equal(nameProblem(name, symbol), null, `${name} ${symbol}`);
  assert.equal(aboutProblem("A cat on its way to the moon. Nothing else."), null);
});

test("lists only the first of two coins with one name, and what a person decided counts", () => {
  const coin = (n, name, symbol) => ({ address: `0x${String(n).repeat(40)}`, name, symbol });
  const coins = [coin(1, "Moon Cat", "MOON"), coin(2, "Other", "M00N"), coin(3, "moon  cat", "CAT"), coin(4, "Bitcoin", "X"), coin(5, "Sun", "SUN")];
  const unlisted = (reviews = {}) => [...findUnlisted(coins, reviews).keys()].map((address) => Number(address[2]));
  const is = (n, state) => ({ [coin(n).address]: { state } });
  assert.deepEqual(unlisted(), [2, 3, 4]);
  assert.deepEqual(unlisted(is(4, "shown")), [2, 3]);
  assert.deepEqual(unlisted(is(2, "waiting")), [2, 3, 4]);
  assert.deepEqual(unlisted(is(1, "hidden")), [1, 2, 3, 4]); // Its copies don't take its place
  assert.deepEqual(unlisted({ ...is(1, "hidden"), ...is(3, "shown") }), [1, 2, 4]);
  assert.match(newNameProblem("Something", "SUN", coins, {}), /earlier coin/);
  assert.equal(newNameProblem("Something", "NEW", coins, {}), null);
});

/** A part of a JPEG: its type, its length, and what is in it. */
const part = (type, content) => Buffer.concat([Buffer.from([0xff, type, 0, content.length + 2]), content]);
const size = (width, height) => part(0xc0, Buffer.from([8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 34, 0, 2, 17, 1, 3, 17, 1]));
const jpegOf = (...parts) => Buffer.concat([Buffer.from([0xff, 0xd8]), ...parts, Buffer.alloc(100, 1)]);
const [header, tables] = [part(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0")), part(0xdb, Buffer.alloc(65, 1))];
const jpeg = jpegOf(header, tables, size(400, 400));
const dataUrl = (bytes, type = "image/jpeg") => `data:${type};base64,${bytes.toString("base64")}`;

test("takes small JPEGs and nothing else", () => {
  assert.deepEqual(store.parsePicture(dataUrl(jpeg)), jpeg);
  const pictures = {
    "too many bytes": Buffer.concat([jpeg, Buffer.alloc(MAX_PICTURE_BYTES)]),
    "too many pixels": jpegOf(header, tables, size(400, MAX_PICTURE_SIDE + 1)),
    "no size": jpegOf(header, tables),
    "a size of nothing": jpegOf(header, tables, size(0, 0)),
    "a small size inside a part that has none, and then a huge one": jpegOf(header, Buffer.from([0xff, 0x01]), size(65_000, 65_000)),
    "no picture": Buffer.from(`<svg onload=alert(1)>${" ".repeat(200)}`),
    "cut off": jpeg.subarray(0, 30),
  };
  for (const [what, bytes] of Object.entries(pictures)) assert.equal(store.parsePicture(dataUrl(bytes)), null, what);
  for (const other of [dataUrl(jpeg, "image/svg+xml"), "", "0xffd8ff", null, 5, {}]) assert.equal(store.parsePicture(other), null);
});

test("shows a picture and a description only after a person has allowed it", async () => {
  const coin = "0xAbCdEf0000000000000000000000000000000001";
  const key = coin.toLowerCase();
  assert.deepEqual(await store.readReviews(), {});
  await store.saveDetails(coin, "A cat", jpeg);
  assert.equal((await store.readReviews())[key].state, "waiting");
  assert.equal(await store.readShownPicture(coin), null);
  assert.deepEqual(await store.readDetails(coin), { about: "A cat", picture: dataUrl(jpeg) });

  await store.decide(coin, "show");
  assert.deepEqual((await store.readReviews())[key], { state: "shown", about: "A cat", hasPicture: true });
  assert.deepEqual(await store.readShownPicture(coin), jpeg);

  await store.decide(coin, "hide");
  assert.deepEqual((await store.readReviews())[key], { state: "hidden", about: "", hasPicture: false });
  assert.equal(await store.isHidden(coin), true);
  assert.equal(await store.readShownPicture(coin), null);
  assert.deepEqual(await store.readDetails(coin), { about: "", picture: null }); // Deleted, not only hidden
  await store.decide(coin, "show");
  assert.deepEqual((await store.readReviews())[key], { state: "shown", about: "", hasPicture: false });
});

test("can list a coin without its picture, and decide about one that was launched without the site", async () => {
  const [one, two] = ["0x00000000000000000000000000000000000000aa", "0x00000000000000000000000000000000000000bb"];
  await store.saveDetails(one, "Words", jpeg);
  await store.decide(one, "nameOnly");
  await store.decide(two, "hide");
  const reviews = await store.readReviews();
  assert.deepEqual([reviews[one], reviews[two].state], [{ state: "shown", about: "", hasPicture: false }, "hidden"]);
  assert.deepEqual(fs.readdirSync(process.env.COINS_DIR).filter((file) => !file.endsWith(".json")), []);
});

test("a damaged file hides nothing else, and an address can't lead out of the folder", async () => {
  const coin = "0x00000000000000000000000000000000000000cc";
  fs.writeFileSync(path.join(process.env.COINS_DIR, `${coin}.json`), "{");
  const { error } = console;
  console.error = () => {};
  const reviews = await store.readReviews();
  console.error = error;
  assert.equal(reviews[coin].state, "waiting");
  assert.ok(Object.keys(reviews).length > 1);
  await assert.rejects(store.readShownPicture("../../package"), /not an address/);
  await assert.rejects(store.decide("0x1/../../../etc", "hide"), /not an address/);
});

test("takes decisions only from reviewers, and only for two minutes", async () => {
  const coin = "0xAbCdEf0000000000000000000000000000000001";
  const now = Math.floor(Date.now() / 1000);
  const sign = async (who, action, signed_at) =>
    ({ action, coin, signed_at, signature: await who.signMessage({ message: reviewMessage(action, coin, signed_at) }) });
  const request = await sign(reviewer, "hide", now);
  assert.equal(hasReviewers, true);
  assert.deepEqual([isReviewer(reviewer.address.toUpperCase()), isReviewer(stranger.address), isReviewer("")], [true, false, false]);
  assert.equal(await isByReviewer(request), true);
  assert.equal(await isByReviewer({ ...request, action: "show" }), false);
  assert.equal(await isByReviewer({ ...request, coin: "0x00000000000000000000000000000000000000aa" }), false);
  assert.equal(await isByReviewer({ ...request, signature: "0x12" }), false);
  assert.equal(await isByReviewer(await sign(stranger, "hide", now)), false);
  assert.equal(await isByReviewer(await sign(reviewer, "hide", now - 300)), false);
  assert.equal(await isByReviewer(await sign(reviewer, "hide", now + 300)), false);
});
