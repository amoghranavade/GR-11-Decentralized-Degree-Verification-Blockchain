import { getBytes, hexlify, isHexString } from "ethers";
import { randomBytes } from "./credential.mjs";

export const isCID = (cid) => typeof cid === "string" && /^(?:b[a-z2-7]{25,120}|Qm[1-9A-HJ-NP-Za-km-z]{44})$/.test(cid);
const aad = new TextEncoder().encode("degree-credential-backup:v1");
const algorithm = (iv) => ({ name: "AES-GCM", iv, additionalData: aad });
const encode = (value) => new TextEncoder().encode(JSON.stringify(value));
const decode = (value) => JSON.parse(new TextDecoder().decode(value));
export const isEncryptedBackup = (value) => value?.version === 1 && Object.keys(value).length === 3 &&
  isHexString(value.iv, 12) && isHexString(value.ciphertext, true) && value.ciphertext.length > 34;

export async function encryptCredential(credential) {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cryptoKey = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
  const ciphertext = await crypto.subtle.encrypt(algorithm(iv), cryptoKey, encode(credential));
  return { key: hexlify(key), encrypted: { version: 1, iv: hexlify(iv), ciphertext: hexlify(new Uint8Array(ciphertext)) } };
}

export async function decryptCredential(encrypted, key) {
  if (!isEncryptedBackup(encrypted) || !isHexString(key, 32)) throw new Error("Invalid backup or key");
  const cryptoKey = await crypto.subtle.importKey("raw", getBytes(key), "AES-GCM", false, ["decrypt"]);
  try {
    return decode(await crypto.subtle.decrypt(algorithm(getBytes(encrypted.iv)), cryptoKey, getBytes(encrypted.ciphertext)));
  } catch {
    throw new Error("Could not decrypt backup with that key");
  }
}

async function ipfsResponse(response) {
  if (!response.ok) throw new Error(`IPFS request failed (${response.status}). Check that the Kubo daemon is running.`);
  return response.json();
}

export function ipfsClient(base = "/api/credential-ipfs") {
  return {
    async add(value) {
      const response = await fetch(`${base}/add`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value),
      });
      const { cid } = await ipfsResponse(response);
      if (!isCID(cid)) throw new Error("IPFS did not return a CID");
      return cid;
    },
    async read(cid) {
      if (!isCID(cid)) throw new Error("Enter a valid IPFS CID");
      return ipfsResponse(await fetch(`${base}/get?cid=${encodeURIComponent(cid)}`));
    },
  };
}

export async function backupCredential(credential, ipfs) {
  const { encrypted, key } = await encryptCredential(credential);
  return { cid: await ipfs.add(encrypted), key };
}

export async function restoreCredential({ cid, key }, ipfs) {
  return decryptCredential(await ipfs.read(cid), key);
}
