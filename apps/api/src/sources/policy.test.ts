import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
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
      1: 'f5eccb92ee264f8f4f35320bb7ff15b6dee3de27f57c7d124d91dc253cebaec5',
    });
  });
  it('leaves room for the next four-hour opportunity without extending the six-hour TTL', () => {
    const at = '2027-01-03T03:17:00Z';
    expect(nextCheck(at, 'active', policy, false)).toBe(Date.parse('2027-01-03T05:17:00Z'));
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
      [15, 1, 240],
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
      "cron: '17 3,7,11,15,19,23 * * *'",
      "vars.SOURCE_REFRESH_ENABLED == 'true'",
      "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)",
      "if: github.event_name == 'schedule' || inputs.publish",
      "if: github.event_name == 'workflow_dispatch' && !inputs.publish",
      'default: false',
      'environment: source-refresh',
      'contents: read',
      'cancel-in-progress: false',
      'pnpm install --frozen-lockfile',
      'pnpm sources:check --due',
      'pnpm sources:refresh --due',
    ])
      expect(file).toContain(guard);
    expect(file).not.toMatch(/pull_request|migration|sources:migrate|--all|--area|--household/i);
    expect(file.match(/secrets\.SOURCE_REFRESH_DATABASE_URL/g)).toHaveLength(1);
  });
});
