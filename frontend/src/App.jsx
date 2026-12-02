import { useEffect, useState } from "react";
import FinalWorkflow from "./FinalWorkflow";
import { makeDIDDocument } from "../../offchain/credential.mjs";
import { ipfsClient } from "../../offchain/storage.mjs";
import {
  BrowserProvider,
  Contract,
  getAddress,
  isAddress,
  keccak256,
  toUtf8Bytes,
} from "ethers";

const localNetwork = {
  chainId: "0x7a69",
  chainName: "Hardhat Local",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: ["http://127.0.0.1:8545"],
};

const amoyNetwork = {
  chainId: "0x13882",
  chainName: "Polygon Amoy Testnet",
  nativeCurrency: { name: "POL", symbol: "POL", decimals: 18 },
  rpcUrls: ["https://polygon-amoy-bor-rpc.publicnode.com"],
  blockExplorerUrls: ["https://amoy.polygonscan.com/"],
};

const stages = [
  { id: "setup", label: "Setup", title: "Set up the university and student" },
  { id: "issue", label: "Issue", title: "Issue a degree" },
  { id: "verify", label: "Verify", title: "Verify a degree" },
  { id: "revoke", label: "Revoke", title: "Revoke a degree" },
];

function shortAddress(address) {
  return address ? `${address.slice(0, 6)}...${address.slice(-4)}` : "Not connected";
}

function errorMessage(error) {
  return (
    error?.info?.error?.data?.originalError?.message ||
    error?.info?.error?.data?.message ||
    error?.error?.data?.originalError?.message ||
    error?.error?.data?.message ||
    error?.info?.error?.message ||
    error?.error?.message ||
    error?.reason ||
    error?.shortMessage ||
    error?.message ||
    "Transaction failed"
  ).replace(/^execution reverted: /, "");
}

export default function App() {
  const [deployment, setDeployment] = useState(null);
  const [deploymentError, setDeploymentError] = useState("");
  const [account, setAccount] = useState("");
  const [chainId, setChainId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const [activity, setActivity] = useState([]);
  const [issuerAddress, setIssuerAddress] = useState("");
  const [holderAddress, setHolderAddress] = useState("");
  const [newController, setNewController] = useState("");
  const [stage, setStage] = useState(0);

  useEffect(() => {
    fetch("/deployment.json", { cache: "no-store" })
      .then((response) => {
        if (!response.ok) {
          throw new Error("Run the deployment command before starting the frontend");
        }
        return response.json();
      })
      .then(setDeployment)
      .catch((error) => setDeploymentError(error.message));
  }, []);

  useEffect(() => {
    if (!window.ethereum) {
      return undefined;
    }

    const synchronize = async () => {
      const accounts = await window.ethereum.request({ method: "eth_accounts" });
      const provider = new BrowserProvider(window.ethereum);
      const network = await provider.getNetwork();
      setAccount(accounts[0] || "");
      setChainId(Number(network.chainId));
    };

    synchronize().catch(() => {});
    window.ethereum.on("accountsChanged", synchronize);
    window.ethereum.on("chainChanged", synchronize);

    return () => {
      window.ethereum.removeListener("accountsChanged", synchronize);
      window.ethereum.removeListener("chainChanged", synchronize);
    };
  }, []);

  async function connectWallet() {
    if (!window.ethereum) {
      throw new Error("MetaMask is required for this demo");
    }
    const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
    const provider = new BrowserProvider(window.ethereum);
    const network = await provider.getNetwork();
    setAccount(accounts[0] || "");
    setChainId(Number(network.chainId));
    return `Connected ${shortAddress(accounts[0])}`;
  }

  async function switchNetwork() {
    if (!deployment) {
      throw new Error("Deployment configuration is not available");
    }
    if (!window.ethereum) {
      throw new Error("MetaMask is required for this demo");
    }

    const configuration = deployment.chainId === 31337 ? localNetwork : amoyNetwork;
    try {
      await window.ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: configuration.chainId }],
      });
    } catch (error) {
      if (error.code !== 4902) {
        throw error;
      }
      await window.ethereum.request({
        method: "wallet_addEthereumChain",
        params: [configuration],
      });
    }
    await connectWallet();
    return `Selected chain ${deployment.chainId}`;
  }

  async function getContext(requireSigner = true) {
    if (!deployment) {
      throw new Error(deploymentError || "Deployment configuration is loading");
    }
    if (!window.ethereum) {
      throw new Error("MetaMask is required for this demo");
    }

    const provider = new BrowserProvider(window.ethereum);
    const network = await provider.getNetwork();
    if (Number(network.chainId) !== deployment.chainId) {
      throw new Error(`Switch MetaMask to chain ${deployment.chainId}`);
    }
    const runner = requireSigner ? await provider.getSigner() : provider;
    return { provider, runner };
  }

  function getContract(name, runner) {
    const configuration = deployment?.contracts?.[name];
    if (!configuration?.address || !configuration?.abi) {
      throw new Error(`${name} is missing from deployment.json`);
    }
    return new Contract(configuration.address, configuration.abi, runner);
  }

  async function perform(label, action) {
    setBusy(true);
    setNotice(null);
    try {
      const detail = await action();
      const invalid = detail.endsWith("INVALID");
      setNotice({ type: invalid ? "invalid" : "success", message: detail });
      setActivity((items) => [{ label, detail, invalid }, ...items].slice(0, 8));
    } catch (error) {
      setNotice({ type: "error", message: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

  async function approveIssuer() {
    if (!isAddress(issuerAddress)) {
      throw new Error("Enter a valid university address");
    }
    const { runner } = await getContext();
    const accessControl = getContract("IssuerAccessControl", runner);
    await (await accessControl.addIssuer(issuerAddress)).wait();
    const approved = await accessControl.isIssuer(issuerAddress);
    return `University approved: ${approved}`;
  }

  async function removeIssuer() {
    if (!isAddress(issuerAddress)) {
      throw new Error("Enter a valid university address");
    }
    const { runner } = await getContext();
    const accessControl = getContract("IssuerAccessControl", runner);
    await (await accessControl.removeIssuer(issuerAddress)).wait();
    const approved = await accessControl.isIssuer(issuerAddress);
    return `University approved: ${approved}`;
  }

  function didDocument(address, controller) {
    const document = makeDIDDocument(deployment.chainId, address, controller);
    return { document, hash: keccak256(toUtf8Bytes(JSON.stringify(document))) };
  }

  async function pinDocument(document) {
    return `ipfs://${await ipfsClient().add(document)}`;
  }

  async function registerDID() {
    const { runner } = await getContext();
    const didRegistry = getContract("DIDRegistry", runner);
    const address = await runner.getAddress();
    const record = await didRegistry.getDID(address);
    if (record.active) {
      setHolderAddress(address);
      return "Student is already registered";
    }
    const { document, hash } = didDocument(address);
    const uri = await pinDocument(document);
    await (await didRegistry.registerDID(hash, uri)).wait();
    setHolderAddress(address);
    return `Student DID registered · ${uri}`;
  }

  // The DID stays tied to the student's original address even after control moves to
  // another wallet, so these actions use the student DID address from the form.
  async function controlledDID() {
    const { runner } = await getContext();
    const wallet = await runner.getAddress();
    const identity = holderAddress || wallet;
    if (!isAddress(identity)) {
      throw new Error("Enter the student DID address");
    }
    const didRegistry = getContract("DIDRegistry", runner);
    const record = await didRegistry.getDID(identity);
    if (!record.active) {
      throw new Error("This student DID is not active");
    }
    if (getAddress(record.controller) !== getAddress(wallet)) {
      throw new Error("Switch to the wallet that controls this DID");
    }
    return { didRegistry, identity, record, wallet };
  }

  async function updateDIDDocument() {
    const { didRegistry, identity, record, wallet } = await controlledDID();
    const { document, hash } = didDocument(identity, wallet);
    if (hash === record.documentHash) {
      return "DID document already lists this wallet";
    }
    const uri = await pinDocument(document);
    await (await didRegistry.updateDocument(identity, hash, uri)).wait();
    return `DID document now lists ${shortAddress(wallet)} · ${uri}`;
  }

  async function rotateController() {
    if (!isAddress(newController)) {
      throw new Error("Enter a valid wallet address for the new controller");
    }
    const { didRegistry, identity } = await controlledDID();
    await (await didRegistry.changeController(identity, newController)).wait();
    setNewController("");
    return `DID control moved to ${shortAddress(newController)}. Switch to it and update the DID document`;
  }

  async function deactivateDID() {
    const { didRegistry, identity } = await controlledDID();
    if (!window.confirm("Deactivating the DID is permanent and its degrees will stop verifying. Continue?")) {
      return "Deactivation cancelled";
    }
    await (await didRegistry.deactivateDID(identity)).wait();
    return "Student DID deactivated";
  }

  const networkMatches = deployment && chainId === deployment.chainId;
  const ready = account && networkMatches;
  const networkName = deployment?.chainId === 80002 ? "Polygon Amoy" : "Hardhat Local";
  const currentStage = stages[stage];
  const nextStage = stages[stage + 1];

  function selectStage(index) {
    setNotice(null);
    setStage(index);
  }

  return (
    <main className="page-shell">
      <header className="hero">
        <h1>Decentralized Degree Verification</h1>
        <div className="wallet-panel">
          <span>
            {deployment ? `${networkName} · Chain ${deployment.chainId}` : "Loading network…"}
          </span>
          {account && <strong title={account}>{shortAddress(account)}</strong>}
          {!account && (
            <button disabled={busy} onClick={() => perform("Wallet connected", connectWallet)}>
              Connect MetaMask
            </button>
          )}
          {account && !networkMatches && (
            <button
              className="secondary"
              disabled={busy || !deployment}
              onClick={() => perform("Network selected", switchNetwork)}
            >
              Switch to {networkName}
            </button>
          )}
        </div>
      </header>

      <nav className="stage-nav" aria-label="Demo steps">
        {stages.map(({ id, label }, index) => (
          <button
            key={id}
            aria-current={stage === index ? "step" : undefined}
            disabled={busy}
            onClick={() => selectStage(index)}
          >
            {label}
          </button>
        ))}
      </nav>

      <section aria-labelledby="stage-title" className="stage">
        <h2 id="stage-title">{currentStage.title}</h2>
        {deploymentError && <div className="notice error" role="alert">{deploymentError}</div>}
        {notice && <div className={`notice ${notice.type}`} role="status">{notice.message}</div>}
        <div className="workflow-grid" data-stage={currentStage.id}>
          {currentStage.id === "setup" && (
            <>
              <article className="card">
                <p className="role">University</p>
                <h3>Save the university wallet</h3>
                <p className="card-copy">Select the university account in MetaMask.</p>
                {issuerAddress && <strong>Saved {shortAddress(issuerAddress)}</strong>}
                <button disabled={busy || !ready} onClick={() => setIssuerAddress(account)}>
                  Use this wallet
                </button>
                <details>
                  <summary>Enter a wallet address</summary>
                  <label>
                    University wallet address
                    <input
                      value={issuerAddress}
                      disabled={busy}
                      onChange={(event) => setIssuerAddress(event.target.value)}
                      placeholder="0x..."
                    />
                  </label>
                </details>
              </article>

              <article className="card">
                <p className="role">Administrator</p>
                <h3>Approve the university</h3>
                <p className="card-copy">Switch to the administrator account to allow the university to issue degrees.</p>
                <button disabled={busy || !ready || !isAddress(issuerAddress)} onClick={() => perform("University approved", approveIssuer)}>
                  Approve university
                </button>
              </article>

              <article className="card">
                <p className="role">Student</p>
                <h3>Register as a student</h3>
                <p className="card-copy">Switch to the student account to register its digital identity.</p>
                {holderAddress && <strong>Saved {shortAddress(holderAddress)}</strong>}
                <button disabled={busy || !ready} onClick={() => perform("Student DID registered", registerDID)}>
                  Register this wallet
                </button>
              </article>

              <details className="card file-options">
                <summary>Manage access</summary>
                <div className="file-options-grid">
                  <section>
                    <h3>Administrator</h3>
                    <p className="card-copy">
                      Stop the saved university from issuing. Its existing degrees will no longer verify, but it can
                      still revoke them.
                    </p>
                    <button
                      className="secondary"
                      disabled={busy || !ready || !isAddress(issuerAddress)}
                      onClick={() => perform("University removed", removeIssuer)}
                    >
                      Remove university
                    </button>
                  </section>
                  <section>
                    <h3>Student</h3>
                    <p className="card-copy">Use the wallet that currently controls the student DID.</p>
                    <label>
                      Student DID address
                      <input
                        value={holderAddress}
                        disabled={busy}
                        onChange={(event) => setHolderAddress(event.target.value)}
                        placeholder="0x..."
                      />
                    </label>
                    <button
                      className="secondary"
                      disabled={busy || !ready}
                      onClick={() => perform("DID document updated", updateDIDDocument)}
                    >
                      Update DID document
                    </button>
                    <label>
                      New controller wallet
                      <input
                        value={newController}
                        disabled={busy}
                        onChange={(event) => setNewController(event.target.value)}
                        placeholder="0x..."
                      />
                    </label>
                    <button
                      className="secondary"
                      disabled={busy || !ready || !isAddress(newController)}
                      onClick={() => perform("DID control moved", rotateController)}
                    >
                      Rotate key
                    </button>
                    <button
                      className="secondary"
                      disabled={busy || !ready}
                      onClick={() => perform("DID deactivated", deactivateDID)}
                    >
                      Deactivate DID
                    </button>
                  </section>
                </div>
              </details>
            </>
          )}

          <FinalWorkflow
            stage={currentStage.id}
            deployment={deployment} account={account} chainId={chainId} holderAddress={holderAddress}
            setHolderAddress={setHolderAddress} busy={busy} perform={perform}
            getContext={getContext} getContract={getContract}
          />
        </div>
        {nextStage && (
          <button className="secondary stage-next" disabled={busy} onClick={() => selectStage(stage + 1)}>
            Next: {nextStage.label}
          </button>
        )}
      </section>

      <details className="card activity-card">
        <summary>Session activity</summary>
        {activity.length === 0 ? (
          <p className="card-copy">Completed actions will appear here.</p>
        ) : (
          <ol className="activity-list">
            {activity.map((item, index) => (
              <li key={`${item.label}-${index}`}>
                <strong>{item.label}</strong>
                <span className={item.invalid ? "invalid" : undefined}>{item.detail}</span>
              </li>
            ))}
          </ol>
        )}
      </details>

      <footer>
        Degree claims stay off-chain. The public registry records commitments, wallet addresses and status.
      </footer>
    </main>
  );
}
