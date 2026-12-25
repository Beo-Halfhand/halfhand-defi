import { useEffect, useRef, useState } from "react";

// The same two drop-downs and the same Support block as the rest of halfhand.dev. Links open in a new tab, so a
// half-filled payroll form is never lost.
const LINKS = [
  ["About PayDay", "https://halfhand.dev/payday/"],
  ["Builds", "https://halfhand.dev/builds"],
  ["City Book", "https://halfhand.dev/city/"],
  ["About Beo", "https://halfhand.dev/about"],
  ["Work with me", "https://halfhand.dev/work"],
  ["Play the games", "https://halfhand.app/"],
  ["Site map", "https://halfhand.dev/sitemap"],
] as const;

const TIPS = [
  ["NIGHT or ADA (Cardano)", "Cardano", "addr1q84tzwy8280zvgua7t4ds5zr7ucz903x6w4cxcxr6pppyd25yvz9se8vl3rmdy2ecq57e3xnl2khhn3uln8ky6fmhsksq5xk0g"],
  ["Private, on Midnight (shielded)", "Midnight shielded", "mn_shield-addr14f3gf3j5ve5vjfggv6ky630pex8rv57mg46wctj9elpftr7s2qvd9sdfzdff99wzgfgq8lh4tmcr6mv57yrjnjazp6xlhmpm9wdlu2g7vyjnq"],
] as const;

/** Settings and Menu, top right. One at a time; Escape or a click elsewhere shuts them. */
export function SiteMenu() {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const all = () => [...(box.current?.querySelectorAll("details") ?? [])];
    const click = (e: MouseEvent) => all().forEach((d) => { if (d.open && !d.contains(e.target as Node)) d.open = false; });
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      all().forEach((d) => { if (d.open) { d.open = false; d.querySelector("summary")?.focus(); } });
    };
    document.addEventListener("click", click);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("click", click); document.removeEventListener("keydown", key); };
  }, []);
  return (
    <div className="site-menus" ref={box}>
      <details>
        <summary aria-label="Settings" title="Settings">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h9M19 7h1M4 17h1M11 17h9" /><circle cx="16" cy="7" r="2.6" /><circle cx="8" cy="17" r="2.6" /></svg>
        </summary>
        <div className="site-drop">
          <p>This page has no sound.</p>
          <p>{__PAYDAY_DEVNET__ ? "Network: a local chain on this machine." : "Network: Cardano's Preprod, the step before mainnet."}</p>
        </div>
      </details>
      <details>
        <summary>Menu</summary>
        <nav className="site-drop" aria-label="Menu">
          {LINKS.map(([name, url]) => <a key={url} href={url} target="_blank" rel="noopener">{name} ↗</a>)}
        </nav>
      </details>
    </div>
  );
}

export function Support() {
  const [copied, setCopied] = useState("");
  const copy = (address: string) =>
    void navigator.clipboard?.writeText(address).then(() => { setCopied(address); setTimeout(() => setCopied(""), 2000); }, () => {});
  return (
    <aside className="card support" aria-labelledby="h-support">
      <div>
        <h2 id="h-support">Support the build</h2>
        <p className="muted small">Tips help pay for the computers that run this. These addresses are on mainnet and are used only for tips.</p>
      </div>
      <div className="support-addrs">
        {TIPS.map(([name, chain, address]) => (
          <details key={address}>
            <summary>{name}</summary>
            <code className="mono" data-fit-allow="break">{address}</code>
            <button type="button" className="btn btn-small" aria-label={`Copy the ${chain} donation address`} onClick={() => copy(address)}>{copied === address ? "Copied" : "Copy"}</button>
          </details>
        ))}
      </div>
    </aside>
  );
}
