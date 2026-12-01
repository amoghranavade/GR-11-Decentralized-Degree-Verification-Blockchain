# Decentralized Degree Verification

CSE 540 · Group 11

Universities issue and sign synthetic degree credentials. Students hold them and share selected claims or prove their degree meets a threshold. Employers can verify those presentations using on-chain issuer, DID and revocation information without contacting the university.

The four Solidity contracts handle issuer permissions, DID documents and controller rotation, anchored credential status, and audit events. The React/MetaMask app handles signing and presentation. A Kubo node stores public DID documents and encrypted credential backups. The Circom circuit and snarkjs prove that the holder knows an issuer-committed degree level of Master’s or higher.

![Project architecture](docs/architecture.png)

## Local setup

Use Node.js 22 or 24, npm, a [Kubo IPFS node](https://docs.ipfs.tech/install/command-line/), and the MetaMask browser extension for the web demo.

```bash
npm ci
npm run frontend:install
npm run proof:build
```

Initialize Kubo once with `ipfs init`. Run `ipfs daemon --offline` and keep it running. The project's default loopback RPC endpoint is `http://127.0.0.1:5001`. Set `KUBO_RPC_URL` in the root `.env` if using another endpoint. The offline node is sufficient for the demo and only serves data stored on that node.

Run the full final workflow on a fresh Hardhat network without MetaMask:

```bash
npm run demo:final
```

For the browser demo, run `npm run node` in one terminal, `npm run deploy:local` in a second, then `npm run frontend` in a third. Open the Vite URL and follow the role-by-role walkthrough in the [frontend README](frontend/README.md).

## Tests and benchmarks

```bash
npm test
npm run test:final
npm run frontend:build
BENCHMARK_IPFS=1 BENCHMARK_OUT=results/local-benchmark.json npm run benchmark
```

The benchmark uses receipt gas and up to 1,000 anchored credentials on a disposable Hardhat chain. It records the revocation bitmap boundary, read-only status latency, an in-process lookup baseline, proof timings, payload sizes, and optional Kubo timings. Keep Kubo running for `BENCHMARK_IPFS=1` and generate the proof artifacts first. [Local benchmark results](results/local-benchmark.json) were collected on a Mac with a loopback Kubo node. These timings do not represent Amoy or a live registrar.

## Polygon Amoy

1. Copy `.env.example` to `.env`. Set `AMOY_RPC_URL` and the `PRIVATE_KEY` of a dedicated test wallet with test POL.
2. Run `npm run deploy:amoy`. The script writes public deployment evidence to `deployments/amoy.json` and the frontend addresses and ABIs to `frontend/public/deployment.json`.
3. Other team members can use that public manifest with `npm run use:amoy`. Connect MetaMask to Amoy, chain ID `80002`.
4. For the automated smoke workflow, fund three additional dedicated wallets with test POL and set `UNIVERSITY_PRIVATE_KEY`, `STUDENT_PRIVATE_KEY`, and `EMPLOYER_PRIVATE_KEY` in `.env`. Run `RUN_AMOY_SMOKE=1 npm run demo:amoy` with the proof artifacts built and Kubo running. It writes public transaction evidence to `deployments/amoy-smoke.json`.

Commit only the public deployment and smoke manifests. Keep `.env`, private credential exports and backup keys private. Use synthetic credentials throughout.

## Design notes

- `CredentialStatus.isValid` reports whether an anchor exists and remains unrevoked, and `verifyAndLog` logs that status. The full verifier also checks issuer and holder authority and the supplied presentation.
- `test/` covers contract permissions, DID lifecycle, cross-word revocation, signature and disclosure integrity, encryption, and the real circuit. `npm run demo` retains the interim contract-only smoke flow.
- See the [off-chain protocol](offchain/README.md) for the format, decision rules, and privacy limitations. Public addresses and anchors are potentially linkable. The custom VC-style envelope and local Groth16 setup are scoped to the prototype.

| Member | Area |
| --- | --- |
| Amatya Katyayan | DID registry and issuer access control |
| Amogh Prasad Ranavade | Frontend and end-to-end integration |
| Harsh Patel | Credential status and verification log |
| Isha Nimesh Shah | Credential signing, selective disclosure and encrypted IPFS |
| Siddhi Pramod Chaudhari | ZKP, Amoy deployment and gas reporting |
