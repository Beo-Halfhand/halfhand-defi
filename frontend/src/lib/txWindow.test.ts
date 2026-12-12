import { describe, expect, it } from "vitest";

import { LOWER_SLACK_MS, UPPER_MS } from "payday-off-chain";

import { HOLD_AHEAD_MS } from "./plan";
import { DEVNET_WINDOW_MS, TX_WINDOW_MS, windowFor } from "./txWindow";
import { UNCLEAR_MAX_MINUTES } from "./watch";

// Preprod (and mainnet) place times 36 hours ahead; the default Yaci devnet
// only 3k/f = 3 × 100 / 1 = 300 slots of 1 s. A 10-minute bound there was
// refused: TimeTranslationPastHorizon (ledger CollectErrors, devnet 12-12).
const DEVNET_HORIZON_MS = 300_000;
const PREPROD_HORIZON_MS = ((3 * 2160) / 0.05) * 1000;

describe("the window a payment carries, by network", () => {
  it("Preprod: the off-chain default, 10 minutes, well inside its horizon", () => {
    expect(windowFor(false)).toBe(UPPER_MS);
    expect(UPPER_MS).toBe(600_000);
    expect(UPPER_MS + LOWER_SLACK_MS).toBeLessThan(PREPROD_HORIZON_MS);
  });
  it("a devnet build: 2 minutes, inside the devnet's 5-minute horizon", () => {
    expect(windowFor(true)).toBe(DEVNET_WINDOW_MS);
    expect(DEVNET_WINDOW_MS).toBe(120_000);
    expect(DEVNET_WINDOW_MS).toBeLessThan(DEVNET_HORIZON_MS);
  });
  it("this (Preprod) build: the plan's hold and the notice's minutes follow the window", () => {
    expect(TX_WINDOW_MS).toBe(UPPER_MS);
    expect(HOLD_AHEAD_MS).toBe(LOWER_SLACK_MS + TX_WINDOW_MS);
    expect(UNCLEAR_MAX_MINUTES).toBe(12);
  });
});
