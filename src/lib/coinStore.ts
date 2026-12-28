// Keeps coins' pictures and descriptions on the site's server, and what was decided about them. Only the site's API uses it.
//
// COINS_DIR is the folder, by default coins-data in the project. A coin has up to two files there: 0x....json and 0x....jpg.
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { MAX_PICTURE_BYTES, MAX_PICTURE_SIDE, type Decision, type Details, type Review, type Reviews } from "./coinReviews.ts";

const folder = process.env.COINS_DIR || "coins-data";
const COIN = /^0x[0-9a-f]{40}$/;
const AS_JPEG = "data:image/jpeg;base64,";

/** An address is the name of a file here, so it must be nothing else. */
function fileOf(coin: string, type: "json" | "jpg") {
  const name = coin.toLowerCase();
  if (!COIN.test(name)) throw new Error(`${coin} is not an address`);
  return path.join(/* turbopackIgnore: true */ folder, `${name}.${type}`);
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/** Writes a file at once or not at all, so that nobody ever reads half of it. */
async function write(file: string, content: string | Buffer) {
  await fs.mkdir(/* turbopackIgnore: true */ folder, { recursive: true });
  const unfinished = `${file}.${randomBytes(6).toString("hex")}`;
  try {
    await fs.writeFile(unfinished, content);
    await fs.rename(unfinished, file);
  } catch (error) {
    await fs.rm(unfinished, { force: true });
    throw error;
  }
}

/** A coin that was never saved here waits, and so does one whose file can't be read: then nothing of it is shown. */
async function readReview(coin: string): Promise<Review> {
  const file = fileOf(coin, "json");
  try {
    const { state, about, hasPicture } = JSON.parse(await fs.readFile(file, "utf8"));
    if (["waiting", "shown", "hidden"].includes(state)) return { state, about, hasPicture };
  } catch (error) {
    if (!isMissing(error)) console.error(`[COINS] ${file} can't be read: ${error}`);
  }
  return { state: "waiting" };
}

/** Every write changes the time of the folder. Until then, what was read last is still right. */
let last: { changedAt: number; reviews: Reviews } | null = null;

/** Everything that is saved. Throws if it can't be read: then the site must not show coins that may be hidden. */
export async function readReviews(): Promise<Reviews> {
  let changedAt: number;
  let files: string[];
  try {
    changedAt = (await fs.stat(/* turbopackIgnore: true */ folder)).mtimeMs;
    if (last?.changedAt === changedAt) return last.reviews;
    files = await fs.readdir(/* turbopackIgnore: true */ folder);
  } catch (error) {
    if (isMissing(error)) return {}; // It comes with the first coin
    throw error;
  }
  const coins = files.filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -".json".length)).filter((coin) => COIN.test(coin));
  const reviews: Reviews = {};
  for (const coin of coins) reviews[coin] = await readReview(coin);
  // Two writes in the same moment can leave the folder with the same time
  if (Date.now() - changedAt > 1000) last = { changedAt, reviews };
  return reviews;
}

/** The parts that may come before a JPEG's size: APP0 to APP15, a comment, and the tables. */
const isBeforeSize = (type: number) => (type >= 0xe0 && type <= 0xef) || [0xfe, 0xdb, 0xc4, 0xdd].includes(type);

/** The longer side of a JPEG in pixels, from its header. Null if it isn't put together like the ones that browsers make. */
function longerSideOf(bytes: Buffer) {
  if (bytes.readUInt16BE(0) !== 0xffd8) return null;
  for (let at = 2; at + 9 <= bytes.length && bytes[at] === 0xff; at += 2 + bytes.readUInt16BE(at + 2)) {
    const type = bytes[at + 1];
    if (type >= 0xc0 && type <= 0xc2) return Math.max(bytes.readUInt16BE(at + 5), bytes.readUInt16BE(at + 7));
    if (!isBeforeSize(type)) return null;
  }
  return null;
}

/** The bytes of a picture that the site has made (picture.ts), or null if it is anything else. */
export function parsePicture(dataUrl: unknown): Buffer | null {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith(AS_JPEG)) return null;
  const bytes = Buffer.from(dataUrl.slice(AS_JPEG.length), "base64");
  if (bytes.length < 100 || bytes.length > MAX_PICTURE_BYTES) return null;
  // A small file can hold a picture of 65,000 pixels a side, which stops the browser of whoever looks at it
  const side = longerSideOf(bytes);
  return side && side <= MAX_PICTURE_SIDE ? bytes : null;
}

/** Keeps what the creator of a new coin wrote and drew, until somebody has looked at it. */
export async function saveDetails(coin: string, about: string, picture: Buffer | null) {
  if (picture) await write(fileOf(coin, "jpg"), picture);
  await write(fileOf(coin, "json"), JSON.stringify({ state: "waiting", about, hasPicture: !!picture }));
}

export async function decide(coin: string, decision: Decision) {
  const { about = "", hasPicture = false } = decision === "show" ? await readReview(coin) : {};
  await write(fileOf(coin, "json"), JSON.stringify({ state: decision === "hide" ? "hidden" : "shown", about, hasPicture }));
  if (!hasPicture) await fs.rm(fileOf(coin, "jpg"), { force: true });
}

export const isHidden = async (coin: string) => (await readReview(coin)).state === "hidden";

const readPicture = (coin: string) =>
  fs.readFile(fileOf(coin, "jpg")).catch((error) => {
    if (isMissing(error)) return null;
    throw error;
  });

/** A picture that everybody may see. */
export async function readShownPicture(coin: string) {
  const { state, hasPicture } = await readReview(coin);
  return state === "shown" && hasPicture ? readPicture(coin) : null;
}

/** For reviewers only: also what nobody has looked at yet. */
export async function readDetails(coin: string): Promise<Details> {
  const [{ about = "" }, picture] = await Promise.all([readReview(coin), readPicture(coin)]);
  return { about, picture: picture && AS_JPEG + picture.toString("base64") };
}
