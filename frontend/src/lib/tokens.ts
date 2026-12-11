// The money a team pays in. A stablecoin is shown as dollars; ADA as ADA.
// The USDCx unit (policy id + asset name) comes from .env (USDCX_UNIT) so the
// app can point at whichever USDCx issuance exists on Preprod.

export type Token = {
  id: "usdcx" | "ada";
  label: string;
  /** What people see next to the choice. */
  blurb: string;
  /** Mesh asset unit: "lovelace" for ADA. Empty when not configured. */
  unit: string;
  decimals: number;
  dollars: boolean;
};

export const TOKENS: Token[] = [
  {
    id: "usdcx",
    // On preprod the demo pays in a test dollar we minted; mainnet pays in USDCx.
    label: __DOLLAR_IS_TEST__ ? "US dollars (pdUSD, PayDay test dollar)" : "US dollars (USDCx)",
    blurb: __DOLLAR_IS_TEST__ ? "Test dollars for the demo. On mainnet: USDCx." : "A digital dollar: $1 stays $1.",
    unit: __USDCX_UNIT__,
    decimals: 6,
    dollars: true,
  },
  { id: "ada", label: "ADA", blurb: "Cardano's own currency. Its price moves.", unit: "lovelace", decimals: 6, dollars: false },
];

export const tokenById = (id: Token["id"]) => TOKENS.find((t) => t.id === id)!;

/** The token a pot pays in, from its Mesh unit ("lovelace" for ADA). */
export const tokenByUnit = (unit: string): Token =>
  unit === "lovelace" || unit === ""
    ? tokenById("ada")
    : unit === __USDCX_UNIT__
      ? tokenById("usdcx")
      : { id: "usdcx", label: "Other token", blurb: "", unit, decimals: 0, dollars: false };

/** Base units → "$1,250.00" or "1,250 ADA". */
export function money(amount: bigint, token: Token): string {
  const base = 10n ** BigInt(token.decimals);
  const neg = amount < 0n;
  const a = neg ? -amount : amount;
  const whole = (a / base).toLocaleString("en-US");
  const fracRaw = (a % base).toString().padStart(token.decimals, "0");
  if (token.dollars) return `${neg ? "-" : ""}$${whole}.${fracRaw.slice(0, 2)}`;
  const frac = fracRaw.replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""} ADA`;
}

/** "500" or "12.5" → base units, or null if it isn't a positive amount. */
export function parseMoney(text: string, token: Token): bigint | null {
  const t = text.trim().replace(/^\$/, "").replace(/,/g, "");
  const max = token.dollars ? 2 : token.decimals;
  if (!new RegExp(`^\\d+(\\.\\d{1,${max}})?$`).test(t)) return null;
  const [w, f = ""] = t.split(".");
  const v = BigInt(w) * 10n ** BigInt(token.decimals) + BigInt(f.padEnd(token.decimals, "0"));
  return v > 0n ? v : null;
}

/**
 * Like money(), but a part-cent rounds up (away from zero): for amounts
 * someone must add, so adding exactly the shown amount is always enough.
 */
export function moneyUp(amount: bigint, token: Token): string {
  if (!token.dollars || token.decimals <= 2) return money(amount, token);
  const step = 10n ** BigInt(token.decimals - 2);
  const neg = amount < 0n;
  const a = neg ? -amount : amount;
  const r = ((a + step - 1n) / step) * step;
  return money(neg ? -r : r, token);
}
