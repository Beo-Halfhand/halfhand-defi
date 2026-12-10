// The CIP-57 blueprint produced by the on-chain `aiken build`, bundled in at
// build time (scripts/bundle-blueprint.mjs → blueprint.generated.ts). Browser-safe.

import { bundledBlueprint } from "./blueprint.generated.js";

/**
 * Shape of the blueprint. Only the fields this library reads are named; the
 * index signatures tolerate the many other fields a real plutus.json carries.
 */
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

export { bundledBlueprint };

/** Whether a blueprint was bundled into this build. */
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/**
 * Compiled code of a validator, matched on the "<validator>.<purpose>" suffix
 * of its title (Aiken prefixes the module name), e.g. "payday.mint".
 */
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(`Validator "${suffix}" not found in blueprint. Available: ${known}`);
  }
  return validator.compiledCode;
}

/** The bundled blueprint, or a clear error if the on-chain build hasn't run. */
export function requireBlueprint(): Blueprint {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component " +
        "(its `just build` writes ../blueprint/plutus.json), then rebuild off-chain.",
    );
  }
  return bundledBlueprint;
}
