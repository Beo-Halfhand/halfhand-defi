import { defineConfig } from "@playwright/test";

// The bot walk-through (e2e/bot-*.e2e.ts): the built app on a LOCAL Yaci
// devnet with real transactions, signed by throwaway keys. Never preprod: the
// devnet build has no /chain proxy, and the bot refuses a chain whose network
// magic is preprod's or mainnet's. Run with `just -f frontend/Justfile test-devnet`.
// BOT_PORT picks the app's port (default 4183), so two runs don't share one.
export default defineConfig({
  testDir: "e2e",
  outputDir: "test-results-devnet/playwright",
  testMatch: "bot-*.e2e.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 20 * 60_000,
  reporter: [["list"]],
  globalSetup: "./e2e/devnet/global-setup.ts",
  use: { baseURL: `http://127.0.0.1:${process.env.BOT_PORT || 4183}`, headless: true, browserName: "chromium", viewport: { width: 1440, height: 900 } },
});
