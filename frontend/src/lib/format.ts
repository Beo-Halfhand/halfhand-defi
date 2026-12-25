export const EXPLORER = "https://preprod.cardanoscan.io";
export const txUrl = (hash: string) => `${EXPLORER}/transaction/${hash}`;
export const addressUrl = (addr: string) => `${EXPLORER}/address/${addr}`;
export const FAUCET_URL = "https://docs.cardano.org/cardano-testnets/tools/faucet";
/** Moneta's page for tUSDM, its USDM on Preprod. Link out only: PayDay gives out none itself. */
export const TUSDM_URL = "https://tusdm.moneta.global/";

export function ada(lovelace: bigint | number | string): string {
  const l = BigInt(lovelace);
  const whole = l / 1_000_000n;
  const frac = (l % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${whole.toLocaleString("en-US")}${frac ? "." + frac : ""} tADA`;
}

/** Parse "12.5" ADA into lovelace. Returns null when the text isn't a positive amount. */
export function toLovelace(text: string): bigint | null {
  const t = text.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(t)) return null;
  const [w, f = ""] = t.split(".");
  const l = BigInt(w) * 1_000_000n + BigInt(f.padEnd(6, "0"));
  return l > 0n ? l : null;
}

export const short = (s: string, head = 10, tail = 6) =>
  s.length <= head + tail + 1 ? s : `${s.slice(0, head)}…${s.slice(-tail)}`;

export const isPreprodAddress = (a: string) => /^addr_test1[02-9ac-hj-np-z]{50,}$/.test(a.trim());
/** A mainnet address: PayDay on Preprod can't pay it. */
export const isMainnetAddress = (a: string) => /^addr1[02-9ac-hj-np-z]{50,}$/.test(a.trim());
export const MAINNET_ADDRESS_TEXT = "That's a mainnet address. PayDay runs on Preprod: ask for their Preprod address (it starts with addr_test1).";
