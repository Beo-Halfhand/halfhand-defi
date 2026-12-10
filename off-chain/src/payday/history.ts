// Payment history from public chain data: every claim on a pot, who was
// paid, how much, the protocol fee and when. Reads a Blockfrost-compatible API
// (Demeter, Blockfrost); anyone can run it, no wallet needed.

import { parsePotDatum, unitKey, type PayUnit } from "./data.js";

export type Payment = {
  potId: string;
  txHash: string;
  /** POSIX ms. */
  time: number;
  to: string;
  amount: bigint;
  fee: bigint;
  unit: PayUnit;
};

type Amount = { unit: string; quantity: string };
type TxUtxo = { address: string; amount: Amount[]; inline_datum?: string | null };

/** GET a Blockfrost-style path (e.g. "txs/<hash>/utxos"); resolve null on 404. */
export type FetchJson = (path: string) => Promise<unknown>;

const qty = (amounts: Amount[], unit: string) => BigInt(amounts.find((a) => a.unit === unit)?.quantity ?? "0");

/** Claims on one pot, newest first. */
export async function potPayments(fetchJson: FetchJson, potId: string, networkId: 0 | 1, limit = 20): Promise<Payment[]> {
  const txs = ((await fetchJson(`assets/${potId}/transactions?order=desc&count=${limit}`)) ?? []) as {
    tx_hash: string;
    block_time: number;
  }[];
  const out: Payment[] = [];
  for (const t of txs) {
    const u = (await fetchJson(`txs/${t.tx_hash}/utxos`)) as { inputs: TxUtxo[]; outputs: TxUtxo[] } | null;
    if (!u) continue;
    const before = u.inputs.find((i) => qty(i.amount, potId) === 1n && i.inline_datum);
    const after = u.outputs.find((o) => qty(o.amount, potId) === 1n && o.inline_datum);
    if (!before || !after) continue;
    const d0 = parsePotDatum(before.inline_datum!, networkId);
    const d1 = parsePotDatum(after.inline_datum!, networkId);
    if (d0.payees.length !== d1.payees.length) continue; // add / remove, not a claim
    const k = unitKey(d0.unit);
    const spent = qty(before.amount, k) - qty(after.amount, k);
    d1.payees.forEach((p, i) => {
      const amount = p.claimed - d0.payees[i].claimed;
      if (amount > 0n)
        out.push({ potId, txHash: t.tx_hash, time: t.block_time * 1000, to: p.address, amount, fee: spent - amount, unit: d0.unit });
    });
  }
  return out;
}

/** Claims across several pots, newest first. */
export async function payments(fetchJson: FetchJson, potIds: string[], networkId: 0 | 1, limit = 20): Promise<Payment[]> {
  const all = (await Promise.all(potIds.slice(0, 10).map((id) => potPayments(fetchJson, id, networkId, limit)))).flat();
  return all.sort((a, b) => b.time - a.time).slice(0, limit);
}
