import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { BlockfrostProvider, YaciProvider } from "@meshsdk/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createProvider, providerSource } from "./chain.js";
import { loadEnv, networkLine, parseTarget, preprodConflict } from "./node.js";

// Made-up values: the tests check they never show up in a message.
const FAKE = {
  BLOCKFROST_PROJECT_ID: "preprodFAKEblockfrostVALUE000",
  DEMETER_API_KEY: "FAKEdemeterVALUE111",
  INDEXER_URL: "http://localhost:18080/api/v1/",
  PAYDAY_DEPLOY_SKEY: "/nowhere/FAKE-payment.skey",
};
const KEYS = [
  "CARDANO_NETWORK", "BLOCKFROST_PROJECT_ID", "DEMETER_API_KEY", "INDEXER_URL",
  "YACI_ADMIN_URL", "MNEMONIC", "PAYDAY_DEPLOY_SKEY", "PAYDAY_PROVIDER",
];

function setEnv(values: Partial<Record<(typeof KEYS)[number], string>>) {
  for (const k of KEYS) vi.stubEnv(k, values[k] ?? "");
}
const noValues = (text: string) => {
  for (const v of Object.values(FAKE)) expect(text).not.toContain(v);
};

beforeEach(() => setEnv({}));
afterEach(() => vi.unstubAllEnvs());

describe("provider choice (the deploy component's)", () => {
  it("off-chain's chain.ts carries deploy's <shared-chain> block byte for byte", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const deployChain = resolve(here, "..", "..", "deploy", "src", "chain.ts");
    // Components are standalone: without a deploy component there is nothing to match.
    if (!existsSync(deployChain)) return;
    const block = (text: string) => {
      const i = text.indexOf("// <shared-chain>");
      const j = text.indexOf("// </shared-chain>");
      expect(i).toBeGreaterThanOrEqual(0);
      expect(j).toBeGreaterThan(i);
      return text.slice(i, j);
    };
    expect(block(readFileSync(resolve(here, "chain.ts"), "utf-8"))).toBe(block(readFileSync(deployChain, "utf-8")));
  });

  it("preprod goes through Blockfrost when only BLOCKFROST_PROJECT_ID is set", () => {
    setEnv({ BLOCKFROST_PROJECT_ID: FAKE.BLOCKFROST_PROJECT_ID });
    expect(providerSource("preprod")).toBe("Blockfrost (BLOCKFROST_PROJECT_ID)");
    expect(createProvider("preprod")).toBeInstanceOf(BlockfrostProvider);
  });

  it("preprod goes through Demeter when DEMETER_API_KEY is set (it wins over Blockfrost, as in deploy)", () => {
    setEnv({ DEMETER_API_KEY: FAKE.DEMETER_API_KEY });
    expect(providerSource("preprod")).toBe("Demeter (DEMETER_API_KEY)");
    setEnv({ DEMETER_API_KEY: FAKE.DEMETER_API_KEY, BLOCKFROST_PROJECT_ID: FAKE.BLOCKFROST_PROJECT_ID });
    expect(providerSource("preprod")).toBe("Demeter (DEMETER_API_KEY)");
  });

  it("PAYDAY_PROVIDER picks one by name: blockfrost even when a Demeter key is set, and back", () => {
    setEnv({ PAYDAY_PROVIDER: "blockfrost", DEMETER_API_KEY: FAKE.DEMETER_API_KEY, BLOCKFROST_PROJECT_ID: FAKE.BLOCKFROST_PROJECT_ID });
    expect(providerSource("preprod")).toBe("Blockfrost (BLOCKFROST_PROJECT_ID)");
    expect(createProvider("preprod")).toBeInstanceOf(BlockfrostProvider);
    setEnv({ PAYDAY_PROVIDER: "Demeter", DEMETER_API_KEY: FAKE.DEMETER_API_KEY, BLOCKFROST_PROJECT_ID: FAKE.BLOCKFROST_PROJECT_ID });
    expect(providerSource("preprod")).toBe("Demeter (DEMETER_API_KEY)");
  });

  it("a provider asked for by name without its key stops, naming the key, never swapping", () => {
    setEnv({ PAYDAY_PROVIDER: "demeter", BLOCKFROST_PROJECT_ID: FAKE.BLOCKFROST_PROJECT_ID, PAYDAY_DEPLOY_SKEY: FAKE.PAYDAY_DEPLOY_SKEY });
    expect(providerSource("preprod")).toBeNull();
    expect(() => createProvider("preprod")).toThrow(/DEMETER_API_KEY \(PAYDAY_PROVIDER is demeter\)/);
    const r = loadEnv("preprod", []);
    expect(!r.ok && r.missing).toEqual(["DEMETER_API_KEY (PAYDAY_PROVIDER is demeter)"]);
    setEnv({ PAYDAY_PROVIDER: "blockfrost", DEMETER_API_KEY: FAKE.DEMETER_API_KEY });
    expect(() => createProvider("preprod")).toThrow(/BLOCKFROST_PROJECT_ID \(PAYDAY_PROVIDER is blockfrost\)/);
  });

  it("refuses any other PAYDAY_PROVIDER", () => {
    setEnv({ PAYDAY_PROVIDER: "koios", DEMETER_API_KEY: FAKE.DEMETER_API_KEY });
    expect(() => providerSource("preprod")).toThrow(/demeter or blockfrost/);
  });

  it("the network line names the provider PAYDAY_PROVIDER picked", () => {
    setEnv({ PAYDAY_PROVIDER: "blockfrost", DEMETER_API_KEY: FAKE.DEMETER_API_KEY, BLOCKFROST_PROJECT_ID: FAKE.BLOCKFROST_PROJECT_ID, PAYDAY_DEPLOY_SKEY: FAKE.PAYDAY_DEPLOY_SKEY });
    const r = loadEnv("preprod", []);
    expect(r.ok && networkLine(r.env)).toBe("network: preprod via Blockfrost");
  });

  it("INDEXER_URL never makes preprod go to a devnet", () => {
    setEnv({ INDEXER_URL: FAKE.INDEXER_URL, BLOCKFROST_PROJECT_ID: FAKE.BLOCKFROST_PROJECT_ID });
    expect(createProvider("preprod")).toBeInstanceOf(BlockfrostProvider);
    setEnv({ INDEXER_URL: FAKE.INDEXER_URL });
    expect(providerSource("preprod")).toBeNull();
    expect(() => createProvider("preprod")).toThrow(/DEMETER_API_KEY or BLOCKFROST_PROJECT_ID/);
  });

  it("a devnet only when asked for by name, at INDEXER_URL", () => {
    expect(() => createProvider("devnet")).toThrow(/INDEXER_URL is not set/);
    setEnv({ INDEXER_URL: FAKE.INDEXER_URL, BLOCKFROST_PROJECT_ID: FAKE.BLOCKFROST_PROJECT_ID });
    expect(createProvider("devnet")).toBeInstanceOf(YaciProvider);
  });

  it("--network picks the target; preprod by default; nothing else allowed", () => {
    expect(parseTarget(["mint-pdusd", "100"])).toEqual({ target: "preprod", rest: ["mint-pdusd", "100"] });
    expect(parseTarget(["--network", "devnet", "mint-pdusd", "100"])).toEqual({ target: "devnet", rest: ["mint-pdusd", "100"] });
    expect(parseTarget(["mint-pdusd", "--network", "preprod"])).toEqual({ target: "preprod", rest: ["mint-pdusd"] });
    expect(() => parseTarget(["--network", "mainnet"])).toThrow(/preprod or devnet/);
  });
});

describe("the preprod guard", () => {
  it("stops when CARDANO_NETWORK is preprod and INDEXER_URL is also set, naming both, showing no value", () => {
    setEnv({ CARDANO_NETWORK: "preprod", INDEXER_URL: FAKE.INDEXER_URL, BLOCKFROST_PROJECT_ID: FAKE.BLOCKFROST_PROJECT_ID, PAYDAY_DEPLOY_SKEY: FAKE.PAYDAY_DEPLOY_SKEY });
    const r = loadEnv("preprod", []);
    expect(r.ok).toBe(false);
    const conflict = !r.ok ? r.conflict ?? "" : "";
    expect(conflict).toMatch(/CARDANO_NETWORK is preprod/);
    expect(conflict).toMatch(/INDEXER_URL/);
    expect(conflict).toMatch(/Comment out INDEXER_URL/);
    noValues(conflict);
  });

  it("stops the same way when CARDANO_NETWORK is blank (preprod by default)", () => {
    setEnv({ INDEXER_URL: FAKE.INDEXER_URL });
    expect(preprodConflict()).toMatch(/preprod \(the default\).*INDEXER_URL/);
  });

  it("refuses a CARDANO_NETWORK other than preprod", () => {
    setEnv({ CARDANO_NETWORK: "mainnet" });
    expect(preprodConflict()).toMatch(/other than preprod/);
  });

  it("lets the devnet through when asked for by name, even with CARDANO_NETWORK=preprod", () => {
    setEnv({ CARDANO_NETWORK: "preprod", INDEXER_URL: FAKE.INDEXER_URL, PAYDAY_DEPLOY_SKEY: FAKE.PAYDAY_DEPLOY_SKEY });
    const r = loadEnv("devnet", []);
    expect(r.ok && networkLine(r.env)).toBe("network: devnet via the local devnet");
  });

  it("goes on with no conflict, and the first line names the provider, never a key", () => {
    setEnv({ CARDANO_NETWORK: "preprod", BLOCKFROST_PROJECT_ID: FAKE.BLOCKFROST_PROJECT_ID, PAYDAY_DEPLOY_SKEY: FAKE.PAYDAY_DEPLOY_SKEY });
    const r = loadEnv("preprod", []);
    expect(r.ok).toBe(true);
    const line = r.ok ? networkLine(r.env) : "";
    expect(line).toBe("network: preprod via Blockfrost");
    noValues(line);
    setEnv({ DEMETER_API_KEY: FAKE.DEMETER_API_KEY, PAYDAY_DEPLOY_SKEY: FAKE.PAYDAY_DEPLOY_SKEY });
    const d = loadEnv("preprod", []);
    expect(d.ok && networkLine(d.env)).toBe("network: preprod via Demeter");
  });

  it("names what is missing, by key", () => {
    const r = loadEnv("preprod", []);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.missing).toEqual(["DEMETER_API_KEY or BLOCKFROST_PROJECT_ID", "MNEMONIC (or PAYDAY_DEPLOY_SKEY)"]);
  });
});
