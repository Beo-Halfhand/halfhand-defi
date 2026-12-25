// What a claim costs the payee, said plainly. Pure: the screen passes in the
// amounts it already formatted, plus the raw ADA the payee's wallet adds to
// the fee's output (from the off-chain quote, computed with the ledger's
// minimum, not guessed).

/** Lovelace as "1.04" ADA: two decimals, trailing zeros trimmed, at least one decimal. */
export function adaText(lovelace: bigint): string {
  const s = (Number(lovelace) / 1_000_000).toFixed(2).replace(/0$/, "");
  return s;
}

export function claimCostText(p: {
  /** "$500.00" or "250 ADA": what the payee gets. */
  ready: string;
  /** PayDay's fee, formatted in the payroll's money. */
  fee: string;
  feeBps: number;
  /** Raw fee in the payroll's base units (0: no fee on this claim). */
  feeUnits: bigint;
  /** Lovelace the payee's wallet adds to the fee's output; it goes to PayDay's fee address. */
  feeAda: bigint;
}): string {
  const pct = (p.feeBps / 100).toFixed(2).replace(/\.?0+$/, "");
  const network =
    "Your wallet also pays the network fee (a fraction of a tADA), and sometimes a few hundredths of a tADA the payroll needs to hold, which stays in it.";
  if (p.feeUnits === 0n) return `You get the full ${p.ready}. There's no PayDay fee on this payment. ${network}`;
  const fee = `You get the full ${p.ready}. PayDay's ${pct}% fee (${p.fee}) comes out of the payroll balance, on top of your pay.`;
  if (p.feeAda === 0n) return `${fee} ${network}`;
  return (
    `${fee} Sending the fee also takes about ${adaText(p.feeAda)} tADA from your wallet: every payment on Cardano carries some tADA, ` +
    `and this tADA goes to PayDay's fee address with the fee. ${network}`
  );
}

/** Lace and most wallets keep 5 ADA aside as collateral for any payroll transaction. */
const COLLATERAL = 5_000_000n;
/** Network fee for a claim, with room (devnet claims cost ~0.5 ADA). */
const NETWORK_FEE = 1_000_000n;
/** ADA a dollar payout to the member needs to exist when there's no fee output to size it by. */
const PAYOUT_ADA = 1_300_000n;

/** About how much ADA a wallet needs to collect: collateral, the payout's and fee's ADA, the network fee. */
export function adaToCollect(feeAda: bigint): bigint {
  return COLLATERAL + (feeAda > 0n ? feeAda : PAYOUT_ADA) + feeAda + NETWORK_FEE;
}

/**
 * Said before the member presses Collect when their wallet holds too little ADA
 * (a new contractor wallet with no ADA otherwise hits an error only after pressing).
 * Null when there's enough, or when the balance isn't known yet.
 */
export function lowAdaText(walletLovelace: bigint | null | undefined, feeAda: bigint): string | null {
  if (walletLovelace === null || walletLovelace === undefined) return null;
  const need = adaToCollect(feeAda);
  if (walletLovelace >= need) return null;
  const whole = (l: bigint) => String((l + 999_999n) / 1_000_000n);
  return (
    `Collecting needs about ${whole(need)} tADA in this wallet, and it has ${(Number(walletLovelace) / 1_000_000).toLocaleString("en-US", { maximumFractionDigits: 2 })} tADA. ` +
    `Cardano wallets keep 5 tADA aside as a safety deposit ("collateral") for payroll transactions, and each payment carries a little tADA plus the network fee. ` +
    `Get some tADA into this wallet first (the Cardano faucet has it for Preprod), then collect.`
  );
}
