// Before the bot walk-through: deploy PayDay on the local devnet, build the
// devnet flavour of the app against that deployment, and serve it. A devnet
// that isn't running skips the bot (BOT_SKIP), unless BOT_REQUIRE_DEVNET=1
// (devnet/scripts/devnet-test.sh sets it), where a missing devnet fails.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { devnetUp, prepareDevnet } from "./devnet";

/** The devnet app's port: BOT_PORT, else 4183. Another run (another tab) can pick its own. */
export const BOT_PORT = Number(process.env.BOT_PORT || 4183);

/** True if nothing listens on 127.0.0.1:port. */
const portFree = (port: number) =>
  new Promise<boolean>((done) => {
    const s = createServer();
    s.once("error", () => done(false));
    s.listen(port, "127.0.0.1", () => s.close(() => done(true)));
  });
const here = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const file = resolve(here, "test-results-devnet/devnet.json");
const outDir = resolve(here, "test-results-devnet/dist");

export default async function globalSetup() {
  if (!(await devnetUp())) {
    if ((process.env.BOT_REQUIRE_DEVNET ?? "") === "1") throw new Error("BOT_REQUIRE_DEVNET=1 but no devnet answers at INDEXER_URL / YACI_ADMIN_URL.");
    console.log("bot walk-through: no local devnet running, skipping (start one with `just -f devnet/Justfile dev`).");
    process.env.BOT_SKIP = "1";
    return;
  }
  // Someone else's server on this port would be tested instead of ours: refuse before deploying or building
  // anything (pick another with BOT_PORT).
  if (!(await portFree(BOT_PORT))) throw new Error(`port ${BOT_PORT} is already in use (another bot run?). Set BOT_PORT to a free port.`);
  const t0 = Date.now();
  const dev = await prepareDevnet(file);
  // Workers read the run's devnet facts (and the throwaway issuer key) from here; nothing is written to disk but the public part.
  process.env.BOT_DEVNET = JSON.stringify(dev);
  console.log(`bot walk-through: PayDay deployed on the devnet in ${((Date.now() - t0) / 1000).toFixed(0)}s; building the devnet app…`);
  const env = { ...process.env, PAYDAY_TARGET: "devnet", PAYDAY_DEVNET_FILE: file };
  const b = spawnSync("npx", ["vite", "build", "--outDir", outDir, "--emptyOutDir", "--logLevel", "error"], { cwd: here, env, stdio: "inherit" });
  if (b.status !== 0) throw new Error("the devnet build of the app failed");
  const server: ChildProcess = spawn("npx", ["vite", "preview", "--outDir", outDir, "--host", "127.0.0.1", "--port", String(BOT_PORT), "--strictPort"], { cwd: here, env, stdio: "ignore", detached: true });
  const stop = () => {
    try {
      process.kill(-server.pid!, "SIGTERM");
    } catch {
      /* already gone */
    }
  };
  let exited = false;
  server.once("exit", () => (exited = true));
  try {
    const deadline = Date.now() + 60_000;
    for (;;) {
      if (exited) throw new Error(`the devnet app's preview server exited (port ${BOT_PORT})`);
      try {
        if ((await fetch(`http://127.0.0.1:${BOT_PORT}/`)).ok) break;
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) throw new Error("the devnet app's preview server didn't start");
      await new Promise((r) => setTimeout(r, 500));
    }
  } catch (e) {
    stop(); // never leave the port held when setup fails
    throw e;
  }
  return stop;
}
