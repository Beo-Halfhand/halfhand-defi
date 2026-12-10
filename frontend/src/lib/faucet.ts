// "Get 1,000 test dollars": the preprod demo's faucet, served by the app's own
// server at /faucet (off unless the operator turns it on). The server mints
// pdUSD from its issuer key; the browser only sends the wallet's address.

type Fetch = typeof fetch;

/** Whether this server gives out test dollars, and how many. Anything unexpected means no. */
export async function faucetStatus(fetchFn: Fetch = fetch): Promise<{ enabled: boolean; dollars: number }> {
  try {
    const r = await fetchFn("/faucet", { headers: { accept: "application/json" } });
    if (!r.ok) return { enabled: false, dollars: 0 };
    const j = await r.json();
    return j?.enabled === true && Number(j.dollars) > 0 ? { enabled: true, dollars: Number(j.dollars) } : { enabled: false, dollars: 0 };
  } catch {
    return { enabled: false, dollars: 0 };
  }
}

/** Ask for test dollars for this address. Resolves with the mint tx once it has landed; throws the server's plain message. */
export async function getTestDollars(address: string, fetchFn: Fetch = fetch): Promise<string> {
  let r: Response;
  try {
    r = await fetchFn("/faucet", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address }) });
  } catch {
    throw new Error("Couldn't reach the app's server. Check your connection and try again.");
  }
  let j: { txHash?: string; message?: string } | null = null;
  try {
    j = await r.json();
  } catch {
    /* not JSON */
  }
  if (!r.ok || !j?.txHash) throw new Error(j?.message ?? "The faucet didn't answer. Try again in a minute.");
  return j.txHash;
}
