// Reads what visitors send to the site's API.
import type { NextRequest } from "next/server";

/** More than anything the site sends: the most is a new coin with its picture. */
const MAX_BYTES = 200_000;

/** The JSON of a request. Null if it isn't JSON, or if it is far too big: then it is not even read. */
export async function readJson(req: NextRequest) {
  const length = Number(req.headers.get("content-length") ?? NaN);
  if (!(length <= MAX_BYTES)) return null;
  return req.json().catch(() => null);
}
