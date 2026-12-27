// Prints a signed order, a signed close and a signed transaction with fixed inputs. The same values are
// checked in contracts/test/Settlement.t.sol and clob-engine/src/settlement/contract.rs, which proves
// that the website, the contract and the engine agree on every byte.
import { privateKeyToAccount } from "viem/accounts";
import { encodeFunctionData, hashTypedData, keccak256, parseAbi } from "viem";
import { CLOSE_TYPES, ORDER_TYPES, vaultDomain } from "../src/lib/settlement.ts";

// Publicly known test account (Anvil's second one). Never send real money to it.
const account = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const vault = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
const domain = vaultDomain({ chainId: 763373, vault });

const order = {
  domain,
  types: ORDER_TYPES,
  primaryType: "Order",
  message: {
    trader: account.address,
    market: "BTC",
    isLong: true,
    marginUsdc: 100_000_000n,
    leverage: 1000n,
    signedAt: 1_800_000_000n,
    nonce: 1n,
  },
};
const close = {
  domain,
  types: CLOSE_TYPES,
  primaryType: "ClosePosition",
  message: { trader: account.address, positionId: 7n, signedAt: 1_800_000_000n },
};
const transaction = {
  type: "eip1559",
  chainId: 763373,
  nonce: 5,
  gas: 300_000n,
  maxFeePerGas: 200_000_000n,
  maxPriorityFeePerGas: 1_000_000n,
  to: vault,
  value: 0n,
  data: encodeFunctionData({ abi: parseAbi(["function liquidatePosition(uint256,bytes)"]), args: [7n, "0x1234"] }),
};
const raw = await account.signTransaction(transaction);

console.log("trader         ", account.address);
console.log("order hash     ", hashTypedData(order));
console.log("order signature", await account.signTypedData(order));
console.log("close hash     ", hashTypedData(close));
console.log("close signature", await account.signTypedData(close));
console.log("transaction    ", raw);
console.log("  its hash     ", keccak256(raw));
