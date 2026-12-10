import { useEffect, useState } from "react";
import { BrowserWallet } from "@meshsdk/core";

import { chainSource, providerIsPreprod } from "./lib/chain";
import { plainError } from "./lib/errors";
import { ada, addressUrl, FAUCET_URL, short } from "./lib/format";
import { contractsReady } from "./lib/payday";
import { checkPreprod, INSTALL_LINKS, installedWallets, type WalletInfo } from "./lib/wallet";
import Activity from "./screens/Activity";
import PayeeScreen from "./screens/Payee";
import Team from "./screens/Team";
import { Notice } from "./ui";

type Tab = "team" | "payee" | "activity";
const TABS: { id: Tab; label: string }[] = [
  { id: "team", label: "Team" },
  { id: "payee", label: "Payee" },
  { id: "activity", label: "Activity" },
];

export type Connected = { wallet: BrowserWallet; name: string; address: string; lovelace: bigint };

const tabFromHash = (): Tab => {
  const h = location.hash.replace("#", "") as Tab;
  return TABS.some((t) => t.id === h) ? h : "team";
};

export default function App() {
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [wallets, setWallets] = useState<WalletInfo[]>([]);
  const [conn, setConn] = useState<Connected | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [providerOk, setProviderOk] = useState<boolean | null>(null);

  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener("hashchange", onHash);
    // Wallet extensions inject window.cardano a moment after load.
    const t = setTimeout(() => setWallets(installedWallets()), 300);
    if (chainSource !== "none")
      providerIsPreprod().then(setProviderOk).catch(() => setProviderOk(false));
    return () => { window.removeEventListener("hashchange", onHash); clearTimeout(t); };
  }, []);

  async function connect(w: WalletInfo) {
    setConnecting(w.id); setError(null);
    try {
      const wallet = await BrowserWallet.enable(w.id);
      const verdict = await checkPreprod(wallet);
      if (!verdict.ok) { setError(verdict.reason); return; }
      const address = await wallet.getChangeAddress();
      const lovelace = BigInt(await wallet.getLovelace());
      setConn({ wallet, name: w.name, address, lovelace });
    } catch (e) {
      setError(plainError(e));
    } finally {
      setConnecting(null);
    }
  }

  function go(t: Tab) { location.hash = t; setTab(t); }

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <span className="logo" aria-hidden>₳</span>
          <div>
            <strong>Payday</strong>
            <span className="tagline">Team treasury and payroll</span>
          </div>
        </div>
        <span className="badge">Preprod</span>
      </header>

      <main className="main">
        {chainSource === "none" && (
          <Notice tone="error">
            No chain provider key found. Put a <code>DEMETER_API_KEY</code> (or a <code>BLOCKFROST_PROJECT_ID</code>) in
            the project's <code>.env</code>, then restart <code>just frontend</code>.
          </Notice>
        )}
        {providerOk === false && (
          <Notice tone="error">
            The chain provider didn't answer as Preprod. Check the key in <code>.env</code> is a Preprod key, then restart <code>just frontend</code>.
          </Notice>
        )}
        {!contractsReady && (
          <Notice tone="info">Preview: Payday's contracts aren't on Preprod yet, so actions explain themselves instead of sending.</Notice>
        )}

        <section className="card wallet-card">
          {conn ? (
            <div className="wallet-row">
              <div className="wallet-meta">
                <span className="muted">Connected with {conn.name}</span>
                <a className="mono addr" href={addressUrl(conn.address)} target="_blank" rel="noreferrer" title={conn.address}>
                  {short(conn.address, 14, 8)}
                </a>
              </div>
              <div className="wallet-bal">
                <span className="muted">Balance</span>
                <strong>{ada(conn.lovelace)}</strong>
              </div>
              <button className="btn btn-ghost" onClick={() => setConn(null)}>Disconnect</button>
            </div>
          ) : (
            <>
              <h2>Connect a wallet</h2>
              <p className="muted">Use a Preprod wallet. Payday never sees your keys; your wallet signs every transaction.</p>
              {wallets.length > 0 ? (
                <div className="wallet-list">
                  {wallets.map((w) => (
                    <button key={w.id} className="btn wallet-btn" disabled={connecting !== null} onClick={() => connect(w)}>
                      {w.icon && <img src={w.icon} alt="" width={20} height={20} />}
                      <span>{connecting === w.id ? "Connecting…" : w.name}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <p>
                  No Cardano wallet found in this browser. Install{" "}
                  {INSTALL_LINKS.map((l, i) => (
                    <span key={l.name}>{i > 0 && " or "}<a href={l.url} target="_blank" rel="noreferrer">{l.name}</a></span>
                  ))}
                  , switch it to Preprod, then reload this page.
                </p>
              )}
              <p className="muted small">
                Need test ADA? <a href={FAUCET_URL} target="_blank" rel="noreferrer">Preprod faucet</a>.
              </p>
            </>
          )}
          {error && <Notice tone="error">{error}</Notice>}
        </section>

        <nav className="tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={`tab ${tab === t.id ? "tab-on" : ""}`} onClick={() => go(t.id)}>
              {t.label}
            </button>
          ))}
        </nav>

        {tab === "team" && <Team conn={conn} />}
        {tab === "payee" && <PayeeScreen conn={conn} />}
        {tab === "activity" && <Activity />}
      </main>

      <footer className="foot muted small">
        Runs on Cardano Preprod. Test ADA only, no real value.
      </footer>
    </div>
  );
}
