// The /faucet route on the app's own server (dev and preview): the preprod
// demo's "Get 1,000 test dollars". Runs in Node; the key never reaches the page.
// Off unless PAYDAY_FAUCET=on: then, and only then, the faucet code is loaded
// and it reads the deploy key named in ../.env (see off-chain/src/faucet.ts).

import { resolve } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { Plugin } from "vite";

type Faucet = import("../off-chain/src/faucet").Faucet;

const MAX_BODY = 2048;

export const faucetSwitchOn = (env: Record<string, string | undefined> = process.env) =>
  (env.PAYDAY_FAUCET ?? "").trim().toLowerCase() === "on";

const hostnameOf = (hostHeader: string) => {
  try {
    return new URL(`http://${hostHeader}`).hostname.replace(/\.$/, "").toLowerCase();
  } catch {
    return "";
  }
};

/**
 * Plugin middlewares run before Vite's own Host check, so /faucet checks for
 * itself: the Host must be this machine or PAYDAY_APP_HOST, and a POST must
 * come from a page on that same host (no other site, no DNS rebinding).
 */
export function requestAllowed(method: string, host: string | undefined, origin: string | undefined, appHost = process.env.PAYDAY_APP_HOST ?? ""): boolean {
  const name = hostnameOf(host ?? "");
  const allowed = ["localhost", "127.0.0.1", appHost.trim().replace(/\.$/, "").toLowerCase()].filter(Boolean);
  if (!name || !allowed.includes(name)) return false;
  if (method !== "POST") return true;
  if (!origin) return false;
  try {
    return new URL(origin).host.toLowerCase() === (host ?? "").toLowerCase();
  } catch {
    return false;
  }
}

export function faucetPlugin(pdusd: { unit: string; issuerKeyHash: string } | null, root: string): Plugin {
  const on = faucetSwitchOn();
  let ready: Promise<Faucet | null> | null = null;

  async function start(): Promise<Faucet | null> {
    const f = await import("../off-chain/src/faucet");
    const settings = f.faucetSettings();
    if (!settings.ok) {
      console.log(`faucet: ${settings.reason}`);
      return null;
    }
    if (!pdusd) {
      console.log("faucet: not started: no deployments/preprod.pdusd.json");
      return null;
    }
    try {
      const mint = await f.preprodMinter(pdusd);
      console.log(`faucet: on (preprod; ${f.FAUCET_DOLLARS} pdUSD per wallet per UTC day; at most ${settings.dailyMax} a day)`);
      return f.createFaucet({
        mint,
        dailyMax: settings.dailyMax,
        logPath: resolve(root, ".faucet", "preprod.json"),
        onError: (e) => console.error(`faucet: mint failed: ${f.redact(String((e as Error)?.message ?? e))}`),
      });
    } catch (e) {
      console.log(`faucet: not started: ${f.redact(String((e as Error)?.message ?? e))}`);
      return null;
    }
  }

  const send = (res: ServerResponse, status: number, json: unknown) => {
    res.statusCode = status;
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    res.end(JSON.stringify(json));
  };

  function handle(req: IncomingMessage, res: ServerResponse, next: () => void) {
    if ((req.url ?? "").split("?")[0] !== "/faucet") return next();
    if (!requestAllowed(req.method ?? "GET", req.headers.host, req.headers.origin)) return send(res, 403, { message: "Not from this app." });
    if (!on) return req.method === "GET" ? send(res, 200, { enabled: false }) : send(res, 404, { message: "The test-dollar faucet is off on this server." });
    let body = "";
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY) body += chunk.toString("utf-8");
    });
    req.on("end", async () => {
      if (size > MAX_BODY) return send(res, 413, { message: "Too large." });
      try {
        const f = await import("../off-chain/src/faucet");
        const { status, json } = await f.faucetHttp(req.method ?? "GET", body, await (ready ??= start()));
        send(res, status, json);
      } catch {
        send(res, 500, { message: "The faucet couldn't answer. Try again in a minute." });
      }
    });
  }

  return {
    name: "payday-faucet",
    // Start (and say so) when the server starts, not on a build.
    configureServer(server) {
      if (on) ready ??= start();
      server.middlewares.use(handle);
    },
    configurePreviewServer(server) {
      if (on) ready ??= start();
      server.middlewares.use(handle);
    },
  };
}
