// Pictures and descriptions of coins, and what a person at Alvion decided about them. They are kept on the site's server and not on
// the chain, because nobody could ever take them down from there. Nobody else sees them until that person has.

export const MAX_ABOUT_BYTES = 200;
export const MAX_PICTURE_BYTES = 60_000;
/** In pixels. The site makes them 400 wide at most (picture.ts). */
export const MAX_PICTURE_SIDE = 1_000;

/** What the site knows about a coin besides what is on the chain. Without any of this, nobody has looked at it yet. */
export interface Review {
  state: "waiting" | "shown" | "hidden";
  about?: string;
  hasPicture?: boolean;
}

/** By the coin's address in lower case. */
export type Reviews = Record<string, Review>;

export const reviewOf = (reviews: Reviews, coin: string): Review | undefined => reviews[coin.toLowerCase()];

/** Where the site has a coin's picture. Null if it has none that others may see. */
export const pictureOf = (coin: string, review: Review | undefined) =>
  review?.state === "shown" && review.hasPicture ? `/api/coins/picture?coin=${coin}` : null;

/** "nameOnly" lists the coin, but deletes its picture and description. "hide" takes it off the lists and deletes them, too. */
export const DECISIONS = ["show", "nameOnly", "hide"] as const;
export type Decision = (typeof DECISIONS)[number];

/** What only reviewers get to see. The picture is a data URL. */
export interface Details {
  about: string;
  picture: string | null;
}

/** Seconds that a reviewer's signature is good for. */
export const REVIEW_VALID_FOR = 120;

/** What a reviewer signs with their wallet, to look at a coin's details ("read") or to decide about it. */
export const reviewMessage = (action: Decision | "read", coin: string, signedAt: number) =>
  ["Alvion coin review", action, coin.toLowerCase(), signedAt].join("\n");
