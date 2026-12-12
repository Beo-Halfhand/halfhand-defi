// Is what runs on preprod this repo's code? Rebuild both scripts from the
// blueprint the on-chain build just wrote, with the same inputs the launch
// used, and compare them with the launch record and the README table.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { deriveScripts, loadBlueprint, projectRoot } from "../src/payday.js";
import { readmeTable, type Deployment } from "../src/record.js";

const record = JSON.parse(
  readFileSync(join(projectRoot, "deployments", "preprod.json"), "utf-8"),
) as Deployment;

// The fee settings script is tied to one coin the launch spent, so nobody can
// mint a second settings token. That coin is the launch transaction's only
// input (see record.launchTx on any preprod explorer).
const LAUNCH_SEED = {
  txHash: "6917b48c0ecdf05bea1edba3b8ebfccd2077729797281d8b65d56d0330612d50",
  outputIndex: 0,
};

describe("preprod runs this repo's contracts", () => {
  const blueprint = loadBlueprint();
  const scripts = blueprint
    ? deriveScripts(blueprint, {
        seed: LAUNCH_SEED,
        proposeKeyHash: record.fee.proposeAndApplyKeyHash,
        applyKeyHash: record.fee.proposeAndApplyKeyHash,
        applyDelayMs: record.fee.changeDelayMs,
        networkId: 0,
      })
    : null;

  it("has a fresh blueprint to check (run `just build` first)", () => {
    expect(blueprint).not.toBeNull();
  });

  it("pot script: same hash and address as on preprod", () => {
    expect(scripts?.paydayPolicyId).toBe(record.pot.scriptHash);
    expect(scripts?.paydayPolicyId).toBe(record.pot.policyId);
    expect(scripts?.potAddress).toBe(record.pot.address);
  });

  it("fee settings script: same policy ID and address as on preprod", () => {
    expect(scripts?.settingsPolicyId).toBe(record.settings.policyId);
    expect(scripts?.settingsAddress).toBe(record.settings.address);
  });

  it("the README's preprod table shows the same values", () => {
    const readme = readFileSync(join(projectRoot, "README.md"), "utf-8");
    expect(readme).toContain(readmeTable(record));
  });
});
