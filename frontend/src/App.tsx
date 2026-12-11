import { useEffect, useState } from "react";
import { BrowserWallet } from "@meshsdk/core";

import { chainSource, providerIsPreprod } from "./lib/chain";
import { plainError, SCRIPT_FAILED_TEXT } from "./lib/errors";
import { FAUCET_URL } from "./lib/format";
import { demoMode, launching, payday, paymentsLive, resumeUnclearSends } from "./lib/payday";
import { shortAddress } from "./lib/people";
import { useSync, type Outcome } from "./lib/sync";
import { money, tokenById } from "./lib/tokens";
import { checkPreprod, INSTALL_LINKS, installedWallets, type Balance, type WalletInfo } from "./lib/wallet";
import History from "./screens/PaymentHistory";
import MyPayScreen from "./screens/MyPay";
import PayrollScreen from "./screens/Payroll";
import { Details, Notice, SwitchAccountsHelp } from "./ui";

type Tab = "payroll" | "pay" | "history";
/** How an unclear send ended, once the chain showed it. */
function OutcomeNotice({ outcome }: { outcome: Outcome }) {
  if (outcome === "landed") return <Notice tone="ok">Your last payment went through: the network recorded it. Every screen has been read again.</Notice>;
  if (outcome === "gone")
    return <Notice tone="info">Your last payment didn't go through: its time window closed and the network never recorded it, so no money moved. You can try again.</Notice>;
  if (outcome === "scriptFailed") return <Notice tone="error">{SCRIPT_FAILED_TEXT}</Notice>;
  return (
    <Notice tone="warn">
      Payday still can't tell whether your last payment went through. Check Payment history and the payroll balance before you try again.
    </Notice>
  );
}

const TABS: { id: Tab; label: string }[] = [
  { id: "payroll", label: "Payroll" },
  { id: "pay", label: "My pay" },
  { id: "history", label: "Payment history" },
];

export type Connected = { wallet: BrowserWallet; name: string; address: string };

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
  const [balance, setBalance] = useState<Balance | null>(null);
  const { pending, unsure, version, outcome } = useSync();

  // A send this browser couldn't settle (even before a reload) keeps the buttons off until the chain does.
  useEffect(() => resumeUnclearSends(), []);

  // The header balance, read from the chain on connect and after every transaction.
  useEffect(() => {
    if (!conn) {
      setBalance(null);
      return;
    }
    let live = true;
    payday
      .balance(conn.wallet)
      .catch(async () => ({ lovelace: BigInt(await conn.wallet.getLovelace()), dollars: 0n }))
      .then((b) => live && setBalance(b))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [conn, version]);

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
      setConn({ wallet, name: w.name, address });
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
        <div className="top-right">
          {conn && (
            <span className="addr-chip mono" title={conn.address} data-testid="header-address">
              {shortAddress(conn.address)}
            </span>
          )}
          <span className="badge" title="Cardano Preprod test network. Test money only.">Test mode</span>
        </div>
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
        {pending && !unsure && (
          <Notice tone="info">
            Confirming on chain… Every screen updates once the network records it, usually within a minute.
          </Notice>
        )}
        {pending && unsure && (
          <Notice tone="warn">
            Checking whether the network recorded your last payment. It may still go through, so the money buttons stay off until Payday can tell (usually a few
            minutes). Don't send it again, from here or anywhere else.
          </Notice>
        )}
        {!pending && outcome && <OutcomeNotice outcome={outcome} />}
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
                <strong>Signed in with your wallet</strong>
                <span className="muted small" data-testid="wallet-balance">
                  {conn.name} · {shortAddress(conn.address)} ·{" "}
                  {balance
                    ? money(balance.lovelace, tokenById("ada")) + (balance.dollars > 0n ? ` · ${money(balance.dollars, tokenById("usdcx"))}` : "")
                    : "reading balance…"}
                </span>
              </div>
              <button className="btn btn-ghost btn-small" onClick={() => setConn(null)}>Disconnect</button>
              <Details rows={[["Your wallet address", conn.address]]} />
              <SwitchAccountsHelp />
            </div>
          ) : (
            <>
              <h2>Sign in with your wallet</h2>
              <p className="muted small">
                Your wallet is your sign-in: no email, no password. First time? A wallet is a free app that holds your money and asks you
                before anything is paid. Lace and Eternl both work.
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
