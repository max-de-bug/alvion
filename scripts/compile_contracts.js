// Compiles the contracts into artifacts/, from where scripts/deploy_ink.mjs deploys them.
const fs = require("fs");
const path = require("path");
const solc = require("solc");

const contractsDir = path.resolve(__dirname, "../contracts");
const artifactsDir = path.resolve(__dirname, "../artifacts");
const CONTRACTS = {
  AlvionPerpVault: "AlvionPerpVault.sol",
  AlvionPriceVerifier: "AlvionPriceVerifier.sol",
  AlvionLaunchpad: "AlvionLaunchpad.sol", // Holds the code of the coins, too
};

const MAX_CODE_SIZE = 24_576; // Bytes. No chain takes a bigger contract (EIP-170)

function compile() {
  console.log(`Compiling with solc ${solc.version()} (this takes about a minute)...`);

  const input = {
    language: "Solidity",
    sources: Object.fromEntries(
      Object.values(CONTRACTS).map((file) => [file, { content: fs.readFileSync(path.join(contractsDir, file), "utf8") }])
    ),
    settings: {
      // The same as [profile.deploy] in foundry.toml, so the tests cover the code that is deployed
      optimizer: { enabled: true, runs: 200 },
      viaIR: true,
      evmVersion: "cancun",
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"] } },
    },
  };
  const findImport = (file) => ({ contents: fs.readFileSync(path.join(contractsDir, file), "utf8") });
  const output = JSON.parse(solc.compile(JSON.stringify(input), { import: findImport }));

  for (const problem of output.errors ?? []) console.warn(problem.formattedMessage);
  if (output.errors?.some((e) => e.severity === "error")) process.exit(1);

  fs.mkdirSync(artifactsDir, { recursive: true });
  for (const [contractName, file] of Object.entries(CONTRACTS)) {
    const { abi, evm } = output.contracts[file][contractName];
    const size = evm.deployedBytecode.object.length / 2;
    if (size > MAX_CODE_SIZE) {
      console.error(`✗ ${contractName} is too big: ${size} bytes, but at most ${MAX_CODE_SIZE} can be deployed`);
      process.exit(1);
    }
    const artifactFile = path.join(artifactsDir, `${contractName}.json`);
    fs.writeFileSync(artifactFile, JSON.stringify({ contractName, abi, bytecode: `0x${evm.bytecode.object}` }, null, 2) + "\n");
    console.log(`✓ Saved ${path.relative(process.cwd(), artifactFile)} (${size} bytes when deployed)`);
  }
}

compile();
