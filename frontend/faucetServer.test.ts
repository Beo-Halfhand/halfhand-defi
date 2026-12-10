import { describe, expect, it } from "vitest";

import { faucetSwitchOn, requestAllowed } from "./faucetServer";

const APP = "app.example.ts.net";

describe("the /faucet route's own checks", () => {
  it("is off unless PAYDAY_FAUCET is on", () => {
    expect(faucetSwitchOn({})).toBe(false);
    expect(faucetSwitchOn({ PAYDAY_FAUCET: "1" })).toBe(false);
    expect(faucetSwitchOn({ PAYDAY_FAUCET: "on" })).toBe(true);
  });

  it("answers this machine and the private proxy's host name only", () => {
    expect(requestAllowed("GET", "127.0.0.1:4173", undefined, APP)).toBe(true);
    expect(requestAllowed("GET", "localhost:5173", undefined, APP)).toBe(true);
    expect(requestAllowed("GET", `${APP}:8443`, undefined, APP)).toBe(true);
    expect(requestAllowed("GET", "evil.example.com", undefined, APP)).toBe(false);
    expect(requestAllowed("GET", undefined, undefined, APP)).toBe(false);
    expect(requestAllowed("GET", APP, undefined, "")).toBe(false);
  });

  it("takes a POST only from a page on the same host (no other site, no DNS rebinding)", () => {
    expect(requestAllowed("POST", `${APP}:8443`, `https://${APP}:8443`, APP)).toBe(true);
    expect(requestAllowed("POST", "127.0.0.1:4173", "http://127.0.0.1:4173", APP)).toBe(true);
    expect(requestAllowed("POST", `${APP}:8443`, "https://evil.example.com", APP)).toBe(false);
    expect(requestAllowed("POST", `${APP}:8443`, undefined, APP)).toBe(false);
    expect(requestAllowed("POST", "rebound.evil.example:4173", "http://rebound.evil.example:4173", APP)).toBe(false);
  });
});
