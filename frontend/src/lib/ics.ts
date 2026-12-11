// Calendar files (.ics) built in the browser: no server, no personal data
// leaves the page. A team member gets a repeating "pay ready" event from their
// own schedule; the team gets "Top up PayDay" reminders before its paydays.

const DAY = 86_400_000;

const pad = (n: number) => String(n).padStart(2, "0");
/** Local calendar date as YYYYMMDD (all-day events). */
const ymd = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
};
const stamp = (t: number) => new Date(t).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
/** RFC 5545 text: escape \ ; , and newlines. */
const text = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
/** Lines longer than 75 octets fold onto continuation lines (ASCII content here). */
const fold = (line: string) => line.match(/.{1,74}/g)!.join("\r\n ");

function calendar(events: string[][]): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//PayDay//Payroll//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"];
  for (const e of events) lines.push("BEGIN:VEVENT", ...e, "END:VEVENT");
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

/** Repeat rule for a pay period: weekly / every two weeks, else every N days. */
export function rrule(periodMs: number, until?: number): string {
  const days = Math.round(periodMs / DAY);
  const base = days % 7 === 0 ? `FREQ=WEEKLY;INTERVAL=${days / 7}` : `FREQ=DAILY;INTERVAL=${days}`;
  return `RRULE:${base}${until !== undefined ? `;UNTIL=${ymd(until)}` : ""}`;
}

/** A team member's paydays, repeating from the next one. */
export function memberPaydays(p: { nextPayday: number; periodMs: number; end?: number; amountText: string; payrollName: string; appUrl: string; now?: number }): string {
  const now = p.now ?? Date.now();
  return calendar([
    [
      `UID:payday-${ymd(p.nextPayday)}-${Math.round(p.periodMs / DAY)}d@payday.app`,
      `DTSTAMP:${stamp(now)}`,
      `DTSTART;VALUE=DATE:${ymd(p.nextPayday)}`,
      `DTEND;VALUE=DATE:${ymd(p.nextPayday + DAY)}`,
      rrule(p.periodMs, p.end),
      `SUMMARY:${text(`PayDay: ${p.amountText} ready to collect`)}`,
      `DESCRIPTION:${text(`Your pay from ${p.payrollName} is ready. Open PayDay to collect it: ${p.appUrl}`)}`,
      `URL:${p.appUrl}`,
    ],
  ]);
}

/** One reminder the day before each upcoming payday. */
export function topUpReminders(paydays: { date: number; dueText: string }[], p: { payrollName: string; appUrl: string; now?: number }): string {
  const now = p.now ?? Date.now();
  return calendar(
    paydays.map((d) => {
      const when = new Date(d.date).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
      const day = d.date - DAY;
      return [
        `UID:payday-topup-${ymd(d.date)}@payday.app`,
        `DTSTAMP:${stamp(now)}`,
        `DTSTART;VALUE=DATE:${ymd(day)}`,
        `DTEND;VALUE=DATE:${ymd(day + DAY)}`,
        `SUMMARY:${text(`Top up PayDay before ${when}`)}`,
        `DESCRIPTION:${text(`${p.payrollName}: ${d.dueText} due on ${when}. Check the balance and add funds: ${p.appUrl}`)}`,
        `URL:${p.appUrl}`,
      ];
    }),
  );
}

/** Save text as a file from the browser. */
export function download(name: string, body: string, type: string) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
