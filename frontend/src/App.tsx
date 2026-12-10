import { useEffect, useState } from "react";
import { BrowserWallet } from "@meshsdk/core";

import { chainSource, providerIsPreprod } from "./lib/chain";
import { plainError } from "./lib/errors";
import { FAUCET_URL } from "./lib/format";
import { demoMode, launching, paymentsLive } from "./lib/payday";
import { money, tokenById } from "./lib/tokens";
import { checkPreprod, INSTALL_LINKS, installedWallets, type WalletInfo } from "./lib/wallet";
import History from "./screens/PaymentHistory";
import MyPayScreen from "./screens/MyPay";
import PayrollScreen from "./screens/Payroll";
import { Details, Notice } from "./ui";

type Tab = "payroll" | "pay" | "history";
const TABS: { id: Tab; label: string }[] = [
  { id: "payroll", label: "Payroll" },
  { id: "pay", label: "My pay" },
  { id: "history", label: "Payment history" },
];

export type Connected = { wallet: BrowserWallet; name: string; address: string; lovelace: bigint };

const tabFromHash = (): Tab => {
  const h = location.hash.replace("#", "") as Tab;
  return TABS.some((t) => t.id === h) ? h : "payroll";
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
    if (chainSource !== "none") providerIsPreprod().then(setProviderOk).catch(() => setProviderOk(false));
    return () => {
      window.removeEventListener("hashchange", onHash);
      clearTimeout(t);
    };
  }, []);

  async function connect(w: WalletInfo) {
    setConnecting(w.id);
    setError(null);
    try {
      const wallet = await BrowserWallet.enable(w.id);
      const verdict = await checkPreprod(wallet);
      if (!verdict.ok) {
        setError(verdict.reason);
        return;
      }
      const address = await wallet.getChangeAddress();
      const lovelace = BigInt(await wallet.getLovelace());
      setConn({ wallet, name: w.name, address, lovelace });
    } catch (e) {
      setError(plainError(e));
    } finally {
      setConnecting(null);
    }
  }

  function go(t: Tab) {
    location.hash = t;
    setTab(t);
  }

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <span className="logo" aria-hidden>P</span>
          <div>
            <strong>Payday</strong>
            <span className="tagline">Payroll your team can check</span>
          </div>
        </div>
        <span className="badge" title="Cardano Preprod test network. Test money only.">Test mode</span>
      </header>

      <main className="main">
        {chainSource === "none" && (
          <Notice tone="error">
            Setup needed: this server has no connection to the network. Put a <code>DEMETER_API_KEY</code> (or a{" "}
            <code>BLOCKFROST_PROJECT_ID</code>) in the project's <code>.env</code>, then restart <code>just frontend</code>.
          </Notice>
        )}
        {providerOk === false && (
          <Notice tone="error">
            Setup needed: the network connection isn't the Preprod test network. Check the key in <code>.env</code>, then restart <code>just frontend</code>.
          </Notice>
        )}
        {demoMode && <Notice tone="warn">Example data. These people and payments aren't real.</Notice>}
        {launching && !demoMode && (
          <Notice tone="info">Payday is launching on the test network. Payments switch on in a minute or two; restart the app then.</Notice>
        )}
        {!paymentsLive && !launching && !demoMode && (
          <Notice tone="info">Payments aren't switched on yet. You can try every screen; nothing is sent.</Notice>
        )}

        <section className="card wallet-card">
          {conn ? (
            <div className="wallet-row">
              <div className="wallet-meta">
                <strong>Wallet connected</strong>
                <span className="muted small">{conn.name} · {money(conn.lovelace, tokenById("ada"))}</span>
              </div>
              <button className="btn btn-ghost btn-small" onClick={() => setConn(null)}>Disconnect</button>
              <Details rows={[["Your wallet address", conn.address]]} />
            </div>
          ) : (
            <>
              <h2>Connect your wallet to pay or get paid</h2>
              <p className="muted small">
                First time? A wallet is a free app that holds your money and asks you before anything is paid. Lace and Eternl both work.
              </p>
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
                  No wallet found in this browser. Get{" "}
                  {INSTALL_LINKS.map((l, i) => (
                    <span key={l.name}>
                      {i > 0 && " or "}
                      <a href={l.url} target="_blank" rel="noreferrer">{l.name}</a>
                    </span>
                  ))}
                  , set it to the Preprod test network, then reload this page.
                </p>
              )}
              <p className="muted small">
                Payday is in test mode: it uses free test money. <a href={FAUCET_URL} target="_blank" rel="noreferrer">Get some here</a>.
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

        {tab === "payroll" && <PayrollScreen conn={conn} />}
        {tab === "pay" && <MyPayScreen conn={conn} />}
        {tab === "history" && <History />}
      </main>

      <footer className="foot muted small">Test mode on Cardano Preprod. No real money moves.</footer>
    </div>
  );
}
