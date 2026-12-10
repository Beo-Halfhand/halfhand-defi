// Payday end to end on a local Yaci devnet: deploy with the same code the
// preprod deploy uses, then run a pot through its life with real
// transactions checked by the real ledger.
//
// Runs only when INDEXER_URL names a devnet (devnet/scripts/devnet-test.sh
// sets it inside `just test`); otherwise it skips.
import {
  guard,
  mint,
  MeshWallet,
  output,
  referenceInput,
  serializeData,
  spend,
  TxBuilder,
  validity,
} from "@meshsdk/core";
import type { NetworkInput, UTxO } from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { createProvider, resolveNetwork, tipTimeMs, waitForTx, type ChainProvider } from "../src/chain.js";
import { buildLaunch, type Launch } from "../src/launch.js";
import {
  ADA,
  ADA_POT_FLOOR,
  createPotRedeemer,
  earned,
  LANGUAGE_VERSION,
  loadBlueprint,
  MIN_FEE_DELAY_MS,
  paymentKeyHash,
  type Payee,
  potAction,
  type PotDatum,
  potDatumData,
  potTokenName,
  protocolFee,
  reserveTotal,
  settingsDatum,
} from "../src/payday.js";

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const blueprint = loadBlueprint();
const FEE_BPS = 50;
const json = (content: object) => ({ type: "JSON" as const, content });
/** The build failed because a Payday script said no (not for any other reason). */
const rejectedByScript = { code: "EVALUATION_FAILED" };
const lovelace = (u: UTxO) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0);

// A devnet with no blueprint is a broken setup, not a reason to skip.
if (indexerUrl && !blueprint) throw new Error("INDEXER_URL is set but there is no blueprint: run `just build` first.");

describe.skipIf(!indexerUrl)("Payday on a Yaci devnet", () => {
  let provider: ChainProvider;
  let network: NetworkInput;
  let team: MeshWallet;
  let payee: MeshWallet;
  let teamAddress: string;
  let payeeAddress: string;
  let launch: Launch;
  let refScript: UTxO;
  let settingsUtxo: UTxO;
  let potUnit: string;
  let datum: PotDatum;

  const builder = () => new TxBuilder({ network, provider });
  const wallet = async () => {
    const w = new MeshWallet({
      networkId: 0,
      fetcher: provider,
      submitter: provider,
      key: { type: "mnemonic", words: MeshWallet.brew() as string[] },
    });
    await w.init();
    return w;
  };
  const potUtxo = async () => {
    const at = await provider.fetchAddressUTxOs(launch.scripts.potAddress, potUnit);
    expect(at).toHaveLength(1);
    return at[0];
  };
  const potScript = () => ({ reference: refScript });
  const expectDatum = (u: UTxO, d: PotDatum) =>
    expect(u.output.plutusData).toBe(serializeData(potDatumData(d), "JSON"));

  beforeAll(async () => {
    provider = createProvider("devnet");
    network = await resolveNetwork("devnet", provider);
    team = await wallet();
    payee = await wallet();
    teamAddress = await team.getChangeAddress();
    payeeAddress = await payee.getChangeAddress();
    if (!("addressTopup" in provider)) throw new Error("The devnet provider has no faucet (YACI_ADMIN_URL)");
    const faucet = provider;
    // The devnet faucet now and then answers "Topup failed"; try again.
    const topup = async (address: string, ada: string) => {
      for (let i = 0; ; i++) {
        try {
          return await faucet.addressTopup(address, ada);
        } catch (err) {
          if (i >= 5) throw err;
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    };
    await topup(teamAddress, "2000");
    await topup(payeeAddress, "100");
  }, 120_000);

  it("deploys: mints the fee settings NFT and stores the pot script", async () => {
    launch = await buildLaunch({
      blueprint: blueprint!,
      provider,
      network,
      networkId: 0,
      deployerAddress: teamAddress,
      payer: team,
      fee: { feeBps: FEE_BPS, feeAddress: teamAddress },
      applyDelayMs: MIN_FEE_DELAY_MS,
    });
    await launch.built.sign();
    await launch.built.submit();
    await waitForTx(launch.built, provider);

    const settings = await provider.fetchAddressUTxOs(launch.scripts.settingsAddress, launch.scripts.settingsUnit);
    expect(settings).toHaveLength(1);
    expect(settings[0].output.plutusData).toBe(
      serializeData(settingsDatum({ feeBps: FEE_BPS, feeAddress: teamAddress }), "JSON"),
    );
    // The settings UTxO holds only ADA and the NFT, as get_settings_datum requires.
    expect(settings[0].output.amount.map((a) => a.unit).sort()).toEqual([launch.scripts.settingsUnit, "lovelace"].sort());
    settingsUtxo = settings[0];
    const refs = await provider.fetchAddressUTxOs(launch.scripts.referenceAddress);
    const ref = refs.find((u) => u.input.txHash === launch.built.txHash);
    expect(ref?.output.scriptRef).toBeTruthy();
    refScript = ref!;
  }, 180_000);

  it("creates a pot paying one person every 10 seconds", async () => {
    const now = await tipTimeMs(provider);
    const seedUtxo = (await provider.fetchAddressUTxOs(teamAddress)).find((u) => u.output.amount.length === 1)!;
    const seed = { txHash: seedUtxo.input.txHash, outputIndex: seedUtxo.input.outputIndex };
    const name = potTokenName(seed);
    potUnit = launch.scripts.paydayPolicyId + name;
    const person: Payee = { address: payeeAddress, amount: 3_000_000n, start: now - 60_000, period: 10_000, claimed: 0n };
    datum = { team: { members: [paymentKeyHash(teamAddress)], threshold: 1 }, unit: ADA, payees: [person] };

    const built = await builder().build(
      [
        spend.pubKey({ utxo: seedUtxo }),
        mint.plutus({
          script: potScript(),
          policyId: launch.scripts.paydayPolicyId,
          redeemer: { data: (tx) => json(createPotRedeemer(seed, tx.output("pot"))) },
          assets: { [name]: 1n },
        }),
        output({
          address: launch.scripts.potAddress,
          value: { lovelace: 100_000_000n, [potUnit]: 1n },
          datum: { type: "inline", data: json(potDatumData(datum)) },
          label: "pot",
        }),
        guard.pubKey({ address: teamAddress }),
      ],
      { payer: team },
    );
    await built.sign();
    await built.submit();
    await waitForTx(built, provider);

    const pot = await potUtxo();
    expect(lovelace(pot)).toBe(100_000_000n);
    expectDatum(pot, datum);
  }, 180_000);

  it("lets a team member top the pot up", async () => {
    const pot = await potUtxo();
    const built = await builder().build(
      [
        spend.plutus({ utxo: pot, script: potScript(), redeemer: { data: json(potAction.topUp()) } }),
        output({
          address: launch.scripts.potAddress,
          value: { lovelace: lovelace(pot) + 50_000_000n, [potUnit]: 1n },
          datum: { type: "inline", data: json(potDatumData(datum)) },
        }),
        guard.pubKey({ address: teamAddress }),
      ],
      { payer: team },
    );
    await built.sign();
    await built.submit();
    await waitForTx(built, provider);
    expect(lovelace(await potUtxo())).toBe(150_000_000n);
  }, 180_000);

  /** Build a claim by the payee at the current chain time. */
  const buildClaim = async (amountFor: (earnedNow: bigint) => bigint) => {
    const pot = await potUtxo();
    const now = await tipTimeMs(provider);
    const person = datum.payees[0];
    const amount = amountFor(earned(person, now) - person.claimed);
    const fee = protocolFee(amount, FEE_BPS);
    const after: PotDatum = { ...datum, payees: [{ ...person, claimed: person.claimed + amount }] };
    const built = await builder().build(
      [
        spend.plutus({ utxo: pot, script: potScript(), redeemer: { data: json(potAction.claim(0, amount)) } }),
        referenceInput({ utxo: settingsUtxo }),
        output({
          address: launch.scripts.potAddress,
          value: { lovelace: lovelace(pot) - amount - fee, [potUnit]: 1n },
          datum: { type: "inline", data: json(potDatumData(after)) },
        }),
        output({ address: payeeAddress, value: { lovelace: amount } }),
        // The fee output tops up to the minimum ADA from the claimer's wallet.
        output({ address: teamAddress, value: { lovelace: fee > 2_000_000n ? fee : 2_000_000n } }),
        validity({ from: now, until: now + 120_000 }),
        guard.pubKey({ address: payeeAddress }),
      ],
      { payer: payee },
    );
    return { built, amount, fee, after, potBefore: lovelace(pot) };
  };

  it("refuses a claim for more than has been earned", async () => {
    await expect(buildClaim((owed) => owed + 3_000_000n)).rejects.toMatchObject(rejectedByScript);
  }, 120_000);

  it("pays the payee what they earned, with the fee to Payday", async () => {
    const { built, amount, fee, after, potBefore } = await buildClaim((owed) => owed);
    expect(amount).toBeGreaterThanOrEqual(18_000_000n);
    expect(fee).toBe((amount * 50n) / 10_000n);
    await built.sign();
    await built.submit();
    await waitForTx(built, provider);

    const pot = await potUtxo();
    expect(lovelace(pot)).toBe(potBefore - amount - fee);
    expectDatum(pot, after);
    datum = after;
    const paid = (await provider.fetchUTxOs(built.txHash)).filter((u) => u.output.address === payeeAddress);
    expect(paid.some((u) => lovelace(u) === amount)).toBe(true);
  }, 180_000);

  it("lets the team withdraw only what nobody is owed", async () => {
    const pot = await potUtxo();
    const now = await tipTimeMs(provider);
    const until = now + 120_000;
    // Keep what the payee will be owed by the upper bound, plus the ADA floor.
    const keep = reserveTotal(datum.payees, until) + ADA_POT_FLOOR;
    const withdrawTx = (left: bigint) =>
      builder().build(
        [
          spend.plutus({ utxo: pot, script: potScript(), redeemer: { data: json(potAction.withdraw()) } }),
          output({
            address: launch.scripts.potAddress,
            value: { lovelace: left, [potUnit]: 1n },
            datum: { type: "inline", data: json(potDatumData(datum)) },
          }),
          validity({ from: now, until }),
          guard.pubKey({ address: teamAddress }),
        ],
        { payer: team },
      );

    // Taking the payee's reserve is refused.
    await expect(withdrawTx(keep - 1_000_000n)).rejects.toMatchObject(rejectedByScript);

    const built = await withdrawTx(keep);
    await built.sign();
    await built.submit();
    await waitForTx(built, provider);
    expect(lovelace(await potUtxo())).toBe(keep);
  }, 180_000);
});
