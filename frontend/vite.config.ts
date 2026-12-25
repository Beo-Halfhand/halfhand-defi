/// <reference types="vitest/config" />
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import react from "@vitejs/plugin-react";
import { config as loadDotenv } from "dotenv";
import { defineConfig, type ProxyOptions } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import wasm from "vite-plugin-wasm";

import { faucetPlugin } from "./faucetServer";
import { chooseProvider, proxyTarget, redactedProxyError } from "./provider";

// The provider key never reaches the browser. The dev/preview server reads it
// from the root .env (the project's connection seam) and forwards the page's
// requests to /chain on to the provider, adding the key on the way out.
//
//   DEMETER_API_KEY        → Demeter's Blockfrost-compatible Preprod API (the only provider)
//   BLOCKFROST_PROJECT_ID  → not used: Blockfrost ends Cardano Preprod on 30 December 2026
//   PAYDAY_PROVIDER        → blank or demeter (blockfrost is refused)
//
// The frontend is preprod-only, so it never follows INDEXER_URL to a devnet.
for (const path of [resolve(__dirname, "../.env"), resolve(__dirname, ".env.local")]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

// PAYDAY_TARGET=devnet builds the app for the bot walk-through on a local Yaci
// devnet (e2e/bot-walkthrough): the deployment, test dollar and slot clock come
// from PAYDAY_DEVNET_FILE (written by e2e/devnet-setup.ts), and there is no
// /chain proxy at all, so a devnet build can never reach preprod. The bot
// answers /chain itself. Anything else is the normal preprod build.
const devnetTarget = (process.env.PAYDAY_TARGET ?? "").trim() === "devnet";
type DevnetFile = { record: unknown; dollarUnit: string; network: { systemStart: number; slotLengthMs: number; epochLength: number; magic: number } };
const devnet: DevnetFile | null = devnetTarget ? JSON.parse(readFileSync(String(process.env.PAYDAY_DEVNET_FILE), "utf-8")) : null;

const chosen = devnetTarget ? { source: "none" as const, key: "" } : chooseProvider(process.env);

function chainProxy(): { source: string; proxy: Record<string, ProxyOptions> } {
  const to = proxyTarget(chosen);
  if (!to) return { source: "none", proxy: {} };
  return {
    source: chosen.source,
    proxy: {
      "/chain": {
        target: to.target,
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/chain/, "/api/v0"),
        headers: to.headers,
        // Our own line, with the key taken out (the host name never holds it).
        configure: (proxy) => proxy.on("error", (err) => console.error(redactedProxyError(err, chosen.key))),
      },
    },
  };
}

const { source, proxy } = chainProxy();
// The server listens on 127.0.0.1 only. To open the app from another of your
// machines, put a private HTTPS proxy in front and name the
// host it uses in PAYDAY_APP_HOST; Vite refuses any other Host header.
const appHost = (process.env.PAYDAY_APP_HOST ?? "").trim().replace(/\.$/, "");
const allowedHosts = appHost ? [appHost] : undefined;

// One line at start-up naming the provider, never the key.
if (devnetTarget) console.log("chain: local devnet build (no /chain proxy; the bot answers it)");
else console.log(`chain: preprod via ${source === "demeter" ? "Demeter" : `nothing yet (set DEMETER_API_KEY in ../.env)${"note" in chosen && chosen.note ? `. ${chosen.note}` : ""}`}`);

// Payday's preprod launch record, written by the deploy component
// (deployments/preprod.json), and the demo's test dollar (preprod.pdusd.json).
// Public facts only. Absent until launch: the app then says payments are off.
const readJson = (p: string) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf-8")) : null);
const record = devnet ? devnet.record : readJson(resolve(__dirname, "../deployments/preprod.json"));
const pdusd = devnet ? null : readJson(resolve(__dirname, "../deployments/preprod.pdusd.json"));
// USDCX_UNIT in .env wins; else the test dollar we minted.
const dollarUnit = devnet ? devnet.dollarUnit : (process.env.USDCX_UNIT ?? "").trim() || (pdusd?.unit ?? "");
const dollarIsTest = devnet ? true : !!pdusd && dollarUnit === pdusd.unit;
// A second dollar a payroll may pay in: Moneta's USDM (on Preprod its test
// version, tUSDM). Its unit and decimals are public facts read from the chain
// (the token's CIP-68 reference datum) and kept in deployments/preprod.usdm.json;
// the app re-reads the decimals before it moves any (lib/tokenCheck.ts).
// USDM_UNIT=off in .env hides the choice. Never on a devnet build.
const usdmFile = devnet || (process.env.USDM_UNIT ?? "").trim() === "off" ? null : readJson(resolve(__dirname, "../deployments/preprod.usdm.json"));
const usdm = usdmFile && typeof usdmFile.unit === "string" && Number.isInteger(usdmFile.decimals) ? { unit: usdmFile.unit, decimals: usdmFile.decimals, ticker: String(usdmFile.ticker ?? "USDM") } : null;

export default defineConfig({
  plugins: [...(devnet ? [] : [faucetPlugin(pdusd, resolve(__dirname, ".."))]), react(), wasm(), nodePolyfills({ include: ["buffer", "crypto", "stream", "util", "events"], globals: { Buffer: true, process: true } })],
  define: {
    // Which provider is configured (a name, never the key).
    __CHAIN_SOURCE__: JSON.stringify(devnet ? "devnet" : source),
    // A devnet's slot clock and network magic (null on preprod).
    __PAYDAY_DEVNET__: JSON.stringify(devnet ? devnet.network : null),
    // The Preprod USDCx asset (policy id + hex name). Public, not a secret.
    __USDCX_UNIT__: JSON.stringify(dollarUnit),
    __DOLLAR_IS_TEST__: JSON.stringify(dollarIsTest),
    // Moneta's USDM (tUSDM on Preprod): unit, decimals and ticker, or null when off.
    __USDM__: JSON.stringify(usdm),
    __PAYDAY_RECORD__: JSON.stringify(record),
    // "Take money out" on the Payroll screen: off unless PAYDAY_TAKE_OUT=on.
    __PAYDAY_TAKE_OUT__: JSON.stringify((process.env.PAYDAY_TAKE_OUT ?? "").trim() === "on"),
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
  // Unit tests run in one time zone, west of UTC, whatever the machine's (src/test-setup.ts).
  test: { setupFiles: ["./src/test-setup.ts"] },
});
