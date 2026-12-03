import {
  AbiCoder, TypedDataEncoder, ZeroAddress, getAddress, hexlify, isHexString,
  keccak256, toUtf8Bytes, verifyTypedData,
} from "ethers";
import { poseidon2 } from "poseidon-lite/poseidon2";

const abi = AbiCoder.defaultAbiCoder();
export const fields = Object.freeze(["university", "program", "graduate", "studentNumber"]);
export const degreeLevels = Object.freeze({ 1: "Bachelor's", 2: "Master's", 3: "Doctorate" });
const context = "https://www.w3.org/ns/credentials/v2";
const credentialTypes = { DegreeCredential: [
  { name: "id", type: "bytes32" },
  { name: "issuer", type: "address" },
  { name: "holder", type: "address" },
  { name: "validFrom", type: "uint64" },
  { name: "validUntil", type: "uint64" },
  { name: "claimsRoot", type: "bytes32" },
  { name: "degreeCommitment", type: "uint256" },
] };
const presentationTypes = { DegreePresentation: [
  { name: "anchor", type: "bytes32" },
  { name: "verifier", type: "address" },
  { name: "challenge", type: "bytes32" },
  { name: "contentHash", type: "bytes32" },
] };
const digest = (text) => keccak256(toUtf8Bytes(text));
export const randomBytes = (size) => globalThis.crypto.getRandomValues(new Uint8Array(size));
export const newChallenge = () => hexlify(randomBytes(32));
const leaf = ({ field, value, salt }) =>
  keccak256(abi.encode(["string", "string", "bytes32"], [field, value, salt]));
const root = (commitments) =>
  keccak256(abi.encode(["bytes32[4]"], [fields.map((field) => commitments[field])]));
export const credentialDomain = (chainId, verifyingContract) =>
  ({ name: "Group 11 Degree Registry", version: "1", chainId, verifyingContract });
export const did = (chainId, address) => `did:degree:${chainId}:${getAddress(address).toLowerCase()}`;
export const anchorFor = (domain, header) => TypedDataEncoder.hash(domain, credentialTypes, header);

// The key listed in the document is the wallet that controls the DID, which changes after a rotation.
export function makeDIDDocument(chainId, address, controller = address) {
  const id = did(chainId, address);
  const key = `${id}#wallet`;
  return {
    "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/suites/secp256k1recovery-2020/v2"],
    id,
    verificationMethod: [{
      id: key, type: "EcdsaSecp256k1RecoveryMethod2020", controller: id,
      blockchainAccountId: `eip155:${chainId}:${getAddress(controller)}`,
    }],
    authentication: [key],
  };
}

export const degreeCommitment = (level, salt) => {
  if (!Object.hasOwn(degreeLevels, level) || !isHexString(salt, 16)) {
    throw new Error("Invalid degree level or commitment salt");
  }
  return poseidon2([BigInt(level), BigInt(salt)]).toString();
};

function vcDocument(domain, header, claims, level) {
  return {
    "@context": [context],
    id: `urn:uuid:${header.id.slice(2, 10)}-${header.id.slice(10, 14)}-${header.id.slice(14, 18)}-${header.id.slice(18, 22)}-${header.id.slice(22, 34)}`,
    type: ["VerifiableCredential"],
    issuer: did(domain.chainId, header.issuer),
    validFrom: new Date(header.validFrom * 1000).toISOString(),
    validUntil: new Date(header.validUntil * 1000).toISOString(),
    credentialSubject: {
      id: did(domain.chainId, header.holder),
      ...Object.fromEntries(fields.map((field) => [`urn:degree:${field}`, claims[field].value])),
      "urn:degree:level": degreeLevels[level],
    },
  };
}

export async function signCredential({ domain, signer, holder, attributes, level, now }) {
  const issuer = getAddress(await signer.getAddress());
  const claims = Object.fromEntries(fields.map((field) => {
    const value = attributes[field]?.trim();
    if (!value || value.length > 200) throw new Error(`Enter a value for ${field} (up to 200 characters)`);
    return [field, { field, value, salt: newChallenge() }];
  }));
  const commitments = Object.fromEntries(fields.map((field) => [field, leaf(claims[field])]));
  const salt = hexlify(randomBytes(16));
  const validFrom = now ?? Math.floor(Date.now() / 1000);
  const header = {
    id: `0x${globalThis.crypto.randomUUID().replaceAll("-", "")}${"0".repeat(32)}`,
    issuer, holder: getAddress(holder), validFrom, validUntil: validFrom + 365 * 86400,
    claimsRoot: root(commitments), degreeCommitment: degreeCommitment(level, salt),
  };
  if (header.holder === ZeroAddress) throw new Error("Holder wallet is required");
  const signature = await signer.signTypedData(domain, credentialTypes, header);
  const document = vcDocument(domain, header, claims, level);
  return { version: 1, document, header, signature, commitments, claims, degree: { level, salt } };
}

function validateIssuer(domain, { version, header, signature, commitments }, now) {
  if (version !== 1 || !header || !commitments ||
      !fields.every((field) => isHexString(commitments[field], 32)) ||
      root(commitments) !== header.claimsRoot) throw new Error("Invalid credential commitments");
  if (!Number.isSafeInteger(header.validFrom) || !Number.isSafeInteger(header.validUntil) ||
      header.validFrom > now || header.validUntil <= now) throw new Error("Credential is outside its validity period");
  if (verifyTypedData(domain, credentialTypes, header, signature) !== getAddress(header.issuer)) {
    throw new Error("Invalid issuer signature");
  }
  return anchorFor(domain, header);
}

function validateDisclosure(disclosures, commitments) {
  if (!Array.isArray(disclosures) || disclosures.length > fields.length) {
    throw new Error("Invalid disclosures");
  }
  const seen = new Set();
  for (const entry of disclosures) {
    if (!fields.includes(entry.field) || seen.has(entry.field) || typeof entry.value !== "string" ||
        !isHexString(entry.salt, 32) || leaf(entry) !== commitments[entry.field]) {
      throw new Error("Invalid disclosed claim");
    }
    seen.add(entry.field);
  }
}

export function validateCredential(domain, credential, now = Math.floor(Date.now() / 1000)) {
  const anchor = validateIssuer(domain, credential, now);
  const { claims, commitments, degree, document, header } = credential;
  const disclosures = fields.map((field) => {
    if (claims[field]?.field !== field) throw new Error("Missing credential claim");
    return claims[field];
  });
  validateDisclosure(disclosures, commitments);
  if (degreeCommitment(degree.level, degree.salt) !== header.degreeCommitment) {
    throw new Error("Degree level does not match the signed commitment");
  }
  // Compare semantic values without depending on JSON property ordering.
  const normalize = (value) => {
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.keys(value).sort().map((key) => [key, normalize(value[key])]));
    }
    return value;
  };
  if (JSON.stringify(normalize(document)) !== JSON.stringify(normalize(vcDocument(domain, header, claims, degree.level)))) {
    throw new Error("Credential document does not match the signed claims");
  }
  return anchor;
}

function presentationData(anchor, request, disclosures, proof) {
  if (!isHexString(request.challenge, 32)) throw new Error("A verifier challenge is required");
  if (request.mode !== "disclosure" && request.mode !== "proof") throw new Error("Unknown request mode");
  const payload = {
    mode: request.mode,
    disclosures: disclosures.map(({ field, value, salt }) => [field, value, salt]),
    proof: proof ? [proof.pi_a, proof.pi_b, proof.pi_c, proof.protocol, proof.curve] : null,
  };
  return { anchor, verifier: getAddress(request.verifier), challenge: request.challenge,
    contentHash: digest(JSON.stringify(payload)) };
}

export async function makePresentation({ domain, credential, request, selected = [], prove, signer, controller }) {
  const anchor = validateCredential(domain, credential);
  if (getAddress(await signer.getAddress()) !== getAddress(controller)) {
    throw new Error("Select the holder's current DID controller wallet");
  }
  if (selected.some((field) => !fields.includes(field))) throw new Error("Unknown disclosure field");
  const disclosures = request.mode === "disclosure"
    ? fields.filter((field) => selected.includes(field)).map((field) => credential.claims[field]) : [];
  if (request.mode === "disclosure" && disclosures.length === 0) throw new Error("Select at least one claim");
  const proof = request.mode === "proof" ? await prove(credential.degree, credential.header.degreeCommitment) : null;
  const holderSignature = await signer.signTypedData(domain, presentationTypes,
    presentationData(anchor, request, disclosures, proof));
  const { version, header, signature, commitments } = credential;
  return { version, header, signature, commitments, disclosures, proof, holderSignature };
}

export async function verifyPresentation({ domain, presentation, request, registry, verifyProof, requiredFields = [] }) {
  const anchor = validateIssuer(domain, presentation, Math.floor(Date.now() / 1000));
  const { header, commitments, disclosures, proof, holderSignature } = presentation;
  validateDisclosure(disclosures, commitments);
  const { issuerApproved, holderActive, controller, record, active } = await registry(anchor, header);
  if (!issuerApproved || !holderActive || getAddress(record.issuer) !== getAddress(header.issuer) ||
      getAddress(record.holder) !== getAddress(header.holder)) {
    throw new Error("Issuer approval, holder DID, or on-chain credential binding failed");
  }
  const signer = verifyTypedData(domain, presentationTypes,
    presentationData(anchor, request, disclosures, proof), holderSignature);
  if (signer !== getAddress(controller)) throw new Error("Invalid holder signature for this verifier request");
  if (request.mode === "disclosure") {
    if (proof || !disclosures.length || requiredFields.some((field) =>
      !disclosures.some((entry) => entry.field === field))) throw new Error("Required disclosures are missing");
  } else if (disclosures.length || !proof || !(await verifyProof(header.degreeCommitment, proof))) {
    throw new Error("Invalid degree proof");
  }
  return { anchor, valid: active, claims: Object.fromEntries(disclosures.map(({ field, value }) => [field, value])) };
}
