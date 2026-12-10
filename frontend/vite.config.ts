import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import react from "@vitejs/plugin-react";
import { config as loadDotenv } from "dotenv";
import { defineConfig, type ProxyOptions } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import wasm from "vite-plugin-wasm";

import { faucetPlugin } from "./faucetServer";
import { chooseProvider } from "./provider";

// The provider key never reaches the browser. The dev/preview server reads it
// from the root .env (the project's connection seam) and forwards the page's
// requests to /chain on to the provider, adding the key on the way out.
//
//   DEMETER_API_KEY        → Demeter's Blockfrost-compatible API (default)
//   BLOCKFROST_PROJECT_ID  → Blockfrost (fallback)
//   PAYDAY_PROVIDER        → demeter or blockfrost: use that one only
//
// The frontend is preprod-only, so it never follows INDEXER_URL to a devnet.
for (const path of [resolve(__dirname, "../.env"), resolve(__dirname, ".env.local")]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const chosen = chooseProvider(process.env);

function chainProxy(): { source: string; proxy: Record<string, ProxyOptions> } {
  if (chosen.source === "demeter") {
    const demeterKey = chosen.key;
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
  if (chosen.source === "blockfrost") {
    const blockfrostKey = chosen.key;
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
// The server listens on 127.0.0.1 only. To open the app from another of your
// machines, put a private proxy in front (e.g. `tailscale serve`) and name the
// host it uses in PAYDAY_APP_HOST; Vite refuses any other Host header.
const appHost = (process.env.PAYDAY_APP_HOST ?? "").trim().replace(/\.$/, "");
const allowedHosts = appHost ? [appHost] : undefined;

// One line at start-up naming the provider, never the key.
console.log(`chain: preprod via ${source === "demeter" ? "Demeter" : source === "blockfrost" ? "Blockfrost" : "nothing yet (set a provider key in ../.env)"}`);

// Payday's preprod launch record, written by the deploy component
// (deployments/preprod.json), and the demo's test dollar (preprod.pdusd.json).
// Public facts only. Absent until launch: the app then says payments are off.
const readJson = (p: string) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf-8")) : null);
const record = readJson(resolve(__dirname, "../deployments/preprod.json"));
const pdusd = readJson(resolve(__dirname, "../deployments/preprod.pdusd.json"));
// USDCX_UNIT in .env wins; else the test dollar we minted.
const dollarUnit = (process.env.USDCX_UNIT ?? "").trim() || (pdusd?.unit ?? "");
const dollarIsTest = !!pdusd && dollarUnit === pdusd.unit;

export default defineConfig({
  plugins: [faucetPlugin(pdusd, resolve(__dirname, "..")), react(), wasm(), nodePolyfills({ include: ["buffer", "crypto", "stream", "util", "events"], globals: { Buffer: true, process: true } })],
  define: {
    // Which provider is configured (a name, never the key).
    __CHAIN_SOURCE__: JSON.stringify(source),
    // The Preprod USDCx asset (policy id + hex name). Public, not a secret.
    __USDCX_UNIT__: JSON.stringify(dollarUnit),
    __DOLLAR_IS_TEST__: JSON.stringify(dollarIsTest),
    __PAYDAY_RECORD__: JSON.stringify(record),
  },
  resolve: {
    // The Payday off-chain library (../off-chain), used from source, with this
    // app's own copy of MeshJS so there is one instance of it in the page.
    alias: { "payday-off-chain": resolve(__dirname, "../off-chain/src/index.ts") },
    dedupe: ["@meshsdk/core", "@noble/hashes"],
  },
  build: {
    target: "es2022",
    // Several CommonJS dependencies require each other in circles:
    // @harmoniclabs/cbor (under MeshJS: CborString → Cbor → SubCborRef →
    // CborString) and asn1.js (under the crypto polyfill: constants ↔ der).
    // Node runs requires in call order, so they work there. Rollup's default
    // hoists them into another order: SubCborRef then extends an undefined
    // CborString and the built page is blank. strictRequires keeps Node's
    // order for every CommonJS module. Dev is unaffected (esbuild's pre-bundle
    // already keeps it); frontend/e2e/built.spec checks the built app.
    commonjsOptions: { strictRequires: true },
  },
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
  server: { port: 5173, proxy, allowedHosts },
  preview: { port: 4173, proxy, allowedHosts },
});
