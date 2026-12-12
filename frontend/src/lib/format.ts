export const EXPLORER = "https://preprod.cardanoscan.io";
export const txUrl = (hash: string) => `${EXPLORER}/transaction/${hash}`;
export const addressUrl = (addr: string) => `${EXPLORER}/address/${addr}`;
export const FAUCET_URL = "https://docs.cardano.org/cardano-testnets/tools/faucet";
/** Moneta's page for its test dollar (tUSDM on Preprod). Link out only: PayDay gives out no test money itself. */
export const TUSDM_URL = "https://tusdm.moneta.global/";

export function ada(lovelace: bigint | number | string): string {
  const l = BigInt(lovelace);
  const whole = l / 1_000_000n;
  const frac = (l % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${whole.toLocaleString("en-US")}${frac ? "." + frac : ""} ADA`;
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
/** A real-money (mainnet) address: this test version can't pay it. */
export const isMainnetAddress = (a: string) => /^addr1[02-9ac-hj-np-z]{50,}$/.test(a.trim());
export const MAINNET_ADDRESS_TEXT = "That's a real-money (mainnet) address. This test version pays test-network addresses only: ask for their Preprod address (it starts with addr_test1).";
