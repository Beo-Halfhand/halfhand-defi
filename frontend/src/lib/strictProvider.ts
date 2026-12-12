// Mesh's BlockfrostProvider.fetchAddressUTxOs answers [] whenever a read fails:
// a 429 (the provider's rate limit) or a 500 looks exactly like an address
// that holds nothing. PayDay reads every payroll, the fee settings and the
// wallet's coins that way, so a busy provider showed up as "That payroll
// wasn't found", "Payday's fee settings weren't found on this network" and
// "Your wallet doesn't have enough dollars. It has $0.00" (Preprod bot,
// 12-12 runs 19, 22, 27). Here a read that fails throws; only a 404 (an
// address the chain has never seen) means "nothing there".
import { BlockfrostProvider, type UTxO } from "@meshsdk/core";

/** One UTxO as Blockfrost lists it at an address. */
export type ProviderUtxo = {
  tx_hash: string;
  output_index: number;
  address: string;
  amount: { unit: string; quantity: string }[];
  data_hash?: string | null;
  inline_datum?: string | null;
  reference_script_hash?: string | null;
};

/** A GET against the provider: the body, null on 404, and a throw for any other failure (lib/chain.ts chainGet). */
export type StrictGet = <T>(path: string) => Promise<T | null>;

/** Blockfrost's page size: a shorter page is the last one. */
const PAGE = 100;

export class StrictProvider extends BlockfrostProvider {
  constructor(
    baseUrl: string,
    private readonly strictGet: StrictGet,
  ) {
    super(baseUrl);
  }

  override async fetchAddressUTxOs(address: string, asset?: string): Promise<UTxO[]> {
    const url = `addresses/${address}/utxos${asset ? `/${asset}` : ""}`;
    // Mesh's own converter (it also fetches a reference script's bytes, and throws if that read fails).
    const toUTxO = (this as unknown as { toUTxO: (u: ProviderUtxo, txHash: string) => Promise<UTxO> }).toUTxO;
    const out: UTxO[] = [];
    for (let page = 1; ; page++) {
      const rows = await this.strictGet<ProviderUtxo[]>(`${url}?count=${PAGE}&page=${page}`);
      if (!rows || rows.length === 0) return out;
      out.push(...(await Promise.all(rows.map((r) => toUTxO(r, r.tx_hash)))));
      if (rows.length < PAGE) return out;
    }
  }
}
