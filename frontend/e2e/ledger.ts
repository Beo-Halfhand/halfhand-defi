// A small fake ledger for the built-app tests: it answers the page's /chain
// calls (Blockfrost's API, as the app's provider speaks it) from UTxOs held
// here, takes a submitted transaction, and makes it "land" only after a delay,
// so a test can watch the app between "sent" and "recorded".
//
// Static chain data (protocol parameters, PayDay's fee settings and reference
// script) comes from fixtures/preprod-chain.json, recorded read-only from
// preprod. Nothing here reaches a real network.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveTxHash, type UTxO } from "@meshsdk/core";
import { deserializeTx } from "@meshsdk/core-cst";
import type { Page, Route } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
export const FIXTURES: Record<string, unknown> = JSON.parse(readFileSync(join(here, "fixtures/preprod-chain.json"), "utf8"));

/** Blockfrost's UTxO shape. */
export type BfUtxo = {
  address: string;
  tx_hash: string;
  tx_index: number;
  output_index: number;
  amount: { unit: string; quantity: string }[];
  block: string;
  data_hash: string | null;
  inline_datum: string | null;
  reference_script_hash: string | null;
};

export const toMesh = (u: BfUtxo): UTxO => ({
  input: { txHash: u.tx_hash, outputIndex: u.output_index },
  output: { address: u.address, amount: u.amount, plutusData: u.inline_datum ?? undefined },
});

export class FakeLedger {
  utxos = new Map<string, BfUtxo>();
  landed = new Map<string, { block: string; size: number }>();
  submitted: string[] = [];
  /** What each transaction sent here spent and made, for its history. */
  private io = new Map<string, { inputs: BfUtxo[]; outputs: BfUtxo[]; time: number }>();
  /** Paths the page asked for that nobody answers: a test fails on any. */
  missing: string[] = [];
  /**
   * Addresses whose provider reads trail the ledger: for this long after a
   * transaction lands, /chain reads of the address still answer what it held
   * before (a provider's address index catching up with the block).
   */
  readLag = new Map<string, number>();
  private stale = new Map<string, { until: number; utxos: BfUtxo[] }>();
  private height = 4_500_000;
  /** Coins spent by a transaction that was taken but hasn't landed yet: a node refuses a second one that spends them. */
  private spending = new Set<string>();

  constructor(private landAfterMs = 4_000) {
    // PayDay's fee settings and reference script, as on preprod.
    for (const u of (FIXTURES.utxos as BfUtxo[]) ?? []) this.add(u);
  }

  add(u: Omit<BfUtxo, "tx_index" | "block" | "data_hash" | "reference_script_hash"> & Partial<BfUtxo>) {
    const full: BfUtxo = { tx_index: u.output_index, block: "00".repeat(32), data_hash: null, reference_script_hash: null, ...u } as BfUtxo;
    this.utxos.set(`${full.tx_hash}#${full.output_index}`, full);
    // Coins a test starts with came from a transaction that's on chain (the app checks one on connect).
    if (!this.landed.has(full.tx_hash)) this.landed.set(full.tx_hash, { block: full.block, size: 300 });
  }

  at(address: string, unit?: string) {
    return [...this.utxos.values()].filter((u) => u.address === address && (!unit || u.amount.some((a) => a.unit === unit)));
  }

  /** The coins a transaction spends that the ledger doesn't have (or that one on its way already spends), as a node names them. */
  refusal(cborHex: string): string | null {
    const spent = deserializeTx(cborHex).body().inputs().values().map((i) => [String(i.transactionId()), Number(i.index())] as const);
    const bad = spent.filter(([h, i]) => !this.utxos.has(`${h}#${i}`) || this.spending.has(`${h}#${i}`));
    if (bad.length === 0) return null;
    return `{"error":"ShelleyTxValidationError ShelleyBasedEraConway (ApplyTxError (ConwayUtxowFailure (UtxoFailure (BadInputsUTxO (fromList [${bad.map(([h, i]) => `TxIn (TxId {unTxId = SafeHash \\"${h}\\"}) (TxIx {unTxIx = ${i}})`).join(",")}]))) :| []))"}`;
  }

  /** Take a signed transaction; it lands (inputs spent, outputs added) after the delay. */
  submit(cborHex: string): string {
    const tx = deserializeTx(cborHex);
    const body = tx.body();
    const hash = resolveTxHash(cborHex);
    this.submitted.push(hash);
    const spent = body.inputs().values().map((i) => `${i.transactionId()}#${Number(i.index())}`);
    for (const k of spent) this.spending.add(k);
    const outputs: BfUtxo[] = body.outputs().map((o, i) => {
      const amount = [{ unit: "lovelace", quantity: o.amount().coin().toString() }];
      for (const [id, q] of o.amount().multiasset() ?? new Map()) amount.push({ unit: String(id), quantity: q.toString() });
      return {
        address: o.address().toBech32(),
        tx_hash: hash,
        tx_index: i,
        output_index: i,
        amount,
        block: "",
        data_hash: null,
        inline_datum: o.datum()?.asInlineData()?.toCbor() ?? null,
        reference_script_hash: null,
      };
    });
    setTimeout(() => {
      for (const [addr, ms] of this.readLag) this.stale.set(addr, { until: Date.now() + ms, utxos: this.at(addr) });
      const block = (++this.height).toString(16).padStart(64, "0");
      this.io.set(hash, { inputs: spent.map((k) => this.utxos.get(k)!), outputs, time: Math.floor(Date.now() / 1000) });
      for (const k of spent) {
        this.utxos.delete(k);
        this.spending.delete(k);
      }
      for (const o of outputs) this.utxos.set(`${hash}#${o.output_index}`, { ...o, block });
      this.landed.set(hash, { block, size: cborHex.length / 2 });
    }, this.landAfterMs);
    return hash;
  }

  /** The same answers over HTTP, for the library outside a browser (someone with code instead of the app). */
  async listen(): Promise<{ url: string; close: () => void }> {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const route = {
          request: () => ({ url: () => `http://x${req.url}`, method: () => req.method ?? "GET", postDataBuffer: () => Buffer.concat(chunks) }),
          fulfill: async (o: { status?: number; body: string }) => void res.writeHead(o.status ?? 200, { "content-type": "application/json" }).end(o.body),
        };
        void this.answer(route as unknown as Route);
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, close: () => server.close() };
  }

  /** Answer the page's /chain/... calls. */
  async serve(page: Page) {
    await page.route("**/chain/**", (r) => this.answer(r));
  }

  private answer(r: Route) {
    const req = r.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/chain\//, "").replace(/^\/+/, "");
    const page = Number(url.searchParams.get("page") ?? "1");
    const json = (body: unknown, status = 200) => r.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    const notFound = () => json({ status_code: 404, error: "Not Found", message: "The requested component has not been found." }, 404);

    if (req.method() === "POST" && path === "tx/submit") {
      const bytes = req.postDataBuffer();
      if (!bytes) return json({ status_code: 400, error: "Bad Request", message: "no body" }, 400);
      const cbor = bytes.toString("hex");
      const no = this.refusal(cbor);
      if (no) return json({ status_code: 400, error: "Bad Request", message: no }, 400);
      return json(this.submit(cbor));
    }
    if (path !== "utxos" && path in FIXTURES) return json(FIXTURES[path]);

    let m = path.match(/^addresses\/([^/]+)\/utxos(?:\/([0-9a-f]+))?$/);
    if (m) {
      const st = this.stale.get(m[1]);
      const held = st && Date.now() < st.until ? st.utxos.filter((u) => !m![2] || u.amount.some((a) => a.unit === m![2])) : this.at(m[1], m[2]);
      return json(page > 1 ? [] : held);
    }
    m = path.match(/^txs\/([0-9a-f]{64})$/);
    if (m && this.landed.has(m[1])) {
      const l = this.landed.get(m[1])!;
      return json({ hash: m[1], block: l.block, block_height: this.height, block_time: Math.floor(Date.now() / 1000), slot: 1, index: 0, fees: "0", deposit: "0", size: l.size, invalid_before: null, invalid_hereafter: null, valid_contract: true });
    }
    m = path.match(/^txs\/([0-9a-f]{64})\/utxos$/);
    if (m && this.landed.has(m[1])) {
      const io = this.io.get(m[1]);
      return json({ hash: m[1], inputs: io?.inputs ?? [], outputs: io?.outputs ?? [...this.utxos.values()].filter((u) => u.tx_hash === m![1]) });
    }
    if (m || /^txs\/[0-9a-f]{64}$/.test(path)) return notFound(); // not landed yet
    m = path.match(/^assets\/([0-9a-f]+)\/transactions$/);
    if (m) {
      // The payroll's history: what was sent here and carried its NFT, newest first.
      const rows = [...this.io].filter(([, x]) => x.outputs.some((o) => o.amount.some((a) => a.unit === m![1])));
      return json(page > 1 ? [] : rows.reverse().map(([hash, x]) => ({ tx_hash: hash, tx_index: 0, block_height: this.height, block_time: x.time })));
    }
    if (/^assets\/[0-9a-f]+\/(history|addresses)$/.test(path)) return json([]);
    // The newest block, 30 s behind the clock (blocks are ~20 s apart on preprod): a claim's window opens at it.
    if (path === "blocks/latest") {
      const time = Math.floor(Date.now() / 1000) - 30;
      const hash = this.height.toString(16).padStart(64, "0");
      return json({ time, height: this.height, hash, slot: time - 1_655_683_200, epoch: 300, epoch_slot: 1, slot_leader: "pool1", size: 0, tx_count: 0, output: "0", fees: "0", block_vrf: "vrf", op_cert: null, op_cert_counter: null, previous_block: hash, next_block: null, confirmations: 0 });
    }
    this.missing.push(`${req.method()} ${path}`);
    return notFound();
  }
}
