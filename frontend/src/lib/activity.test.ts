import { pubKeyAddress, serializeAddressObj, serializeData } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { potDatumData } from "payday-off-chain";

import { inBatches, newHistoryCache, PAGE_SIZE, payrollActivity } from "./activity";
import { paced, ProviderLimitError } from "./paced";
import type { Token } from "./tokens";

const USD: Token = { id: "usdcx", label: "US dollars", blurb: "", unit: "pd", decimals: 6, dollars: true, ticker: "pdUSD" };
const POT = { id: "pot", name: "N", token: USD };

// History used to ask for the newest 50 transactions of a payroll and stop
// there, so year totals and exports silently dropped older pay.
describe("payrollActivity pages through every transaction", () => {
  const chain = (total: number) => {
    const asked: string[] = [];
    const get = async (path: string) => {
      asked.push(path);
      const m = path.match(/transactions\?order=desc&count=(\d+)&page=(\d+)$/);
      if (m) {
        const [count, page] = [Number(m[1]), Number(m[2])];
        return Array.from({ length: Math.max(0, Math.min(count, total - (page - 1) * count)) }, (_, i) => ({ tx_hash: `t${(page - 1) * count + i}`, block_time: 1_800_000_000 - (page - 1) * count - i }));
      }
      return { inputs: [], outputs: [] };
    };
    return { get, asked };
  };
  it("250 transactions: reads 3 pages and every one of the 250", async () => {
    const { get, asked } = chain(250);
    const r = await payrollActivity(get, POT, () => null, { cache: newHistoryCache() });
    expect(r.complete).toBe(true);
    expect(asked.filter((p) => p.startsWith("assets/"))).toEqual([1, 2, 3].map((n) => `assets/pot/transactions?order=desc&count=${PAGE_SIZE}&page=${n}`));
    expect(new Set(asked.filter((p) => p.startsWith("txs/"))).size).toBe(250);
  });
  it("exactly a full page: asks for the next (empty) page, then stops", async () => {
    const { get, asked } = chain(PAGE_SIZE);
    expect((await payrollActivity(get, POT, () => null, { cache: newHistoryCache() })).complete).toBe(true);
    expect(asked.filter((p) => p.startsWith("assets/")).length).toBe(2);
  });
  it("past the safety stop it says the list is incomplete", async () => {
    const { get } = chain(PAGE_SIZE * 3);
    const r = await payrollActivity(get, POT, () => null, { maxPages: 2, cache: newHistoryCache() });
    expect(r.complete).toBe(false);
    expect(r.problem).toBe("cap");
  });
  it("inBatches keeps order and never runs more than n at once", async () => {
    let live = 0;
    let most = 0;
    const out = await inBatches([5, 1, 4, 2, 3, 0, 6], 3, async (x) => {
      most = Math.max(most, ++live);
      await new Promise((r) => setTimeout(r, x));
      live--;
      return x * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30, 0, 60]);
    expect(most).toBe(3);
  });
});

// The provider's limits (Blockfrost's free plan: 10 requests a second, a burst
// of 500, 50,000 a day; 429 past the rate, 402 past the day). A history read
// is one request per page plus one per transaction, so a big team's history
// must pace itself, survive a 429, keep what it read when it can't go on, and
// not read the same transactions again on the next view.
describe("payment history within the provider's limits", () => {
  const DATUM = serializeData(potDatumData({ team: { members: ["ab".repeat(28)], threshold: 1 }, unit: { policy: "", name: "" }, payees: [] }));
  const NEWEST = 1_800_000_000; // seconds

  /**
   * A fake provider on a virtual clock: `total` transactions, one an hour,
   * newest first. Each answers a funding (one history row). It enforces
   * Blockfrost's rate (10/s after a burst of `burst`) with 429, and `refuse`
   * can answer anything else for a request (by its number, from 1).
   */
  function provider(total: number, o: { burst?: number; refuse?: (n: number, path: string, t: number) => number | null } = {}) {
    let t = 0;
    const clock = { now: () => t, sleep: async (ms: number) => void (t += ms), random: () => 0.5 };
    const times: number[] = [];
    const asked: string[] = [];
    let bucket = o.burst ?? 500;
    let last = 0;
    let newer = 0; // transactions added since (they come first)
    const hash = (i: number) => `${i < 0 ? "n" : "t"}${String(Math.abs(i)).padStart(7, "0")}`;
    const all = () => [...Array.from({ length: newer }, (_, k) => ({ tx_hash: hash(-(newer - k)), block_time: NEWEST + (newer - k) * 3600 })), ...Array.from({ length: total }, (_, i) => ({ tx_hash: hash(i), block_time: NEWEST - i * 3600 }))];
    const get = async (path: string) => {
      asked.push(path);
      times.push(t);
      bucket = Math.min(o.burst ?? 500, bucket + ((t - last) * 10) / 1000);
      last = t;
      const refused = o.refuse?.(asked.length, path, t) ?? null;
      if (refused !== null) throw Object.assign(new Error(`Provider returned ${refused}`), { status: refused });
      if (bucket < 1) throw Object.assign(new Error("Provider returned 429"), { status: 429 });
      bucket -= 1;
      const m = path.match(/transactions\?order=desc&count=(\d+)&page=(\d+)$/);
      if (m) {
        const [count, page] = [Number(m[1]), Number(m[2])];
        return all().slice((page - 1) * count, page * count);
      }
      return { inputs: [], outputs: [{ address: "addr_test1", amount: [{ unit: "lovelace", quantity: "5000000" }, { unit: "pot", quantity: "1" }], inline_datum: DATUM }] };
    };
    return { get, asked, times, clock, addNewer: (n: number) => void (newer += n), now: () => t };
  }
  const pages = (asked: string[]) => asked.filter((p) => p.startsWith("assets/")).length;
  const details = (asked: string[]) => asked.filter((p) => p.startsWith("txs/")).length;

  it("5,000 transactions: the read stays under the provider's rate and gets every one", async () => {
    const f = provider(4_950);
    const r = await payrollActivity(paced(f.get, f.clock), POT, () => null, { cache: newHistoryCache() });
    expect(r).toMatchObject({ complete: true, problem: null });
    expect(r.items).toHaveLength(4_950);
    expect(pages(f.asked)).toBe(50);
    expect(details(f.asked)).toBe(4_950);
    // 8 a second after the first burst of 10, and never more than 10 + 8 in any one second.
    expect((f.asked.length - 10) / (f.now() / 1000)).toBeLessThanOrEqual(8.0001);
    let most = 0;
    for (let i = 0, j = 0; i < f.times.length; i++) {
      while (f.times[j] <= f.times[i] - 1000) j++;
      most = Math.max(most, i - j + 1);
    }
    expect(most).toBeLessThanOrEqual(18);
  });

  it("a 429 storm in the middle: it waits, retries and still gets every transaction", async () => {
    // Every request between 5 and 10 seconds in is refused.
    const f = provider(250, { refuse: (_n, _p, t) => (t >= 5_000 && t < 10_000 ? 429 : null) });
    const r = await payrollActivity(paced(f.get, f.clock), POT, () => null, { cache: newHistoryCache() });
    expect(r).toMatchObject({ complete: true, problem: null });
    expect(r.items).toHaveLength(250);
    expect(new Set(f.asked.filter((p) => p.startsWith("txs/"))).size).toBe(250);
    expect(f.asked.length).toBeGreaterThan(3 + 250); // some were asked again
  });

  it("the provider says 429 for good: the list keeps what was read and says it's incomplete (no error)", async () => {
    const f = provider(250, { refuse: (n) => (n > 60 ? 429 : null) });
    const r = await payrollActivity(paced(f.get, f.clock), POT, () => null, { cache: newHistoryCache() });
    expect(r.complete).toBe(false);
    expect(r.problem).toBe("rate");
    expect(r.items.length).toBeGreaterThan(40);
    expect(r.items.length).toBeLessThan(250);
  });

  it("402 (the day's requests used up): stops asking at once and keeps what was read", async () => {
    const f = provider(250, { refuse: (n) => (n > 100 ? 402 : null) });
    const r = await payrollActivity(paced(f.get, f.clock), POT, () => null, { cache: newHistoryCache() });
    expect(r).toMatchObject({ complete: false, problem: "quota" });
    expect(r.items.length).toBeGreaterThan(90);
    // Only the reads already on their way when the first 402 came (6 at once), none retried.
    expect(f.asked.length).toBeLessThanOrEqual(100 + 6);
  });

  it("a page of the list fails for good: what was read before it is kept", async () => {
    const f = provider(250, { refuse: (_, path) => (path.endsWith("page=3") ? 503 : null) });
    const r = await payrollActivity(paced(f.get, { ...f.clock, tries: 3 }), POT, () => null, { cache: newHistoryCache() });
    expect(r).toMatchObject({ complete: false, problem: "failed" });
    expect(r.items).toHaveLength(200);
  });

  it("a transaction the provider can't show yet (404): incomplete, and read again next time", async () => {
    const f = provider(10);
    const get404 = async (path: string) => (path.startsWith("txs/t0000003") ? null : f.get(path));
    const cache = newHistoryCache();
    const r = await payrollActivity(get404, POT, () => null, { cache });
    expect(r).toMatchObject({ complete: false, problem: "missing" });
    expect(r.items).toHaveLength(9);
    const again = await payrollActivity(f.get, POT, () => null, { cache });
    expect(again).toMatchObject({ complete: true, problem: null });
    expect(again.items).toHaveLength(10);
  });

  it("a second view reads only what's new: one page and the new transactions", async () => {
    const f = provider(500);
    const cache = newHistoryCache();
    await payrollActivity(paced(f.get, f.clock), POT, () => null, { cache });
    expect(f.asked).toHaveLength(6 + 500);
    f.asked.length = 0;
    // Nothing new: one request.
    expect((await payrollActivity(paced(f.get, f.clock), POT, () => null, { cache })).items).toHaveLength(500);
    expect(f.asked).toHaveLength(1);
    f.asked.length = 0;
    // Three new transactions: page 1 and those three.
    f.addNewer(3);
    const r = await payrollActivity(paced(f.get, f.clock), POT, () => null, { cache });
    expect(r).toMatchObject({ complete: true, problem: null });
    expect(r.items).toHaveLength(503);
    expect(pages(f.asked)).toBe(1);
    expect(details(f.asked)).toBe(3);
  });

  it("names come from the browser when the rows are made, not from the cache", async () => {
    const cache = newHistoryCache();
    const alex = serializeAddressObj(pubKeyAddress("22".repeat(28)), 0); // made up
    const added = serializeData(potDatumData({ team: { members: ["ab".repeat(28)], threshold: 1 }, unit: { policy: "", name: "" }, payees: [{ address: alex, amount: 1n, start: 0, period: 1, claimed: 0n, end: null }] }));
    const pot = (d: string) => ({ address: "addr_test1", amount: [{ unit: "lovelace", quantity: "5000000" }, { unit: "pot", quantity: "1" }], inline_datum: d });
    const get = async (path: string) => (path.startsWith("assets/") ? (path.endsWith("page=1") ? [{ tx_hash: "a1", block_time: NEWEST }] : []) : { inputs: [pot(DATUM)], outputs: [pot(added)] });
    const first = await payrollActivity(get, POT, () => "Alex", { cache });
    expect(first.items[0].label).toBe("Added Alex");
    const second = await payrollActivity(get, POT, () => null, { cache });
    expect(second.items[0].label).toBe("Added a team member");
    expect(second.items[0].memberName).toBeNull();
  });

  it("a period filter stops paging at the period's start and keeps every row inside it", async () => {
    const f = provider(4_950);
    const cache = newHistoryCache();
    const since = (NEWEST - 30 * 24 * 3600) * 1000; // 30 days: rows 0..720 are inside
    const r = await payrollActivity(paced(f.get, f.clock), POT, () => null, { since, cache });
    expect(r).toMatchObject({ complete: true, problem: null });
    expect(r.items).toHaveLength(721);
    expect(Math.min(...r.items.map((a) => a.time))).toBe(since); // the boundary row itself is in
    expect(pages(f.asked)).toBe(8);
    expect(details(f.asked)).toBe(721);
    // Then all time: the cache gives the first 800, the rest is read from page 9 on.
    f.asked.length = 0;
    const all = await payrollActivity(paced(f.get, f.clock), POT, () => null, { cache });
    expect(all).toMatchObject({ complete: true, problem: null });
    expect(all.items).toHaveLength(4_950);
    expect(f.asked.filter((p) => p.startsWith("assets/")).map((p) => Number(p.split("page=")[1]))).toEqual([1, ...Array.from({ length: 42 }, (_, i) => 9 + i)]);
    expect(details(f.asked)).toBe(4_950 - 721);
  });

  it("the limit errors say which limit", () => {
    expect(new ProviderLimitError("quota", 402).message).toContain("daily limit");
    expect(new ProviderLimitError("rate", 429).message).toContain("limiting requests");
  });
});
