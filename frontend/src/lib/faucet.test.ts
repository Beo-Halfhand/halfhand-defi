import { describe, expect, it } from "vitest";

import { faucetStatus, getTestDollars } from "./faucet";

const reply = (status: number, body: unknown) =>
  (async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("test-dollar faucet (browser side)", () => {
  it("shows the button only when the server says it is on", async () => {
    expect(await faucetStatus(reply(200, { enabled: true, dollars: 1000 }))).toEqual({ enabled: true, dollars: 1000 });
    expect(await faucetStatus(reply(200, { enabled: false }))).toEqual({ enabled: false, dollars: 0 });
    expect(await faucetStatus(reply(200, "<!doctype html>"))).toEqual({ enabled: false, dollars: 0 }); // an older server: the page, not JSON
    expect(await faucetStatus(reply(404, {}))).toEqual({ enabled: false, dollars: 0 });
    expect(await faucetStatus((async () => { throw new TypeError("offline"); }) as unknown as typeof fetch)).toEqual({ enabled: false, dollars: 0 });
  });

  it("sends only the address, and returns the mint tx", async () => {
    let sent: RequestInit | undefined;
    const f = (async (_u: string, init?: RequestInit) => {
      sent = init;
      return new Response(JSON.stringify({ txHash: "ab12", dollars: 1000 }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await getTestDollars("addr_test1xyz", f)).toBe("ab12");
    expect(sent?.method).toBe("POST");
    expect(JSON.parse(String(sent?.body))).toEqual({ address: "addr_test1xyz" });
  });

  it("shows the server's plain reason when it says no", async () => {
    await expect(getTestDollars("a", reply(429, { message: "This wallet already got test dollars today." }))).rejects.toThrow("This wallet already got test dollars today.");
    await expect(getTestDollars("a", reply(502, "Bad gateway"))).rejects.toThrow("The faucet didn't answer. Try again in a minute.");
  });
});
