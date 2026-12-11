// The bot walk-through's devnet side (e2e/bot-*.e2e.ts): a local Yaci devnet
// only, never preprod. Three pieces:
//
//  - prepareDevnet(): refuses unless the chain is a local devnet (network magic
//    not preprod or mainnet), deploys PayDay's fee settings and reference
//    script with a throwaway key, mints the demo's test dollar, and writes the
//    file the devnet build of the app reads (vite.config.ts, PAYDAY_TARGET=devnet).
//  - Bridge: answers the page's /chain calls from the devnet's Yaci Store
//    (Blockfrost-compatible). Yaci Store says `invalid` where Blockfrost says
//    `valid_contract`; the bridge adds the Blockfrost name. It records every
//    submit (hash, time) and can hold submits back to force a confirm timeout.
//  - Wallets: throwaway keys made fresh for each run (MeshWallet.brew), topped
//    up from the devnet faucet, and a CIP-30 stand-in in the page that signs
//    with whichever one is "current" (so the bot can switch accounts).
//
// Nothing here reads .env or any real key. INDEXER_URL / YACI_ADMIN_URL may
// point it at another devnet (devnet/scripts/devnet-test.sh sets them).
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { customNetwork, MeshWallet, resolveTxHash, YaciProvider, type NetworkInput, type UTxO } from "@meshsdk/core";
import { Address, toTxUnspentOutput } from "@meshsdk/core-cst";
import type { Page, Route } from "@playwright/test";

import { PaydayContract } from "../../../off-chain/src/payday/contract.js";
import type { LaunchRecord, PaydayScripts } from "../../../off-chain/src/payday/scripts.js";

export const INDEXER = ((process.env.INDEXER_URL ?? "").trim() || "http://localhost:8080/api/v1/").replace(/\/?$/, "/");
export const ADMIN = (process.env.YACI_ADMIN_URL ?? "").trim() || "http://localhost:10000";
export const DOLLAR = 1_000_000n;
export const FEE_BPS = 50;
const PREPROD_MAGIC = 1;
const MAINNET_MAGIC = 764824073;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, what: string, tries = 120, ms = 1000): Promise<T> {
  let last: T | undefined;
  for (let i = 0; i < tries; i++) {
    try {
      last = await fn();
      if (ok(last)) return last;
    } catch {
      /* not indexed yet */
    }
    await wait(ms);
  }
  throw new Error(`timed out waiting for the devnet: ${what}`);
}

/** Is a devnet answering here? (Its indexer and its admin API.) */
export async function devnetUp(): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([
      fetch(`${INDEXER}blocks/latest`, { signal: AbortSignal.timeout(3000) }),
      fetch(`${ADMIN}/local-cluster/api/admin/devnet/tip`, { signal: AbortSignal.timeout(3000) }),
    ]);
    return a.ok && b.ok;
  } catch {
    return false;
  }
}

export type DevnetFile = {
  record: LaunchRecord;
  dollarUnit: string;
  network: { systemStart: number; slotLengthMs: number; epochLength: number; magic: number };
  /** The test-dollar issuer's mnemonic: a throwaway devnet key, made for this run. */
  issuerWords: string[];
};

export const provider = () => new YaciProvider(INDEXER, ADMIN);

/** The devnet's clock as Mesh needs it; refuses preprod and mainnet outright. */
export async function devnetClock(p: YaciProvider): Promise<DevnetFile["network"]> {
  const genesis = (await p.get("genesis")) as { slot_length?: number; epoch_length?: number; network_magic?: number };
  const magic = Number(genesis?.network_magic);
  if (!Number.isSafeInteger(magic) || magic === PREPROD_MAGIC || magic === MAINNET_MAGIC) {
    throw new Error(`Not a local devnet (network magic ${genesis?.network_magic}). The bot runs on a devnet only.`);
  }
  const slotLengthMs = Number(genesis.slot_length) > 0 ? Number(genesis.slot_length) * 1000 : 1000;
  const block = (await p.get("blocks/latest")) as { slot: number; time: number };
  return { systemStart: block.time * 1000 - block.slot * slotLengthMs, slotLengthMs, epochLength: Number(genesis.epoch_length) || 432000, magic };
}

export const meshNetwork = (n: DevnetFile["network"]): NetworkInput =>
  customNetwork({ name: "devnet", magic: n.magic, systemStart: n.systemStart, slotLengthMs: n.slotLengthMs, epochLength: n.epochLength });

/** The devnet faucet refuses a second payout until its last one lands: retry. */
export async function topup(p: YaciProvider, address: string, ada: number) {
  for (let i = 0; ; i++) {
    try {
      return await p.addressTopup(address, String(ada));
    } catch (e) {
      if (i >= 30) throw e;
      await wait(1500);
    }
  }
}

export async function newWallet(p: YaciProvider, words?: string[]) {
  const w = words ?? (MeshWallet.brew() as string[]);
  // Its own provider: Mesh shares one UTxO cache per provider object (CachedFetcher), and a
  // wallet reading through the bot's provider kept offering coins a tx had already spent.
  const own = provider();
  const wallet = new MeshWallet({ networkId: 0, fetcher: own, submitter: own, key: { type: "mnemonic", words: w } });
  await wallet.init();
  return { wallet, words: w, address: await wallet.getChangeAddress() };
}

/** Sign with the wallet, submit to the devnet, wait until it's indexed (and the payer's change shows at its address). */
async function send(p: YaciProvider, built: { sign: () => Promise<unknown>; submit: () => Promise<unknown>; txHash: string }, payer?: string) {
  await built.sign();
  await built.submit();
  await poll(() => p.fetchUTxOs(built.txHash), (u) => u.length > 0, `tx ${built.txHash}`);
  if (payer) await poll(() => p.fetchAddressUTxOs(payer), (u) => u.some((x) => x.input.txHash === built.txHash), `change of ${built.txHash}`);
  return built.txHash;
}

/**
 * Deploy PayDay on the devnet (fee 0.5%, like preprod) and mint the test
 * dollar, all with a throwaway key; write the file the devnet build reads.
 */
export async function prepareDevnet(outFile: string): Promise<DevnetFile> {
  const p = provider();
  const network = await devnetClock(p);
  const net = meshNetwork(network);
  const issuer = await newWallet(p);
  const fees = await newWallet(p);
  await topup(p, issuer.address, 10); // collateral
  await topup(p, issuer.address, 5000);
  await poll(() => p.fetchAddressUTxOs(issuer.address), (u) => u.length >= 2, "issuer topped up");

  const { built, deployment } = await PaydayContract.deploySettings({ provider: p, network: net, wallet: issuer.wallet, feeBps: FEE_BPS, feeAddress: fees.address, networkName: "devnet" } as never);
  await send(p, built as never, issuer.address);
  // A fresh wallet object (and its own provider, see newWallet) for each tx, so it reads the coins as they are now.
  const fresh = async () => (await newWallet(p, issuer.words)).wallet;
  const ref = await new PaydayContract({ provider: p, network: net, networkId: 0, wallet: await fresh(), deployment } as never).publishReferenceScript();
  await send(p, ref as never, issuer.address);
  const c = new PaydayContract({ provider: p, network: net, networkId: 0, wallet: await fresh(), deployment } as never);
  const scripts = (c as unknown as { scripts: PaydayScripts }).scripts;

  const record: LaunchRecord = {
    network: "devnet",
    status: "confirmed",
    settings: {
      policyId: scripts.settingsPolicyId,
      tokenNameHex: deployment.settings.tokenName,
      address: scripts.settingsAddress,
      utxo: `${deployment.settings.utxo!.txHash}#${deployment.settings.utxo!.outputIndex}`,
    },
    pot: { scriptHash: scripts.paydayHash, policyId: scripts.paydayHash, address: scripts.paydayAddress, referenceScriptUtxo: `${ref.txHash}#0` },
    fee: { bps: FEE_BPS, address: fees.address },
  };
  // The test dollar's unit: mint a first batch to the issuer.
  const minted = await c.mintTestDollar(1n);
  await send(p, minted.built as never, issuer.address);
  const file: DevnetFile = { record, dollarUnit: minted.unit, network, issuerWords: issuer.words };
  mkdirSync(dirname(outFile), { recursive: true });
  // The build reads record, dollarUnit and network only; the issuer's words stay out of the app.
  writeFileSync(outFile, JSON.stringify({ record, dollarUnit: minted.unit, network }, null, 1));
  return file;
}

/** Mint test dollars to an address (the issuer signs). */
export async function giveDollars(file: DevnetFile, to: string, dollars: bigint) {
  const p = provider();
  const issuer = await newWallet(p, file.issuerWords);
  const c = new PaydayContract({ provider: p, network: meshNetwork(file.network), networkId: 0, wallet: issuer.wallet, record: file.record } as never);
  const minted = await c.mintTestDollar(dollars * DOLLAR, to);
  return send(p, minted.built as never, issuer.address);
}

// ---------------------------------------------------------------- the bridge

export type Submit = { txHash: string; at: number; held: boolean; status: number; body?: string };

/** Answers the page's /chain calls from the devnet. */
export class Bridge {
  readonly submits: Submit[] = [];
  /** While true, submits are answered "accepted" but never reach the devnet (a confirm timeout). */
  holdSubmits = false;
  /** Paths the page asked for that the devnet answered with an error (not 404). */
  readonly errors: string[] = [];

  async attach(page: Page) {
    await page.route("**/chain/**", (r) => this.handle(r));
    await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  }

  private async handle(route: Route) {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/chain\//, "") + url.search;
    if (req.method() === "POST" && path.startsWith("tx/submit")) return this.submit(route);
    const res = await fetch(`${INDEXER}${path}`, { method: req.method(), headers: { "Content-Type": req.headers()["content-type"] ?? "application/json" }, body: req.method() === "GET" ? undefined : (req.postDataBuffer() as unknown as BodyInit) ?? undefined });
    const text = await res.text();
    if (res.status >= 400 && res.status !== 404) this.errors.push(`${res.status} ${path}: ${text.slice(0, 200)}`);
    let body = text;
    // Blockfrost's name for "the scripts passed": Yaci Store says `invalid` instead.
    if (res.ok && /^txs\/[0-9a-f]{64}(\?|$)/.test(path)) {
      const info = JSON.parse(text) as Record<string, unknown>;
      if (info.valid_contract === undefined) info.valid_contract = info.invalid !== true;
      body = JSON.stringify(info);
    }
    await route.fulfill({ status: res.status, contentType: res.headers.get("content-type") ?? "application/json", body });
  }

  private async submit(route: Route) {
    const bytes = route.request().postDataBuffer()!;
    const txHash = resolveTxHash(bytes.toString("hex"));
    if (this.holdSubmits) {
      this.submits.push({ txHash, at: Date.now(), held: true, status: 200 });
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(txHash) });
    }
    const res = await fetch(`${INDEXER}tx/submit`, { method: "POST", headers: { "Content-Type": "application/cbor" }, body: bytes as unknown as BodyInit });
    const text = await res.text();
    this.submits.push({ txHash, at: Date.now(), held: false, status: res.status, body: res.ok ? undefined : text.slice(0, 400) });
    await route.fulfill({ status: res.status, contentType: res.headers.get("content-type") ?? "application/json", body: text });
  }
}

// ---------------------------------------------------------------- the wallet

/** Throwaway devnet wallets and a CIP-30 stand-in in the page that signs with the current one. */
export class Wallets {
  readonly all = new Map<string, Awaited<ReturnType<typeof newWallet>>>();
  current = "";
  constructor(private readonly p: YaciProvider) {}

  /** A wallet with `ada` from the faucet (plus a 10 ADA coin for collateral unless `bare`). */
  async make(name: string, ada = 200, bare = false) {
    const w = await newWallet(this.p);
    if (!bare) await topup(this.p, w.address, 10); // collateral
    await topup(this.p, w.address, ada);
    await poll(() => this.p.fetchAddressUTxOs(w.address), (u) => u.length >= (bare ? 1 : 2), `${name} topped up`);
    this.all.set(name, w);
    return w;
  }
  /** A wallet that only needs an address (a team member who never signs in this run): no faucet call. */
  async addressOnly(name: string) {
    const w = await newWallet(this.p);
    this.all.set(name, w);
    return w;
  }
  address = (name: string) => this.all.get(name)!.address;
  use(name: string) {
    if (!this.all.has(name)) throw new Error(`no wallet ${name}`);
    this.current = name;
  }

  async attach(page: Page) {
    const cur = () => this.all.get(this.current)!;
    await page.exposeFunction("botUtxos", async () => (await this.p.fetchAddressUTxOs(cur().address)).map((u: UTxO) => toTxUnspentOutput(u).toCbor()));
    await page.exposeFunction("botSign", (tx: string) => cur().wallet.signTx(tx, true, false));
    await page.exposeFunction("botAddress", () => Address.fromBech32(cur().address).toBytes());
    await page.addInitScript(() => {
      const w = window as unknown as { botUtxos: () => Promise<string[]>; botSign: (tx: string) => Promise<string>; botAddress: () => Promise<string> };
      const api = {
        getNetworkId: async () => 0,
        getUtxos: () => w.botUtxos(),
        getCollateral: async () => [],
        getBalance: async () => "00",
        getUsedAddresses: async () => [await w.botAddress()],
        getUnusedAddresses: async () => [],
        getChangeAddress: () => w.botAddress(),
        getRewardAddresses: async () => [],
        getExtensions: async () => [],
        signTx: (tx: string) => w.botSign(tx),
        signData: async () => Promise.reject({ code: 2, info: "declined" }),
        submitTx: async () => Promise.reject({ code: 2, info: "declined" }),
        experimental: { getCollateral: async () => [] },
      };
      (window as unknown as { cardano: unknown }).cardano = {
        test: { name: "Test wallet", icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E", apiVersion: "0.1.0", enable: async () => api, isEnabled: async () => true },
      };
    });
  }
}
