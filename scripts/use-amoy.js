const assert = require("node:assert/strict");
const { readFile, writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const { artifacts, ethers } = require("hardhat");

async function main() {
  const manifestPath = join(__dirname, "../deployments/amoy.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  assert.equal(manifest.chainId, 80002, "Invalid Amoy deployment manifest");
  const names = ["IssuerAccessControl", "DIDRegistry", "VerificationLog", "CredentialStatus"];
  const contracts = Object.fromEntries(await Promise.all(names.map(async (name) => {
    const address = ethers.getAddress(manifest.contracts[name].address);
    const { abi } = await artifacts.readArtifact(name);
    return [name, { address, abi }];
  })));
  const target = join(__dirname, "../frontend/public/deployment.json");
  await writeFile(target, JSON.stringify({ network: "amoy", chainId: 80002, contracts }, null, 2) + "\n");
  console.log(`Frontend configured for Amoy at ${target}`);
}

main().catch((error) => {
  console.error(error.code === "ENOENT" ? "Missing deployments/amoy.json. Deploy to Amoy or obtain the public deployment manifest." : error);
  process.exitCode = 1;
});
