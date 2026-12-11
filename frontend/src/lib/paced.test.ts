import { describe, expect, it } from "vitest";

import { paced, ProviderLimitError } from "./paced";

/** A virtual clock: sleeping moves it on at once. */
const clock = () => {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => void (t += ms), random: () => 1 };
};
const fail = (status: number, retryAfterMs?: number) => Object.assign(new Error(`Provider returned ${status}`), { status, retryAfterMs });

describe("paced: reads at the provider's pace, retrying what's worth retrying", () => {
  it("100 reads at 8 a second after a burst of 10 take at least (100 − 10) / 8 seconds", async () => {
    const c = clock();
    const get = paced(async () => "ok", { ...c, perSecond: 8, burst: 10 });
    await Promise.all(Array.from({ length: 100 }, (_, i) => get(`p${i}`)));
    expect(c.now()).toBeGreaterThanOrEqual(((100 - 10) / 8) * 1000);
    expect(c.now()).toBeLessThan(((100 - 10) / 8) * 1000 + 1000);
  });

  it("429, then fine: waits (at least what the provider asked), asks again, returns the answer", async () => {
    const c = clock();
    let n = 0;
    const get = paced(async () => (++n < 3 ? Promise.reject(fail(429, 3_000)) : "ok"), { ...c, burst: 100 });
    expect(await get("x")).toBe("ok");
    expect(n).toBe(3);
    expect(c.now()).toBeGreaterThanOrEqual(6_000);
  });

  it("waits grow: 1 s, 2 s, 4 s, 8 s (with random = 1), then gives up with ProviderLimitError('rate')", async () => {
    const c = clock();
    const waits: number[] = [];
    const sleep = async (ms: number) => {
      waits.push(ms);
      await c.sleep(ms);
    };
    let n = 0;
    const get = paced(async () => {
      n++;
      throw fail(429);
    }, { ...c, sleep, burst: 100, tries: 5 });
    const e = await get("x").catch((x) => x);
    expect(e).toBeInstanceOf(ProviderLimitError);
    expect(e.limit).toBe("rate");
    expect(n).toBe(5);
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000]);
  });

  it("402 (the day's limit) and 418 (blocked): no retry, ProviderLimitError('quota')", async () => {
    for (const status of [402, 418]) {
      let n = 0;
      const get = paced(async () => {
        n++;
        throw fail(status);
      }, clock());
      const e = await get("x").catch((x) => x);
      expect(e).toBeInstanceOf(ProviderLimitError);
      expect(e.limit).toBe("quota");
      expect(n).toBe(1);
    }
  });

  it("5xx and no answer at all are retried; other errors (400) are not, and come back as they were", async () => {
    let n = 0;
    const flaky = paced(async () => (++n === 1 ? Promise.reject(fail(503)) : n === 2 ? Promise.reject(new TypeError("Failed to fetch")) : "ok"), clock());
    expect(await flaky("x")).toBe("ok");
    expect(n).toBe(3);
    let m = 0;
    const bad = paced(async () => {
      m++;
      throw fail(400);
    }, clock());
    const e = await bad("x").catch((x) => x);
    expect(e.status).toBe(400);
    expect(m).toBe(1);
  });
});
