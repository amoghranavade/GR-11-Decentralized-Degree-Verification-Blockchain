const { expect } = require("chai");
const { ethers } = require("hardhat");
const { readFile } = require("node:fs/promises");
const { join } = require("node:path");
const { loadFixture } = require("@nomicfoundation/hardhat-network-helpers");
const { deploySystem, registerStudent } = require("./helpers/deploySystem");

const attributes = {
  university: "Example University", program: "Computer Science",
  graduate: "Synthetic Student", studentNumber: "DEMO-001",
};
let vc, storage, zk, registryReader;
async function fixture() {
  const system = await deploySystem();
  const { accessControl, didRegistry, credentialStatus, university, student, employer } = system;
  await (await accessControl.addIssuer(university.address)).wait();
  await registerStudent(didRegistry, student);
  const domain = vc.credentialDomain(31337, await credentialStatus.getAddress());
  const credential = await vc.signCredential({ domain, signer: university, holder: student.address, attributes, level: 2 });
  const anchor = vc.validateCredential(domain, credential);
  await (await credentialStatus.connect(university).issueCredential(anchor, student.address)).wait();
  const request = { mode: "disclosure", challenge: vc.newChallenge(), verifier: employer.address };
  const params = { domain, credential, request, selected: ["university"], signer: student, controller: student.address };
  const registry = registryReader(ethers.provider, accessControl, didRegistry, credentialStatus);
  return { ...system, domain, credential, anchor, request, params, registry };
}

describe("Final credential workflow", function () {
  before(async function () {
    [vc, storage, zk, { registryReader }] = await Promise.all([
      import("../offchain/credential.mjs"), import("../offchain/storage.mjs"),
      import("../offchain/proof.mjs"), import("../offchain/registry.mjs"),
    ]);
  });

  it("checks disclosed claims and holder signature, then detects revocation", async function () {
    const { params, registry, credentialStatus, university, employer, auditLog, anchor } = await loadFixture(fixture);
    const presentation = await vc.makePresentation(params);
    const verify = { domain: params.domain, presentation, request: params.request, registry, requiredFields: ["university"] };
    expect(JSON.stringify(presentation)).not.to.include(attributes.graduate);
    expect(JSON.stringify(presentation)).not.to.include(attributes.studentNumber);
    expect(await vc.verifyPresentation(verify)).to.deep.equal({ anchor, valid: true, claims: { university: attributes.university } });
    const forged = structuredClone(presentation);
    forged.disclosures[0].value = "Forged University";
    await expect(vc.verifyPresentation({ ...verify, presentation: forged })).to.be.rejectedWith("Invalid disclosed claim");
    await expect(vc.verifyPresentation({ ...verify, request: { ...params.request, challenge: vc.newChallenge() } }))
      .to.be.rejectedWith("Invalid holder signature");
    await expect(vc.verifyPresentation({ ...verify, requiredFields: ["program"] })).to.be.rejectedWith("Required disclosures");
    await (await credentialStatus.connect(university).revokeCredential(anchor)).wait();
    expect((await vc.verifyPresentation(verify)).valid).to.equal(false);
    await expect(credentialStatus.connect(employer).verifyAndLog(anchor)).to.emit(auditLog, "CredentialVerified");
  });

  it("rejects an altered document, expired credential, and a different deployment", async function () {
    const { domain, credential } = await loadFixture(fixture);
    const altered = structuredClone(credential);
    altered.document.credentialSubject["urn:degree:graduate"] = "Different Student";
    expect(() => vc.validateCredential(domain, altered)).to.throw("does not match");
    expect(() => vc.validateCredential(domain, credential, credential.header.validUntil)).to.throw("validity period");
    expect(() => vc.validateCredential({ ...domain, chainId: 80002 }, credential)).to.throw("Invalid issuer signature");
  });

  it("requires current issuer approval and holder DID while preserving the anchor's status", async function () {
    const { params, registry, accessControl, credentialStatus, anchor, didRegistry, student, university, outsider } =
      await loadFixture(fixture);
    const presentation = await vc.makePresentation(params);
    const verify = { domain: params.domain, presentation, request: params.request, registry };
    await didRegistry.connect(student).changeController(student.address, outsider.address);
    await expect(vc.verifyPresentation(verify)).to.be.rejectedWith("Invalid holder signature");
    const rotated = await vc.makePresentation({ ...params, signer: outsider, controller: outsider.address });
    expect((await vc.verifyPresentation({ ...verify, presentation: rotated })).valid).to.equal(true);
    await accessControl.removeIssuer(university.address);
    await expect(vc.verifyPresentation({ ...verify, presentation: rotated })).to.be.rejectedWith("binding failed");
    await accessControl.addIssuer(university.address);
    await didRegistry.connect(outsider).deactivateDID(student.address);
    await expect(vc.verifyPresentation({ ...verify, presentation: rotated })).to.be.rejectedWith("binding failed");
    await accessControl.removeIssuer(university.address);
    expect(await credentialStatus.isValid(anchor)).to.equal(true);
    await (await credentialStatus.connect(university).revokeCredential(anchor)).wait();
    expect(await credentialStatus.isRevoked(anchor)).to.equal(true);
  });

  it("keeps issuer bitmap words independent across index 255/256", async function () {
    this.timeout(15000);
    const { credentialStatus, accessControl, university, secondUniversity, student } = await loadFixture(fixture);
    await accessControl.addIssuer(secondUniversity.address);
    const status = credentialStatus.connect(university);
    for (let index = 1; index <= 257; index++) {
      await status.issueCredential(ethers.id(`boundary-${index}`), student.address);
    }
    const before = ethers.id("boundary-255");
    const after = ethers.id("boundary-256");
    const next = ethers.id("boundary-257");
    const other = ethers.id("second-issuer");
    await credentialStatus.connect(secondUniversity).issueCredential(other, student.address);
    expect((await status.getCredential(before)).statusIndex).to.equal(255);
    expect((await status.getCredential(after)).statusIndex).to.equal(256);
    await status.revokeCredential(before);
    await status.revokeCredential(after);
    expect(await status.isRevoked(before)).to.equal(true);
    expect(await status.isRevoked(after)).to.equal(true);
    expect(await status.isValid(next)).to.equal(true);
    expect(await status.isValid(other)).to.equal(true);
  });

  it("encrypts a complete signed credential before storage and rejects unauthorized decryption", async function () {
    const { credential, domain, anchor } = await loadFixture(fixture);
    const records = new Map();
    const ipfs = {
      add: async (data) => { records.set("test-backup", data); return "test-backup"; },
      read: async (cid) => records.get(cid),
    };
    const backup = await storage.backupCredential(credential, ipfs);
    const record = await ipfs.read(backup.cid);
    expect(Object.keys(record)).to.deep.equal(["version", "iv", "ciphertext"]);
    expect(JSON.stringify(record)).not.to.include(attributes.graduate);
    expect(vc.validateCredential(domain, await storage.restoreCredential(backup, ipfs))).to.equal(anchor);
    await expect(storage.restoreCredential({ ...backup, key: vc.newChallenge() }, ipfs)).to.be.rejectedWith("Could not decrypt");
    const suffix = record.ciphertext.endsWith("00") ? "01" : "00";
    await expect(storage.decryptCredential({ ...record, ciphertext: record.ciphertext.slice(0, -2) + suffix }, backup.key))
      .to.be.rejectedWith("Could not decrypt");
  });

  if (process.env.TEST_PROOF === "1") {
    it("generates and verifies a real credential-bound Groth16 proof", async function () {
      this.timeout(30000);
      const { params, registry, credential, anchor } = await loadFixture(fixture);
      const directory = join(__dirname, "../frontend/public/proof");
      const paths = { wasm: join(directory, "degree.wasm"), zkey: join(directory, "degree.zkey") };
      const key = JSON.parse(await readFile(join(directory, "verification_key.json"), "utf8"));
      const request = { ...params.request, mode: "proof" };
      const presentation = await vc.makePresentation({ ...params, request, prove: (degree, commitment) =>
        zk.proveDegree(degree, commitment, paths) });
      expect(presentation.disclosures).to.deep.equal([]);
      expect(presentation).not.to.have.property("degree");
      const verify = { domain: params.domain, presentation, request, registry,
        verifyProof: (commitment, proof) => zk.verifyDegree(commitment, proof, key) };
      expect(await vc.verifyPresentation(verify)).to.deep.equal({ anchor, valid: true, claims: {} });
      const otherCommitment = vc.degreeCommitment(3, credential.degree.salt);
      expect(await zk.verifyDegree(otherCommitment, presentation.proof, key)).to.equal(false);
      const bachelors = { level: 1, salt: credential.degree.salt };
      await expect(zk.proveDegree(bachelors, vc.degreeCommitment(1, bachelors.salt), paths))
        .to.be.rejectedWith("does not meet");
      const { groth16 } = await import("snarkjs");
      await expect(groth16.fullProve({
        commitment: vc.degreeCommitment(1, bachelors.salt),
        level: "1", salt: BigInt(bachelors.salt).toString(),
      }, paths.wasm, paths.zkey, undefined, undefined, { singleThread: true })).to.be.rejected;
    });
  }
});
