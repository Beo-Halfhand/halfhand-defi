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
