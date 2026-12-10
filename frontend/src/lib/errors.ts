// Turn whatever a wallet, the provider or Mesh throws into one plain sentence.
// CIP-30 wallets reject with { code, info }; providers with HTTP statuses;
// Mesh with Error messages. People should never see a stack trace or "[object Object]".

export function plainError(err: unknown): string {
  const e = err as { code?: number; info?: string; message?: string; status?: number; response?: { status?: number; data?: unknown } };
  const text = String(e?.info ?? e?.message ?? (typeof err === "string" ? err : "")).trim();
  const lower = text.toLowerCase();
  const status = e?.status ?? e?.response?.status;

  // CIP-30 error codes (APIError / TxSignError).
  if (e?.code === -3 || e?.code === 2 || /user (declined|rejected|canceled|cancelled)|declined|rejected by user/.test(lower))
    return "You cancelled the request in your wallet. Nothing was sent.";
  if (e?.code === -2) return "The wallet couldn't process that request. Open the wallet, check it's unlocked, and try again.";
  if (e?.code === -4 || /account changed/.test(lower))
    return "The wallet switched accounts. Reconnect to continue.";

  if (status === 403 || status === 401) return "The chain provider refused the API key. Check DEMETER_API_KEY (or BLOCKFROST_PROJECT_ID) in .env, then restart `just frontend`.";
  if (status === 404) return "Not found yet. If you just sent it, wait a few seconds and refresh.";
  if (status === 429) return "The network is busy. Wait a minute and try again.";
  if (status && status >= 500) return "The network is having trouble right now. Try again in a minute.";

  if (/insufficient|not enough|utxo balance insufficient|balance/.test(lower))
    return "There isn't enough money in this wallet for that, plus the small network fee.";
  if (/failed to fetch|networkerror|network error|econn|timeout/.test(lower))
    return "Couldn't reach the network. Check your internet connection and try again.";
  if (/collateral/.test(lower))
    return "Your wallet needs a small safety deposit turned on (about 5 ADA). Look for \"collateral\" in your wallet's settings.";

  return text ? `Something went wrong: ${text}` : "Something went wrong. Try again.";
}
