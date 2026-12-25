// "Take money out": an approver moves money nobody has earned yet back to the
// wallet they're signed in with. The rules and the words are in lib/takeOut.ts.
import { useEffect, useState } from "react";

import type { Connected } from "../App";
import { DEMO_ADDRESS, demoMode, payday, type Payroll } from "../lib/payday";
import { shortAddress } from "../lib/people";
import { dayLabel } from "../lib/schedule";
import { followUpReads } from "../lib/sync";
import { ALONE_TEXT, feeUnreadText, freeNow, LATER_PAYDAYS_TEXT, nothingFreeText, outPicks, paydaysComing, plainUnitsDown, shortAfter, showsOldNumbers, staysLine, tooMuchText, twoSignaturesText } from "../lib/takeOut";
import { coinName, dollarTag, money, moneyUp, parseMoney } from "../lib/tokens";
import { Field, Notice, useAction } from "../ui";

/** `feeBps`: null until PayDay's fee is read; what a coming payday costs isn't said before that. `feeFailed`: it couldn't be read. */
export function TakeOut({ conn, payroll, feeBps, feeFailed, onChange }: { conn: Connected | null; payroll: Payroll; feeBps: number | null; feeFailed: boolean; onChange: () => void }) {
  const token = payroll.token;
  const [amount, setAmount] = useState("");
  const [touched, setTouched] = useState(false);
  const clearForm = () => {
    setAmount("");
    setTouched(false);
  };
  const { blocked, label, run, result } = useAction("Done.", { on: payroll.id, sent: clearForm });
  useEffect(clearForm, [payroll.id]);

  const now = Date.now();
  const { free } = freeNow(payroll, now);
  const to = conn?.address ?? (demoMode ? DEMO_ADDRESS : null);
  const tag = dollarTag(token) ? ` ${dollarTag(token)}` : "";
  const value = parseMoney(amount, token);
  const tooMuch = value !== null && value > free;
  const err = value === null ? (token.dollars ? "Enter an amount, like 1,000 or 62.50." : `Enter an amount in ${coinName(token)}, like 250.`) : tooMuch ? tooMuchText(payroll, now) : null;
  const short = value !== null && !tooMuch && feeBps !== null ? shortAfter(payroll, value, feeBps, now) : null;
  const cantTell = value !== null && !tooMuch && feeBps === null && paydaysComing(payroll, now);
  const others = payroll.approvers.length - 1;

  return (
    <section className="card" id="take-out" data-testid="take-out">
      <h2>Take money out</h2>
      {payroll.approvalsNeeded > 1 ? (
        <p className="muted small" style={{ margin: 0 }}>{twoSignaturesText(payroll.approvalsNeeded)}</p>
      ) : free === 0n ? (
        <p className="muted small" style={{ margin: 0 }} data-testid="nothing-free">{nothingFreeText(payroll, now)}</p>
      ) : (
        <>
          <p className="muted small" data-testid="free-now">
            You can take out up to <strong>{money(free, token)}{tag}</strong> right now. {others > 0 ? "" : `${LATER_PAYDAYS_TEXT} `}{staysLine(payroll, now)}
          </p>
          {others > 0 && <p className="small" data-testid="alone"><strong>{ALONE_TEXT}</strong></p>}
          <div className="picks" aria-label="How much to take out">
            {outPicks(payroll, feeBps, now).map((k) => (
              <button key={k.id} type="button" className="todo" onClick={() => setAmount(plainUnitsDown(k.amount, token))}>
                {k.label}: {money(k.amount, token)}
              </button>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setTouched(true);
              if (err || value === null) return;
              run(
                async () => {
                  if (!conn) throw new Error("Connect your wallet first.");
                  const hash = await payday.takeOut(conn.wallet, payroll, value).catch((e) => {
                    // Someone else was first, or a payday came: show the payroll as it is now, next to why this was refused.
                    if (showsOldNumbers(e)) {
                      onChange();
                      followUpReads();
                    }
                    throw e;
                  });
                  clearForm();
                  onChange();
                  return hash;
                },
                `${money(value, token)}${tag} is out of the payroll and in your wallet.`,
              );
            }}
          >
            <Field label="Amount" error={touched || tooMuch ? err : null}>
              <div className="money-input">
                {token.dollars && <span aria-hidden>$</span>}
                <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={token.dollars ? "e.g. 1,000" : "e.g. 250"} />
                {!token.dollars && <span aria-hidden>{coinName(token)}</span>}
              </div>
            </Field>
            <p className="field-hint" data-testid="goes-to">
              It goes to the wallet you're signed in with{to ? <>, <span className="mono nowrap" title={to}>{shortAddress(to)}</span></> : null}. It can't be sent anywhere else from here.
            </p>
            {value !== null && !tooMuch && (
              <p className="review" data-testid="take-out-review">
                Before you sign: <strong>{money(value, token)}{tag}</strong> leaves {payroll.mine ? payroll.name : "this payroll"}, and {money(payroll.balance - value, token)} stays.{" "}
                {others > 0 ? `The other ${others === 1 ? "approver isn't" : `${others} approvers aren't`} asked. They see it in Payment history. ` : ""}Your wallet asks you to sign.
              </p>
            )}
            {short && (
              <div data-testid="take-out-short">
                <Notice tone="warn">
                  {short.already ? `The payday on ${dayLabel(short.date)} was short already. This makes it ${moneyUp(short.by, token)} short.` : `This leaves the payday on ${dayLabel(short.date)} short by ${moneyUp(short.by, token)}.`} Your team stays on the payroll, and they can't all collect that pay until you add funds again.
                </Notice>
              </div>
            )}
            {cantTell && (
              <div data-testid="take-out-fee-unread">
                <Notice tone="warn">{feeUnreadText(feeFailed)}</Notice>
              </div>
            )}
            <button className="btn btn-primary" disabled={blocked}>{label(value !== null && !tooMuch ? `Take out ${money(value, token)}` : "Take money out")}</button>
          </form>
        </>
      )}
      {result}
    </section>
  );
}
