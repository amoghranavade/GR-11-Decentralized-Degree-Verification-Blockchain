const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const { dirname, join } = require("node:path");
const { performance } = require("node:perf_hooks");
const { ethers, network } = require("hardhat");
const { deploySystem } = require("../test/helpers/deploySystem");

const sizes = [1, 10, 100, 256, 1000];
const boundaries = new Set([0, 1, 255, 256, 257]);
const stats = (values) => ({
  samples: values.length,
  min: Math.min(...values),
  mean: values.reduce((sum, number) => sum + number, 0) / values.length,
  max: Math.max(...values),
});
const timed = async (run) => {
  const start = performance.now();
  const value = await run();
  return { value, ms: performance.now() - start };
};
const sizeOf = (value) => Buffer.byteLength(JSON.stringify(value));

async function main() {
  assert.equal(network.name, "hardhat", "Benchmarks use a disposable Hardhat chain");
  const [vc, zk, storage, { kuboClient }] = await Promise.all([
    import("../offchain/credential.mjs"), import("../offchain/proof.mjs"),
    import("../offchain/storage.mjs"), import("../offchain/kubo.mjs"),
  ]);
  const system = await deploySystem();
  const { accessControl, didRegistry, auditLog, credentialStatus, writerLinkReceipt,
    university, student, employer, outsider } = system;
  const gas = {};
  const receiptGas = async (method, tx) => {
    const { gasUsed } = await tx.wait();
    (gas[method] ??= []).push(Number(gasUsed));
    return Number(gasUsed);
  };
  for (const [name, contract] of Object.entries({
    IssuerAccessControl: accessControl, DIDRegistry: didRegistry, VerificationLog: auditLog,
    CredentialStatus: credentialStatus,
  })) {
    await receiptGas(`deploy ${name}`, contract.deploymentTransaction());
  }
  gas["VerificationLog.setWriter"] = [Number(writerLinkReceipt.gasUsed)];
  for (let sample = 0; sample < 5; sample++) {
    const didWallet = ethers.Wallet.createRandom().connect(ethers.provider);
    await ethers.provider.send("hardhat_setBalance", [didWallet.address, "0x56bc75e2d63100000"]);
    const uri = "ipfs://bafkreihueb3n335f7tjbnq4beulnatqt4sirbqgnszghgxixzttveygniu";
    await receiptGas("registerDID", await didRegistry.connect(didWallet).registerDID(ethers.id(`did:${sample}`), uri));
    await receiptGas("updateDocument", await didRegistry.connect(didWallet).updateDocument(didWallet.address, ethers.id(`updated:${sample}`), uri));
    await receiptGas("changeController", await didRegistry.connect(didWallet).changeController(didWallet.address, outsider.address));
    await receiptGas("deactivateDID", await didRegistry.connect(outsider).deactivateDID(didWallet.address));
    await receiptGas("addIssuer", await accessControl.addIssuer(outsider.address));
    await receiptGas("removeIssuer", await accessControl.removeIssuer(outsider.address));
  }
  await (await accessControl.addIssuer(university.address)).wait();
  await (await didRegistry.connect(student).registerDID(ethers.id("benchmark-did"), "ipfs://benchmark-did")).wait();
  const scalability = [];
  const bitmap = [];
  const issuerStatus = credentialStatus.connect(university);
  const registrar = new Map();
  const keys = [];
  for (let index = 0; index < sizes.at(-1); index++) {
    const anchor = ethers.id(`benchmark:degree:${index}`);
    const issueGas = await receiptGas("issueCredential", await issuerStatus.issueCredential(anchor, student.address));
    registrar.set(anchor, true);
    keys.push(anchor);
    if (boundaries.has(index)) {
      const revokeGas = await receiptGas("revokeCredential", await issuerStatus.revokeCredential(anchor));
      registrar.set(anchor, false);
      bitmap.push({ index, word: Math.floor(index / 256), issueGas, revokeGas });
    }
    if (sizes.includes(index + 1)) {
      const viewMs = [];
      const mapMs = [];
      for (let sample = 0; sample < 30; sample++) {
        const probe = keys[sample % keys.length];
        const rpc = await timed(() => credentialStatus.isValid(probe));
        const start = performance.now();
        const central = registrar.get(probe);
        mapMs.push(performance.now() - start);
        assert.equal(central, rpc.value);
        viewMs.push(rpc.ms);
      }
      scalability.push({ credentials: index + 1, hardhatViewMs: stats(viewMs), inMemoryLookupMs: stats(mapMs) });
    }
  }
  for (const anchor of keys.slice(-5)) {
    await receiptGas("verifyAndLog", await credentialStatus.connect(employer).verifyAndLog(anchor));
  }
  const proofPath = join(__dirname, "../frontend/public/proof");
  const proofFiles = { wasm: join(proofPath, "degree.wasm"), zkey: join(proofPath, "degree.zkey") };
  const key = JSON.parse(await fs.readFile(join(proofPath, "verification_key.json"), "utf8"));
  const domain = vc.credentialDomain(31337, await credentialStatus.getAddress());
  const attributes = {
    university: "Example University", program: "Computer Science", graduate: "Synthetic Student", studentNumber: "DEMO-001",
  };
  const measurements = [];
  const ipfs = process.env.BENCHMARK_IPFS === "1" ? kuboClient(process.env.KUBO_RPC_URL) : null;
  for (let sample = 0; sample < 5; sample++) {
    const credential = await vc.signCredential({ domain, signer: university, holder: student.address, attributes, level: 2 });
    const request = { verifier: employer.address, challenge: vc.newChallenge() };
    const common = { credential, domain, signer: student, controller: student.address };
    const disclosure = await vc.makePresentation({
      ...common, request: { ...request, mode: "disclosure" }, selected: ["university"],
    });
    const commitment = credential.header.degreeCommitment;
    let proveMs;
    const proof = await vc.makePresentation({ ...common, request: { ...request, mode: "proof" },
      prove: async (degree) => {
        const created = await timed(() => zk.proveDegree(degree, commitment, proofFiles));
        proveMs = created.ms;
        return created.value;
      },
    });
    const checked = await timed(() => zk.verifyDegree(commitment, proof.proof, key));
    assert.ok(checked.value);
    const { encrypted, key: backupKey } = await storage.encryptCredential(credential);
    let ipfsRoundTrip;
    if (ipfs) {
      const upload = await timed(() => ipfs.add(encrypted));
      const retrieval = await timed(() => ipfs.read(upload.value));
      assert.deepEqual(await storage.decryptCredential(retrieval.value, backupKey), credential);
      ipfsRoundTrip = { uploadMs: upload.ms, retrievalMs: retrieval.ms };
    }
    measurements.push({ proveMs, verifyMs: checked.ms, credentialBytes: sizeOf(credential),
      selectivePresentationBytes: sizeOf(disclosure), proofPresentationBytes: sizeOf(proof),
      proofBytes: sizeOf(proof.proof), encryptedBackupBytes: sizeOf(encrypted), ipfsRoundTrip });
  }
  const { execFileSync } = require("node:child_process");
  const report = {
    environment: {
      timestamp: new Date().toISOString(), platform: os.platform(), architecture: os.arch(), node: process.version,
      hardhat: require("hardhat/package.json").version, compiler: "solc 0.8.24, optimizer 200",
      chainId: 31337, sourceBaseCommit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      dirtyTree: Boolean(execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim()),
    },
    notes: "Receipt gas excludes fees. eth_call is read-only. The Map baseline is an in-process lookup without network or registrar overhead. First proof sample includes library initialization.",
    gasUnits: Object.fromEntries(Object.entries(gas).map(([method, values]) => [method, stats(values)])),
    scalability, bitmap, measurements,
  };
  if (process.env.BENCHMARK_OUT) {
    await fs.mkdir(dirname(process.env.BENCHMARK_OUT), { recursive: true });
    await fs.writeFile(process.env.BENCHMARK_OUT, JSON.stringify(report, null, 2) + "\n");
  } else console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => globalThis.curve_bn128?.terminate());
