// Working days for the grace period after a paid period ends (D-153, plan §3.10). Pure date arithmetic on
// YYYY-MM-DD strings (Addis Ababa calendar dates), no time zones involved.

const DAY_MS = 86_400_000;

function parse(d: string): number {
  const [y, m, day] = d.split('-').map(Number);
  return Date.UTC(y!, m! - 1, day!);
}

export function addDays(d: string, n: number): string {
  return new Date(parse(d) + n * DAY_MS).toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday. */
function weekday(d: string): number {
  return new Date(parse(d)).getUTCDay();
}

/**
 * The date of the n-th working day, counting `start` itself when it is a working day. A working day is neither the
 * weekly rest day nor a listed public holiday. n = 0 gives the day before `start` (no grace at all).
 */
export function nthWorkingDay(start: string, n: number, restDay: number, holidays: ReadonlySet<string>): string {
  if (n <= 0) return addDays(start, -1);
  let d = start;
  let count = 0;
  for (let i = 0; i < 3700; i++) {
    if (weekday(d) !== restDay && !holidays.has(d)) {
      count += 1;
      if (count === n) return d;
    }
    d = addDays(d, 1);
  }
  throw new Error('No working day found within ten years: check the holiday list.');
}
