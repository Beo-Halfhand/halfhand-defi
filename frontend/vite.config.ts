import { existsSync } from "node:fs";
import { resolve } from "node:path";

import react from "@vitejs/plugin-react";
import { config as loadDotenv } from "dotenv";
import { defineConfig, type ProxyOptions } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import wasm from "vite-plugin-wasm";

// The provider key never reaches the browser. The dev/preview server reads it
// from the root .env (the project's connection seam) and forwards the page's
// requests to /chain on to the provider, adding the key on the way out.
//
//   DEMETER_API_KEY        → Demeter's Blockfrost-compatible API (default)
//   BLOCKFROST_PROJECT_ID  → Blockfrost (fallback)
//
// The frontend is preprod-only, so it never follows INDEXER_URL to a devnet.
for (const path of [resolve(__dirname, "../.env"), resolve(__dirname, ".env.local")]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const demeterKey = (process.env.DEMETER_API_KEY ?? "").trim();
const blockfrostKey = (process.env.BLOCKFROST_PROJECT_ID ?? "").trim();

function chainProxy(): { source: string; proxy: Record<string, ProxyOptions> } {
  if (demeterKey) {
    return {
      source: "demeter",
      proxy: {
        "/chain": {
          target: `https://${demeterKey}.cardano-preprod.blockfrost-m1.demeter.run`,
          changeOrigin: true,
          rewrite: (p) => p.replace(/^\/chain/, "/api/v0"),
        },
      },
    };
  }
  if (blockfrostKey) {
    return {
      source: "blockfrost",
      proxy: {
        "/chain": {
          target: "https://cardano-preprod.blockfrost.io",
          changeOrigin: true,
          rewrite: (p) => p.replace(/^\/chain/, "/api/v0"),
          headers: { project_id: blockfrostKey },
        },
      },
    };
  }
  return { source: "none", proxy: {} };
}

const { source, proxy } = chainProxy();

export default defineConfig({
  plugins: [react(), wasm(), nodePolyfills({ include: ["buffer", "crypto", "stream", "util", "events"], globals: { Buffer: true, process: true } })],
  define: {
    // Which provider is configured (a name, never the key).
    __CHAIN_SOURCE__: JSON.stringify(source),
    // The Preprod USDCx asset (policy id + hex name). Public, not a secret.
    __USDCX_UNIT__: JSON.stringify((process.env.USDCX_UNIT ?? "").trim()),
  },
  build: { target: "es2022" },
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
  server: { port: 5173, proxy },
  preview: { port: 4173, proxy },
});
