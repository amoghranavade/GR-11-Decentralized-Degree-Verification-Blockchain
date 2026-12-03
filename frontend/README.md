# Frontend demo

Use the setup in the root README. Open the Vite URL in the browser profile that has MetaMask. On localhost, select Hardhat Local, chain ID `31337`, and connect the four dedicated local test wallets as Administrator, University, Student and Employer. Use fresh test accounts or clear the local account activity and nonce data if you restarted the Hardhat chain and MetaMask reports a stale nonce.

1. **Setup.** Select University in MetaMask and click **Register wallet** in the University card. Switch to Administrator and click **Approve university**. Switch to Student and click **Register wallet** in the Student card. If the student already has an active DID on this deployment, you can paste their address under **Enter a wallet address** in the Student card.
2. **Issue.** Switch to University and keep the sample degree details. Click **Issue credential**, sign, then confirm the transaction. Switch to Student and click **Receive credential**, **Back up to IPFS**, then **Restore from IPFS**.
3. **Verify.** Switch to Employer. Select **University name** and click **Request a check**. Switch to Student, leave only **University** checked, and click **Sign and share**. Switch back to Employer and click **Check validity**. Repeat these steps with **Master’s degree or higher** to verify the proof. To log an audit event, expand **Record this check on-chain** and click **Check and log on-chain**.
4. **Revoke.** Switch to University and click **Revoke credential**. Switch back to Employer, open **Verify**, and click **Check validity** on the same response to see **INVALID · Revoked**.

5. **Manage access (optional).** Open **Manage access** under Setup. As Administrator, **Remove university** takes away the saved university's issuer role, so its degrees stop verifying while it can still revoke them. As the Student, fill in **Student DID address** with the original student wallet (it is filled in after registering). **Rotate key** moves control of the DID to another wallet. After rotating, switch to the new wallet and click **Update DID document** so the published document lists the new key, then receive the credential again before sharing. **Deactivate DID** is permanent and makes the student's degrees fail verification.

Keep the same browser tab open as you switch wallets. To exchange files across browser sessions or save a private backup key, open **More options** below the workflow.

Use the same proof artifacts across role sessions. After a rebuild or redeploy, refresh the frontend and generate new credentials and presentations for the applicable chain and contract.

For Polygon Amoy, run `npm run use:amoy` with the public manifest in the repository, or generate it with the team's funded test-wallet deployment. Switch MetaMask to chain `80002`. Every account that sends a transaction needs test POL. The IPFS daemon can remain local for the demo.
