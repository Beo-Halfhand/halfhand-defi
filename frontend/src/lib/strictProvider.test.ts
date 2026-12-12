import { BlockfrostProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { plainError } from "./errors";
import { StrictProvider, type ProviderUtxo } from "./strictProvider";

const ADDR = "addr_test1wr547uyg7x" + "q".repeat(40);
const row = (i: number): ProviderUtxo => ({ tx_hash: i.toString(16).padStart(64, "0"), output_index: 0, address: ADDR, amount: [{ unit: "lovelace", quantity: "2000000" }], data_hash: null, inline_datum: null, reference_script_hash: null });
const busy = () => Object.assign(new Error("Provider returned 429"), { status: 429 });

describe("reads at an address: a refused read is an error, never 'nothing there' (Preprod bot, 12-12)", () => {
  it("a 429 throws, and reads as 'the network is busy'", async () => {
    const p = new StrictProvider("/chain", async () => {
      throw busy();
    });
    const err = await p.fetchAddressUTxOs(ADDR).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(plainError(err)).toBe("The network is busy. Wait a minute and try again.");
  });

  it("a 404 (an address the chain has never seen) holds nothing", async () => {
    const p = new StrictProvider("/chain", async () => null);
    await expect(p.fetchAddressUTxOs(ADDR)).resolves.toEqual([]);
  });

  it("reads every page, with the asset filter in the path", async () => {
    const asked: string[] = [];
    const pages = [Array.from({ length: 100 }, (_, i) => row(i)), [row(100)]];
    const p = new StrictProvider("/chain", async <T,>(path: string) => {
      asked.push(path);
      return (pages[asked.length - 1] ?? []) as T;
    });
    const got = await p.fetchAddressUTxOs(ADDR, "ab".repeat(29));
    expect(got).toHaveLength(101);
    expect(got[100].input).toEqual({ txHash: row(100).tx_hash, outputIndex: 0 });
    expect(asked).toEqual([`addresses/${ADDR}/utxos/${"ab".repeat(29)}?count=100&page=1`, `addresses/${ADDR}/utxos/${"ab".repeat(29)}?count=100&page=2`]);
  });

  it("Mesh's own provider answers [] on a refused read: why this one exists", async () => {
    const mesh = new BlockfrostProvider("http://127.0.0.1:9/chain"); // nothing listens on port 9
    await expect(mesh.fetchAddressUTxOs(ADDR)).resolves.toEqual([]);
  });
});
