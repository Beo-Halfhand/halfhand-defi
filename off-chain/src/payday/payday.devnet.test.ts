import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { MeshWallet, YaciProvider, type BuiltTx, type NetworkInput } from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "../blueprint.js";
import { createProvider } from "../chain.js";
import { resolveNetwork } from "../node.js";
import { keyHashOf, PaydayContract, payOutput } from "./contract.js";
import { payments } from "./history.js";
import type { Deployment, LaunchRecord } from "./scripts.js";

// Every Payday flow, end to end, on a local Yaci devnet: deploy the fee
// settings and the reference script, mint a test dollar, create a payroll
// (2-of-3 team), fund it, add a person, top up (one member alone), claim with
// the protocol fee, stop pay, claim the rest, remove the person, withdraw.
// Plus the gates: a stranger can't claim, and a one-signature team action on a
// 2-of-3 team is refused.
//
// Runs only when asked for by name: PAYDAY_TEST_DEVNET=1 (`just test-devnet`,
// or devnet/scripts/devnet-test.sh). An INDEXER_URL in ../.env alone never
// turns it on. Once asked for, a missing devnet or blueprint is a failure, not
// a skip. The devnet's address is INDEXER_URL when set, else Yaci DevKit's
// own (what `just -f ../devnet/Justfile dev` writes).

const canRun = (process.env.PAYDAY_TEST_DEVNET ?? "").trim() === "1";
if (canRun) {
  for (const path of ["../.env", ".env.local", ".env"]) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }
  if (!(process.env.INDEXER_URL ?? "").trim()) process.env.INDEXER_URL = "http://localhost:8080/api/v1/";
  if (!(process.env.YACI_ADMIN_URL ?? "").trim()) process.env.YACI_ADMIN_URL = "http://localhost:10000";
  if (!hasBundledBlueprint()) throw new Error("PAYDAY_TEST_DEVNET=1 but no blueprint is bundled: build on-chain first.");
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DOLLAR = 1_000_000n;
const PERIOD = 15_000; // 15 s pay periods
const PAY = 10n * DOLLAR; // $10 per period
const FEE_BPS = 100; // 1%
const UPPER = 30_000; // tight validity window keeps the test short

async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 90, ms = 1000): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    try {
      last = await fn();
      if (ok(last)) return last;
    } catch {
      /* not indexed yet */
    }
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet");
}

(canRun ? describe : describe.skip)("Payday on a Yaci devnet", () => {
  // Built only when asked for: a skipped suite still runs this body.
  const provider = canRun ? (createProvider("devnet") as YaciProvider) : (undefined as never);
  let network: NetworkInput;
  const w: Record<"a" | "b" | "c" | "payee" | "fees" | "stranger", MeshWallet> = {} as never;
  const addr: Record<string, string> = {};
  let dep: Deployment;
  let potId = "";
  let unit = "";
  const as = (who: keyof typeof w) =>
    new PaydayContract({ provider, network, networkId: 0, wallet: w[who], deployment: dep, upperMs: UPPER });

  /** Sign with every given wallet, submit, wait until the indexer has it. */
  async function send(built: BuiltTx, ...signers: MeshWallet[]) {
    await built.sign(signers.length ? { signers } : undefined);
    await built.submit();
    await poll(() => provider.fetchUTxOs(built.txHash), (u) => u.length > 0);
    return built.txHash;
  }
  /** Run fn, expect it to fail, and return the message (so the test can show why). */
  async function refused(fn: () => Promise<unknown>): Promise<string> {
    try {
      await fn();
    } catch (e) {
      const cause = (e as { cause?: unknown })?.cause;
      const msg =
        String((e as Error)?.message ?? e) +
        " " +
        JSON.stringify((e as { details?: unknown })?.details ?? "") +
        (cause === undefined ? "" : " cause: " + (typeof cause === "string" ? cause : String((cause as Error)?.message ?? JSON.stringify(cause))));
      console.log("refused as expected:", msg.slice(0, 300));
      if (cause !== undefined) console.log("  ledger said:", msg.slice(msg.indexOf(" cause: ") + 8, msg.indexOf(" cause: ") + 900));
      return msg;
    }
    throw new Error("expected the transaction to be refused, but it went through");
  }
  const balance = async (who: string, u: string) =>
    (await provider.fetchAddressUTxOs(addr[who])).reduce(
      (s, x) => s + BigInt(x.output.amount.find((a) => a.unit === u)?.quantity ?? "0"),
      0n,
    );

  // The devnet faucet refuses a second payout until its last one lands: retry.
  async function topup(address: string, ada: string) {
    for (let i = 0; ; i++) {
      try {
        return await provider.addressTopup(address, ada);
      } catch (e) {
        if (i >= 20) throw e;
        await wait(1500);
      }
    }
  }

  beforeAll(async () => {
    for (const k of Object.keys({ a: 0, b: 0, c: 0, payee: 0, fees: 0, stranger: 0 }) as (keyof typeof w)[]) {
      const brewed = MeshWallet.brew();
      const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
      w[k] = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
      await w[k].init();
      addr[k] = await w[k].getChangeAddress();
      if (k !== "fees") {
        await topup(addr[k], "10"); // collateral
        await topup(addr[k], "2000");
      }
    }
    for (const k of ["a", "b", "c", "payee", "stranger"])
      await poll(() => provider.fetchAddressUTxOs(addr[k]), (u) => u.length >= 2);
    network = await resolveNetwork(
      { target: "devnet" },
      provider,
    );
  }, 300_000);

  it("deploys the fee settings and the reference script", async () => {
    const { built, deployment } = await PaydayContract.deploySettings({
      provider, network, wallet: w.a, feeBps: FEE_BPS, feeAddress: addr.fees, networkName: "devnet",
    });
    await send(built);
    dep = deployment;
    const ref = await as("a").publishReferenceScript();
    await send(ref);
    dep = { ...dep, paydayRef: { txHash: ref.txHash, outputIndex: 0 } };
    const { fee } = await as("a").feeSettings();
    expect(fee).toEqual({ feeBps: FEE_BPS, feeAddress: addr.fees });
  }, 180_000);

  it("mints the test dollar", async () => {
    const res = await as("a").mintTestDollar(5_000n * DOLLAR);
    await send(res.built);
    unit = res.unit;
    expect(await balance("a", unit)).toBe(5_000n * DOLLAR);
    // Members b and c get some to fund with.
    const c = await as("a").mintTestDollar(500n * DOLLAR, addr.c);
    await send(c.built);
  }, 120_000);

  it("creates a 2-of-3 payroll in test dollars (two approvers sign)", async () => {
    const team = { members: [addr.a, addr.b, addr.c].map(keyHashOf), threshold: 2 };
    const { built, potId: id } = await as("a").createPot({
      team,
      unit: { policy: unit.slice(0, 56), name: unit.slice(56) },
      deposit: 100n * DOLLAR,
      signers: team.members.slice(0, 2),
    });
    // An upper bound, so a setup whose send was unclear can't land much later.
    expect(built.validity?.until).toBeTypeOf("number");
    await send(built, w.a, w.b);
    potId = id;
    const pot = await as("a").pot(potId);
    expect(pot.balance).toBe(100n * DOLLAR);
    expect(pot.datum.team).toEqual(team);
  }, 120_000);

  it("refuses a team change signed by only one of the two needed approvers", async () => {
    const why = await refused(async () => {
      const built = await as("a").addPayee(potId, { address: addr.payee, amount: PAY, period: PERIOD }, [keyHashOf(addr.a)]);
      await send(built);
    });
    // Refused by the validator when the script ran, not by anything else.
    expect(why).toMatch(/script|evaluat|valid|fail/i);
    expect((await as("a").pot(potId)).datum.payees).toHaveLength(0);
  }, 120_000);

  it("adds a person (two approvers sign)", async () => {
    const signers = [addr.a, addr.b].map(keyHashOf);
    const built = await as("a").addPayee(potId, { address: addr.payee, amount: PAY, period: PERIOD }, signers);
    await send(built, w.a, w.b);
    const pot = await as("a").pot(potId);
    expect(pot.datum.payees).toHaveLength(1);
    expect(pot.datum.payees[0].start).toBeGreaterThanOrEqual(Date.now() - 60_000);
  }, 120_000);

  it("funds payroll (a member) and tops up (another member, alone)", async () => {
    const deposit = await as("a").topUp(potId, 50n * DOLLAR);
    // An upper bound, so a deposit whose send was unclear can't land much later (and be paid twice).
    expect(deposit.validity?.until).toBeTypeOf("number");
    // The app finds the payroll output a tx spends by this: the input whose value holds the payroll id (its NFT unit).
    expect(deposit.inputs.filter((u) => potId in u.value)).toHaveLength(1);
    await send(deposit);
    await send(await as("c").topUp(potId, 25n * DOLLAR));
    expect((await as("a").pot(potId)).balance).toBe(175n * DOLLAR);
  }, 120_000);

  it("won't let a stranger claim someone else's pay", async () => {
    const pot = await as("a").pot(potId);
    await wait(Math.max(0, pot.datum.payees[0].start + PERIOD + 25_000 - Date.now()));
    const why = await refused(async () => {
      const { built } = await as("stranger").claim(potId, 0, [keyHashOf(addr.stranger)]);
      await send(built);
    });
    expect(why).toMatch(/script|evaluat|valid|fail/i);
    expect((await as("a").pot(potId)).datum.payees[0].claimed).toBe(0n);
  }, 180_000);

  it("pays the person what they earned, and the fee (rounded down) to the fee address", async () => {
    const before = await as("a").pot(potId);
    const payeeAda = await balance("payee", "lovelace");
    const feesAda = await balance("fees", "lovelace");
    const { built, amount, fee } = await as("payee").claim(potId, 0);
    await send(built);
    expect(amount % PAY).toBe(0n);
    expect(amount).toBeGreaterThanOrEqual(PAY);
    expect(fee).toBe((amount * BigInt(FEE_BPS)) / 10_000n);
    expect(await balance("payee", unit)).toBe(amount);
    expect(await balance("fees", unit)).toBe(fee);
    const after = await as("a").pot(potId);

    // ADA: the fee's output carries exactly its ledger minimum, from the
    // payee's wallet. The payee's own output's ADA comes back to them. The
    // pot's datum grows (claimed went up), so its own minimum can rise by a
    // few bytes' worth; that ADA stays in the pot. Nothing else leaves.
    const perByte = (await provider.fetchProtocolParameters()).coinsPerUtxoSize;
    const feeOutAda = payOutput(addr.fees, { policy: unit.slice(0, 56), name: unit.slice(56) }, fee, perByte).addedAda;
    const potAda = (p: { utxo: { output: { amount: { unit: string; quantity: string }[] } } }) =>
      BigInt(p.utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
    const potAdaAdded = potAda(after) - potAda(before);
    expect(feeOutAda).toBeGreaterThan(0n);
    expect(feeOutAda).toBeLessThan(1_500_000n);
    expect(potAdaAdded).toBeGreaterThanOrEqual(0n);
    expect(potAdaAdded).toBeLessThan(100_000n);
    expect(await balance("fees", "lovelace")).toBe(feesAda + feeOutAda);
    expect(await balance("payee", "lovelace")).toBe(payeeAda - feeOutAda - potAdaAdded - BigInt(built.fee));
    expect(after.balance).toBe(before.balance - amount - fee);
    expect(after.datum.payees[0].claimed).toBe(amount);

    // The public payment history reads the claim back from chain data alone.
    const fetchJson = async (path: string) => {
      try {
        return await provider.get(path);
      } catch {
        return null;
      }
    };
    const list = await poll(() => payments(fetchJson, [potId], 0), (l) => l.length > 0, 30);
    expect(list[0]).toMatchObject({ to: addr.payee, amount, fee, txHash: built.txHash });
  }, 180_000);

  it("stops pay, settles the rest, and removes the person", async () => {
    const signers = [addr.a, addr.c].map(keyHashOf);
    await send(await as("a").cancelPayee(potId, 0, signers), w.a, w.c);
    const stopped = (await as("a").pot(potId)).datum.payees[0];
    expect(stopped.end).not.toBeNull();
    // Wait until the stop time is safely in the past, then the payee takes the rest.
    await wait(Math.max(0, stopped.end! + 25_000 - Date.now()));
    const owedNow = (await as("payee").quote(potId, 0)).owed;
    if (owedNow > 0n) await send((await as("payee").claim(potId, 0)).built);
    await send(await as("a").removePayee(potId, 0, signers), w.a, w.c);
    expect((await as("a").pot(potId)).datum.payees).toHaveLength(0);
  }, 300_000);

  it("runs from the deploy component's launch record too", async () => {
    const s = as("a").scripts;
    const record: LaunchRecord = {
      network: "devnet",
      settings: { policyId: s.settingsPolicyId, tokenNameHex: dep.settings.tokenName, address: s.settingsAddress, utxo: "" },
      pot: { scriptHash: s.paydayHash, policyId: s.paydayHash, address: s.paydayAddress, referenceScriptUtxo: `${dep.paydayRef!.txHash}#${dep.paydayRef!.outputIndex}` },
      fee: { bps: FEE_BPS, address: addr.fees },
    };
    const viaRecord = new PaydayContract({ provider, network, networkId: 0, wallet: w.c, record, upperMs: UPPER });
    const before = (await viaRecord.pot(potId)).balance;
    await send(await viaRecord.topUp(potId, 5n * DOLLAR));
    expect((await viaRecord.pot(potId)).balance).toBe(before + 5n * DOLLAR);
  }, 120_000);

  it("on an ADA payroll, the fee goes out at the ledger minimum and the payee adds only the difference", async () => {
    const ADA_UNIT = { policy: "", name: "" };
    const ADA_PAY = 10_000_000n; // 10 ADA a period: a 1% fee of 0.1 ADA, below the minimum
    const team = { members: [keyHashOf(addr.a)], threshold: 1 };
    const created = await as("a").createPot({ team, unit: ADA_UNIT, deposit: 200_000_000n, signers: team.members });
    await send(created.built);
    const adaPot = created.potId;
    await send(await as("a").addPayee(adaPot, { address: addr.b, amount: ADA_PAY, period: PERIOD }, team.members));
    const start = (await as("a").pot(adaPot)).datum.payees[0].start;
    await wait(Math.max(0, start + PERIOD + 25_000 - Date.now()));

    const pot = await as("a").pot(adaPot);
    const bAda = await balance("b", "lovelace");
    const feesAda = await balance("fees", "lovelace");
    const quote = await as("b").quote(adaPot, 0);
    const { built, amount, fee } = await as("b").claim(adaPot, 0);
    await send(built);

    const perByte = (await provider.fetchProtocolParameters()).coinsPerUtxoSize;
    const feeOut = payOutput(addr.fees, ADA_UNIT, fee, perByte);
    expect(fee).toBeGreaterThan(0n);
    expect(fee).toBeLessThan(1_000_000n);
    // The fee output holds the computed minimum, not a flat 1.5 ADA.
    expect(await balance("fees", "lovelace")).toBe(feesAda + fee + feeOut.addedAda);
    expect(fee + feeOut.addedAda).toBeLessThan(1_500_000n);
    // The pot pays exactly the pay and the fee.
    expect((await as("a").pot(adaPot)).balance).toBe(pot.balance - amount - fee);
    // The payee gets the full pay, less only what the fee's output lacked and the network fee.
    expect(await balance("b", "lovelace")).toBe(bAda + amount - feeOut.addedAda - BigInt(built.fee));
    // The quote told the payee that amount before they claimed.
    if (quote.fee === fee) expect(quote.feeAda).toBe(feeOut.addedAda);
  }, 240_000);

  it("back pay, as the app does it: a payroll set up with someone who started 8 days ago, funded, claimed right away", async () => {
    const DAY = 86_400_000;
    const WEEK = 7 * DAY;
    const WEEKLY = 100n * DOLLAR;
    const pdUSD = { policy: unit.slice(0, 56), name: unit.slice(56) };
    // The app: a 1-of-1 team, nothing deposited at creation, the person listed with a past start.
    const team = { members: [keyHashOf(addr.a)], threshold: 1 };
    const start = Date.now() - 8 * DAY;
    const payees = [{ address: addr.c, amount: WEEKLY, start, period: WEEK, claimed: 0n, end: null }];
    const created = await as("a").createPot({ team, unit: pdUSD, deposit: 0n, payees, signers: team.members });
    await send(created.built);
    const id = created.potId;
    expect((await as("a").pot(id)).datum.payees[0].start).toBe(start);

    // Before funding: one week is earned, but there is nothing to pay it from.
    const unfunded = await as("c").quote(id, 0);
    expect(unfunded.owed).toBe(WEEKLY);
    expect(unfunded.short).toBe(true);

    // Fund (the app's Fund card), then the person claims at once.
    await send(await as("a").topUp(id, 500n * DOLLAR));
    const q = await as("c").quote(id, 0);
    expect(q.amount).toBe(WEEKLY);
    expect(q.short).toBe(false);
    const cBefore = await balance("c", unit);
    const feesBefore = await balance("fees", unit);
    const { built, amount, fee } = await as("c").claim(id, 0);
    await send(built);
    expect(amount).toBe(WEEKLY);
    expect(fee).toBe((WEEKLY * BigInt(FEE_BPS)) / 10_000n);
    expect(await balance("c", unit)).toBe(cBefore + WEEKLY);
    expect(await balance("fees", unit)).toBe(feesBefore + fee);
    const after = await as("a").pot(id);
    expect(after.balance).toBe(500n * DOLLAR - WEEKLY - fee);
    expect(after.datum.payees[0].claimed).toBe(WEEKLY);
    // Nothing more until the next payday.
    expect((await as("c").quote(id, 0)).owed).toBe(0n);
  }, 240_000);

  it("funds a pdUSD payroll end to end from a wallet that lists a coin the ledger doesn't have (12-10 preprod), then the person claims", async () => {
    // Preprod, 12-10: setup (a Plutus tx) succeeded, so its collateral return
    // output was never created, yet the team's wallet listed it as a coin.
    // The deposit picked it as collateral, passed Mesh's local script check,
    // was signed, and the ledger refused it, twice. Here: the same shape on a
    // real node, first built from the wallet's list as given (refused), then
    // the default way, from coins the chain confirms (lands), through a claim.
    const DAY = 86_400_000;
    const WEEK = 7 * DAY;
    const WEEKLY = 100n * DOLLAR;
    const pdUSD = { policy: unit.slice(0, 56), name: unit.slice(56) };
    const team = { members: [keyHashOf(addr.a)], threshold: 1 };
    const payees = [{ address: addr.c, amount: WEEKLY, start: Date.now() - 8 * DAY, period: WEEK, claimed: 0n, end: null }];
    const created = await as("a").createPot({ team, unit: pdUSD, deposit: 0n, payees, signers: team.members });
    await send(created.built);
    const id = created.potId;

    // The setup tx's collateral return: real only if its script had failed.
    const ret = created.built.collateral?.return;
    const phantomRef = ret ? { txHash: ret.txHash, outputIndex: ret.outputIndex } : { txHash: created.built.txHash, outputIndex: created.built.outputs.length };
    expect(await provider.fetchUTxOs(phantomRef.txHash)).not.toContainEqual(expect.objectContaining({ input: phantomRef }));
    const phantom = { input: phantomRef, output: { address: addr.a, amount: [{ unit: "lovelace", quantity: "4514765" }] } };
    const phantomKey = `${phantomRef.txHash}#${phantomRef.outputIndex}`;
    const listsPhantom = new Proxy(w.a, {
      get(t, prop) {
        const v = Reflect.get(t, prop, t);
        if (typeof v !== "function") return v;
        if (prop === "getUtxos") return async () => [...(await t.getUtxos()), phantom];
        return v.bind(t);
      },
    });
    const uses = (b: BuiltTx) =>
      [...b.inputs, ...(b.collateral?.inputs ?? [])].some((i) => `${i.txHash}#${i.outputIndex}` === phantomKey);

    // 1. As the app built it on 12-10: the wallet's list taken as given.
    const asGiven = new PaydayContract({ provider, network, networkId: 0, wallet: listsPhantom, deployment: dep, upperMs: UPPER, trustWalletUtxos: true });
    const doomed = await asGiven.topUp(id, 300n * DOLLAR);
    expect(uses(doomed)).toBe(true);
    const why = await refused(() => send(doomed));
    expect(why).toMatch(/BadInputs/);
    expect((await as("a").pot(id)).balance).toBe(0n);

    // 2. The default now: only coins the chain confirms.
    const heard: string[] = [];
    const checked = new PaydayContract({ provider, network, networkId: 0, wallet: listsPhantom, deployment: dep, upperMs: UPPER, onUnconfirmedUtxos: (r) => heard.push(...r) });
    const deposit = await checked.topUp(id, 300n * DOLLAR);
    expect(uses(deposit)).toBe(false);
    expect(heard).toContain(phantomKey);
    await send(deposit);
    expect((await as("a").pot(id)).balance).toBe(300n * DOLLAR);

    // 3. The person claims the week they've earned, with Payday's fee.
    const cBefore = await balance("c", unit);
    const { built, amount, fee } = await as("c").claim(id, 0);
    await send(built);
    expect(amount).toBe(WEEKLY);
    expect(await balance("c", unit)).toBe(cBefore + WEEKLY);
    expect((await as("a").pot(id)).balance).toBe(300n * DOLLAR - WEEKLY - fee);
  }, 300_000);

  it("withdraws what nobody is owed", async () => {
    const pot = await as("a").pot(potId);
    const signers = [addr.a, addr.b].map(keyHashOf);
    const before = await balance("a", unit);
    await send(await as("a").withdraw(potId, pot.balance, addr.a, signers), w.a, w.b);
    expect((await as("a").pot(potId)).balance).toBe(0n);
    expect(await balance("a", unit)).toBe(before + pot.balance);
  }, 120_000);
});
