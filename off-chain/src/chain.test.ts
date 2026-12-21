import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { BlockfrostProvider, YaciProvider } from "@meshsdk/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { assertPreprod, BLOCKFROST_PREPROD_CLOSED, createProvider, providerProblem, providerSource } from "./chain.js";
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

  it("preprod goes through Demeter when DEMETER_API_KEY is set, with or without a Blockfrost key", () => {
    setEnv({ DEMETER_API_KEY: FAKE.DEMETER_API_KEY });
    expect(providerSource("preprod")).toBe("Demeter (DEMETER_API_KEY)");
    expect(createProvider("preprod")).toBeInstanceOf(BlockfrostProvider);
    setEnv({ DEMETER_API_KEY: FAKE.DEMETER_API_KEY, BLOCKFROST_PROJECT_ID: FAKE.BLOCKFROST_PROJECT_ID });
    expect(providerSource("preprod")).toBe("Demeter (DEMETER_API_KEY)");
    setEnv({ PAYDAY_PROVIDER: " Demeter ", DEMETER_API_KEY: FAKE.DEMETER_API_KEY });
    expect(providerSource("preprod")).toBe("Demeter (DEMETER_API_KEY)");
  });

  it("a Blockfrost key alone is never a fallback: it stops, asks for DEMETER_API_KEY and says why", () => {
    setEnv({ BLOCKFROST_PROJECT_ID: FAKE.BLOCKFROST_PROJECT_ID, PAYDAY_DEPLOY_SKEY: FAKE.PAYDAY_DEPLOY_SKEY });
    expect(providerSource("preprod")).toBeNull();
    let msg = "";
    try { createProvider("preprod"); } catch (e) { msg = (e as Error).message; }
    expect(msg).toMatch(/^No preprod provider: set DEMETER_API_KEY/);
    expect(msg).toContain("Blockfrost ends Cardano Preprod on 30 December 2026");
    noValues(msg);
    const r = loadEnv("preprod", []);
    expect(!r.ok && r.missing).toEqual([`DEMETER_API_KEY (${BLOCKFROST_PREPROD_CLOSED})`]);
  });

  it("PAYDAY_PROVIDER=blockfrost is refused, even with both keys set", () => {
    setEnv({ PAYDAY_PROVIDER: "blockfrost", DEMETER_API_KEY: FAKE.DEMETER_API_KEY, BLOCKFROST_PROJECT_ID: FAKE.BLOCKFROST_PROJECT_ID });
    expect(() => providerSource("preprod")).toThrow(/PAYDAY_PROVIDER is blockfrost: Blockfrost ends Cardano Preprod/);
    expect(() => createProvider("preprod")).toThrow(/PAYDAY_PROVIDER is blockfrost/);
  });

  it("PAYDAY_PROVIDER=demeter without its key stops, naming the key", () => {
    setEnv({ PAYDAY_PROVIDER: "demeter", PAYDAY_DEPLOY_SKEY: FAKE.PAYDAY_DEPLOY_SKEY });
    expect(providerSource("preprod")).toBeNull();
    expect(() => createProvider("preprod")).toThrow(/set DEMETER_API_KEY in \.env/);
    const r = loadEnv("preprod", []);
    expect(!r.ok && r.missing).toEqual(["DEMETER_API_KEY"]);
  });

  it("a Demeter key that cannot sit in a host name is refused, without showing it", () => {
    for (const bad of ["FAKE.evil.example/x", "FAKE@host0123", "short"]) {
      setEnv({ DEMETER_API_KEY: bad });
      let msg = "";
      try { createProvider("preprod"); } catch (e) { msg = (e as Error).message; }
      expect(msg).toMatch(/not in the shape of a Demeter key/);
      expect(msg).not.toContain(bad);
    }
  });

  it("refuses any other PAYDAY_PROVIDER", () => {
    setEnv({ PAYDAY_PROVIDER: "koios", DEMETER_API_KEY: FAKE.DEMETER_API_KEY });
    expect(() => providerSource("preprod")).toThrow(/PAYDAY_PROVIDER must be demeter \(or blank\)/);
  });

  it("INDEXER_URL never makes preprod go to a devnet", () => {
    setEnv({ INDEXER_URL: FAKE.INDEXER_URL, DEMETER_API_KEY: FAKE.DEMETER_API_KEY });
    expect(createProvider("preprod")).toBeInstanceOf(BlockfrostProvider);
    setEnv({ INDEXER_URL: FAKE.INDEXER_URL });
    expect(providerSource("preprod")).toBeNull();
    expect(() => createProvider("preprod")).toThrow(/set DEMETER_API_KEY in \.env/);
  });

  it("a devnet only when asked for by name, at INDEXER_URL", () => {
    expect(() => createProvider("devnet")).toThrow(/INDEXER_URL is not set/);
    setEnv({ INDEXER_URL: FAKE.INDEXER_URL, DEMETER_API_KEY: FAKE.DEMETER_API_KEY });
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
    setEnv({ CARDANO_NETWORK: "preprod", INDEXER_URL: FAKE.INDEXER_URL, DEMETER_API_KEY: FAKE.DEMETER_API_KEY, PAYDAY_DEPLOY_SKEY: FAKE.PAYDAY_DEPLOY_SKEY });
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
    setEnv({ CARDANO_NETWORK: "preprod", DEMETER_API_KEY: FAKE.DEMETER_API_KEY, BLOCKFROST_PROJECT_ID: FAKE.BLOCKFROST_PROJECT_ID, PAYDAY_DEPLOY_SKEY: FAKE.PAYDAY_DEPLOY_SKEY });
    const r = loadEnv("preprod", []);
    expect(r.ok).toBe(true);
    const line = r.ok ? networkLine(r.env) : "";
    expect(line).toBe("network: preprod via Demeter");
    noValues(line);
  });

  it("names what is missing, by key", () => {
    const r = loadEnv("preprod", []);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.missing).toEqual(["DEMETER_API_KEY", "MNEMONIC (or PAYDAY_DEPLOY_SKEY)"]);
  });
});

// A fake Blockfrost-compatible server on 127.0.0.1 stands in for Demeter: no network, no real key.
describe("a missing, refused or wrong key gives a clear error (fake server)", () => {
  let server: Server;
  let base = "";
  let answer: { status: number; body: unknown } = { status: 200, body: { network_magic: 1 } };
  const seen: { path: string; projectId: string | undefined }[] = [];
  beforeEach(async () => {
    seen.length = 0;
    server = createServer((req, res) => {
      seen.push({ path: req.url ?? "", projectId: req.headers["project_id"] as string | undefined });
      res.writeHead(answer.status, { "content-type": "application/json" });
      res.end(JSON.stringify(answer.body));
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v0`;
  });
  afterEach(async () => { await new Promise((ok) => server.close(ok)); });

  it("preprod (magic 1) passes, and no Blockfrost project_id header is sent", async () => {
    answer = { status: 200, body: { network_magic: 1 } };
    await expect(assertPreprod(new BlockfrostProvider(base))).resolves.toBeUndefined();
    expect(seen.map((s) => s.path)).toEqual(["/api/v0/genesis"]);
    expect(seen[0].projectId).toBeUndefined();
  });

  it("a refused key (403) says Demeter refused DEMETER_API_KEY, and nothing was sent", async () => {
    setEnv({ DEMETER_API_KEY: FAKE.DEMETER_API_KEY });
    answer = { status: 403, body: { error: "Forbidden", message: "Invalid project token." } };
    const e = await assertPreprod(new BlockfrostProvider(base)).catch((x) => x as Error);
    expect(e.message).toMatch(/^Demeter refused DEMETER_API_KEY \(HTTP 403\)\. Check the key in \.env/);
    expect(e.message).toContain("Nothing was sent");
    noValues(e.message);
  });

  it("401 reads the same; 429 is a quota or rate limit", async () => {
    answer = { status: 401, body: {} };
    await expect(assertPreprod(new BlockfrostProvider(base))).rejects.toThrow(/Demeter refused DEMETER_API_KEY \(HTTP 401\)/);
    answer = { status: 429, body: {} };
    await expect(assertPreprod(new BlockfrostProvider(base))).rejects.toThrow(/turned the request away \(HTTP 429\)/);
  });

  it("a provider on another network is refused (magic 2, Preview)", async () => {
    answer = { status: 200, body: { network_magic: 2 } };
    await expect(assertPreprod(new BlockfrostProvider(base))).rejects.toThrow(/not on preprod \(network magic 2\)/);
  });

  it("an unreachable provider never shows the key that a Demeter URL carries", async () => {
    setEnv({ DEMETER_API_KEY: FAKE.DEMETER_API_KEY });
    // Nothing listens on port 9; the key sits in the URL the way Demeter's host carries it.
    const e = await assertPreprod(new BlockfrostProvider(`http://127.0.0.1:9/${FAKE.DEMETER_API_KEY}/api/v0`)).catch((x) => x as Error);
    expect(e.message).toMatch(/^Demeter could not be reached \(no answer|^The chain provider could not be reached/);
    noValues(e.message);
    // Case does not hide the key: a URL parser lowercases host names.
    expect(providerProblem(`GET https://${FAKE.DEMETER_API_KEY.toLowerCase()}.cardano-preprod.blockfrost-m1.demeter.run failed`)).not.toMatch(new RegExp(FAKE.DEMETER_API_KEY, "i"));
    expect(providerProblem(`GET https://${FAKE.DEMETER_API_KEY}.cardano-preprod.blockfrost-m1.demeter.run failed`)).not.toContain(FAKE.DEMETER_API_KEY);
  });
});
