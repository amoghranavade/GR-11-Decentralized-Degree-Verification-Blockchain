import { isDeepStrictEqual } from "node:util";
import { isAddress } from "ethers";
import { makeDIDDocument } from "./credential.mjs";
import { isCID, isEncryptedBackup } from "./storage.mjs";

const maxBytes = 128 * 1024;
const api = "/api/credential-ipfs";

function isPublicDID(value) {
  const match = typeof value?.id === "string" && /^did:degree:(31337|80002):(0x[0-9a-f]{40})$/.exec(value.id);
  const controller = String(value?.verificationMethod?.[0]?.blockchainAccountId ?? "").split(":")[2];
  return Boolean(match) && isAddress(controller)
    && isDeepStrictEqual(value, makeDIDDocument(Number(match[1]), match[2], controller));
}

export function kuboClient(endpoint = "http://127.0.0.1:5001") {
  async function rpc(operation, params, body) {
    const url = new URL(`api/v0/${operation}`, `${endpoint.replace(/\/$/, "")}/`);
    url.search = params.toString();
    const response = await fetch(url, { method: "POST", body, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`Kubo ${operation} returned ${response.status}`);
    let text = "";
    const decoder = new TextDecoder();
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) throw new Error("Kubo response is too large");
      text += decoder.decode(chunk, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  }
  return {
    async add(value) {
      const form = new FormData();
      form.append("file", new Blob([JSON.stringify(value)], { type: "application/json" }), "record.json");
      const { Hash } = await rpc("add", new URLSearchParams({ pin: "true", "cid-version": "1" }), form);
      if (!isCID(Hash)) throw new Error("Kubo did not return a CID");
      return Hash;
    },
    read(cid) {
      if (!isCID(cid)) throw new Error("Invalid CID");
      return rpc("cat", new URLSearchParams({ arg: cid }), undefined);
    },
  };
}

export function kuboMiddleware(client) {
  return async (req, res, next) => {
    const url = new URL(req.url, "http://localhost");
    if (!url.pathname.startsWith(`${api}/`)) return next();
    const reply = (code, result) => {
      res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(result));
    };
    try {
      if (req.headers["sec-fetch-site"] === "cross-site") return reply(403, { error: "Use the dApp origin" });
      if (url.pathname === `${api}/add` && req.method === "POST" &&
          req.headers["content-type"]?.split(";")[0] === "application/json") {
        const chunks = [];
        let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > maxBytes) {
            reply(413, { error: "IPFS record is too large" });
            return;
          }
          chunks.push(chunk);
        }
        const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!isEncryptedBackup(value) && !isPublicDID(value)) {
          return reply(400, { error: "Expected an encrypted backup or public DID document" });
        }
        return reply(200, { cid: await client.add(value) });
      }
      if (url.pathname === `${api}/get` && req.method === "GET" && isCID(url.searchParams.get("cid"))) {
        return reply(200, await client.read(url.searchParams.get("cid")));
      }
      return reply(400, { error: "Invalid IPFS request" });
    } catch {
      return reply(502, { error: "Kubo request failed" });
    }
  };
}
