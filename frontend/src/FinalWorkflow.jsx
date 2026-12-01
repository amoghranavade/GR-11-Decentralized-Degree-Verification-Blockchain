import { useEffect, useState } from "react";
import { BrowserProvider, Contract, getAddress, isHexString } from "ethers";
import {
  credentialDomain, degreeLevels, fields, makePresentation,
  newChallenge, signCredential, validateCredential, verifyPresentation,
} from "../../offchain/credential.mjs";
import { proveDegree, verifyDegree } from "../../offchain/proof.mjs";
import { registryReader } from "../../offchain/registry.mjs";
import { backupCredential, ipfsClient, restoreCredential } from "../../offchain/storage.mjs";

const ipfs = ipfsClient();
export const labels = {
  university: "University", program: "Program", graduate: "Graduate name", studentNumber: "Student number",
};
const demoClaims = {
  university: "Example University", program: "Computer Science",
  graduate: "Sample Student", studentNumber: "DEMO-001",
};
const proofFiles = { wasm: "/proof/degree.wasm", zkey: "/proof/degree.zkey" };

function downloadJSON(filename, value) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function ImportJSON({ label, onRead, disabled }) {
  return (
    <label>
      {label}
      <input type="file" accept=".json,application/json" disabled={disabled} onChange={(event) => {
        const file = event.currentTarget.files[0];
        event.currentTarget.value = "";
        if (file) onRead(async () => {
          if (file.size > 128 * 1024) throw new Error("JSON file is too large");
          return JSON.parse(await file.text());
        });
      }} />
    </label>
  );
}

export default function FinalWorkflow({ stage, deployment, account, chainId, holderAddress, setHolderAddress,
  busy, perform, getContext, getContract }) {
  const [claims, setClaims] = useState(demoClaims);
  const [level, setLevel] = useState(2);
  const [pending, setPending] = useState(null);
  const [issued, setIssued] = useState(null);
  const [holderCredential, setHolderCredential] = useState(null);
  const [holderWallet, setHolderWallet] = useState("");
  const [issuerWallet, setIssuerWallet] = useState("");
  const [backup, setBackup] = useState(null);
  const [mode, setMode] = useState("disclosure");
  const [verifierRequest, setVerifierRequest] = useState(null);
  const [holderRequest, setHolderRequest] = useState(null);
  const [selected, setSelected] = useState(["university"]);
  const [presentation, setPresentation] = useState(null);
  const [result, setResult] = useState(null);
  const [revokeHash, setRevokeHash] = useState("");
  const domain = () => credentialDomain(deployment.chainId, deployment.contracts.CredentialStatus.address);
  const holderRecord = (provider, holder) => getContract("DIDRegistry", provider).getDID(holder);

  useEffect(() => {
    const contract = deployment?.contracts?.IssuerAccessControl;
    if (!account || !contract || !window.ethereum || chainId !== deployment.chainId) {
      setIssuerWallet("");
      return;
    }
    let current = true;
    const provider = new BrowserProvider(window.ethereum);
    new Contract(contract.address, contract.abi, provider).isIssuer(account).then((approved) => {
      if (current) setIssuerWallet(approved ? account : "");
    }).catch(() => {
      if (current) setIssuerWallet("");
    });
    return () => { current = false; };
  }, [account, chainId, deployment]);

  async function issue() {
    const { provider, runner } = await getContext();
    const issuer = await runner.getAddress();
    const access = getContract("IssuerAccessControl", provider);
    if (!(await access.isIssuer(issuer))) throw new Error("Select an approved university wallet");
    const holder = getAddress(holderAddress);
    if (!(await holderRecord(provider, holder)).active) throw new Error("Register the student DID first");
    const credential = pending || await signCredential({ domain: domain(), signer: runner, holder, attributes: claims, level });
    if (credential.header.issuer !== issuer || credential.header.holder !== holder) {
      throw new Error("Select the wallets used to sign this credential");
    }
    setPending(credential);
    const status = getContract("CredentialStatus", runner);
    const anchor = validateCredential(domain(), credential);
    const existing = await status.getCredential(anchor);
    if (getAddress(existing.issuer) !== getAddress(issuer) || getAddress(existing.holder) !== holder) {
      await (await status.issueCredential(anchor, holder)).wait();
    }
    if (!(await status.isValid(anchor))) throw new Error("Credential anchor is inactive");
    setIssued(credential);
    setRevokeHash(anchor);
    setPending(null);
    return "Signed credential anchored";
  }

  async function requireHolder(credential) {
    const { provider, runner } = await getContext();
    validateCredential(domain(), credential);
    const record = await holderRecord(provider, credential.header.holder);
    const wallet = getAddress(await runner.getAddress());
    if (!record.active || getAddress(record.controller) !== wallet) {
      throw new Error("Select the student's DID controller wallet");
    }
    return wallet;
  }

  async function loadHolderCredential(credential) {
    const wallet = await requireHolder(credential);
    setHolderCredential(credential);
    setHolderWallet(wallet);
    setBackup(null);
  }

  async function storeBackup() {
    await requireHolder(holderCredential);
    const saved = await backupCredential(holderCredential, ipfs);
    setBackup(saved);
    return `Encrypted backup stored at ${saved.cid}`;
  }

  async function restore(read) {
    const saved = await read();
    await loadHolderCredential(await restoreCredential(saved, ipfs));
    setBackup(saved);
    return "Credential restored and signature checked";
  }

  async function createRequest() {
    const { runner } = await getContext();
    const request = { mode, verifier: await runner.getAddress(), challenge: newChallenge() };
    setVerifierRequest(request);
    setHolderRequest(request);
    setPresentation(null);
    setResult(null);
    return "Employer request ready";
  }

  async function present() {
    const { provider, runner } = await getContext();
    const record = await holderRecord(provider, holderCredential.header.holder);
    if (!record.active) throw new Error("The student's DID is inactive");
    const output = await makePresentation({
      domain: domain(), credential: holderCredential, request: holderRequest,
      selected, signer: runner, controller: record.controller,
      prove: (degree, commitment) => proveDegree(degree, commitment, proofFiles),
    });
    setPresentation(output);
    setResult(null);
    return holderRequest.mode === "proof" ? "Degree proof signed" : "Selected details signed";
  }

  async function verify(log) {
    setResult(null);
    const { provider, runner } = await getContext();
    if (getAddress(verifierRequest.verifier) !== await runner.getAddress()) {
      throw new Error("Switch to the employer wallet that created this request");
    }
    const status = getContract("CredentialStatus", runner);
    const access = getContract("IssuerAccessControl", provider);
    const verified = await verifyPresentation({
      domain: domain(), presentation, request: verifierRequest, requiredFields: ["university"],
      registry: registryReader(provider, access, getContract("DIDRegistry", provider), status),
      verifyProof: async (commitment, proof) => {
        const response = await fetch("/proof/verification_key.json");
        if (!response.ok) throw new Error("Run npm run proof:build first");
        return verifyDegree(commitment, proof, await response.json());
      },
    });
    if (log) {
      const receipt = await (await status.verifyAndLog(verified.anchor)).wait();
      const audit = getContract("VerificationLog", provider);
      const event = receipt.logs.filter((entry) => entry.address === audit.target).map((entry) => {
        try { return audit.interface.parseLog(entry); } catch { return null; }
      }).find((entry) => entry?.name === "CredentialVerified");
      if (!event) throw new Error("Verification event missing");
      verified.valid &&= event.args.valid;
    }
    setResult({ ...verified, mode: verifierRequest.mode });
    return `Credential status: ${verified.valid ? "VALID" : "INVALID"}`;
  }

  async function revoke() {
    if (!isHexString(revokeHash, 32)) throw new Error("Enter the credential ID under More options");
    const { runner } = await getContext();
    const status = getContract("CredentialStatus", runner);
    await (await status.revokeCredential(revokeHash)).wait();
    setResult(null);
    return "Credential revoked. Check validity again.";
  }

  const disabled = busy || !account || !deployment || chainId !== deployment.chainId;
  const isIssuer = Boolean(issuerWallet && account.toLowerCase() === issuerWallet.toLowerCase());
  const isHolder = Boolean(holderWallet && account.toLowerCase() === holderWallet.toLowerCase());
  const canDownloadIssued = issued && issued.header.issuer.toLowerCase() === account.toLowerCase();
  const isRequestVerifier = verifierRequest && verifierRequest.verifier.toLowerCase() === account.toLowerCase();
  return (
    <>
      <article className="card" hidden={stage !== "issue"}>
        <p className="role">University</p>
        <h3>Issue a credential</h3>
        {!isIssuer && <p className="card-copy">Switch to the approved university account in MetaMask.</p>}
        {isIssuer && (
          <>
            <p className="card-copy">{claims.graduate} · {claims.program} · {claims.university}</p>
            {!holderAddress && <p className="card-copy">Register the student in Setup or enter their wallet below.</p>}
            <label>Degree level
              <select value={level} disabled={busy || Boolean(pending)} onChange={(event) => setLevel(Number(event.target.value))}>
                {Object.entries(degreeLevels).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
              </select>
            </label>
            <details>
              <summary>Edit degree details</summary>
              <div className="form-fields">
                <label>Student wallet <input value={holderAddress} disabled={busy || Boolean(pending)}
                  onChange={(event) => setHolderAddress(event.target.value)} placeholder="0x..." /></label>
                {fields.map((field) => (
                  <label key={field}>{labels[field]}
                    <input value={claims[field]} disabled={busy || Boolean(pending)} maxLength={200}
                      onChange={(event) => setClaims({ ...claims, [field]: event.target.value })} />
                  </label>
                ))}
              </div>
            </details>
            <button disabled={disabled || !holderAddress} onClick={() => perform("Credential issued", issue)}>
              {pending ? "Retry issuing" : "Issue credential"}
            </button>
            {pending && <button className="secondary" disabled={busy} onClick={() => setPending(null)}>Discard signature</button>}
          </>
        )}
      </article>

      <article className="card" hidden={stage !== "issue"}>
        <p className="role">Student</p>
        <h3>Receive the credential</h3>
        {!issued && !isHolder && <p className="card-copy">The credential will be available here after the university issues it.</p>}
        {issued && (!isHolder || issued !== holderCredential) && <>
          <p className="card-copy">Switch to the student account to receive it.</p>
          <button disabled={disabled} onClick={() =>
            perform("Credential received", async () => { await loadHolderCredential(issued); return "Credential signature checked"; })}>
            Receive credential
          </button>
        </>}
        {isHolder && <button className="secondary" disabled={disabled} onClick={() => perform("Encrypted IPFS backup", storeBackup)}>
          Back up to IPFS
        </button>}
        {backup && isHolder && (
          <button className="secondary" disabled={disabled} onClick={() =>
            perform("IPFS backup restored", () => restore(async () => backup))}>Restore from IPFS</button>
        )}
      </article>

      <article className="card" hidden={stage !== "verify"}>
        <p className="role">Employer</p>
        <h3>Ask for a degree check</h3>
        <p className="card-copy">Select the employer account in MetaMask.</p>
        <label>What to check
          <select value={mode} disabled={busy} onChange={(event) => setMode(event.target.value)}>
            <option value="disclosure">University name</option>
            <option value="proof">Master’s degree or higher</option>
          </select>
        </label>
        <button disabled={disabled} onClick={() => perform("Degree check requested", createRequest)}>Request a check</button>
      </article>

      <article className="card" hidden={stage !== "verify"}>
        <p className="role">Student</p>
        <h3>Share with the employer</h3>
        {!holderRequest && <p className="card-copy">Waiting for the employer’s request.</p>}
        {holderRequest && !isHolder && <p className="card-copy">Switch to the student account that received the credential.</p>}
        {isHolder && holderRequest?.mode === "disclosure" && <fieldset disabled={busy}>
          <legend>Details to share</legend>
          {fields.map((field) => (
            <label className="claim-option" key={field}>
              <input type="checkbox" checked={selected.includes(field)} onChange={({ target }) =>
                setSelected(target.checked ? [...selected, field] : selected.filter((item) => item !== field))} />
              {labels[field]}
            </label>
          ))}
        </fieldset>}
        {isHolder && holderRequest?.mode === "proof" && <p className="card-copy">Prove you have a master’s degree or higher.</p>}
        {isHolder && holderRequest && <button disabled={disabled} onClick={() => perform("Response ready", present)}>
          Sign and share
        </button>}
      </article>

      <article className="card" hidden={stage !== "verify"}>
        <p className="role">Employer</p>
        <h3>Check the student’s response</h3>
        {!presentation && <p className="card-copy">Waiting for the student to share their response.</p>}
        {presentation && !isRequestVerifier && <p className="card-copy">Switch back to the account that requested this check.</p>}
        {presentation && isRequestVerifier && <>
          <button disabled={disabled} onClick={() => perform("Degree checked", () => verify(false))}>
            Check validity
          </button>
          <details>
            <summary>Record this check on-chain</summary>
            <button className="secondary" disabled={disabled} onClick={() =>
              perform("Status check logged", () => verify(true))}>Check and log on-chain</button>
          </details>
        </>}
        {result && isRequestVerifier && <div className={`notice ${result.valid ? "success" : "invalid"}`} role="status">
          {result.valid ? "VALID" : "INVALID · Revoked"}
          {result.valid && (result.mode === "proof" ? <div>Master’s degree or higher confirmed</div> :
            Object.entries(result.claims).map(([field, value]) => <div key={field}>{labels[field]}: {value}</div>))}
        </div>}
      </article>

      <article className="card" hidden={stage !== "revoke"}>
        <p className="role">University</p>
        <h3>Revoke the credential</h3>
        <p className="card-copy">Switch to the issuing university account. After revoking, return to Verify and check the same response again.</p>
        <button disabled={disabled || !revokeHash} onClick={() => perform("Credential revoked", revoke)}>Revoke credential</button>
      </article>

      <details className="card file-options" hidden={stage === "setup"}>
        <summary>More options</summary>
        <div className="file-options-grid">
          <section>
            <h3>University</h3>
            {canDownloadIssued && <button className="secondary" disabled={busy} onClick={() =>
              downloadJSON("private-degree-credential.json", issued)}>Download private credential</button>}
            <label>Credential ID for revocation
              <input value={revokeHash} onChange={(event) => setRevokeHash(event.target.value)} />
            </label>
          </section>
          <section>
            <h3>Student</h3>
            <ImportJSON label="Open private credential" disabled={disabled} onRead={(read) =>
              perform("Credential received", async () => { await loadHolderCredential(await read()); return "Credential signature checked"; })} />
            <ImportJSON label="Open private backup key" disabled={disabled} onRead={(read) =>
              perform("IPFS backup restored", () => restore(read))} />
            {backup && isHolder && <button className="secondary" disabled={busy} onClick={() =>
              downloadJSON("private-degree-backup-key.json", backup)}>Download private backup key</button>}
            <ImportJSON label="Open employer request" disabled={disabled} onRead={(read) =>
              perform("Request opened", async () => { setHolderRequest(await read()); return "Employer request loaded"; })} />
            {presentation && <button className="secondary" disabled={busy} onClick={() =>
              downloadJSON("degree-presentation.json", presentation)}>Download signed response</button>}
          </section>
          <section>
            <h3>Employer</h3>
            {verifierRequest && <button className="secondary" disabled={busy} onClick={() =>
              downloadJSON("degree-verifier-request.json", verifierRequest)}>Download request</button>}
            <ImportJSON label="Open student response" disabled={disabled} onRead={(read) =>
              perform("Response opened", async () => { setPresentation(await read()); setResult(null); return "Student response loaded"; })} />
          </section>
        </div>
      </details>
    </>
  );
}
