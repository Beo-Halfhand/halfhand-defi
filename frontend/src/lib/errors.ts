import { money, TOKENS } from "./tokens";
// Turn whatever a wallet, the provider or Mesh throws into one plain sentence.
// CIP-30 wallets reject with { code, info }; providers with HTTP statuses;
// Mesh with Error messages. People should never see a stack trace or "[object Object]".

// The ledger's own failure names, in plain words. Matched against the text the
// provider returns when it refuses a transaction (a cardano-node ApplyTxError).
const LEDGER_REASONS: [RegExp, string][] = [
  [/BadInputsUTxO/, "your wallet offered a coin the network doesn't have: already spent, or one your wallet counts by mistake"],
  [/ValueNotConservedUTxO/, "the amounts going in and out didn't add up"],
  [/FeeTooSmallUTxO/, "the network fee was too small"],
  [/InsufficientCollateral|NoCollateralInputs|CollateralContainsNonADA|IncorrectTotalCollateralField/, "your wallet's safety deposit (collateral) wasn't enough"],
  [/OutsideValidityIntervalUTxO/, "it was signed too late: its time window had closed"],
  [/MissingVKeyWitnessesUTXOW|MissingRequiredSigners/, "a required signature was missing"],
  [/OutputTooSmallUTxO|BabbageOutputTooSmallUTxO/, "one of its payments carried too little tADA"],
  [/PPViewHashesDontMatch/, "its script data didn't match the network's current settings"],
  [/MaxTxSizeUTxO/, "the transaction was too large"],
  [/ExUnitsTooBigUTxO/, "PayDay's contract needed more computing than the network allows"],
  [/ScriptFailure|PlutusFailure|ValidationTagMismatch|FailedUnexpectedly|ScriptWitnessNotValidatingUTXOW/, "PayDay's contract refused it"],
];
// Each failure the node lists, e.g. "ConwayUtxowFailure (UtxoFailure (BadInputsUTxO …))" → BadInputsUTxO.
const LEDGER_NAME = /(?:Utxo|Utxow|Utxos)Failure \(?(?!(?:Conway)?Utx)([A-Z][A-Za-z]+)/g;
const LEDGER_NAME_LOOSE = /\b([A-Z][A-Za-z]+(?:UTxO|UTXOW))\b/g;

/** The ledger's text inside a refused submit: Mesh keeps the provider's answer as the error's `cause`. */
function ledgerText(cause: unknown): string {
  if (cause === undefined || cause === null) return "";
  let text = typeof cause === "string" ? cause : String((cause as Error)?.message ?? "");
  if (!text) {
    try {
      text = JSON.stringify(cause);
    } catch {
      text = "";
    }
  }
  try {
    const j = JSON.parse(text) as { data?: { message?: unknown; error?: unknown } | string; message?: unknown };
    const d = j?.data;
    const inner = typeof d === "string" ? d : d?.message ?? d?.error ?? j?.message;
    if (inner) text = typeof inner === "string" ? inner : JSON.stringify(inner);
  } catch {
    /* not JSON: use as is */
  }
  return text;
}

// "OutsideValidityIntervalUTxO (ValidityInterval {invalidBefore = SJust (SlotNo 105), invalidHereafter = …}) (SlotNo 103)":
// the window, then the slot of the network's newest block, which it checks against.
const VALIDITY = /OutsideValidityIntervalUTxO \(ValidityInterval \{invalidBefore = (?:SJust \(SlotNo (\d+)\)|SNothing), invalidHereafter = (?:SJust \(SlotNo \d+\)|SNothing)\}\) \(SlotNo (\d+)\)/;

/** The network's newest block is before the window opens: it hasn't caught up with the clock yet (preprod, 12-11). */
function tooEarly(text: string): boolean {
  const m = text.match(VALIDITY);
  return !!m && m[1] !== undefined && BigInt(m[2]) < BigInt(m[1]);
}

/** "The network refused this payment: <why>." for a submit the ledger turned down, else null. */
export function ledgerRefusal(err: unknown): string | null {
  const e = err as { code?: string; cause?: unknown };
  if (e?.code !== "REJECTED") return null;
  const text = ledgerText(e.cause);
  // Not "too late": the network's newest block is behind the clock. Nothing went out; the buttons are back on.
  if (tooEarly(text))
    return (
      "The network hasn't caught up yet: its newest block is a little behind, so it couldn't take this payment yet. " +
      "Nothing was sent and no money moved. Wait a minute and collect again (or press the same button again). " +
      "(Ledger: OutsideValidityIntervalUTxO, too early)"
    );
  const found = [...text.matchAll(LEDGER_NAME), ...text.matchAll(LEDGER_NAME_LOOSE)].map((m) => m[1]);
  const names = [...new Set(found)].filter((n) => !/^(Conway)?Utx(o|ow|os)Failure$/.test(n));
  const why = LEDGER_REASONS.find(([re]) => re.test(text))?.[1];
  const shown = names.length ? names.slice(0, 5).join(", ") : text.replace(/\s+/g, " ").slice(0, 160);
  return (
    `The network refused this payment${why ? `: ${why}` : ""}. Nothing was sent and no money moved. ` +
    "Refresh the page before you try again, so the app reads your wallet afresh; don't press the button again until then." +
    (shown ? ` (Ledger: ${shown})` : "")
  );
}

// After these, the payment may still go through. The app keeps the money
// buttons off and keeps reading the chain until it knows (lib/send.ts).
const STILL_CHECKING = "PayDay keeps the money buttons off and keeps checking the network until it knows. Don't send it again, from here or anywhere else.";
const UNCLEAR: Record<string, string> = {
  SUBMIT_FAILED: `We couldn't tell whether the network took this payment. It may still go through. ${STILL_CHECKING}`,
  CONFIRM_TIMEOUT: `The network hasn't recorded this payment yet, after two minutes. It may still go through. ${STILL_CHECKING}`,
  CANNOT_OBSERVE: `We can't see from here whether the network recorded this payment. It may have gone through. ${STILL_CHECKING}`,
};
/** The tx is in a block, marked failed: the ledger took the collateral and nothing else happened. */
export const SCRIPT_FAILED_TEXT =
  "The network recorded this, but PayDay's contract refused it, so no payroll money moved. " +
  "Your wallet's safety deposit (collateral) was used to cover the failed check, as the network does for a refused contract. " +
  "Refresh the page before you try again.";

/** Mesh found too little in the wallet (TxBuildError INSUFFICIENT_FUNDS): say what, and how much. */
function notEnough(err: unknown): string {
  const d = (err as { details?: { unit?: string; missing?: bigint | number | string; available?: bigint | number | string } })?.details ?? {};
  const units = (v: unknown) => {
    try {
      return BigInt(v as bigint);
    } catch {
      return null;
    }
  };
  const missing = units(d.missing);
  const available = units(d.available);
  if (d.unit === "lovelace") {
    const more = missing === null ? "" : ` About ${(Math.ceil(Number(missing) / 100_000) / 10).toLocaleString("en-US", { maximumFractionDigits: 1 })} tADA more is needed.`;
    return `Your wallet doesn't have enough tADA for this: every transaction pays a small network fee in tADA, and some tADA travels with each payment.${more} Nothing was sent.`;
  }
  const t = d.unit ? TOKENS.find((k) => k.dollars && k.unit === d.unit) : undefined;
  if (t) {
    const has = available === null ? "" : ` It has ${money(available, t)}`;
    const short = missing === null ? "" : `${has ? "; " : " "}${money(missing, t)} more is needed`;
    return `Your wallet doesn't have enough ${t.ticker} for this.${has}${short}. Nothing was sent.`;
  }
  return "Your wallet doesn't have enough of this currency for that. Nothing was sent.";
}

export function plainError(err: unknown): string {
  const refusal = ledgerRefusal(err);
  if (refusal) return refusal;
  const code = (err as { code?: unknown })?.code;
  if (typeof code === "string" && UNCLEAR[code]) return UNCLEAR[code];
  if (code === "SCRIPT_FAILED") return SCRIPT_FAILED_TEXT;
  if (code === "WALLET_BEHIND" || code === "TAKE_OUT") return String((err as Error).message);
  if (code === "INSUFFICIENT_FUNDS") return notEnough(err);
  const e = err as { code?: number; info?: string; message?: string; status?: number; response?: { status?: number; data?: unknown } };
  const text = String(e?.info ?? e?.message ?? (typeof err === "string" ? err : "")).trim();
  const lower = text.toLowerCase();
  const status = e?.status ?? e?.response?.status;

  // CIP-30 error codes (APIError / TxSignError).
  if (e?.code === -3 || e?.code === 2 || /user (declined|rejected|canceled|cancelled)|declined|rejected by user/.test(lower))
    return "You cancelled the request in your wallet. Nothing was sent.";
  if (e?.code === -2) return "The wallet couldn't process that request. Open the wallet, check it's unlocked, and try again.";
  if ((err as { code?: unknown })?.code === "ACCOUNT_SWITCHED") return text;
  if (e?.code === -4 || /account changed/.test(lower))
    return "The wallet switched accounts. Reconnect to continue.";

  if (status === 403 || status === 401) return "The chain provider refused the API key. Check DEMETER_API_KEY (a Demeter Cardano Preprod key) in .env, then restart `just frontend`.";
  if (status === 404) return "Not found yet. If you just sent it, wait a few seconds and refresh.";
  // A 429 can also come wrapped in a read's message: "mint: fetching the outputs of … failed: {…"status":429}" (Preprod bot run 16, 12-12).
  if (status === 429 || /"status":\s*429\b/.test(text)) return "The network is busy. Wait a minute and try again.";
  if (status && status >= 500) return "The network is having trouble right now. Try again in a minute.";

  if (/insufficient|not enough|utxo balance insufficient|balance/.test(lower))
    return "There isn't enough money in this wallet for that, plus the small network fee.";
  if (/failed to fetch|networkerror|network error|econn|timeout/.test(lower))
    return "Couldn't reach the network. Check your internet connection and try again.";
  if (/collateral/.test(lower))
    return "Your wallet needs a small safety deposit turned on (about 5 tADA). Look for \"collateral\" in your wallet's settings.";

  return text ? `Something went wrong: ${text}` : "Something went wrong. Try again.";
}
