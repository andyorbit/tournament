import { zonedToUtc } from '../../shared/engine/time';

export const tzDefault = 'Europe/London';
let userTz = tzDefault;
export const setUserTz = (tz: string) => (userTz = tz || tzDefault);
export const getUserTz = () => userTz;

export function fmtDate(iso: string | null | undefined, opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' }) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-GB', { timeZone: userTz, ...opts });
}
export function fmtTime(iso: string | null | undefined) {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('en-GB', { timeZone: userTz, hour: '2-digit', minute: '2-digit' });
}
export function fmtDateTime(iso: string | null | undefined) {
  if (!iso) return 'Not scheduled';
  return `${fmtDate(iso)} · ${fmtTime(iso)}`;
}
export function tzAbbr() {
  return new Intl.DateTimeFormat('en-GB', { timeZone: userTz, timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value ?? '';
}
export function relTime(iso: string) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return fmtDate(iso, { day: 'numeric', month: 'short', year: 'numeric' });
}
export function bytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}
/** ISO (UTC) -> value for <input type="datetime-local"> in the user's zone. */
export function toLocalInput(iso: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: userTz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
/** Value from <input type="datetime-local">, interpreted in the user's zone -> UTC ISO. */
export function fromLocalInput(v: string): string | null {
  if (!v) return null;
  const [date, time] = v.split('T');
  return zonedToUtc(date, time.slice(0, 5), userTz).toISOString();
}
export const outcomeLabel: Record<string, string> = {
  a_win: 'Win',
  b_win: 'Win',
  draw: 'Draw',
  a_forfeit_win: 'Forfeit',
  b_forfeit_win: 'Forfeit',
  abandoned: 'Abandoned',
};
