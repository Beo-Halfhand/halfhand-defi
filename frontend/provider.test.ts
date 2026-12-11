import { describe, expect, it } from "vitest";

import { chooseProvider, proxyTarget, redactedProxyError } from "./provider";

// Made-up values: the tests check which one is picked.
const D = "FAKEdemeter";
const B = "preprodFAKEblockfrost";

describe("frontend provider choice (same rule as deploy and off-chain)", () => {
  it("prefers Demeter when both keys are set and nothing is asked for", () => {
    expect(chooseProvider({ DEMETER_API_KEY: D, BLOCKFROST_PROJECT_ID: B })).toEqual({ source: "demeter", key: D });
  });
  it("uses whichever key is set", () => {
    expect(chooseProvider({ BLOCKFROST_PROJECT_ID: B }).source).toBe("blockfrost");
    expect(chooseProvider({ DEMETER_API_KEY: D }).source).toBe("demeter");
    expect(chooseProvider({}).source).toBe("none");
  });
  it("PAYDAY_PROVIDER=blockfrost uses Blockfrost even when a Demeter key is set", () => {
    expect(chooseProvider({ PAYDAY_PROVIDER: "blockfrost", DEMETER_API_KEY: D, BLOCKFROST_PROJECT_ID: B })).toEqual({ source: "blockfrost", key: B });
  });
  it("PAYDAY_PROVIDER=demeter uses Demeter, in any case", () => {
    expect(chooseProvider({ PAYDAY_PROVIDER: " Demeter ", DEMETER_API_KEY: D, BLOCKFROST_PROJECT_ID: B }).source).toBe("demeter");
  });
  it("a provider asked for by name without its key is not swapped for the other", () => {
    expect(chooseProvider({ PAYDAY_PROVIDER: "demeter", BLOCKFROST_PROJECT_ID: B }).source).toBe("none");
    expect(chooseProvider({ PAYDAY_PROVIDER: "blockfrost", DEMETER_API_KEY: D }).source).toBe("none");
  });
  it("refuses any other name", () => {
    expect(() => chooseProvider({ PAYDAY_PROVIDER: "koios", DEMETER_API_KEY: D })).toThrow(/demeter or blockfrost/);
  });
});

describe("the /chain proxy keeps the key out of the host name and logs", () => {
  it("Demeter: plain host, key in the dmtr-api-key header", () => {
    const t = proxyTarget({ source: "demeter", key: D })!;
    expect(t.target).not.toContain(D);
    expect(t.target).toBe("https://cardano-preprod.blockfrost-m1.demeter.run");
    expect(t.headers).toEqual({ "dmtr-api-key": D });
  });
  it("Blockfrost: key in the project_id header", () => {
    const t = proxyTarget({ source: "blockfrost", key: B })!;
    expect(t.target).not.toContain(B);
    expect(t.headers).toEqual({ project_id: B });
  });
  it("no provider: no proxy", () => expect(proxyTarget({ source: "none", key: "" })).toBeNull());
  it("an error that names the key is logged without it", () => {
    const line = redactedProxyError(new Error(`getaddrinfo ENOTFOUND ${D}.example`), D);
    expect(line).not.toContain(D);
    expect(line).toContain("[key]");
  });
});
