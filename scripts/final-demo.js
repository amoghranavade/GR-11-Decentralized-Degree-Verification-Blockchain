const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { join } = require("node:path");
const { ethers, network } = require("hardhat");
const { deploySystem } = require("../test/helpers/deploySystem");

async function useAmoy() {
  const manifest = JSON.parse(await readFile(join(__dirname, "../deployments/amoy.json"), "utf8"));
  const { contracts, chainId } = manifest;
  assert.equal(chainId, 80002, "Manifest must use Amoy");
  for (const { address } of Object.values(contracts)) {
    assert.notEqual(await ethers.provider.getCode(address), "0x", `No bytecode at ${address}`);
  }
  const [admin] = await ethers.getSigners();
  assert.ok(admin && ethers.getAddress(admin.address) === ethers.getAddress(manifest.deployer),
    "Use the funded deployment admin wallet");
  const [university, student, employer] = ["UNIVERSITY", "STUDENT", "EMPLOYER"].map((role) => {
    const key = process.env[`${role}_PRIVATE_KEY`];
    assert.ok(key, `Set ${role}_PRIVATE_KEY to a dedicated test wallet`);
    return new ethers.Wallet(key, ethers.provider);
  });
  const addresses = new Set([admin, university, student, employer].map(({ address }) => address.toLowerCase()));
  assert.equal(addresses.size, 4, "Use a different wallet for each role");
  for (const address of addresses) assert.ok(await ethers.provider.getBalance(address) > 0n, "Fund all four test wallets");
  const [accessControl, didRegistry, auditLog, credentialStatus] = await Promise.all(
    ["IssuerAccessControl", "DIDRegistry", "VerificationLog", "CredentialStatus"]
      .map((name) => ethers.getContractAt(name, contracts[name].address, admin)));
  assert.equal(await credentialStatus.accessControl(), await accessControl.getAddress());
  assert.equal(await credentialStatus.didRegistry(), await didRegistry.getAddress());
  assert.equal(await credentialStatus.auditLog(), await auditLog.getAddress());
  assert.equal(await auditLog.writer(), await credentialStatus.getAddress());
  assert.ok(await accessControl.hasRole(ethers.ZeroHash, admin.address), "Deployment admin role is missing");
  return { admin, university, student, employer, accessControl, didRegistry, auditLog, credentialStatus };
}

async function main() {
  assert.ok(network.name === "hardhat" || network.name === "amoy", "Use Hardhat or Amoy");
  if (network.name === "amoy") assert.equal(process.env.RUN_AMOY_SMOKE, "1",
    "Set RUN_AMOY_SMOKE=1 to send transactions using test POL");
  const [vc, storage, zk, { kuboClient }, { registryReader }] = await Promise.all([
    import("../offchain/credential.mjs"), import("../offchain/storage.mjs"), import("../offchain/proof.mjs"),
    import("../offchain/kubo.mjs"), import("../offchain/registry.mjs"),
  ]);
  const proofDir = join(__dirname, "../frontend/public/proof");
  const paths = { wasm: join(proofDir, "degree.wasm"), zkey: join(proofDir, "degree.zkey") };
  const key = JSON.parse(await readFile(join(proofDir, "verification_key.json"), "utf8"));
  const checkProof = (commitment, proof) => zk.verifyDegree(commitment, proof, key);
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const ipfs = kuboClient(process.env.KUBO_RPC_URL);
  const system = chainId === 80002 ? await useAmoy() : await deploySystem();
  const { university, student, employer, accessControl, didRegistry, auditLog, credentialStatus } = system;
  const domain = vc.credentialDomain(chainId, await credentialStatus.getAddress());
  const transactions = [];
  const record = async (action, response) => {
    const receipt = await response.wait();
    transactions.push({ action, hash: receipt.hash, blockNumber: receipt.blockNumber, gasUsed: receipt.gasUsed.toString() });
    return receipt;
  };
  const before = await didRegistry.getDID(student.address);
  let activeDID = before.documentURI;
  if (!before.active) {
    assert.equal(before.controller, ethers.ZeroAddress, "Use a student wallet whose DID has not been deactivated");
    const document = vc.makeDIDDocument(chainId, student.address);
    activeDID = `ipfs://${await ipfs.add(document)}`;
    await record("register DID", await didRegistry.connect(student).registerDID(ethers.id(JSON.stringify(document)), activeDID));
  }
  if (!(await accessControl.isIssuer(university.address))) {
    await record("approve issuer", await accessControl.addIssuer(university.address));
  }
  const credential = await vc.signCredential({
    domain, signer: university, holder: student.address, level: 2,
    attributes: { university: "Example University", program: "Computer Science", graduate: "Synthetic Student", studentNumber: "DEMO-001" },
  });
  const anchor = vc.validateCredential(domain, credential);
  await record("issue", await credentialStatus.connect(university).issueCredential(anchor, student.address));
  const backup = await storage.backupCredential(credential, ipfs);
  const restored = await storage.restoreCredential(backup, ipfs);
  assert.deepEqual(restored, credential, "Retrieved ciphertext must decrypt to the original credential");
  console.log("Signed credential anchored and encrypted IPFS backup restored");
  console.log(`DID URI: ${activeDID}\nEncrypted backup CID: ${backup.cid}`);
  const registry = registryReader(ethers.provider, accessControl, didRegistry, credentialStatus);
  const controller = (await didRegistry.getDID(student.address)).controller;
  const verifier = employer.address;
  const disclosureRequest = { verifier, mode: "disclosure", challenge: vc.newChallenge() };
  const common = { domain, credential: restored, signer: student, controller };
  const disclosure = await vc.makePresentation({ ...common, request: disclosureRequest, selected: ["university"] });
  const result = await vc.verifyPresentation({
    domain, presentation: disclosure, request: disclosureRequest, registry, requiredFields: ["university"],
  });
  assert.deepEqual(result.claims, { university: "Example University" });
  assert.equal(result.valid, true);
  console.log("Selective disclosure verified: only the university name was shared");
  const request = { verifier, mode: "proof", challenge: vc.newChallenge() };
  const presentation = await vc.makePresentation({ ...common, request, prove: (degree, commitment) =>
    zk.proveDegree(degree, commitment, paths) });
  const verify = { domain, presentation, request, registry, verifyProof: checkProof };
  assert.equal((await vc.verifyPresentation(verify)).valid, true);
  console.log("Groth16 proof verified: at least a Master's, with no disclosed degree value");
  const log = async (valid) => {
    const receipt = await record("log status", await credentialStatus.connect(employer).verifyAndLog(anchor));
    const event = receipt.logs.filter((entry) => entry.address === auditLog.target).map((entry) =>
      auditLog.interface.parseLog(entry)).find((entry) => entry?.name === "CredentialVerified");
    assert.equal(event?.args.valid, valid);
  };
  await log(true);
  await record("revoke", await credentialStatus.connect(university).revokeCredential(anchor));
  assert.equal((await vc.verifyPresentation(verify)).valid, false);
  await log(false);
  console.log("Same presentation after revocation: INVALID");
  console.table(transactions);
  if (chainId === 80002) {
    const { writeFile } = require("node:fs/promises");
    await writeFile(join(__dirname, "../deployments/amoy-smoke.json"), JSON.stringify({
      chainId, anchor, testedAt: new Date().toISOString(), transactions,
    }, null, 2) + "\n");
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => globalThis.curve_bn128?.terminate());
