import { describe, expect, it } from "vitest";

import { confirmOnChain, onChainPayer } from "./payer.js";

const A = "addr_test1q…payer";
const utxo = (txHash: string, outputIndex: number, address = A) => ({
  input: { txHash, outputIndex },
  output: { address, amount: [{ unit: "lovelace", quantity: "5000000" }] },
});
// What the chain has at A: the real 5 ADA collateral and the big UTxO, not the
// setup tx's collateral return (#2), which a succeeded tx never creates.
const chain = { [A]: [utxo("aa01", 0), utxo("bb02", 1)] };
const fetchAt = async (a: string) => (chain as Record<string, ReturnType<typeof utxo>[]>)[a] ?? [];

describe("payer: build only from UTxOs the chain has", () => {
  it("drops a coin the wallet lists but the ledger doesn't (the 12-10 phantom collateral return)", async () => {
    const wallet = [utxo("aa01", 0), utxo("bb02", 1), utxo("bb02", 2)];
    const { kept, unconfirmed } = await confirmOnChain(wallet, fetchAt);
    expect(kept.map((u) => `${u.input.txHash}#${u.input.outputIndex}`)).toEqual(["aa01#0", "bb02#1"]);
    expect(unconfirmed).toEqual(["bb02#2"]);
  });

  it("drops a coin already spent (a wallet that hasn't caught up)", async () => {
    const { unconfirmed } = await confirmOnChain([utxo("cc03", 0), utxo("bb02", 1)], fetchAt);
    expect(unconfirmed).toEqual(["cc03#0"]);
  });

  it("passes a raw CIP-30 CBOR string through unchanged", async () => {
    const { kept, unconfirmed } = await confirmOnChain(["82825820aa…"], fetchAt);
    expect(kept).toEqual(["82825820aa…"]);
    expect(unconfirmed).toEqual([]);
  });

  it("throws when the chain can't be read: nothing is built from coins it couldn't check", async () => {
    await expect(confirmOnChain([utxo("aa01", 0)], async () => Promise.reject(new Error("provider down")))).rejects.toThrow("provider down");
  });

  it("wraps a wallet: getUtxos and getCollateral filtered, signing and the rest untouched", async () => {
    let signedWith: unknown;
    const wallet = {
      name: "lace",
      getUtxos: async () => [utxo("aa01", 0), utxo("bb02", 1), utxo("bb02", 2)],
      getCollateral: async () => [utxo("bb02", 2)],
      getChangeAddress: async () => A,
      signTx(this: { name: string }, tx: string) {
        signedWith = this.name; // `this` is the wallet itself, not the wrapper
        return Promise.resolve(tx + "+sig");
      },
    };
    const heard: string[][] = [];
    const payer = onChainPayer(wallet, fetchAt, (r) => heard.push(r));
    expect((await payer.getUtxos()).map((u) => u.input.outputIndex)).toEqual([0, 1]);
    expect(await payer.getCollateral()).toEqual([]);
    expect(await payer.getChangeAddress()).toBe(A);
    expect(await payer.signTx("tx")).toBe("tx+sig");
    expect(signedWith).toBe("lace");
    expect(payer.name).toBe("lace");
    expect(heard).toEqual([["bb02#2"], ["bb02#2"]]);
  });
});
