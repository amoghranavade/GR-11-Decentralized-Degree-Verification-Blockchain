const fs = require("node:fs/promises");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const hre = require("hardhat");

const { artifacts, ethers, network } = hre;

async function writeFrontendDeployment(contracts) {
  const providerNetwork = await ethers.provider.getNetwork();
  const deployment = {
    network: network.name,
    chainId: Number(providerNetwork.chainId),
    contracts: {},
  };

  for (const [name, contract] of Object.entries(contracts)) {
    const artifact = await artifacts.readArtifact(name);
    deployment.contracts[name] = {
      address: await contract.getAddress(),
      abi: artifact.abi,
    };
  }

  const outputPath = process.env.DEGREE_DEPLOYMENT_FILE
    ? path.resolve(process.env.DEGREE_DEPLOYMENT_FILE)
    : path.join(__dirname, "..", "frontend", "public", "deployment.json");
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, `${JSON.stringify(deployment, null, 2)}\n`);
  return outputPath;
}

async function main() {
  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error("Set PRIVATE_KEY to a dedicated, funded testnet deployer");
  if (await ethers.provider.getBalance(deployer.address) === 0n) throw new Error("Fund the deployer with test POL");
  console.log("Deploying with:", deployer.address);

  const accessControl = await ethers.deployContract("IssuerAccessControl", [deployer.address]);
  await accessControl.waitForDeployment();

  const didRegistry = await ethers.deployContract("DIDRegistry");
  await didRegistry.waitForDeployment();

  const auditLog = await ethers.deployContract("VerificationLog");
  await auditLog.waitForDeployment();

  const credentialStatus = await ethers.deployContract("CredentialStatus", [
    await accessControl.getAddress(),
    await didRegistry.getAddress(),
    await auditLog.getAddress(),
  ]);
  await credentialStatus.waitForDeployment();

  const linkReceipt = await (await auditLog.setWriter(await credentialStatus.getAddress())).wait();

  const contracts = {
    IssuerAccessControl: accessControl,
    DIDRegistry: didRegistry,
    VerificationLog: auditLog,
    CredentialStatus: credentialStatus,
  };
  const addresses = Object.fromEntries(
    await Promise.all(
      Object.entries(contracts).map(async ([name, contract]) => [name, await contract.getAddress()])
    )
  );
  const outputPath = await writeFrontendDeployment(contracts);
  if (network.name === "amoy") {
    let sourceCommit = null;
    try {
      sourceCommit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
      if (execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim()) sourceCommit += "-dirty";
    } catch {}
    const receipts = {};
    for (const [name, contract] of Object.entries(contracts)) {
      const receipt = await contract.deploymentTransaction().wait();
      receipts[name] = receiptInfo(receipt, addresses[name]);
    }
    const manifest = {
      chainId: 80002,
      deployedAt: new Date().toISOString(),
      sourceCommit,
      deployer: deployer.address,
      contracts: receipts,
      auditWriterLink: receiptInfo(linkReceipt),
    };
    const target = path.join(__dirname, "../deployments/amoy.json");
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`Public Amoy deployment manifest: ${target}`);
  }

  console.table(addresses);
  console.log(`Frontend deployment: ${outputPath}`);
}

function receiptInfo(receipt, address) {
  return {
    ...(address ? { address, explorer: `https://amoy.polygonscan.com/address/${address}` } : {}),
    transactionHash: receipt.hash,
    transactionUrl: `https://amoy.polygonscan.com/tx/${receipt.hash}`,
    blockNumber: receipt.blockNumber,
    gasUsed: receipt.gasUsed.toString(),
  };
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
