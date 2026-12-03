/** Time-zone helpers built on Intl (no tz database bundled). All stored times are UTC ISO strings. */

function partsIn(date: Date, tz: string) {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
  });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return {
    y: +p.year,
    mo: +p.month,
    d: +p.day,
    h: +p.hour,
    mi: +p.minute,
    s: +p.second,
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday),
  };
}

/** Offset (minutes) of `tz` from UTC at instant `date`. */
export function tzOffsetMinutes(date: Date, tz: string): number {
  const p = partsIn(date, tz);
  const asUtc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
  return Math.round((asUtc - date.getTime()) / 60000);
}

/**
 * Convert a wall-clock time in `tz` to a UTC Date. For times in a DST gap the result is
 * moved forward by the gap; for ambiguous (repeated) times the earlier instant is used.
 */
export function zonedToUtc(dateYmd: string, timeHm: string, tz: string): Date {
  const [y, mo, d] = dateYmd.split('-').map(Number);
  const [h, mi] = timeHm.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const off1 = tzOffsetMinutes(new Date(guess), tz);
  let t = guess - off1 * 60000;
  const off2 = tzOffsetMinutes(new Date(t), tz);
  if (off2 !== off1) {
    const t2 = guess - off2 * 60000;
    // pick the candidate that maps back to the requested wall time, preferring the earlier
    const back = partsIn(new Date(t2), tz);
    t = back.h === h && back.mi === mi ? Math.min(t, t2) : Math.max(t, t2);
  }
  return new Date(t);
}

export function localParts(date: Date, tz: string) {
  return partsIn(date, tz);
}

export function ymd(date: Date, tz: string): string {
  const p = partsIn(date, tz);
  return `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

export function addDaysYmd(dateYmd: string, days: number): string {
  const [y, m, d] = dateYmd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

export function weekdayOfYmd(dateYmd: string): number {
  const [y, m, d] = dateYmd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Is local time (HH:MM in tz) inside [start, end) where the window may wrap midnight? */
export function inWindow(date: Date, tz: string, start: string, end: string): boolean {
  const p = partsIn(date, tz);
  const cur = p.h * 60 + p.mi;
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  const s = sh * 60 + sm;
  const e = eh * 60 + em;
  return s <= e ? cur >= s && cur < e : cur >= s || cur < e;
}

export interface ScheduleInput {
  rounds: { round: number; matchIds: string[] }[];
  fromYmd: string;
  weekdays: number[]; // 0..6 playing days
  start: string; // HH:MM local
  end: string;
  timezone: string;
  slotMinutes: number; // expected max duration + break
  concurrency: number;
}

export interface Suggestion {
  matchId: string;
  at: string; // UTC ISO
  assumptions: string;
}

/**
 * Suggest fixture times: each round occupies one slot; slots are packed into the evening
 * window on playing days. Rounds never exceed concurrency, so nobody is double-booked.
 */
export function suggestSchedule(inp: ScheduleInput): Suggestion[] {
  if (!inp.weekdays.length) throw new Error('Choose at least one playing day');
  const [sh, sm] = inp.start.split(':').map(Number);
  const [eh, em] = inp.end.split(':').map(Number);
  let windowMin = eh * 60 + em - (sh * 60 + sm);
  if (windowMin <= 0) windowMin += 24 * 60;
  const slotsPerDay = Math.max(1, Math.floor(windowMin / inp.slotMinutes));
  const out: Suggestion[] = [];
  let day = inp.fromYmd;
  let slot = 0;
  const nextDay = () => {
    do day = addDaysYmd(day, 1);
    while (!inp.weekdays.includes(weekdayOfYmd(day)));
    slot = 0;
  };
  if (!inp.weekdays.includes(weekdayOfYmd(day))) nextDay();
  for (const r of inp.rounds) {
    for (let i = 0; i < r.matchIds.length; i += inp.concurrency) {
      if (slot >= slotsPerDay) nextDay();
      const startMin = sh * 60 + sm + slot * inp.slotMinutes;
      const hh = String(Math.floor(startMin / 60) % 24).padStart(2, '0');
      const mm = String(startMin % 60).padStart(2, '0');
      const dayFor = startMin >= 24 * 60 ? addDaysYmd(day, 1) : day;
      const at = zonedToUtc(dayFor, `${hh}:${mm}`, inp.timezone).toISOString();
      for (const id of r.matchIds.slice(i, i + inp.concurrency)) {
        out.push({
          matchId: id,
          at,
          assumptions: `Round ${r.round}; ${inp.start}–${inp.end} ${inp.timezone}; ${inp.slotMinutes}-min slots (max game + break); up to ${inp.concurrency} simultaneous matches`,
        });
      }
      slot++;
    }
  }
  return out;
}
