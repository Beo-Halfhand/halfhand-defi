import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { deserializeAddress, MeshWallet } from "@meshsdk/core";
import { afterAll, describe, expect, it } from "vitest";

import { type ChainProvider, keyFilePath, walletFromEnv } from "./node.js";

// RFC 8032 test vector 1 secret key; public, never a real wallet.
const SKEY_CBOR = "5820" + "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";

const dir = mkdtempSync(join(tmpdir(), "payday-key-"));
const skeyPath = join(dir, "payment.skey");
writeFileSync(skeyPath, JSON.stringify({ type: "PaymentSigningKeyShelley_ed25519", description: "", cborHex: SKEY_CBOR }));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A provider that holds no UTxOs and records which addresses were asked for. */
function recordingProvider() {
  const asked: string[] = [];
  const provider = {
    fetchAddressUTxOs: async (address: string) => {
      asked.push(address);
      return [];
    },
  } as unknown as ChainProvider;
  return { provider, asked };
}

describe("PAYDAY_DEPLOY_SKEY wallet", () => {
  it("uses the key's plain address, as cardano-cli builds it (no stake part)", async () => {
    const { provider, asked } = recordingProvider();
    const wallet = await walletFromEnv(
      { target: "preprod", networkId: 0, via: "test", mnemonic: [], skeyPath },
      provider,
    );

    const address = await wallet.getChangeAddress();
    expect(address.startsWith("addr_test1v")).toBe(true);
    const d = deserializeAddress(address);
    expect(d.stakeCredentialHash).toBe("");
    expect(d.pubKeyHash).toMatch(/^[0-9a-f]{56}$/);

    // Same payment key as Mesh's own cli wallet, minus the made-up stake part.
    const plain = new MeshWallet({ networkId: 0, key: { type: "cli", payment: SKEY_CBOR } });
    await plain.init();
    const base = await plain.getChangeAddress();
    expect(base.startsWith("addr_test1q")).toBe(true);
    expect(deserializeAddress(base).pubKeyHash).toBe(d.pubKeyHash);

    // Its UTxOs, balance and used addresses all come from the plain address.
    await wallet.getUtxos();
    await wallet.getBalance();
    expect(await wallet.getUsedAddresses()).toEqual([address]);
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked)).toEqual(new Set([address]));
  });
});

describe("PAYDAY_DEPLOY_SKEY path", () => {
  it("is taken only as an absolute path (or ~/), so every component reads the same file", async () => {
    expect(() => keyFilePath("payment.skey")).toThrow(/absolute path/);
    expect(() => keyFilePath("./keys/payment.skey")).toThrow(/absolute path/);
    expect(keyFilePath("/keys/payment.skey")).toBe("/keys/payment.skey");
    expect(keyFilePath("~/keys/payment.skey")).toBe(join(homedir(), "keys/payment.skey"));
    const { provider } = recordingProvider();
    await expect(
      walletFromEnv(
        { target: "preprod", networkId: 0, via: "test", mnemonic: [], skeyPath: "payment.skey" },
        provider,
      ),
    ).rejects.toThrow(/absolute path/);
  });
});
