// The preprod demo's test-dollar faucet (Node only): "Get 1,000 test dollars".
//
// The app's server mints pdUSD from the deploy key (the token's issuer) to a
// wallet that asks. Rules:
//   - off unless PAYDAY_FAUCET=on;
//   - preprod only: CARDANO_NETWORK must say preprod, no devnet INDEXER_URL,
//     and the provider is checked to really serve preprod (network magic 1);
//   - the signing key must be the issuer named in deployments/preprod.pdusd.json,
//     so it mints the one pdUSD the app knows, never a look-alike;
//   - once per wallet (payment key or script) per UTC day, and at most
//     PAYDAY_FAUCET_DAILY_MAX mints a day in all (default 50): each mint also
//     sends about 1 ADA (the ledger minimum) from the deploy wallet with the tokens;
//   - one mint at a time, each waited on until it lands, so mints never race
//     for the deploy wallet's coins.
// Messages name settings, never their values; errors are logged redacted.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { deserializeAddress, TxBuilder } from "@meshsdk/core";

import { connect, loadEnv, preprodConflict, resolveNetwork, waitForTx, walletFromEnv } from "./node.js";
import { keyHashOf, mintTestDollar } from "./payday/contract.js";

export const FAUCET_DOLLARS = 1_000;
/** pdUSD has 6 decimals, like USDC: 1,000 dollars is 1,000,000,000 units. */
export const FAUCET_UNITS = BigInt(FAUCET_DOLLARS) * 1_000_000n;
export const FAUCET_DAILY_MAX_DEFAULT = 50;

type Env = Record<string, string | undefined>;
const read = (env: Env, name: string) => (env[name] ?? "").trim();

/** Whether the faucet may start, from settings alone. Reasons name settings, never values. */
export function faucetSettings(env: Env = process.env): { ok: true; dailyMax: number } | { ok: false; reason: string } {
  if (read(env, "PAYDAY_FAUCET").toLowerCase() !== "on") return { ok: false, reason: "off (PAYDAY_FAUCET is not on)" };
  if (read(env, "CARDANO_NETWORK") !== "preprod") return { ok: false, reason: "preprod only: CARDANO_NETWORK must be preprod" };
  const conflict = preprodConflict(env);
  if (conflict) return { ok: false, reason: conflict };
  const raw = read(env, "PAYDAY_FAUCET_DAILY_MAX");
  const dailyMax = raw ? Number(raw) : FAUCET_DAILY_MAX_DEFAULT;
  if (!Number.isInteger(dailyMax) || dailyMax < 1 || dailyMax > 1000) {
    return { ok: false, reason: "PAYDAY_FAUCET_DAILY_MAX must be a whole number from 1 to 1000" };
  }
  return { ok: true, dailyMax };
}

/** The wallet behind a preprod address: its payment key hash (or script hash). Throws a plain message. */
export function walletOf(address: string): string {
  const a = address.trim();
  if (!/^addr_test1[02-9ac-hj-np-z]{50,}$/.test(a)) throw new Error("That isn't a wallet address on the test network. It starts with addr_test1.");
  let parts: ReturnType<typeof deserializeAddress>;
  try {
    parts = deserializeAddress(a);
  } catch {
    throw new Error("That isn't a wallet address on the test network. It starts with addr_test1.");
  }
  const id = parts.pubKeyHash || parts.scriptHash;
  if (!id) throw new Error("That address has no wallet key.");
  return id;
}

export const utcDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Who got test dollars today: wallet → mint tx ("pending" while it is being sent). */
type Log = { day: string; wallets: Record<string, string> };

function loadLog(path: string): Log | null {
  if (!existsSync(path)) return null;
  try {
    const l = JSON.parse(readFileSync(path, "utf-8"));
    return typeof l?.day === "string" && l.wallets && typeof l.wallets === "object" ? l : null;
  } catch {
    return null;
  }
}

function saveLog(path: string, log: Log) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(log, null, 2) + "\n");
  renameSync(tmp, path);
}

export type FaucetResult = { ok: true; txHash: string; dollars: number } | { ok: false; status: number; message: string };

export type Faucet = { request: (address: string) => Promise<FaucetResult> };

/**
 * The faucet's rules around a `mint(to)` that sends the test dollars and
 * resolves with the tx hash once it has landed. Requests run one at a time.
 * `logPath` keeps today's wallets across restarts.
 */
export function createFaucet(opts: { mint: (to: string) => Promise<string>; dailyMax: number; logPath: string; now?: () => number; onError?: (e: unknown) => void }): Faucet {
  const now = opts.now ?? Date.now;
  let queue: Promise<unknown> = Promise.resolve();

  async function handle(address: string): Promise<FaucetResult> {
    let wallet: string;
    try {
      wallet = walletOf(address);
    } catch (e) {
      return { ok: false, status: 400, message: (e as Error).message };
    }
    const day = utcDay(now());
    const stored = loadLog(opts.logPath);
    const log: Log = stored && stored.day === day ? stored : { day, wallets: {} };
    if (log.wallets[wallet]) {
      return { ok: false, status: 429, message: "This wallet already got test dollars today. Try again tomorrow (the day turns over at midnight UTC)." };
    }
    if (Object.keys(log.wallets).length >= opts.dailyMax) {
      return { ok: false, status: 429, message: "The faucet has given out all of today's test dollars. Try again tomorrow." };
    }
    log.wallets[wallet] = "pending";
    saveLog(opts.logPath, log);
    try {
      const txHash = await opts.mint(address.trim());
      log.wallets[wallet] = txHash;
      saveLog(opts.logPath, log);
      return { ok: true, txHash, dollars: FAUCET_DOLLARS };
    } catch (e) {
      delete log.wallets[wallet];
      saveLog(opts.logPath, log);
      opts.onError?.(e);
      return { ok: false, status: 502, message: "The faucet couldn't send test dollars just now. Try again in a minute." };
    }
  }

  return {
    request(address: string) {
      const run = queue.then(() => handle(address));
      queue = run.catch(() => undefined);
      return run;
    },
  };
}

/** Replace any setting's value that might appear in an error (a Demeter URL carries its key) with its name. */
export function redact(message: string, env: Env = process.env): string {
  let out = message;
  for (const name of ["DEMETER_API_KEY", "BLOCKFROST_PROJECT_ID", "PAYDAY_DEPLOY_SKEY", "MNEMONIC"]) {
    const v = read(env, name);
    if (v.length >= 6) out = out.split(v).join(`<${name}>`);
  }
  return out;
}

/** The pdUSD the app knows: deployments/preprod.pdusd.json. */
export type PdusdRecord = { unit: string; issuerKeyHash: string };

/**
 * The real `mint(to)` on preprod: the deploy key's wallet, checked to be the
 * pdUSD issuer, on a provider checked to serve preprod. Throws a plain
 * message (names only) when it can't.
 */
export async function preprodMinter(pdusd: PdusdRecord, dollarsUnits = FAUCET_UNITS): Promise<(to: string) => Promise<string>> {
  const r = loadEnv("preprod", []);
  if (!r.ok) throw new Error(r.conflict ?? `Missing: ${r.missing.join(", ")}`);
  const provider = await connect(r.env);
  const wallet = await walletFromEnv(r.env, provider);
  if (keyHashOf(await wallet.getChangeAddress()) !== pdusd.issuerKeyHash) {
    throw new Error("The signing key in .env isn't the pdUSD issuer named in deployments/preprod.pdusd.json.");
  }
  const network = await resolveNetwork(r.env, provider);
  return async (to: string) => {
    const res = await mintTestDollar(new TxBuilder({ network, provider }), wallet, dollarsUnits, to);
    if (res.unit !== pdusd.unit) throw new Error("The faucet would mint a different token than deployments/preprod.pdusd.json.");
    await res.built.sign();
    await res.built.submit();
    await waitForTx(res.built, provider);
    return res.built.txHash;
  };
}

/** The faucet's HTTP answer: GET says whether it is on; POST { address } asks for test dollars. */
export async function faucetHttp(method: string, body: string, faucet: Faucet | null): Promise<{ status: number; json: unknown }> {
  if (method === "GET") return { status: 200, json: faucet ? { enabled: true, dollars: FAUCET_DOLLARS } : { enabled: false } };
  if (method !== "POST") return { status: 405, json: { message: "Use GET or POST." } };
  if (!faucet) return { status: 404, json: { message: "The test-dollar faucet is off on this server." } };
  let address = "";
  try {
    address = String(JSON.parse(body)?.address ?? "");
  } catch {
    return { status: 400, json: { message: "Send { address }." } };
  }
  const r = await faucet.request(address);
  return r.ok ? { status: 200, json: { txHash: r.txHash, dollars: r.dollars } } : { status: r.status, json: { message: r.message } };
}
