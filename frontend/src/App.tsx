import { useEffect, useRef, useState } from "react";
import { BrowserWallet } from "@meshsdk/core";

import { chainSource, providerIsPreprod } from "./lib/chain";
import { plainError, SCRIPT_FAILED_TEXT } from "./lib/errors";
import { FAUCET_URL, TUSDM_URL } from "./lib/format";
import { DEMO_ADDRESS, demoMode, launching, payday, paymentsLive, resumeUnclearSends, type Payroll } from "./lib/payday";
import { defaultPayrollId, pickerLabels } from "./lib/payrolls";
import { MAX_FEE_BPS } from "payday-off-chain";
import { shortAddress } from "./lib/people";
import { UNCLEAR_MAX_MINUTES } from "./lib/watch";
import { newestOnly, readAgain, useSync, type Outcome } from "./lib/sync";
import { dollarTag, money, TOKENS, tokenById } from "./lib/tokens";
import { checkPreprod, INSTALL_LINKS, installedWallets, rememberAccount, type Balance, type WalletInfo } from "./lib/wallet";
import History from "./screens/PaymentHistory";
import MyPayScreen from "./screens/MyPay";
import PayrollScreen from "./screens/Payroll";
import { Wordmark } from "./brand";
import { PayrollBar } from "./PayrollBar";
import { Details, Notice, Progress, SwitchAccountsHelp } from "./ui";

type Tab = "payroll" | "pay" | "history";
/** How an unclear send ended, once the chain showed it. */
function OutcomeNotice({ outcome }: { outcome: Outcome }) {
  if (outcome === "landed") return <Notice tone="ok">Your last payment went through: the network recorded it. Every screen has been read again.</Notice>;
  if (outcome === "gone")
    return <Notice tone="info">Your last payment didn't go through: its time window closed and the network never recorded it, so no money moved. You can try again.</Notice>;
  if (outcome === "scriptFailed") return <Notice tone="error">{SCRIPT_FAILED_TEXT}</Notice>;
  return (
    <Notice tone="warn">
      PayDay still can't tell whether your last payment went through. Check Payment history and the payroll balance before you try again.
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
  // "Get test money" shows only when the wallet itself also says 0 ADA: a failed chain read
  // comes back as 0/0/0 with no error (Mesh's fetchAddressUTxOs returns [] on any error).
  const [walletEmpty, setWalletEmpty] = useState(false);
  const { pending, unsure, version, outcome, fresh } = useSync();

  // Your payrolls: the Payroll tab shows them, the header names your team.
  const [list, setList] = useState<Payroll[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  // "New payroll": the Set up form, for a wallet that already runs one.
  const [creating, setCreating] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  // The first read of this wallet's payrolls failed and none has worked since (review L3, 12-12): its error, kept while
  // Read again reads, so the Payroll screen holds Set up until the payrolls are read.
  const [unread, setUnread] = useState<string | null>(null);
  const readOkFor = useRef<Connected | null | undefined>(undefined);
  // When the payrolls were last read from the chain (the "Updated just now" line), and whether a read is out.
  const [readAt, setReadAt] = useState<number | null>(null);
  const [reading, setReading] = useState(false);
  // Several reads can be out at once (a confirmed action, its follow-ups, Refresh): only the newest may set the screen.
  const reads = useRef(newestOnly());
  const reload = () => {
    setLoadErr(null);
    const newest = reads.current.start();
    setReading(true);
    const forConn = conn;
    payday
      .myPayrolls(conn?.wallet ?? null)
      .then((l) => {
        if (!newest()) return;
        readOkFor.current = forConn;
        setUnread(null);
        setReadAt(Date.now());
        setList(l);
        // Keep what's open; else the newest payroll this browser created. Never someone else's by default.
        setOpenId((prev) => (prev && l.some((p) => p.id === prev) ? prev : defaultPayrollId(l)));
      })
      .catch((e) => {
        if (!newest()) return;
        setLoadErr(plainError(e));
        if (readOkFor.current !== forConn) setUnread(plainError(e));
      })
      .finally(() => newest() && setReading(false));
  };
  useEffect(reload, [conn, version, fresh]);
  // Another wallet's payrolls are never shown under this one's choice.
  useEffect(() => setCreating(false), [conn]);
  const open = list.find((p) => p.id === openId) ?? null;
  const runsOne = list.some((p) => p.mine);
  // The header names the open payroll's team; someone else's payroll keeps its warning label.
  const teamName = open ? pickerLabels(list)[list.indexOf(open)] : (list.find((p) => p.mine)?.name ?? null);
  const shownAddress = conn?.address ?? (demoMode ? DEMO_ADDRESS : null);
  const canCreate = (!!conn || demoMode) && runsOne;
  const startNew = () => {
    setCreating(true);
    go("payroll");
    setTimeout(() => document.getElementById("set-up")?.scrollIntoView({ block: "start" }), 0);
  };

  // PayDay's fee: unknown until read, and said so if the read fails (worst case, 5%, meanwhile). The payroll
  // cards and the Payroll screen both use it; nothing says "needs funds" or "covered" before it is read.
  const [feeRead, setFeeRead] = useState<{ bps: number | null; failed: boolean }>({ bps: null, failed: false });
  useEffect(() => {
    payday
      .feeBps()
      .then((bps) => setFeeRead({ bps, failed: false }))
      .catch(() => setFeeRead({ bps: null, failed: true }));
  }, []);

  // A send this browser couldn't settle (even before a reload) keeps the buttons off until the chain does.
  useEffect(() => resumeUnclearSends(), []);

  // The header balance, read from the chain on connect and after every transaction.
  useEffect(() => {
    setWalletEmpty(false);
    if (!conn) {
      setBalance(null);
      return;
    }
    let live = true;
    payday
      .balance(conn.wallet)
      .catch(async () => ({ lovelace: BigInt(await conn.wallet.getLovelace()), dollars: 0n, usdm: 0n }))
      .then(async (b) => {
        if (!live) return;
        setBalance(b);
        if (b.lovelace !== 0n || b.dollars !== 0n || b.usdm !== 0n) return;
        const own = await conn.wallet.getLovelace().catch(() => null);
        if (live) setWalletEmpty(own !== null && BigInt(own) === 0n);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [conn, version, fresh]);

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
      rememberAccount(wallet, address);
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
        <div className="top-inner">
          <a href="#payroll" onClick={() => go("payroll")} aria-label="PayDay home" style={{ color: "inherit", display: "block" }}>
            <Wordmark />
          </a>
          <div className="top-right">
            {canCreate && (
              <button type="button" className="btn btn-small btn-top" data-testid="new-payroll" onClick={startNew}>
                + New payroll
              </button>
            )}
            {shownAddress && (
              <div className="team">
                <span className="team-name" data-testid="team-name">{creating ? "New payroll" : (teamName ?? (conn ? "Signed in" : ""))}</span>
                <span className="addr-chip" title={shownAddress} data-testid="header-address">
                  {shortAddress(shownAddress)}
                </span>
              </div>
            )}
            <span className="badge" title={__PAYDAY_DEVNET__ ? "A local test chain on this machine. Test money only." : "Cardano Preprod test network. Test money only."}>{__PAYDAY_DEVNET__ ? "Local devnet" : "Test mode"}</span>
          </div>
        </div>
      </header>

      <main className="main">
        {list.length > 0 && (
          <PayrollBar
            list={list}
            openId={openId}
            creating={creating}
            fee={{ bps: feeRead.bps ?? MAX_FEE_BPS, known: feeRead.bps !== null }}
            onOpen={(id) => {
              setOpenId(id);
              setCreating(false);
              go("payroll");
            }}
            onNew={canCreate ? startNew : undefined}
          />
        )}
        {chainSource === "none" && (
          <Notice tone="error">
            Setup needed: this server has no connection to the network. Put a <code>DEMETER_API_KEY</code> (a Demeter
            Cardano Preprod key) in the project's <code>.env</code>, then restart <code>just frontend</code>. A Blockfrost key no
            longer works here: Blockfrost ends Cardano Preprod on 30 December 2026.
          </Notice>
        )}
        {providerOk === false && (
          <Notice tone="error">
            Setup needed: the network connection isn't the Preprod test network. Check the key in <code>.env</code>, then restart <code>just frontend</code>.
          </Notice>
        )}
        {pending && !unsure && (
          <Notice tone="info">
            <Progress key={pending} title="Confirming on chain…" line="Waiting for the network, usually 20–60 s. Every screen updates once it records it." />
          </Notice>
        )}
        {pending && unsure && (
          <Notice tone="warn">
            <Progress
              key={pending}
              title="Checking whether the network recorded your last payment…"
              line={`It may still go through, so the money buttons stay off until PayDay can tell (this can take up to ${UNCLEAR_MAX_MINUTES} minutes). Don't send it again, from here or anywhere else.`}
            />
          </Notice>
        )}
        {!pending && outcome && <OutcomeNotice outcome={outcome} />}
        {demoMode && <Notice tone="warn">Example data. These people and payments aren't real.</Notice>}
        {launching && !demoMode && (
          <Notice tone="info">PayDay is launching on the test network. Payments switch on in a minute or two; restart the app then.</Notice>
        )}
        {!paymentsLive && !launching && !demoMode && (
          <Notice tone="info">Payments aren't switched on yet. You can try every screen; nothing is sent.</Notice>
        )}

        {!demoMode && (
        <section className="card wallet-card">
          {conn ? (
            <div className="wallet-row">
              <div className="wallet-meta">
                <strong>Signed in with your wallet</strong>
                <span className="muted small" data-testid="wallet-balance">
                  {conn.name} · {shortAddress(conn.address)} ·{" "}
                  {balance
                    ? [
                        money(balance.lovelace, tokenById("ada")),
                        ...TOKENS.filter((t) => t.dollars)
                          .map((t) => ({ t, held: t.id === "usdm" ? balance.usdm : balance.dollars }))
                          .filter(({ held }) => held > 0n)
                          .map(({ t, held }) => `${money(held, t)} ${dollarTag(t)}`),
                      ].join(" · ")
                    : "reading balance…"}
                </span>
              </div>
              <button className="btn btn-ghost btn-small" onClick={() => setConn(null)}>Disconnect</button>
              <Details rows={[["Your wallet address", conn.address]]} />
              <SwitchAccountsHelp />
              {walletEmpty && balance && balance.lovelace === 0n && balance.dollars === 0n && balance.usdm === 0n && <TestMoney />}
            </div>
          ) : (
            <>
              <h2>Sign in with your wallet</h2>
              <p className="muted small">
                Your wallet is your sign-in: no email, no password. First time? A wallet is a free app that holds your money and asks you
                before anything is paid. Tested with Lace and 1AM.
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
              <p className="muted small">PayDay is in test mode: it uses free test money.</p>
              <TestMoney />
            </>
          )}
          {error && <Notice tone="error">{error}</Notice>}
        </section>
        )}

        <nav className="tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={`tab ${tab === t.id ? "tab-on" : ""}`} onClick={() => go(t.id)}>
              {t.label}
            </button>
          ))}
        </nav>

        {tab === "payroll" && (
          <PayrollScreen
            conn={conn}
            list={list}
            openId={openId}
            setOpenId={(id) => {
              setOpenId(id);
              setCreating(false);
            }}
            creating={creating}
            setCreating={setCreating}
            loadErr={loadErr}
            unread={unread}
            reload={reload}
            canCreate={canCreate}
            startNew={startNew}
            readAt={readAt}
            reading={reading}
            refresh={readAgain}
            feeRead={feeRead}
          />
        )}
        {tab === "pay" && <MyPayScreen conn={conn} lovelace={balance?.lovelace ?? null} />}
        {tab === "history" && <History conn={conn} />}
      </main>

      <footer className="foot muted small">
        <strong>Built on Cardano</strong>
        <span>{__PAYDAY_DEVNET__ ? "A local test chain on this machine. No real money moves." : "Test mode on the Cardano Preprod network. No real money moves."}</span>
      </footer>
    </div>
  );
}

/** Where to get test money: links out to the official Cardano testnet faucet and Moneta. PayDay gives out none itself. */
function TestMoney() {
  const usdm = TOKENS.some((t) => t.id === "usdm");
  return (
    <p className="muted small test-money" data-testid="test-money">
      <strong>Get test money</strong> (free, Preprod test network only):{" "}
      <a href={FAUCET_URL} target="_blank" rel="noopener noreferrer">tADA from the Cardano testnet faucet</a> (choose Preprod)
      {usdm && (
        <>
          {" "}and <a href={TUSDM_URL} target="_blank" rel="noopener noreferrer">tUSDM from Moneta</a>
        </>
      )}
      .
    </p>
  );
}
