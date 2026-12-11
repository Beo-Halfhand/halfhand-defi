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
    "Your wallet also pays the network fee (a fraction of an ADA), and sometimes a few hundredths of an ADA the payroll needs to hold, which stays in it.";
  if (p.feeUnits === 0n) return `You get the full ${p.ready}. There's no PayDay fee on this payment. ${network}`;
  const fee = `You get the full ${p.ready}. PayDay's ${pct}% fee (${p.fee}) comes out of the payroll balance, on top of your pay.`;
  if (p.feeAda === 0n) return `${fee} ${network}`;
  return (
    `${fee} Sending the fee also takes about ${adaText(p.feeAda)} ADA from your wallet: every payment on Cardano carries some ADA, ` +
    `and this ADA goes to PayDay's fee address with the fee. ${network}`
  );
}
