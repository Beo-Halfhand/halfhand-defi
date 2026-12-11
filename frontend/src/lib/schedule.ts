// Pay schedules people know. The contract pays a fixed amount per fixed-length
// period, so "monthly" is every 30 days.

const DAY = 86_400_000;
export type Frequency = "weekly" | "biweekly" | "monthly";

export const FREQUENCIES: { id: Frequency; label: string; ms: number }[] = [
  { id: "weekly", label: "Weekly", ms: 7 * DAY },
  { id: "biweekly", label: "Every two weeks", ms: 14 * DAY },
  { id: "monthly", label: "Monthly", ms: 30 * DAY },
];

export const periodMs = (f: Frequency) => FREQUENCIES.find((x) => x.id === f)!.ms;
export const frequencyOf = (ms: number): Frequency | null => FREQUENCIES.find((x) => x.ms === ms)?.id ?? null;

const weekday = (t: number) => new Date(t).toLocaleDateString("en-US", { weekday: "long" });
/** "Wed, Dec 16" */
export const dayLabel = (t: number) => new Date(t).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
export const dateShort = (t: number) =>
  new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/** "every Friday", "every other Friday", "every 30 days". */
export function cadence(start: number, ms: number): string {
  const f = frequencyOf(ms);
  if (f === "weekly") return `every ${weekday(start)}`;
  if (f === "biweekly") return `every other ${weekday(start)}`;
  if (f === "monthly") return "every 30 days";
  return `every ${Math.round(ms / DAY)} days`;
}

/** The next time pay lands after `now` (a period's pay lands at its end). */
export function nextPayday(start: number, ms: number, now = Date.now(), end?: number): number | null {
  const t = now < start ? start + ms : start + (Math.floor((now - start) / ms) + 1) * ms;
  return end !== undefined && t > end ? null : t;
}

/** Midnight local time on the given yyyy-mm-dd. */
export const dayStart = (yyyyMmDd: string) => new Date(`${yyyyMmDd}T00:00:00`).getTime();
export const today = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
};
