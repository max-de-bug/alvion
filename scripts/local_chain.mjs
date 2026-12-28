// A local chain that works like Ink: a block every second, Multicall3 and a USDC like Circle's.
// Used by `npm run dev:local`, `npm run test:settlement` and `npm run test:launchpad`. Needs Foundry (anvil and forge),
// and Rust for the engine.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createTestClient, createWalletClient, http, parseUnits, publicActions,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Where it is on Ink
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";

/** Anvil's accounts. Everybody knows their keys, so they must never hold anything real. */
export const account = (addressIndex) =>
  mnemonicToAccount("test test test test test test test test test test test junk", { addressIndex });
export const privateKey = (hdAccount) => `0x${Buffer.from(hdAccount.getHdKey().privateKey).toString("hex")}`;

/** The engine's program: ENGINE_BIN if it is set, or else the one that cargo builds now. */
export function engineBinary() {
  if (process.env.ENGINE_BIN) return process.env.ENGINE_BIN;
  console.log("Building the engine. The first time takes a few minutes...");
  execFileSync("cargo", ["build", "--manifest-path", "clob-engine/Cargo.toml"], { cwd: root, stdio: "inherit" });
  return path.resolve(root, process.env.CARGO_TARGET_DIR ?? "clob-engine/target", "debug/alvion-clob-engine");
}

const compiled = (name) => {
  const file = path.join(root, "contracts/out", `${name}.json`);
  const { abi, bytecode, deployedBytecode } = JSON.parse(fs.readFileSync(file, "utf8"));
  return { abi, bytecode: bytecode.object, code: deployedBytecode.object };
};

export const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer().once("error", reject).listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/**
 * Starts anvil and sets it up. `start(command, args)` must start a process and return it. The caller stops it.
 * `wallet` sends from anvil's first account, which also deployed the USDC.
 */
export async function startLocalChain({ start }) {
  execFileSync("forge", ["build"], { cwd: root, stdio: "ignore" }); // Compiles the stand-ins in contracts/test/mocks
  const port = await freePort();
  const rpcUrl = `http://127.0.0.1:${port}`;
  const anvil = start("anvil", ["--port", String(port), "--silent"]);
  const chain = { ...foundry, rpcUrls: { default: { http: [rpcUrl] } } };
  const node = createTestClient({ mode: "anvil", chain, transport: http(rpcUrl) }).extend(publicActions);
  for (let tries = 0; !(await node.getChainId().catch(() => null)); tries++) {
    if (tries === 100 || anvil.exitCode !== null) throw new Error("anvil did not start");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  const wallet = createWalletClient({ account: account(0), chain, transport: http(rpcUrl) });
  const run = async (hash) => node.waitForTransactionReceipt({ hash, pollingInterval: 100 });
  await node.setCode({ address: MULTICALL3, bytecode: compiled("MockMulticall3.sol/MockMulticall3").code });
  const usdc = compiled("MockUSDC.sol/MockUSDC");
  const { contractAddress: usdcAddress } = await run(await wallet.deployContract(usdc));

  return {
    anvil,
    rpcUrl,
    chain,
    node,
    wallet,
    run,
    usdc: usdcAddress,
    usdcAbi: usdc.abi,
    /** Creates test USDC. */
    mint: async (to, amount) =>
      run(await wallet.writeContract({
        address: usdcAddress, abi: usdc.abi, functionName: "mint", args: [to, parseUnits(String(amount), 6)],
      })),
    /** From here on a block comes every second, as on Ink. Until then, whenever there is a transaction. */
    startBlocks: () => node.setIntervalMining({ interval: 1 }),
    /** The time on the chain: usually this computer's, unless a test moved it ahead. */
    clock: async () => Math.max(Date.now() / 1000, Number((await node.getBlock()).timestamp)),
  };
}
