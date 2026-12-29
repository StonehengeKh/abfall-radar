import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { activePolicy } from './agenda';
import { calendarRelease } from './calendar-release';
import { householdCode } from './household';
import {
  continuousThrough,
  dayStart,
  eligibility,
  inWindow,
  localDay,
  nextCheck,
  retryDeadline,
  scheduleResult,
  shiftDay,
  shortHorizon,
} from './policy';
import { registration } from './registration';
import { checked } from './retrieval';
import { fingerprint } from './store';

const { policy } = registration;
const iso = (n: number) => new Date(n).toISOString();
describe('publication opportunities', () => {
  it('pins both reviewed release serials to the complete declarations', () => {
    const calendars = registration.areas.map(
      (area) =>
        calendarRelease({ area, mapping: registration.mapping }, undefined).code.fingerprint,
    );
    expect({ [registration.calendarRevision]: fingerprint(calendars) }).toEqual({
      1: '141204822fba58ba287adfc97b219d7e36199595fe3dd1f070e635d3c1b31bf2',
    });
    expect({ [registration.household.revision]: householdCode().fingerprint }).toEqual({
      2: '902093a175a1f5c09490c52e2e88c55a81fce7d77c11f7773ef9d91668c928eb',
    });
  });
  it('leaves room for a missed two-hour opportunity without extending the six-hour TTL', () => {
    const at = '2027-01-03T03:17:00Z';
    const rules = activePolicy({ kind: 'household' }, policy);
    expect(nextCheck(at, 'active', rules, false)).toBe(Date.parse('2027-01-03T04:47:00Z'));
    expect(nextCheck(at, 'active', policy, false)).toBe(Date.parse('2027-01-03T06:17:00Z'));
    const item = checked('rule', 'https://fixture.invalid/', undefined, at, 0, {
      representation: { content: 'x', target: 't', etag: null, modified: null },
      completed: at,
    });
    const check = (minutes: number) =>
      eligibility(item, new Date(Date.parse(at) + minutes * 60000), 'active', rules, false);
    expect(check(89).due).toBe(false);
    expect(check(90).due).toBe(true);
    expect(check(240)).toMatchObject({ due: true, overdue: false });
    expect(check(359).overdue).toBe(false);
    expect(check(360).overdue).toBe(true);
  });
  it('separates active and discovery work at all 372 December slots', () => {
    for (const year of [2028, 2029]) {
      const dates: string[][] = [[], [], []];
      const last = [undefined, undefined, undefined] as (ReturnType<typeof checked> | undefined)[];
      const start = Date.parse(`${year}-11-30T23:17:00Z`);
      for (let slot = 0; slot < 372; slot++) {
        const now = new Date(start + slot * 7200000);
        const stamp = now.toISOString();
        for (const [index, cadence, current] of [
          [0, 'active', activePolicy({ kind: 'household' }, policy)],
          [1, 'active', policy],
          [2, 'discovery', policy],
        ] as const) {
          if (!eligibility(last[index], now, cadence, current, false).due) continue;
          dates[index]?.push(localDay(now, current.timeZone));
          last[index] = checked('test', 'https://fixture.invalid/', last[index], stamp, 0, {
            representation: { content: 'x', target: 't', etag: null, modified: null },
            completed: stamp,
          });
        }
      }
      expect(dates.map((days) => days.length)).toEqual([372, 186, 31]);
      expect(dates[2]).toEqual(Array.from({ length: 31 }, (_, i) => shiftDay(`${year}-12-01`, i)));
    }
  });
  it('counts local days, including 23 and 25 hour days', () => {
    for (const [d, hours] of [
      ['2027-03-28', 23],
      ['2027-10-31', 25],
    ] as const) {
      const start = dayStart(d, policy.timeZone);
      expect(localDay(new Date(start - 1), policy.timeZone)).toBe(shiftDay(d, -1));
      expect(nextCheck(iso(start), 'daily', policy, false) - start).toBe(hours * 3600000);
    }
  });
  it('uses the earliest applicable rule even at year boundaries', () => {
    const next = (date: string, short = false) =>
      localDay(new Date(nextCheck(date, 'discovery', policy, short)), policy.timeZone);
    expect(next('2032-11-29')).toBe('2032-12-01');
    expect(next('2032-12-31')).toBe('2033-01-07');
    expect(next('2032-12-31', true)).toBe('2033-01-01');
    expect(next('2033-01-02', true)).toBe('2033-01-03');
    expect(next('2033-01-04')).toBe('2033-01-11');
    const cross = { ...policy, windows: [{ start: '11-27', end: '01-12' }] };
    expect(
      ['11-26', '11-27', '12-31', '01-01', '01-12', '01-13'].map((md) =>
        inWindow(`2033-${md}`, cross),
      ),
    ).toEqual([false, true, true, true, true, false]);
    expect(inWindow('2033-12-01', { ...policy, windows: [] })).toBe(false);
  });
  it('stops at the first verification gap, irrespective of later coverage', () => {
    const today = '2027-01-01';
    const range = (from: number, to: number) => ({
      from: shiftDay(today, from),
      to: shiftDay(today, to),
    });
    for (const n of [-1, 0, 59, 60, 61]) {
      const end = continuousThrough(today, [range(n + 2, 200), range(-7, n)]);
      expect(shortHorizon(today, end, policy)).toBe(n <= 60);
    }
    expect(continuousThrough(today, [range(3, 80), range(0, 2)])).toBe(range(0, 80).to);
    expect(continuousThrough(today, [])).toBeNull();
  });
  it('ignores a persisted weekly deadline on window entry and retries failed slots with bounded jitter', () => {
    const at = '2030-11-30T15:00:00.000Z';
    const input = ['id', 'https://fixture.invalid/', undefined, at, 604800000] as const;
    const ok = checked(...input, {
      representation: { content: 'x', target: 't', etag: null, modified: null },
      completed: at,
    });
    const now = new Date('2030-12-01T03:17Z');
    expect(eligibility(ok, now, 'discovery', policy, false).due).toBe(true);
    const failure = checked(...input, { failure: 'outage', review: false, observed: null });
    const retry = retryDeadline('86400', now.getTime());
    expect(retry).toBe('2030-12-02T03:17:00.000Z');
    expect(retryDeadline('Mon, 02 Dec 2030 03:17:00 GMT', now.getTime())).toBe(retry);
    expect(retryDeadline('bad', now.getTime())).toBeUndefined();
    for (const [prior, jitter, minutes] of [
      [undefined, 0, 15],
      [undefined, 1, 18],
      [15, 1, 90],
    ] as const) {
      const result = scheduleResult(
        failure,
        { ...failure, failures: prior },
        now,
        'daily',
        policy,
        false,
        () => jitter,
      );
      expect(Date.parse(result.nextDue) - now.getTime()).toBe(minutes * 60000);
    }
  });
  it('limits hosted execution to due-only trusted events and leaves the publisher opt-in', () => {
    const file = readFileSync(
      new URL('../../../../.github/workflows/source-refresh.yml', import.meta.url),
      'utf8',
    );
    for (const guard of [
      "cron: '17 1,3,5,7,9,11,13,15,17,19,21,23 * * *'",
      "vars.SOURCE_REFRESH_ENABLED == 'true'",
      "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)",
      "if: github.event_name == 'schedule' || inputs.publish",
      "if: github.event_name == 'workflow_dispatch' && !inputs.publish",
      '[[ "$ENABLED" != true || "$GITHUB_REF" != "$TRUSTED_REF" ]]',
      'default: false',
      'environment: source-refresh',
      'contents: read',
      'cancel-in-progress: false',
      'pnpm install --frozen-lockfile --ignore-scripts',
      'pnpm sources:check --due',
      'pnpm sources:refresh --due',
    ])
      expect(file).toContain(guard);
    expect(file.match(/uses: [^@]+@[a-f0-9]{40} # v4/g)).toHaveLength(3);
    expect(file.indexOf('[[ "$ENABLED"')).toBeLessThan(file.indexOf('uses:'));
    expect(file).not.toMatch(/pull_request|migration|sources:migrate|--all|--area|--household/i);
    expect(file.match(/secrets\.SOURCE_REFRESH_DATABASE_URL/g)).toHaveLength(1);
  });
});

it.each([1, 2, 4, 8, 24])(
  'can try the next opportunity after %i failures across midnight and restart',
  (n) => {
    const step = 120 * 60000;
    const start = Date.parse('2030-12-01T21:17Z');
    const rules = activePolicy({ kind: 'household' }, policy);
    const failure = checked('rule', 'https://fixture.invalid/', undefined, iso(start), 0, {
      failure: 'outage',
      review: false,
      observed: null,
    });
    let resource = failure;
    let requests = 0;
    for (let i = 0; i < n; i++) {
      const now = new Date(start + i * step);
      expect(eligibility(resource, now, 'active', rules, false).due).toBe(true);
      requests++;
      resource = JSON.parse(
        JSON.stringify(scheduleResult(failure, resource, now, 'active', rules, false, () => 1)),
      );
      expect(eligibility(resource, now, 'active', rules, false).due).toBe(false);
    }
    expect(requests).toBe(n);
    const now = new Date(start + n * step);
    expect(eligibility(resource, now, 'active', rules, false).due).toBe(true);
    const blocked = scheduleResult(
      failure,
      resource,
      now,
      'active',
      rules,
      false,
      () => 1,
      iso(now.getTime() + 3 * step),
    );
    expect(
      eligibility(blocked, new Date(now.getTime() + 2 * step), 'active', rules, false).due,
    ).toBe(false);
    expect(
      eligibility(blocked, new Date(now.getTime() + 3 * step), 'active', rules, false).due,
    ).toBe(true);
  },
);
