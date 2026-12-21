// Which chain provider the dev/preview server forwards /chain to. Same rule as
// the deploy and off-chain components (their <shared-chain> block): Demeter,
// when DEMETER_API_KEY is set. Blockfrost ends Cardano Preprod on 30 December
// 2026, so BLOCKFROST_PROJECT_ID is never used, not even as a fallback:
// PAYDAY_PROVIDER=blockfrost is refused, and a Blockfrost key alone means no
// provider (with a note that says why).
// Runs in Node (vite.config.ts); the key never reaches the page.

export type ChainSource = "demeter" | "none";

export const BLOCKFROST_PREPROD_CLOSED =
  "Blockfrost ends Cardano Preprod on 30 December 2026, so PayDay no longer uses BLOCKFROST_PROJECT_ID. Set DEMETER_API_KEY (a Demeter Cardano Preprod key, https://demeter.run) in .env.";

type Env = Record<string, string | undefined>;
const read = (env: Env, name: string) => (env[name] ?? "").trim();

export function chooseProvider(env: Env): { source: ChainSource; key: string; note?: string } {
  const asked = read(env, "PAYDAY_PROVIDER").toLowerCase();
  if (asked === "blockfrost") throw new Error(`PAYDAY_PROVIDER is blockfrost: ${BLOCKFROST_PREPROD_CLOSED}`);
  if (asked !== "" && asked !== "demeter") {
    throw new Error("PAYDAY_PROVIDER must be demeter (or blank).");
  }
  const demeter = read(env, "DEMETER_API_KEY");
  if (demeter) return { source: "demeter", key: demeter };
  if (read(env, "BLOCKFROST_PROJECT_ID")) return { source: "none", key: "", note: BLOCKFROST_PREPROD_CLOSED };
  return { source: "none", key: "" };
}

/**
 * Where /chain goes, and the header that carries the key. The key travels only
 * in a header, never in the host name: a proxy error (DNS, TLS) names the host
 * in the server's log, and the host must not hold the key. Demeter accepts its
 * key as `dmtr-api-key` on its plain host (checked on preprod, 12-10).
 */
export function proxyTarget(chosen: { source: ChainSource; key: string }): { target: string; headers: Record<string, string> } | null {
  if (chosen.source === "demeter") return { target: "https://cardano-preprod.blockfrost-m1.demeter.run", headers: { "dmtr-api-key": chosen.key } };
  return null;
}

/** A proxy error line for the server's log, with the key taken out wherever it appears. */
export const redactedProxyError = (err: unknown, key: string): string => {
  const text = String((err as Error)?.message ?? err);
  return `chain proxy error: ${key ? text.split(key).join("[key]") : text}`;
};
