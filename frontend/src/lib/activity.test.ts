import { describe, expect, it } from "vitest";

import { inBatches, PAGE_SIZE, payrollActivity } from "./activity";
import type { Token } from "./tokens";

const USD: Token = { id: "usdcx", label: "US dollars", blurb: "", unit: "pd", decimals: 6, dollars: true };

// Outside review M1: history asked for the newest 50 transactions of a payroll
// and stopped there, so year totals and exports silently dropped older pay.
describe("payrollActivity pages through every transaction (review M1)", () => {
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
    const r = await payrollActivity(get, { id: "pot", name: "N", token: USD }, () => null);
    expect(r.complete).toBe(true);
    expect(asked.filter((p) => p.startsWith("assets/"))).toEqual([1, 2, 3].map((n) => `assets/pot/transactions?order=desc&count=${PAGE_SIZE}&page=${n}`));
    expect(new Set(asked.filter((p) => p.startsWith("txs/"))).size).toBe(250);
  });
  it("exactly a full page: asks for the next (empty) page, then stops", async () => {
    const { get, asked } = chain(PAGE_SIZE);
    expect((await payrollActivity(get, { id: "pot", name: "N", token: USD }, () => null)).complete).toBe(true);
    expect(asked.filter((p) => p.startsWith("assets/")).length).toBe(2);
  });
  it("past the safety stop it says the list is incomplete", async () => {
    const { get } = chain(PAGE_SIZE * 3);
    expect((await payrollActivity(get, { id: "pot", name: "N", token: USD }, () => null, 2)).complete).toBe(false);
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
