// Talks to the Rust engine from the server side of the site.
import { NextResponse } from "next/server";

const ENGINE_URL = process.env.ENGINE_URL ?? "http://127.0.0.1:8080";

interface EngineReply {
  success?: boolean;
  error?: string;
  error_code?: string;
  [key: string]: unknown;
}

/** Calls the engine. Throws if it can't be reached; a request that it refuses is a normal reply. */
export async function callEngine(
  path: string,
  init: { method?: string; body?: unknown; timeoutMs?: number } = {}
): Promise<{ status: number; data: EngineReply }> {
  const res = await fetch(ENGINE_URL + path, {
    method: init.method ?? "GET",
    headers: init.body === undefined ? undefined : { "Content-Type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(init.timeoutMs ?? 3000),
    cache: "no-store",
  });
  return { status: res.status, data: (await res.json()) as EngineReply };
}

export const engineOffline = () =>
  NextResponse.json(
    { success: false, error: "The trading engine is not reachable", error_code: "ENGINE_OFFLINE" },
    { status: 503 }
  );

/** Passes the engine's answer on to the browser as it is. */
export async function forwardToEngine(path: string, init?: Parameters<typeof callEngine>[1]) {
  try {
    const { status, data } = await callEngine(path, init);
    return NextResponse.json(data, { status });
  } catch {
    return engineOffline();
  }
}

/** How long a trade or a close may take: the engine waits for the transaction, and then for the price. */
export const TRANSACTION_TIMEOUT_MS = 70_000;
