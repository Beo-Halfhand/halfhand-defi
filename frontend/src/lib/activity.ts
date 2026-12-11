// Payment history from public chain data: every transaction that moved a
// payroll (its NFT), read through the provider and sorted into funding, pay
// collected, and changes. Read-only; names come from this browser only.
import { parsePotDatum, unitKey, type PotDatum } from "payday-off-chain";

import type { Activity } from "./records";
import type { Token } from "./tokens";

/** One side of a tx: the payroll's output before (input) or after (output). */
export type PotSide = { datum: PotDatum; units: bigint } | null;

type Named = (address: string) => string | null;

/** What one transaction did to a payroll, as history rows (no time, hash or token yet). */
export function classify(before: PotSide, after: PotSide, nameOf: Named): Omit<Activity, "time" | "txHash" | "token" | "payrollName">[] {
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
  else if (delta < 0n) out.push(row("change", "Moved money out", null, -delta));
  if (out.length === 0 && JSON.stringify(before.datum.team) !== JSON.stringify(after.datum.team)) out.push(row("change", "Changed approvers", null));
  return out;
}

type Amount = { unit: string; quantity: string };
type TxUtxo = { address: string; amount: Amount[]; inline_datum?: string | null };
const qty = (amounts: Amount[], unit: string) => BigInt(amounts.find((x) => x.unit === unit)?.quantity ?? "0");

/** Every transaction of one payroll, newest first (at most `limit`). */
export async function payrollActivity(
  get: (path: string) => Promise<unknown>,
  p: { id: string; name: string; token: Token },
  nameOf: Named,
  limit = 50,
): Promise<Activity[]> {
  const txs = ((await get(`assets/${p.id}/transactions?order=desc&count=${limit}`)) ?? []) as { tx_hash: string; block_time: number }[];
  const out: Activity[] = [];
  for (const t of txs) {
    const u = (await get(`txs/${t.tx_hash}/utxos`)) as { inputs: TxUtxo[]; outputs: TxUtxo[] } | null;
    if (!u) continue;
    const side = (list: TxUtxo[]): PotSide => {
      const o = list.find((x) => qty(x.amount, p.id) === 1n && x.inline_datum);
      if (!o) return null;
      const datum = parsePotDatum(o.inline_datum!, 0);
      return { datum, units: qty(o.amount, unitKey(datum.unit)) };
    };
    for (const r of classify(side(u.inputs), side(u.outputs), nameOf))
      out.push({ ...r, time: t.block_time * 1000, txHash: t.tx_hash, token: p.token, payrollName: p.name });
  }
  return out;
}
