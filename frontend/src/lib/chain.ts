import { StrictProvider } from "./strictProvider";

// All chain reads go through the local /chain proxy (see vite.config.ts), which
// adds the provider key server-side. The page itself never holds the key.
export const chainSource = __CHAIN_SOURCE__;
// A failed read throws ("The network is busy"), never reads as "nothing there" (lib/strictProvider.ts).
export const provider = new StrictProvider("/chain", (path) => chainGet(path));

/** Raw GET against the provider; resolves null on 404. */
export async function chainGet<T = unknown>(path: string): Promise<T | null> {
  const res = await fetch(`/chain/${path.replace(/^\//, "")}`);
  if (res.status === 404) return null;
  if (!res.ok) {
    // "Retry-After: 2" (seconds), if the provider says when to ask again (lib/paced.ts honours it).
    const after = Number(res.headers.get("retry-after"));
    throw Object.assign(new Error(`Provider returned ${res.status}`), { status: res.status, retryAfterMs: Number.isFinite(after) && after > 0 ? after * 1000 : undefined });
  }
  return (await res.json()) as T;
}

/** Confirm the proxy really points at preprod (network magic 1), or, in a devnet build, at that devnet. */
export async function providerIsPreprod(): Promise<boolean> {
  const genesis = await chainGet<{ network_magic?: number }>("genesis");
  return genesis?.network_magic === (__PAYDAY_DEVNET__?.magic ?? 1);
}
