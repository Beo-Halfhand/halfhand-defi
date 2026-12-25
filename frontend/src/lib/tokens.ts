// The money a team pays in. A stablecoin is shown as dollars; ADA as tADA, its name on Preprod.
// The USDCx unit (policy id + asset name) comes from .env (USDCX_UNIT) so the
// app can point at whichever USDCx issuance exists on Preprod. USDM (Moneta's
// dollar; tUSDM on Preprod) comes from deployments/preprod.usdm.json, with the
// decimals its issuer put on chain. One payroll pays in one of these.

export type Token = {
  id: "usdcx" | "usdm" | "ada";
  label: string;
  /** What people see next to the choice. */
  blurb: string;
  /** Mesh asset unit: "lovelace" for ADA. Empty when not configured. */
  unit: string;
  decimals: number;
  dollars: boolean;
  /** Its short name, as on chain: "pdUSD", "tUSDM", "tADA". Names the money in files and next to "$" amounts. */
  ticker: string;
  /** What a spreadsheet may write after an amount in this money ("1200 pdUSD"), lower case. */
  aliases?: string[];
  /** Its issuer keeps its decimals on chain (CIP-68) and may change them: read them again before moving any (lib/tokenCheck.ts). */
  decimalsOnChain?: boolean;
};

/** The USDM choice for a build's USDM settings, or null when USDM is off. */
export function usdmToken(cfg: { unit: string; decimals: number; ticker: string } | null, isTest = true): Token | null {
  if (!cfg || !cfg.unit) return null;
  return {
    id: "usdm",
    label: `US dollars (${cfg.ticker})`,
    blurb: isTest ? "Moneta's USDM on Preprod. Get some free from Moneta's airdrop." : "Moneta's USDM: $1 stays $1.",
    unit: cfg.unit,
    decimals: cfg.decimals,
    dollars: true,
    ticker: cfg.ticker,
    aliases: ["usdm", "tusdm", "usd"],
    decimalsOnChain: true,
  };
}

const USDM = usdmToken(__USDM__);

// The first one is what the Set up form starts at: tUSDM, because a visitor can
// get some (Moneta's airdrop); the live app hands out no pdUSD.
export const TOKENS: Token[] = [
  ...(USDM ? [USDM] : []),
  {
    id: "usdcx",
    // On preprod the demo pays in a test dollar we minted; mainnet pays in USDCx.
    label: __DOLLAR_IS_TEST__ ? "US dollars (pdUSD, PayDay demo dollar)" : "US dollars (USDCx)",
    blurb: __DOLLAR_IS_TEST__ ? "The demo's own dollar on Preprod. It can't be exchanged for US dollars. On mainnet: USDCx." : "A digital dollar: $1 stays $1.",
    unit: __USDCX_UNIT__,
    decimals: 6,
    dollars: true,
    ticker: __DOLLAR_IS_TEST__ ? "pdUSD" : "USDCx",
    aliases: ["pdusd", "usdcx", "usdc", "usd"],
  },
  { id: "ada", label: "tADA", blurb: "Cardano's own currency, ADA, on Preprod. Free from the Cardano faucet.", unit: "lovelace", decimals: 6, dollars: false, ticker: "tADA", aliases: ["ada", "tada"] },
];

export const tokenById = (id: Token["id"]) => TOKENS.find((t) => t.id === id)!;

/** The token a pot pays in, from its Mesh unit ("lovelace" for ADA). */
export const tokenByUnit = (unit: string): Token =>
  unit === "lovelace" || unit === ""
    ? tokenById("ada")
    : TOKENS.find((t) => t.unit === unit) ?? { id: "usdcx", label: "Other token", blurb: "", unit, decimals: 0, dollars: false, ticker: "units" };

/** Its short name next to a "$" amount, so a USDM payroll and a pdUSD one never look alike; empty for ADA and unknown tokens (their amounts already say). */
export const dollarTag = (token: Token) => (token.dollars ? token.ticker : "");

/** What a non-dollar amount is counted in: ADA, or "units" of a token the app doesn't know. */
export const coinName = (token: Token) => (token.unit === "lovelace" ? "tADA" : "units");

/** Base units → "$1,250.00", "1,250 tADA" or "1,250 units". */
export function money(amount: bigint, token: Token): string {
  const base = 10n ** BigInt(token.decimals);
  const neg = amount < 0n;
  const a = neg ? -amount : amount;
  const whole = (a / base).toLocaleString("en-US");
  const fracRaw = (a % base).toString().padStart(token.decimals, "0");
  if (token.dollars) return `${neg ? "-" : ""}$${whole}.${fracRaw.slice(0, 2)}`;
  const frac = fracRaw.replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""} ${coinName(token)}`;
}

/** "500" or "12.5" → base units, or null if it isn't a positive amount. */
export function parseMoney(text: string, token: Token): bigint | null {
  const t = text.trim().replace(/^\$/, "").replace(/,/g, "");
  // Dollars take cents; anything else its own decimals. A token with none takes whole numbers only.
  const max = Math.min(token.dollars ? 2 : token.decimals, token.decimals);
  if (!new RegExp(max > 0 ? `^\\d+(\\.\\d{1,${max}})?$` : "^\\d+$").test(t)) return null;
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

/**
 * Base units → what to type in an amount box ("1234.56" dollars, "1235" ADA),
 * rounded up to what the box takes (a cent, or a whole coin), so a pick
 * always covers. Uses the token's own decimals (0 for a token the app doesn't know).
 */
export function plainUnitsUp(units: bigint, token: Token): string {
  const shown = token.dollars ? Math.min(2, token.decimals) : 0;
  const step = 10n ** BigInt(token.decimals - shown);
  const up = (units + step - 1n) / step;
  if (shown === 0) return `${up}`;
  const b = 10n ** BigInt(shown);
  return `${up / b}.${String(up % b).padStart(shown, "0")}`;
}
