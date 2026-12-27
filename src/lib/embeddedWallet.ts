// The trader's wallet. Its key exists only in this browser's storage, and in the copy that the trader saves.
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Address, Hex } from "viem";

const STORAGE_KEY = "alvion_embedded_wallet_v2";
const BACKUP_KEY = "alvion_wallet_backed_up"; // Address of the wallet whose key the user has saved

export interface EmbeddedWallet {
  address: Address;
  alias: string;
  privateKey: Hex;
}

function toWallet(privateKey: Hex): EmbeddedWallet {
  const { address } = privateKeyToAccount(privateKey);
  return { address, alias: `Trader #${address.slice(2, 6).toUpperCase()}`, privateKey };
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The browser doesn't allow storage. The key still works until the page is closed, and can be saved by hand
  }
}

export function getOrCreateEmbeddedWallet(): EmbeddedWallet {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(STORAGE_KEY);
  } catch {
    // See store()
  }
  return saved && /^0x[0-9a-fA-F]{64}$/.test(saved) ? toWallet(saved as Hex) : resetEmbeddedWallet();
}

/** Replaces the wallet with a new one. */
export function resetEmbeddedWallet(): EmbeddedWallet {
  const wallet = toWallet(generatePrivateKey());
  store(STORAGE_KEY, wallet.privateKey);
  return wallet;
}

/** Replaces the wallet with one that the user already has. Throws if the key is not valid. */
export function importEmbeddedWallet(key: string): EmbeddedWallet {
  const trimmed = key.trim();
  const wallet = toWallet((trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`) as Hex);
  store(STORAGE_KEY, wallet.privateKey);
  store(BACKUP_KEY, wallet.address); // Whoever can type it in has a copy
  return wallet;
}

export function isWalletBackedUp(address: string): boolean {
  try {
    return localStorage.getItem(BACKUP_KEY) === address;
  } catch {
    return false;
  }
}

export function markWalletBackedUp(address: string) {
  store(BACKUP_KEY, address);
  // Asks the browser not to delete this site's data when disk space runs low
  void navigator.storage?.persist?.();
}
