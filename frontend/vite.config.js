import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { kuboClient, kuboMiddleware } from "../offchain/kubo.mjs";

const project = fileURLToPath(new URL("../", import.meta.url));

export default defineConfig(({ mode }) => {
  const { KUBO_RPC_URL } = loadEnv(mode, project, "KUBO_");
  const middleware = kuboMiddleware(kuboClient(KUBO_RPC_URL));
  return {
    plugins: [react(), {
      name: "credential-ipfs",
      configureServer(server) {
        server.middlewares.use(middleware);
      },
      configurePreviewServer(server) {
        server.middlewares.use(middleware);
      },
    }],
    server: { fs: { allow: [project + "frontend", project + "offchain", project + "node_modules"] } },
    resolve: { dedupe: ["ethers"] },
  };
});
