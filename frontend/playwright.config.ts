import { defineConfig } from "@playwright/test";

// Checks the BUILT app (dist/, served by `vite preview`) in headless Chromium.
// The dev server can work while the production bundle is broken (12-10: a
// circular CommonJS require left the built page blank), so this loads what
// `just serve` serves. Run it with `just -f frontend/Justfile test-built`,
// which builds first. Port 4179 stays clear of `serve` (4173) and `dev` (5173).
const PORT = 4179;

export default defineConfig({
  testDir: "e2e",
  testMatch: "*.e2e.ts",
  // The bot walk-through needs a local devnet: playwright.devnet.config.ts.
  testIgnore: "bot-*.e2e.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: `http://127.0.0.1:${PORT}`, headless: true, browserName: "chromium" },
  webServer: {
    command: `npx vite preview --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 60_000,
    // The faucet never loads its key here; chain calls are answered in the page (see the test).
    env: { PAYDAY_FAUCET: "off" },
  },
});
