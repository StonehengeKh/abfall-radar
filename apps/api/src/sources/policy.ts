import type { DateRange } from '@abfall-radar/data-providers';
import { FRESH_TTL_MS } from '@abfall-radar/data-providers/node';
import type { Resource } from './store';

export interface RefreshPolicy {
  timeZone: string;
  discoveryDays: number;
  nearDays: number;
  windows: readonly { start: string; end: string }[];
  // Allow for runner startup and a late slot before the actual six-hour expiry.
  refreshMs: number;
  // Hard-expiry attestations have no stale fallback. Allow startup skew.
  householdRefreshMs?: number;
  admissionMs?: number;
  // Bound our own delay below a trigger interval. Origin deadlines still win.
  retryCapMs?: number;
}

const dayMs = 86400000;
const formatters = new Map<string, Intl.DateTimeFormat>();
export const localDay = (instant: Date, timeZone: string) => {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('sv-SE', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter.format(instant);
};
export const shiftDay = (date: string, days: number) =>
  new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10);

// The first instant of the requested civil day. Do not assume a fixed UTC
// offset, a 24-hour day, or even that local midnight exists.
const starts = new Map<string, number>();
export const dayStart = (day: string, zone: string) => {
  const key = zone + day;
  const known = starts.get(key);
  if (known !== undefined) return known;
  let lo = Date.parse(day) - dayMs,
    hi = lo + 2 * dayMs;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (localDay(new Date(mid), zone) < day) lo = mid + 1;
    else hi = mid;
  }
  if (starts.size >= 128) starts.clear();
  starts.set(key, lo);
  return lo;
};
export const inWindow = (day: string, policy: RefreshPolicy) => {
  const md = day.slice(5);
  return policy.windows.some(({ start, end }) =>
    start <= end ? start <= md && md <= end : md >= start || md <= end,
  );
};

export const continuousThrough = (today: string, ranges: readonly DateRange[]) => {
  let day = today;
  for (const { from, to } of ranges.toSorted((a, b) => a.from.localeCompare(b.from))) {
    if (from > day) break;
    if (to >= day) day = shiftDay(to, 1);
  }
  return day === today ? null : shiftDay(day, -1);
};

export const shortHorizon = (today: string, through: string | null, policy: RefreshPolicy) =>
  through === null || through <= shiftDay(today, policy.nearDays);

export type Cadence = 'discovery' | 'daily' | 'active';
export const nextCheck = (
  success: string,
  cadence: Cadence,
  policy: RefreshPolicy,
  short: boolean,
) => {
  const verified = Date.parse(success);
  if (cadence === 'active') return verified + Math.min(policy.refreshMs, FRESH_TTL_MS);
  const date = localDay(new Date(success), policy.timeZone);
  const interval = cadence === 'daily' || short ? 1 : policy.discoveryDays;
  for (let n = 1; n < interval; n++) {
    const day = shiftDay(date, n);
    if (inWindow(day, policy)) return dayStart(day, policy.timeZone);
  }
  return dayStart(shiftDay(date, interval), policy.timeZone);
};

export const eligibility = (
  item: Resource | undefined,
  now: Date,
  cadence: Cadence,
  policy: RefreshPolicy,
  short: boolean,
) => {
  const checked = item?.accepted?.checkedAt;
  const nominal = checked ? nextCheck(checked, cadence, policy, short) : now.getTime();
  const retry =
    item?.retryAt ??
    (item?.status === 'failed' || item?.status === 'review' ? item.nextDue : undefined);
  const next = retry ? Date.parse(retry) : nominal;
  return {
    due: now.getTime() >= next,
    nextDue: new Date(next).toISOString(),
    overdue:
      !checked ||
      (cadence === 'active'
        ? now.getTime() >= Date.parse(checked) + FRESH_TTL_MS
        : localDay(now, policy.timeZone) > localDay(new Date(nominal), policy.timeZone)),
  };
};

export const retryDeadline = (value: string | null, now: number) => {
  if (!value) return undefined;
  const t = /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value);
  return t > now && t < 8640000000000000 ? new Date(t).toISOString() : undefined;
};

export const scheduleResult = (
  item: Resource,
  previous: Resource | undefined,
  now: Date,
  cadence: Cadence,
  policy: RefreshPolicy,
  short: boolean,
  random: () => number,
  retryAfter?: string,
) => {
  if (item.status === 'failed' || item.status === 'review') {
    const failures = Math.min(16, (previous?.failures ?? 0) + 1);
    const delay = Math.min(
      policy.retryCapMs ?? 4 * 3600000,
      15 * 60000 * 2 ** (failures - 1) * (1 + random() * 0.2),
    );
    const deadline = new Date(
      Math.max(now.getTime() + Math.round(delay), retryAfter ? Date.parse(retryAfter) : 0),
    ).toISOString();
    return {
      ...item,
      failures,
      retryAt: deadline,
      ...(retryAfter ? { retryAfter } : {}),
      nextDue: deadline,
    };
  }
  if (!item.accepted) throw Error('Missing accepted representation.');
  return {
    ...item,
    nextDue: new Date(nextCheck(item.accepted.checkedAt, cadence, policy, short)).toISOString(),
  };
};
