// Payment history from public chain data: every transaction that moved a
// payroll (its NFT), read through the provider and sorted into funding, pay
// collected, and changes. Read-only; names come from this browser only.
import { parsePotDatum, unitKey, type PotDatum } from "payday-off-chain";

import { ProviderLimitError } from "./paced";
import type { Activity } from "./records";
import { publicWallet } from "./people";
import type { Token } from "./tokens";

/** One side of a tx: the payroll's output before (input) or after (output). */
export type PotSide = { datum: PotDatum; units: bigint } | null;

type Named = (address: string) => string | null;

/**
 * What one transaction did to a payroll, as history rows (no time, hash or
 * token yet). `outTo`: the wallets that ended up with more of the payroll's
 * money, so "Moved money out" can say where it went.
 */
export function classify(before: PotSide, after: PotSide, nameOf: Named, outTo: string[] = []): Omit<Activity, "time" | "txHash" | "token" | "payrollName">[] {
  const row = (kind: Activity["kind"], label: string, member: string | null, amount = 0n, fee = 0n) => ({
    kind,
    label,
    member,
    memberName: member ? nameOf(member) : null,
    amount,
    fee,
  });
  const who = (a: string) => nameOf(a) ?? "a team member";
  if (!before && after) return [row(after.units > 0n ? "funding" : "change", after.units > 0n ? "Set up payroll with funds" : "Set up payroll", null, after.units)];
  if (before && !after) return [row("change", "Closed payroll", null, before.units)];
  if (!before || !after) return [];
  const b = before.datum.payees;
  const a = after.datum.payees;
  if (a.length > b.length) return a.slice(b.length).map((p) => row("change", `Added ${who(p.address)}`, p.address));
  if (a.length < b.length) {
    const gone = b.filter((p) => !a.some((q) => q.address === p.address && q.start === p.start));
    return gone.map((p) => row("change", `Removed ${who(p.address)}`, p.address));
  }
  const out: ReturnType<typeof row>[] = [];
  let paid = 0n;
  a.forEach((p, i) => {
    const got = p.claimed - b[i].claimed;
    if (got > 0n) {
      out.push(row("collected", "Collected pay", p.address, got));
      paid += got;
    }
    if (b[i].end === null && p.end !== null) out.push(row("change", `Stopped pay for ${who(p.address)}`, p.address));
  });
  const delta = after.units - before.units;
  if (paid > 0n) {
    // The fee leaves the payroll with the pay; split it in proportion if several were paid at once.
    const fee = -delta - paid;
    for (const r of out) if (r.kind === "collected") r.fee = fee > 0n ? (fee * r.amount) / paid : 0n;
    return out;
  }
  if (delta > 0n) out.push(row("funding", "Added funds", null, delta));
  else if (delta < 0n) out.push(row("change", movedOut(outTo, nameOf), null, -delta));
  if (out.length === 0 && JSON.stringify(before.datum.team) !== JSON.stringify(after.datum.team)) out.push(row("change", "Changed approvers", null));
  return out;
}

type Amount = { unit: string; quantity: string };
type TxUtxo = { address: string; amount: Amount[]; inline_datum?: string | null; collateral?: boolean; reference?: boolean };
const qty = (amounts: Amount[], unit: string) => BigInt(amounts.find((x) => x.unit === unit)?.quantity ?? "0");

/** "Moved money out to addr_test1…abcd": whoever reads the history sees where it went. */
const movedOut = (to: string[], nameOf: Named) =>
  to.length === 0 ? "Moved money out" : to.length === 1 ? `Moved money out to ${nameOf(to[0]) ?? publicWallet(to[0])}` : `Moved money out to ${to.length} wallets`;

/** Wallets holding more of `unit` after a transaction than before it, the payroll's own output left out. */
export function gained(inputs: TxUtxo[], outputs: TxUtxo[], unit: string, potId: string): string[] {
  const net = new Map<string, bigint>();
  const add = (u: TxUtxo, sign: bigint) => {
    // Collateral isn't spent when a transaction goes through, and a reference input never is.
    if (u.collateral || u.reference || qty(u.amount, potId) > 0n) return;
    net.set(u.address, (net.get(u.address) ?? 0n) + sign * qty(u.amount, unit));
  };
  for (const u of inputs) add(u, -1n);
  for (const u of outputs) add(u, 1n);
  return [...net].filter(([, n]) => n > 0n).map(([a]) => a);
}

/** Rows per page of the provider's list (Blockfrost's largest). */
export const PAGE_SIZE = 100;
/** A safety stop: 50 pages is 5,000 transactions of one payroll. Past it the list says it's incomplete. */
export const MAX_PAGES = 50;
/** Transactions read at once (each needs its own request; the getter paces them). */
const AT_ONCE = 6;

/** Run `fn` over `items`, at most `n` at a time, keeping the order. */
export async function inBatches<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/** A row of the provider's list of a payroll's transactions, newest first. */
type ListRow = { tx_hash: string; block_time: number };

/**
 * What this page has already read, for the rest of the browser session (a
 * reload starts over). Chain history doesn't change, so a transaction's two
 * sides are read once, and a payroll's list once, up to where it was read;
 * a later read asks only for what's newer, and older pages if it needs them.
 * No names here: rows are named when they're made, from this browser.
 */
export type HistoryCache = {
  /** `${payrollId}:${txHash}` → the payroll before and after that transaction. */
  sides: Map<string, { before: PotSide; after: PotSide; outTo: string[] }>;
  /** payrollId → its list as last read, newest first; `end`: it reached the payroll's first transaction. */
  lists: Map<string, { rows: ListRow[]; end: boolean }>;
};
export const newHistoryCache = (): HistoryCache => ({ sides: new Map(), lists: new Map() });
const sessionCache = newHistoryCache();

/**
 * Why a list may be missing transactions, worst first:
 * - quota: the provider's daily limit is used up (or it blocked the key);
 * - rate: it kept saying "too many requests" after the retries;
 * - failed: it kept failing (a fault or no answer) after the retries;
 * - missing: it couldn't give one transaction's details yet (it can lag a new block);
 * - cap: a payroll passed the safety stop (MAX_PAGES).
 */
export type ReadProblem = "quota" | "rate" | "failed" | "missing" | "cap";
const WORST: ReadProblem[] = ["quota", "rate", "failed", "missing", "cap"];
export const worse = (a: ReadProblem | null, b: ReadProblem | null): ReadProblem | null =>
  a === null ? b : b === null ? a : WORST.indexOf(a) <= WORST.indexOf(b) ? a : b;

const problemOf = (e: unknown): ReadProblem => (e instanceof ProviderLimitError ? e.limit : "failed");

export type ActivityRead = {
  items: Activity[];
  /** Every transaction in the range asked for is here. */
  complete: boolean;
  problem: ReadProblem | null;
};

/**
 * Every transaction of one payroll, newest first, as history rows. Pages
 * through the provider's list until it runs out, or, with `since` (unix ms),
 * until a page reaches older than that; rows from before `since` aren't read
 * in detail. If the provider's limits stop the read, what was read comes back
 * with `complete: false` and the reason. `get` should pace itself (lib/paced.ts).
 */
export async function payrollActivity(
  get: (path: string) => Promise<unknown>,
  p: { id: string; name: string; token: Token },
  nameOf: Named,
  opts: { since?: number; maxPages?: number; cache?: HistoryCache } = {},
): Promise<ActivityRead> {
  const { since, maxPages = MAX_PAGES, cache = sessionCache } = opts;
  const known = cache.lists.get(p.id);
  const knownAt = new Map(known?.rows.map((r, i) => [r.tx_hash, i]));
  const rows: ListRow[] = [];
  const have = new Set<string>();
  const add = (r: ListRow) => {
    if (!have.has(r.tx_hash)) {
      have.add(r.tx_hash);
      rows.push(r);
    }
  };
  const oldEnough = () => since !== undefined && rows.length > 0 && rows[rows.length - 1].block_time * 1000 < since;
  let problem: ReadProblem | null = null;
  let end = false;
  let joined = !known;

  for (let page = 1; ; ) {
    if (page > maxPages) {
      problem = "cap";
      break;
    }
    let got: ListRow[];
    try {
      got = ((await get(`assets/${p.id}/transactions?order=desc&count=${PAGE_SIZE}&page=${page}`)) ?? []) as ListRow[];
    } catch (e) {
      problem = problemOf(e); // keep what was read; the screen says why it may be short
      break;
    }
    let met = -1;
    for (const r of got) {
      if (!joined && knownAt.has(r.tx_hash)) {
        met = knownAt.get(r.tx_hash)!;
        break;
      }
      add(r);
    }
    if (met >= 0) {
      // Everything from here back was read before: take it from the cache.
      joined = true;
      for (const r of known!.rows.slice(met)) add(r);
      if (known!.end) {
        end = true;
        break;
      }
      if (oldEnough()) break;
      page = Math.floor(rows.length / PAGE_SIZE) + 1; // the page after what the cache holds
      continue;
    }
    if (got.length < PAGE_SIZE) {
      end = true;
      break;
    }
    if (oldEnough()) break;
    page++;
  }
  // A list cut short by the provider isn't kept: the next read starts over from the newest.
  if (!problem || problem === "cap") cache.lists.set(p.id, { rows, end });

  const wanted = since === undefined ? rows : rows.filter((r) => r.block_time * 1000 >= since);
  let stopped = false; // the provider refused or kept failing: don't ask again in this read
  const perTx = await inBatches(wanted, AT_ONCE, async (t) => {
    const key = `${p.id}:${t.tx_hash}`;
    let sides = cache.sides.get(key);
    if (!sides) {
      if (stopped) return [];
      let u: { inputs: TxUtxo[]; outputs: TxUtxo[] } | null;
      try {
        u = (await get(`txs/${t.tx_hash}/utxos`)) as typeof u;
      } catch (e) {
        stopped = true;
        problem = worse(problem, problemOf(e));
        return [];
      }
      if (!u) {
        problem = worse(problem, "missing"); // not read yet (the provider can lag a block): not cached, read next time
        return [];
      }
      const side = (list: TxUtxo[]): PotSide => {
        const o = list.find((x) => qty(x.amount, p.id) === 1n && x.inline_datum);
        if (!o) return null;
        const datum = parsePotDatum(o.inline_datum!, 0);
        return { datum, units: qty(o.amount, unitKey(datum.unit)) };
      };
      const before = side(u.inputs);
      sides = { before, after: side(u.outputs), outTo: before ? gained(u.inputs, u.outputs, unitKey(before.datum.unit), p.id) : [] };
      cache.sides.set(key, sides);
    }
    return classify(sides.before, sides.after, nameOf, sides.outTo).map((r) => ({ ...r, time: t.block_time * 1000, txHash: t.tx_hash, token: p.token, payrollName: p.name }));
  });
  return { items: perTx.flat(), complete: problem === null && (end || oldEnough()), problem };
}
