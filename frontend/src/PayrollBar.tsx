// "Your payrolls": one card per payroll under the header, so switching and
// starting another is one click (hand test 12-11: the tester hunted for the header
// picker and for "+ New payroll"). Each card says what the payroll pays in, its
// balance, the next payday, who is still paid, and whether it needs funds.
import type { Payroll } from "./lib/payday";
import { pickerLabels } from "./lib/payrolls";
import { cardFacts, peopleLine, planPeople } from "./lib/plan";
import { dayLabel } from "./lib/schedule";
import { money, type Token } from "./lib/tokens";

/** What a payroll pays in, by name ("pdUSD", "tUSDM", "tADA"), or null for a token the app doesn't know. */
export const currencyOf = (t: Token): string | null => (t.dollars ? t.ticker : t.unit === "lovelace" ? "tADA" : null);

export function PayrollBar({ list, openId, creating, fee, onOpen, onNew }: {
  list: Payroll[];
  openId: string | null;
  /** The New payroll form is showing: no payroll card is the open one. */
  creating: boolean;
  fee: { bps: number; known: boolean };
  onOpen: (id: string) => void;
  /** Start a new payroll; absent when this wallet can't yet (no payroll of its own, or signed out). */
  onNew?: () => void;
}) {
  const labels = pickerLabels(list);
  const now = Date.now();
  return (
    <nav className="pbar" aria-label="Your payrolls" data-testid="payroll-bar">
      <h2 className="pbar-title">Your payrolls</h2>
      <ul className="pbar-list">
        {list.map((p, i) => {
          const f = cardFacts(planPeople(p), p.balance, fee, now);
          const on = !creating && p.id === openId;
          const cur = currencyOf(p.token);
          return (
            <li key={p.id}>
              <button type="button" className={`pcard ${on ? "pcard-on" : ""}`} aria-pressed={on} data-testid="payroll-card" data-payroll={labels[i]} onClick={() => onOpen(p.id)}>
                <span className="pcard-top">
                  <strong className="pcard-name">{labels[i]}</strong>
                  {cur && <span className="chip chip-blue">{cur}</span>}
                </span>
                <span className="pcard-balance">{money(p.balance, p.token)}</span>
                <span className="pcard-line">{f.next !== null ? `Next payday ${dayLabel(f.next)}` : f.nothingDue ? "Nothing due" : "No paydays coming up"}</span>
                <span className="pcard-line">{peopleLine(f.stillPaid, p.people.length)}</span>
                {f.needsFunds && <span className="chip chip-amber pcard-flag">Needs funds</span>}
              </button>
            </li>
          );
        })}
        {onNew && (
          <li>
            <button type="button" className={`pcard pcard-new ${creating ? "pcard-on" : ""}`} aria-pressed={creating} data-testid="start-new-card" onClick={onNew}>
              <strong>+ Start a new payroll</strong>
              <span className="pcard-line">Its own team, balance and currency</span>
            </button>
          </li>
        )}
      </ul>
    </nav>
  );
}
