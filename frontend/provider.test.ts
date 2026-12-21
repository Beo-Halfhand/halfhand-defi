import { describe, expect, it } from "vitest";

import { chooseProvider, proxyTarget, redactedProxyError } from "./provider";

// Made-up values: the tests check which one is picked.
const D = "FAKEdemeter";
const B = "preprodFAKEblockfrost";

describe("frontend provider choice (same rule as deploy and off-chain)", () => {
  it("Demeter when DEMETER_API_KEY is set, with or without a Blockfrost key", () => {
    expect(chooseProvider({ DEMETER_API_KEY: D })).toEqual({ source: "demeter", key: D });
    expect(chooseProvider({ DEMETER_API_KEY: D, BLOCKFROST_PROJECT_ID: B })).toEqual({ source: "demeter", key: D });
    expect(chooseProvider({ PAYDAY_PROVIDER: " Demeter ", DEMETER_API_KEY: D }).source).toBe("demeter");
  });
  it("a Blockfrost key alone is never a fallback: no provider, and a note that says why", () => {
    const c = chooseProvider({ BLOCKFROST_PROJECT_ID: B });
    expect(c.source).toBe("none");
    expect(c.key).toBe("");
    expect(c.note).toContain("Blockfrost ends Cardano Preprod on 30 December 2026");
    expect(c.note).not.toContain(B);
    expect(proxyTarget(c)).toBeNull();
  });
  it("no key at all: no provider", () => {
    expect(chooseProvider({})).toEqual({ source: "none", key: "" });
    expect(chooseProvider({ PAYDAY_PROVIDER: "demeter", BLOCKFROST_PROJECT_ID: B }).source).toBe("none");
  });
  it("PAYDAY_PROVIDER=blockfrost is refused, even with both keys set", () => {
    expect(() => chooseProvider({ PAYDAY_PROVIDER: "blockfrost", DEMETER_API_KEY: D, BLOCKFROST_PROJECT_ID: B })).toThrow(/PAYDAY_PROVIDER is blockfrost: Blockfrost ends Cardano Preprod/);
  });
  it("refuses any other name", () => {
    expect(() => chooseProvider({ PAYDAY_PROVIDER: "koios", DEMETER_API_KEY: D })).toThrow(/demeter \(or blank\)/);
  });
});

describe("the /chain proxy keeps the key out of the host name and logs", () => {
  it("Demeter: plain host, key in the dmtr-api-key header", () => {
    const t = proxyTarget({ source: "demeter", key: D })!;
    expect(t.target).not.toContain(D);
    expect(t.target).toBe("https://cardano-preprod.blockfrost-m1.demeter.run");
    expect(t.headers).toEqual({ "dmtr-api-key": D });
  });
  it("no provider: no proxy", () => expect(proxyTarget({ source: "none", key: "" })).toBeNull());
  it("an error that names the key is logged without it", () => {
    const line = redactedProxyError(new Error(`getaddrinfo ENOTFOUND ${D}.example`), D);
    expect(line).not.toContain(D);
    expect(line).toContain("[key]");
  });
});
