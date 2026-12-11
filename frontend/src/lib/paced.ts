// Reads from the chain provider at a steady pace, retrying when it says "too
// many requests" or has a passing fault, so a long read (Payment history of a
// big team) fits the provider's limits instead of failing at request 500.
//
// Blockfrost's free plan, which this app assumes: 10 requests a second with a
// burst of 500, 50,000 a day; past the rate it answers 429, past the day 402.
// Every money button on the server uses the same key, so a read paces itself
// below the rate and gives up on a daily-limit answer at once.

/** The provider refused because of its limits, even after retrying. */
export class ProviderLimitError extends Error {
  constructor(
    /** "rate": too many requests (429) even after waiting; "quota": the day's requests are used up (402) or the key is blocked (418). */
    readonly limit: "rate" | "quota",
    readonly status: number,
  ) {
    super(limit === "quota" ? `The chain data provider's daily limit is used up (${status}).` : `The chain data provider is limiting requests (${status}).`);
    this.name = "ProviderLimitError";
  }
}

export type PaceOptions = {
  /** Steady requests a second (default 8: under the provider's 10, leaving room for the rest of the app). */
  perSecond?: number;
  /** Requests that may go at once before the pace applies (default 10). */
  burst?: number;
  /** Tries per request, the first included (default 5). */
  tries?: number;
  /** First wait before a retry, doubled each time (default 1 s), up to maxWaitMs (default 16 s). */
  firstWaitMs?: number;
  maxWaitMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
};

type Failure = { status?: number; retryAfterMs?: number };

const statusOf = (e: unknown): number | undefined => (e as Failure)?.status;
/** Worth another try: too many requests, a provider fault, or no answer at all (network). */
const retryable = (e: unknown) => {
  const s = statusOf(e);
  return s === undefined || s === 429 || s >= 500;
};
const quota = (e: unknown) => statusOf(e) === 402 || statusOf(e) === 418;

/**
 * `get`, paced (a token bucket shared by every caller of the result) and
 * retried with growing, jittered waits. A 402/418 throws ProviderLimitError
 * at once; a 429 that outlasts the tries throws ProviderLimitError("rate");
 * anything else that outlasts them is thrown as it came. 404 is the getter's
 * business (chainGet answers null).
 */
export function paced<T>(get: (path: string) => Promise<T>, o: PaceOptions = {}): (path: string) => Promise<T> {
  const perSecond = o.perSecond ?? 8;
  const burst = o.burst ?? 10;
  const tries = o.tries ?? 5;
  const firstWait = o.firstWaitMs ?? 1_000;
  const maxWait = o.maxWaitMs ?? 16_000;
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const random = o.random ?? Math.random;

  let tokens = burst;
  let last = now();
  // One taker at a time, so concurrent callers queue for tokens in order.
  let queue: Promise<void> = Promise.resolve();
  const take = (): Promise<void> => {
    const turn = queue.then(async () => {
      for (;;) {
        const t = now();
        tokens = Math.min(burst, tokens + ((t - last) * perSecond) / 1000);
        last = t;
        if (tokens >= 1) {
          tokens -= 1;
          return;
        }
        await sleep(Math.ceil(((1 - tokens) * 1000) / perSecond));
      }
    });
    queue = turn.catch(() => undefined);
    return turn;
  };

  return async (path: string) => {
    for (let attempt = 1; ; attempt++) {
      await take();
      try {
        return await get(path);
      } catch (e) {
        if (quota(e)) throw new ProviderLimitError("quota", statusOf(e)!);
        if (!retryable(e)) throw e;
        if (attempt >= tries) throw statusOf(e) === 429 ? new ProviderLimitError("rate", 429) : e;
        const backoff = Math.min(maxWait, firstWait * 2 ** (attempt - 1));
        const asked = (e as Failure).retryAfterMs;
        // Half to all of the backoff, so several readers don't retry in step; at least what the provider asked.
        await sleep(Math.max(asked ?? 0, Math.round(backoff * (0.5 + random() / 2))));
      }
    }
  };
}
