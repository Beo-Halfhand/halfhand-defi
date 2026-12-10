import { defineConfig } from "vitest/config";

// One test file at a time: the devnet tests share one faucet, which refuses
// overlapping payouts.
export default defineConfig({ test: { fileParallelism: false } });
