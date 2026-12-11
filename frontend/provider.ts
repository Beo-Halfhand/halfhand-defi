// Which chain provider the dev/preview server forwards /chain to. Same rule as
// the deploy and off-chain components (their <shared-chain> block):
// PAYDAY_PROVIDER=demeter|blockfrost picks one by name, and then only that one
// (its key must be set); unset, Demeter wins when both keys are set.
// Runs in Node (vite.config.ts); the key never reaches the page.

export type ChainSource = "demeter" | "blockfrost" | "none";

type Env = Record<string, string | undefined>;
const read = (env: Env, name: string) => (env[name] ?? "").trim();

export function chooseProvider(env: Env): { source: ChainSource; key: string } {
  const asked = read(env, "PAYDAY_PROVIDER").toLowerCase();
  if (asked !== "" && asked !== "demeter" && asked !== "blockfrost") {
    throw new Error("PAYDAY_PROVIDER must be demeter or blockfrost (or blank).");
  }
  const demeter = read(env, "DEMETER_API_KEY");
  const blockfrost = read(env, "BLOCKFROST_PROJECT_ID");
  if (asked === "demeter") return demeter ? { source: "demeter", key: demeter } : { source: "none", key: "" };
  if (asked === "blockfrost") return blockfrost ? { source: "blockfrost", key: blockfrost } : { source: "none", key: "" };
  if (demeter) return { source: "demeter", key: demeter };
  if (blockfrost) return { source: "blockfrost", key: blockfrost };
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
  if (chosen.source === "blockfrost") return { target: "https://cardano-preprod.blockfrost.io", headers: { project_id: chosen.key } };
  return null;
}

/** A proxy error line for the server's log, with the key taken out wherever it appears. */
export const redactedProxyError = (err: unknown, key: string): string => {
  const text = String((err as Error)?.message ?? err);
  return `chain proxy error: ${key ? text.split(key).join("[key]") : text}`;
};
