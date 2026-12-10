// Library entry point (browser-safe). Payday: team treasury and payroll.
//
//   import { PaydayContract } from "halfhand-defi-off-chain";
//
// Node-only helpers (reading .env, a mnemonic wallet, deployment files) live
// behind the "halfhand-defi-off-chain/node" subpath.
export * from "./blueprint.js";
export * from "./payday/index.js";
