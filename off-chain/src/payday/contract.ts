// Payday transactions with MeshJS: deploy the fee settings, publish the payday
// reference script, create a pot, add / cancel / remove a payee, top up,
// claim (with the on-chain protocol fee), withdraw. Browser-safe: give it a
// MeshWallet on a backend or a CIP-30 wallet (e.g. Mesh's BrowserWallet) on a
// frontend. Each method returns a built, UNSIGNED transaction: call
// `await built.sign()` then `await built.submit()`, or `sign({ signers })`
// with every team member who must approve.
//
// Spec: spec/payday.md. Rules the builder must respect (from the contracts
// handoff): one pot per transaction; a claim carries a finite lower bound
// ("now") and a tight finite upper bound; the fee rounds down; add-payee,
// cancel and withdraw carry a finite upper bound; a new payee starts no
// earlier than that bound.

import { blake2b } from "@noble/hashes/blake2b";
import {
  deserializeAddress,
  guard,
  mint,
  minCoin,
  output,
  referenceInput,
  spend,
  stringToHex,
  TxBuilder,
  validity,
  type BuiltTx,
  type IFetcher,
  type ISubmitter,
  type NetworkInput,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";

import {
  ADA_UNIT,
  parsePotDatum,
  parseSettingsDatum,
  potAction,
  potDatumData,
  potMint,
  settingsDatumData,
  settingsMint,
  unitKey,
  type FeeConfig,
  type PayUnit,
  type Payee,
  type PotDatum,
  type Team,
} from "./data.js";
import { onChainPayer } from "./payer.js";
import { claimable, earned, MAX_MEMBERS, MAX_PAYEES, withdrawable } from "./rules.js";
import {
  LANGUAGE_VERSION,
  LOCK_FOREVER,
  MIN_FEE_DELAY_MS,
  resolveScripts,
  SETTINGS_TOKEN_NAME,
  settingsScript,
  testDollarPolicy,
  testDollarPolicyId,
  scriptsFromRecord,
  type Deployment,
  type LaunchRecord,
  type PaydayScripts,
} from "./scripts.js";

export type ChainProvider = IFetcher & ISubmitter;

/** A pot as read from the chain. */
export type Pot = {
  /** Pot NFT unit (payday policy id + pot name): the pot's identity. */
  id: string;
  utxo: UTxO;
  datum: PotDatum;
  /** Units of the pay unit the pot holds. */
  balance: bigint;
};

/**
 * How far ahead a transaction's upper validity bound is set: 10 minutes from
 * when it is built (pass `upperMs` to change it). The window starts before the
 * wallet signs, and Preprod can go more than 2 minutes without a block: with a
 * 2-minute window a payment expired unsent twice on 12-12 (bot runs 32 and 37).
 * Longer only means an unclear payment takes longer to call "didn't go through".
 * A bound must also stay inside the time the node can place ahead of its newest
 * block (its horizon, about 3k/f slots): 36 hours on Preprod and mainnet, 5
 * minutes on the default Yaci devnet (k = 100, f = 1). There, pass a shorter
 * `upperMs` (2 minutes), or the ledger refuses the transaction with
 * TimeTranslationPastHorizon (CollectErrors).
 */
export const UPPER_MS = 600_000;
/** How far back a claim's lower bound ("now") is set, so it is never in the chain's future. */
export const LOWER_SLACK_MS = 20_000;

export const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const fromHex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));

/** Pot NFT name = blake2b_256(seed tx id ++ seed index as 2 bytes, big-endian). */
export function potTokenName(txHash: string, outputIndex: number): string {
  const idx = new Uint8Array([(outputIndex >> 8) & 0xff, outputIndex & 0xff]);
  const bytes = new Uint8Array([...fromHex(txHash), ...idx]);
  return hex(blake2b(bytes, { dkLen: 32 }));
}

export const keyHashOf = (address: string) => {
  const h = deserializeAddress(address).pubKeyHash;
  if (!h) throw new Error("That address isn't a personal wallet address (it has no key).");
  return h;
};

const quantity = (u: UTxO, unit: string) =>
  BigInt(u.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");

/** A UTxO's value as a Mesh value record. */
function valueOf(u: UTxO): Record<string, bigint> {
  const v: Record<string, bigint> = {};
  for (const a of u.output.amount) v[a.unit] = (v[a.unit] ?? 0n) + BigInt(a.quantity);
  return v;
}

/**
 * An output paying `amount` of `unit` to `address`, carrying exactly the ADA
 * it needs to exist on chain (the ledger's minimum for that output at
 * `coinsPerUtxoSize`), never a rounded-up guess.
 *
 * `addedAda` is the lovelace on the output beyond what the pot pays: for an ADA
 * payment below the minimum, the difference; for a token payment, all of its
 * ADA. The transaction's payer (the wallet building it) funds `addedAda`.
 */
export function payOutput(address: string, unit: PayUnit, amount: bigint, coinsPerUtxoSize: number) {
  if (unit.policy === "") {
    const min = minCoin(output({ address, value: { lovelace: amount } }), { coinsPerUtxoSize });
    const lovelace = amount >= min ? amount : min;
    return { part: output({ address, value: { lovelace } }), addedAda: lovelace - amount };
  }
  const tokens = { [unitKey(unit)]: amount };
  const min = minCoin(output({ address, value: tokens }), { coinsPerUtxoSize });
  return { part: output({ address, value: { lovelace: min, ...tokens } }), addedAda: min };
}

export type PaydayInput = {
  provider: ChainProvider;
  /** "preprod", or a devnet's customNetwork(...). */
  network: NetworkInput;
  /** 0 for test networks. */
  networkId: 0 | 1;
  wallet: TxWallet;
  /** Either this project's own deployment (devnet tests, CLI)… */
  deployment?: Deployment;
  /** …or the launch record the deploy component wrote (deployments/<network>.json). */
  record?: LaunchRecord;
  /** POSIX ms; defaults to Date.now. Tests may pass the devnet's clock. */
  clock?: () => number;
  /** Upper validity bound, ms ahead of now (default UPPER_MS, 10 minutes). */
  upperMs?: number;
  /**
   * Build from the wallet's UTxOs exactly as it reports them. Off by default:
   * the wallet's UTxOs are first checked against the provider (see payer.ts),
   * so a coin the ledger doesn't have is never put in a transaction. Tests set
   * it to show what happens without the check.
   */
  trustWalletUtxos?: boolean;
  /** Told the refs of wallet UTxOs left out because the chain doesn't have them. */
  onUnconfirmedUtxos?: (refs: string[]) => void;
};

export class PaydayContract {
  readonly builder: TxBuilder;
  readonly scripts: PaydayScripts;
  readonly deployment?: Deployment;
  private readonly refUtxo?: { txHash: string; outputIndex: number };
  private readonly provider: ChainProvider;
  private readonly wallet: TxWallet;
  private readonly networkId: 0 | 1;
  private readonly clock: () => number;
  private readonly upperMs: number;

  constructor(input: PaydayInput) {
    this.provider = input.provider;
    this.wallet =
      typeof input.wallet === "object" && input.wallet !== null && !input.trustWalletUtxos
        ? onChainPayer(input.wallet, (a) => input.provider.fetchAddressUTxOs(a), input.onUnconfirmedUtxos)
        : input.wallet;
    this.networkId = input.networkId;
    this.deployment = input.deployment;
    this.clock = input.clock ?? Date.now;
    this.upperMs = input.upperMs ?? UPPER_MS;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    if (input.record) {
      if (input.record.status === "pending")
        throw new Error("Payday is launching on this network. Try again in a minute.");
      const s = scriptsFromRecord(input.record);
      this.scripts = s;
      this.refUtxo = s.paydayRef;
    } else if (input.deployment) {
      this.scripts = resolveScripts(input.deployment, this.builder);
      this.refUtxo = input.deployment.paydayRef;
    } else {
      throw new Error("Payday isn't deployed on this network yet.");
    }
  }

  // ------------------------------------------------------------ deployment

  /**
   * Mint the fee settings NFT and lock it with the fee (spec §3.4). The wallet
   * is both proposer and applier of fee changes. Returns the transaction and
   * the deployment record to save once it lands.
   */
  static async deploySettings(input: {
    provider: ChainProvider;
    network: NetworkInput;
    wallet: TxWallet;
    feeBps: number;
    feeAddress: string;
    applyDelayMs?: number;
    networkName: string;
  }): Promise<{ built: BuiltTx; deployment: Deployment }> {
    if (!Number.isInteger(input.feeBps) || input.feeBps < 0 || input.feeBps > 500)
      throw new Error("The fee must be between 0 and 500 basis points (5%).");
    const builder = new TxBuilder({ network: input.network, provider: input.provider });
    const { utxos, changeAddress } = await builder.readPayer(input.wallet);
    const seed = utxos[0];
    if (!seed) throw new Error("The deploying wallet is empty.");
    const auth = keyHashOf(changeAddress);
    const settings: Deployment["settings"] = {
      seedTxHash: seed.txHash,
      seedIndex: seed.outputIndex,
      proposeAuthKeyHash: auth,
      applyAuthKeyHash: auth,
      applyDelayMs: input.applyDelayMs ?? MIN_FEE_DELAY_MS,
      tokenName: SETTINGS_TOKEN_NAME,
    };
    const code = settingsScript(settings);
    const script = { code, version: LANGUAGE_VERSION };
    const address = builder.scriptAddress(script);
    const built = await builder.build(
      [
        spend.pubKey({ utxo: seed }),
        mint.plutus({ script, redeemer: { data: settingsMint.mint(0) }, assets: { [settings.tokenName]: 1n } }),
        output({
          address,
          value: { [resolveUnit(builder, code, settings.tokenName)]: 1n },
          datum: { type: "inline", data: settingsDatumData({ feeBps: input.feeBps, feeAddress: input.feeAddress }) },
        }),
        guard.pubKey({ keyHash: auth }),
      ],
      { payer: input.wallet },
    );
    return { built, deployment: { network: input.networkName, settings: { ...settings, utxo: { txHash: built.txHash, outputIndex: 0 } } } };
  }

  /** Publish the payday script as a reference script at an address no one can spend. */
  publishReferenceScript = async (): Promise<BuiltTx> => {
    if (!this.scripts.paydayCode) throw new Error("Publishing needs this project's own deployment, not a launch record.");
    return this.builder.build(
      [
        output({
          address: this.scripts.refLockAddress,
          value: {},
          scriptRef: { code: this.scripts.paydayCode, version: LANGUAGE_VERSION },
        }),
      ],
      { payer: this.wallet },
    );
  };

  /** Mint the demo's test dollar to the wallet (see `mintTestDollar`). */
  mintTestDollar = (amount: bigint, to?: string) => mintTestDollar(this.builder, this.wallet, amount, to);

  // ------------------------------------------------------------ reading

  private paydayRef() {
    const ref = this.refUtxo;
    if (!ref) throw new Error("The payday reference script isn't published yet (deployment.paydayRef).");
    return { reference: ref, version: LANGUAGE_VERSION };
  }

  /** The fee settings UTxO and what it says. */
  async feeSettings(): Promise<{ utxo: UTxO; fee: FeeConfig }> {
    const [utxo] = await this.provider.fetchAddressUTxOs(this.scripts.settingsAddress, this.scripts.settingsUnit);
    if (!utxo?.output.plutusData) throw new Error("Payday's fee settings weren't found on this network.");
    return { utxo, fee: parseSettingsDatum(utxo.output.plutusData, this.networkId) };
  }

  private toPot(u: UTxO): Pot | null {
    const nft = u.output.amount.find((a) => a.unit.startsWith(this.scripts.paydayHash) && a.unit.length > 56);
    if (!nft || !u.output.plutusData) return null;
    try {
      const datum = parsePotDatum(u.output.plutusData, this.networkId);
      return { id: nft.unit, utxo: u, datum, balance: quantity(u, unitKey(datum.unit)) };
    } catch {
      return null; // not a well-formed pot
    }
  }

  /** The pot with this NFT unit, as it is now. */
  async pot(id: string): Promise<Pot> {
    const [u] = await this.provider.fetchAddressUTxOs(this.scripts.paydayAddress, id);
    const pot = u ? this.toPot(u) : null;
    if (!pot) throw new Error("That payroll wasn't found. It may have been closed.");
    return pot;
  }

  /** Every pot at the payday address. */
  async pots(): Promise<Pot[]> {
    const utxos = await this.provider.fetchAddressUTxOs(this.scripts.paydayAddress);
    return utxos.map((u) => this.toPot(u)).filter((p): p is Pot => p !== null);
  }

  /** Pots whose team includes this key hash. */
  async potsForMember(keyHash: string) {
    return (await this.pots()).filter((p) => p.datum.team.members.includes(keyHash));
  }

  /** Pots paying this address (matched on its payment key), with the payee's index. */
  async potsForPayee(address: string) {
    const me = deserializeAddress(address).pubKeyHash;
    const out: { pot: Pot; index: number }[] = [];
    for (const pot of await this.pots()) {
      pot.datum.payees.forEach((p, index) => {
        if (deserializeAddress(p.address).pubKeyHash === me) out.push({ pot, index });
      });
    }
    return out;
  }

  // ------------------------------------------------------------ helpers

  /**
   * Where a claim's or a removal's time window opens: the clock less
   * LOWER_SLACK_MS, or the time of the network's newest block if that is
   * earlier. The ledger checks the window against its newest block, not the
   * clock, and blocks can be a minute apart; a window opening after that block
   * is refused as too early (preprod, 12-11). An earlier start only counts
   * less pay as earned. If the newest block can't be read, the clock rule stands.
   */
  private async windowStart(now: number): Promise<number> {
    const fromClock = now - LOWER_SLACK_MS;
    try {
      const tipMs = Number((await this.provider.fetchBlockInfo("latest"))?.time) * 1000;
      return Number.isFinite(tipMs) && tipMs > 0 ? Math.min(fromClock, tipMs) : fromClock;
    } catch {
      return fromClock;
    }
  }

  private async signerHashes(signers?: string[]): Promise<string[]> {
    if (signers && signers.length) return signers;
    const { changeAddress } = await this.builder.readPayer(this.wallet);
    return [keyHashOf(changeAddress)];
  }

  private coinsPerUtxoSize?: number;

  /** The ledger's ADA-per-byte for outputs, read once per contract object. */
  private async utxoCostPerByte(): Promise<number> {
    if (this.coinsPerUtxoSize === undefined)
      this.coinsPerUtxoSize = (await this.provider.fetchProtocolParameters(Number.NaN)).coinsPerUtxoSize;
    return this.coinsPerUtxoSize;
  }

  /**
   * The pot's next output. A longer payroll needs more ADA to exist; the pot
   * may gain ADA (the wallet pays it) but never lose any, so the lovelace is
   * the larger of what it holds and the new minimum. Emptied balances are dropped.
   */
  private async continuation(pot: Pot, datum: PotDatum, value: Record<string, bigint>) {
    void pot;
    const v: Record<string, bigint> = {};
    for (const [k, q] of Object.entries(value)) if (q > 0n) v[k] = q;
    const out = { address: this.scripts.paydayAddress, datum: { type: "inline" as const, data: potDatumData(datum) } };
    const min = minCoin(output({ ...out, value: v }), { coinsPerUtxoSize: await this.utxoCostPerByte() });
    v.lovelace = (v.lovelace ?? 0n) > min ? v.lovelace! : min;
    return output({ ...out, value: v });
  }

  private spendPot(pot: Pot, redeemer: ReturnType<(typeof potAction)[keyof typeof potAction]>) {
    return spend.plutus({ utxo: pot.utxo, script: this.paydayRef(), redeemer: { data: redeemer }, datum: "inline" });
  }

  // ------------------------------------------------------------ team actions

  /**
   * Create a pot (spec §4.1 Create): mint its NFT from a seed UTxO of the
   * wallet and lock `deposit` of the pay unit with the payroll datum.
   * `signers` are the team key hashes that will sign (at least `threshold`).
   */
  createPot = async (input: {
    team: Team;
    unit?: PayUnit;
    deposit: bigint;
    payees?: Payee[];
    signers?: string[];
  }): Promise<{ built: BuiltTx; potId: string }> => {
    const unit = input.unit ?? ADA_UNIT;
    const team = input.team;
    const members = new Set(team.members);
    if (team.members.length === 0 || team.members.length > MAX_MEMBERS) throw new Error(`A team has 1 to ${MAX_MEMBERS} approvers.`);
    if (team.threshold < 1 || team.threshold > members.size) throw new Error(`Approvals needed must be between 1 and ${members.size}.`);
    if ((input.payees?.length ?? 0) > MAX_PAYEES) throw new Error(`A payroll holds at most ${MAX_PAYEES} people.`);
    const signers = await this.signerHashes(input.signers);
    if (signers.filter((s) => members.has(s)).length < team.threshold)
      throw new Error(`Creating this payroll needs ${team.threshold} of its approvers to sign.`);

    const { utxos } = await this.builder.readPayer(this.wallet);
    const seed = utxos[0];
    if (!seed) throw new Error("This wallet is empty. Add some test ADA first.");
    const name = potTokenName(seed.txHash, seed.outputIndex);
    const potId = this.scripts.paydayHash + name;
    const value: Record<string, bigint> = { [potId]: 1n };
    // An empty deposit is fine: the builder adds the ADA the pot needs to exist.
    if (input.deposit > 0n) value[unitKey(unit)] = input.deposit;
    // The validator doesn't read the range here; the bound only closes the window
    // in which a send whose result was unclear can still land.
    const upper = this.clock() + this.upperMs;

    const built = await this.builder.build(
      [
        spend.pubKey({ utxo: seed }),
        output({
          address: this.scripts.paydayAddress,
          value,
          datum: { type: "inline", data: potDatumData({ team, unit, payees: input.payees ?? [] }) },
        }),
        mint.plutus({
          script: this.paydayRef(),
          redeemer: { data: potMint.create(seed.txHash, seed.outputIndex, 0) },
          assets: { [name]: 1n },
          policyId: this.scripts.paydayHash,
        }),
        validity({ until: upper }),
        ...signers.map((keyHash) => guard.pubKey({ keyHash })),
      ],
      { payer: this.wallet },
    );
    return { built, potId };
  };

  /** Add a payee (team quorum). Their first period starts no earlier than the tx's upper bound. */
  addPayee = async (
    potId: string,
    p: { address: string; amount: bigint; period: number; start?: number },
    signers?: string[],
  ): Promise<BuiltTx> => {
    const pot = await this.pot(potId);
    if (pot.datum.payees.length >= MAX_PAYEES) throw new Error(`This payroll is full (${MAX_PAYEES} people).`);
    if (p.amount <= 0n || p.period <= 0) throw new Error("Pay and period must be more than zero.");
    const upper = this.clock() + this.upperMs;
    const payee: Payee = { address: p.address, amount: p.amount, start: Math.max(p.start ?? upper, upper), period: p.period, claimed: 0n, end: null };
    const datum = { ...pot.datum, payees: [...pot.datum.payees, payee] };
    return this.builder.build(
      [
        this.spendPot(pot, potAction.addPayee(payee)),
        await this.continuation(pot, datum, valueOf(pot.utxo)),
        validity({ until: upper }),
        ...(await this.signerHashes(signers)).map((keyHash) => guard.pubKey({ keyHash })),
      ],
      { payer: this.wallet },
    );
  };

  /** Add funds (any one team member). Valid until the upper bound, so a deposit whose send was unclear can't land later. */
  topUp = async (potId: string, amount: bigint, signer?: string): Promise<BuiltTx> => {
    if (amount <= 0n) throw new Error("Add more than zero.");
    const pot = await this.pot(potId);
    const value = valueOf(pot.utxo);
    const key = unitKey(pot.datum.unit);
    value[key] = (value[key] ?? 0n) + amount;
    return this.builder.build(
      [
        this.spendPot(pot, potAction.topUp()),
        await this.continuation(pot, pot.datum, value),
        validity({ until: this.clock() + this.upperMs }),
        guard.pubKey({ keyHash: (await this.signerHashes(signer ? [signer] : undefined))[0] }),
      ],
      { payer: this.wallet },
    );
  };

  /** Stop a payee's pay at the tx's upper bound (or later). Earned pay stays claimable. */
  cancelPayee = async (potId: string, index: number, signers?: string[], end?: number): Promise<BuiltTx> => {
    const pot = await this.pot(potId);
    const p = pot.datum.payees[index];
    if (!p) throw new Error("That person isn't on this payroll.");
    if (p.end !== null) throw new Error("Their pay is already stopped.");
    const upper = this.clock() + this.upperMs;
    const stop = Math.max(end ?? upper, upper);
    const datum = { ...pot.datum, payees: pot.datum.payees.map((x, i) => (i === index ? { ...x, end: stop } : x)) };
    return this.builder.build(
      [
        this.spendPot(pot, potAction.cancelPayee(index, stop)),
        await this.continuation(pot, datum, valueOf(pot.utxo)),
        validity({ until: upper }),
        ...(await this.signerHashes(signers)).map((keyHash) => guard.pubKey({ keyHash })),
      ],
      { payer: this.wallet },
    );
  };

  /** Remove a stopped payee who has been paid everything they earned. */
  removePayee = async (potId: string, index: number, signers?: string[]): Promise<BuiltTx> => {
    const pot = await this.pot(potId);
    const p = pot.datum.payees[index];
    if (!p) throw new Error("That person isn't on this payroll.");
    const now = await this.windowStart(this.clock());
    if (p.end === null) throw new Error("Stop their pay first.");
    if (p.end > now) throw new Error("Their pay hasn't stopped yet. Try again after the stop time.");
    if (p.claimed < earned(p, p.end))
      throw new Error("They still have pay to claim. They (or the team) must claim it first.");
    const datum = { ...pot.datum, payees: pot.datum.payees.filter((_, i) => i !== index) };
    return this.builder.build(
      [
        this.spendPot(pot, potAction.removePayee(index)),
        await this.continuation(pot, datum, valueOf(pot.utxo)),
        validity({ from: now }),
        ...(await this.signerHashes(signers)).map((keyHash) => guard.pubKey({ keyHash })),
      ],
      { payer: this.wallet },
    );
  };

  /** Take surplus out (team quorum), leaving every payee's owed pay plus its capped fee. */
  withdraw = async (potId: string, amount: bigint, to: string, signers?: string[]): Promise<BuiltTx> => {
    const pot = await this.pot(potId);
    const upper = this.clock() + this.upperMs;
    const max = withdrawable(pot.datum.payees, pot.datum.unit, pot.balance, upper);
    if (amount <= 0n || amount > max) throw new Error(`You can take out up to ${max} right now; the rest is owed to people.`);
    const value = valueOf(pot.utxo);
    value[unitKey(pot.datum.unit)] -= amount;
    return this.builder.build(
      [
        this.spendPot(pot, potAction.withdraw()),
        await this.continuation(pot, pot.datum, value),
        payOutput(to, pot.datum.unit, amount, await this.utxoCostPerByte()).part,
        validity({ until: upper }),
        ...(await this.signerHashes(signers)).map((keyHash) => guard.pubKey({ keyHash })),
      ],
      { payer: this.wallet },
    );
  };

  // ------------------------------------------------------------ payee action

  /**
   * What payee `index` could claim right now, with the fee and whether the pot
   * is short. `feeAda` is the lovelace the claiming wallet adds to the fee's
   * output so it can exist (all of it on a token payroll; on an ADA payroll,
   * what a small fee lacks of the minimum). It goes to the fee address with the
   * fee. The network fee comes on top.
   */
  async quote(potId: string, index: number) {
    const [pot, { fee }] = await Promise.all([this.pot(potId), this.feeSettings()]);
    const clock = this.clock();
    const q = claimable(pot.datum.payees, index, pot.balance, fee.feeBps, await this.windowStart(clock), clock + this.upperMs);
    const payee = pot.datum.payees[index];
    const separateFee = q.fee > 0n && !!payee && fee.feeAddress !== payee.address;
    const feeAda = separateFee ? payOutput(fee.feeAddress, pot.datum.unit, q.fee, await this.utxoCostPerByte()).addedAda : 0n;
    return { pot, feeConfig: fee, ...q, feeAda };
  }

  /**
   * Claim earned pay for payee `index` (spec §4.1 Claim). The payee signs, or
   * pass `signers` (team key hashes) to push pay to them. The pot pays the fee
   * on top, to the fee address, rounded down. The wallet building the claim
   * pays the network fee and the ADA each payout output needs to exist
   * (`quote().feeAda` for the fee's output), computed with minCoin.
   */
  claim = async (potId: string, index: number, signers?: string[]): Promise<{ built: BuiltTx; amount: bigint; fee: bigint }> => {
    const [pot, settings] = await Promise.all([this.pot(potId), this.feeSettings()]);
    const payee = pot.datum.payees[index];
    if (!payee) throw new Error("That person isn't on this payroll.");
    const now = this.clock();
    const from = await this.windowStart(now);
    const until = now + this.upperMs;
    const q = claimable(pot.datum.payees, index, pot.balance, settings.fee.feeBps, from, until);
    if (q.owed === 0n) throw new Error("Nothing to claim yet. Pay arrives at the end of each pay period.");
    if (q.amount === 0n) throw new Error("The payroll needs more funds before you can claim. Your team has been asked to add funds.");

    const unit = pot.datum.unit;
    const key = unitKey(unit);
    const datum = {
      ...pot.datum,
      payees: pot.datum.payees.map((p, i) => (i === index ? { ...p, claimed: p.claimed + q.amount } : p)),
    };
    const value = valueOf(pot.utxo);
    value[key] -= q.amount + q.fee;
    const feeToPayee = settings.fee.feeAddress === payee.address;
    const perByte = await this.utxoCostPerByte();
    const outs = feeToPayee
      ? [payOutput(payee.address, unit, q.amount + q.fee, perByte).part]
      : [
          payOutput(payee.address, unit, q.amount, perByte).part,
          ...(q.fee > 0n ? [payOutput(settings.fee.feeAddress, unit, q.fee, perByte).part] : []),
        ];
    const keyHashes = signers?.length ? signers : [keyHashOf(payee.address)];
    const built = await this.builder.build(
      [
        this.spendPot(pot, potAction.claim(index, q.amount)),
        referenceInput({ utxo: settings.utxo }),
        await this.continuation(pot, datum, value),
        ...outs,
        validity({ from, until }),
        ...keyHashes.map((keyHash) => guard.pubKey({ keyHash })),
      ],
      { payer: this.wallet },
    );
    return { built, amount: q.amount, fee: q.fee };
  };
}

/**
 * Mint the demo's test dollar ("pdUSD", the Payday test dollar) on a test network. A single-key
 * policy: only the issuing wallet can ever mint it. Mainnet pays in USDCx.
 */
export async function mintTestDollar(builder: TxBuilder, wallet: TxWallet, amount: bigint, to?: string) {
  const { changeAddress } = await builder.readPayer(wallet);
  const issuerKeyHash = keyHashOf(changeAddress);
  const policyId = testDollarPolicyId(issuerKeyHash);
  const name = stringToHex("pdUSD");
  const built = await builder.build(
    [
      mint.native({ script: testDollarPolicy(issuerKeyHash), assets: { [name]: amount } }),
      output({ address: to ?? changeAddress, value: { [policyId + name]: amount } }),
      guard.pubKey({ keyHash: issuerKeyHash }),
    ],
    { payer: wallet },
  );
  return { built, unit: policyId + name, policyId, name, issuerKeyHash };
}

function resolveUnit(builder: TxBuilder, code: string, tokenName: string) {
  // Policy id of a Plutus V3 script = its script hash; the address's payment credential.
  return deserializeAddress(builder.scriptAddress({ code, version: LANGUAGE_VERSION })).scriptHash + tokenName;
}

export { LOCK_FOREVER };
