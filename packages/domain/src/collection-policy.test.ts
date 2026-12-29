import { describe, expect, it } from 'vitest';
import {
  collapseIdentities,
  coverageViolation,
  eventViolation,
  HouseholdBinSchema,
  isPermittedCollectionMode,
} from './collection-policy';

/**
 * The product's own bounds on what anybody is told to do, independent of what a response declares.
 *
 * Closure review of Phase 3 revision 2, findings 1 and 1b. Every expected value is written out by hand.
 */

const BERLIN = 'Europe/Berlin';

const curbside = (wasteType: string, date = '2026-12-21') => ({
  id: `${wasteType}-${date}`,
  wasteType,
  date,
  collectionMode: 'curbside',
  timing: { kind: 'all_day' },
});

const dropOff = (
  over: Partial<{
    startsAt: string;
    endsAt: string;
    timeZone: string;
    place: string | undefined;
    date: string;
  }> = {},
) => {
  const { startsAt, endsAt, timeZone, place, date } = {
    startsAt: '2026-12-21T09:00:00Z',
    endsAt: '2026-12-21T11:00:00Z',
    timeZone: BERLIN,
    place: 'Markt',
    date: '2026-12-21',
    ...over,
  };

  return {
    id: 'drop-off',
    wasteType: 'hazardous',
    date,
    collectionMode: 'mobile_drop_off',
    timing: { kind: 'time_window', startsAt, endsAt, timeZone },
    ...(place === undefined ? {} : { location: { name: place } }),
  };
};

describe('the product policy bounds every declaration', () => {
  it.each([
    ['hazardous', 'curbside', false],
    ['small_electronics', 'curbside', false],
    ['hazardous', 'mobile_drop_off', true],
    ['small_electronics', 'mobile_drop_off', true],
    ['paper', 'curbside', true],
    ['bio', 'curbside', true],
    ['residual', 'curbside', true],
    ['paper', 'mobile_drop_off', true],
    ['unknown', 'curbside', false],
    ['paper', 'helicopter', false],
  ])('%s by %s: permitted %s', (wasteType, mode, permitted) => {
    expect(isPermittedCollectionMode(wasteType, mode)).toBe(permitted);
  });

  it('names only residual and bio as household bins', () => {
    expect(HouseholdBinSchema.options).toEqual(['residual', 'bio']);
  });
});

describe('one event is judged by itself', () => {
  it('refuses a curbside hazardous or electronics instruction', () => {
    expect(eventViolation(curbside('hazardous'), BERLIN)).toBe('mode-not-permitted');
    expect(eventViolation(curbside('small_electronics'), BERLIN)).toBe('mode-not-permitted');
    expect(eventViolation(curbside('paper'), BERLIN)).toBeUndefined();
  });

  it.each([
    ['an ordinary window', {}, undefined],
    ['equal ends', { endsAt: '2026-12-21T09:00:00Z' }, undefined],
    [
      'an overnight window',
      { startsAt: '2026-12-21T21:00:00Z', endsAt: '2026-12-22T00:30:00Z' },
      undefined,
    ],
    [
      'an inversion below a millisecond',
      { startsAt: '2026-12-21T09:00:00.0002Z', endsAt: '2026-12-21T09:00:00.0001Z' },
      'window-order',
    ],
    ['another zone', { timeZone: 'America/New_York' }, 'window-zone'],
    [
      'a window on 24 December',
      { startsAt: '2026-12-24T09:00:00Z', endsAt: '2026-12-24T11:00:00Z' },
      'window-date',
    ],
    // 23:30 UTC on 20 December is 00:30 on 21 December in Berlin: the source-local date, not the UTC one, decides.
    [
      'a start just after Berlin midnight',
      { startsAt: '2026-12-20T23:30:00Z', endsAt: '2026-12-21T01:00:00Z' },
      undefined,
    ],
    [
      'a start just before Berlin midnight',
      { startsAt: '2026-12-20T22:30:00Z', endsAt: '2026-12-21T01:00:00Z' },
      'window-date',
    ],
    ['no place', { place: undefined }, 'place'],
    ['a blank place', { place: '' }, 'place'],
    ['an untrimmed place', { place: ' Markt' }, 'place'],
  ] as const)('a drop-off with %s', (_case, over, expected) => {
    expect(eventViolation(dropOff(over), BERLIN)).toBe(expected);
  });

  it('refuses timing that does not belong to the mode', () => {
    expect(eventViolation({ ...curbside('paper'), location: { name: 'Markt' } }, BERLIN)).toBe(
      'timing-mismatch',
    );
    expect(eventViolation({ ...dropOff(), timing: { kind: 'all_day' } }, BERLIN)).toBe(
      'timing-mismatch',
    );
  });
});

describe('one identity, one record', () => {
  it('collapses exact repetitions, whatever their member order', () => {
    const paper = curbside('paper');
    const reordered = {
      timing: { kind: 'all_day' },
      collectionMode: 'curbside',
      date: paper.date,
      wasteType: 'paper',
      id: paper.id,
    };

    expect(collapseIdentities([paper, reordered, curbside('bio')])).toEqual({
      ok: true,
      events: [paper, curbside('bio')],
    });
  });

  it('refuses two records of one identity that disagree, in either order', () => {
    const here = dropOff();
    const there = dropOff({ place: 'Opposite' });

    expect(collapseIdentities([here, there])).toEqual({ ok: false, conflicting: ['drop-off'] });
    expect(collapseIdentities([there, here])).toEqual({ ok: false, conflicting: ['drop-off'] });
  });
});

describe('a declaration and its events', () => {
  const declared = {
    wasteTypes: ['paper', 'hazardous'],
    collectionModes: [
      { wasteType: 'paper', modes: ['curbside'] },
      { wasteType: 'hazardous', modes: ['mobile_drop_off'] },
    ],
  };

  it('accepts events inside both bounds', () => {
    expect(coverageViolation(declared, [curbside('paper'), dropOff()])).toBeUndefined();
  });

  it('refuses a declaration that authorizes curbside hazardous waste for itself', () => {
    expect(
      coverageViolation(
        {
          ...declared,
          collectionModes: [
            declared.collectionModes[0] ?? { wasteType: '', modes: [] },
            { wasteType: 'hazardous', modes: ['curbside'] },
          ],
        },
        [curbside('paper')],
      ),
    ).toBe('declaration-not-permitted');
  });

  it.each([
    ['a repeated category', { ...declared, wasteTypes: ['paper', 'paper'] }],
    ['modes out of order', { ...declared, collectionModes: declared.collectionModes.toReversed() }],
    [
      'a missing declaration',
      { ...declared, collectionModes: declared.collectionModes.slice(0, 1) },
    ],
    [
      'a repeated mode',
      {
        ...declared,
        collectionModes: [
          { wasteType: 'paper', modes: ['curbside', 'curbside'] },
          ...declared.collectionModes.slice(1),
        ],
      },
    ],
  ])('refuses %s', (_case, coverage) => {
    expect(coverageViolation(coverage, [])).toBe('declaration-shape');
  });

  it('refuses an event outside its own declaration', () => {
    expect(coverageViolation(declared, [curbside('bio')])).toBe('undeclared-type');
    expect(
      coverageViolation(declared, [{ ...curbside('paper'), collectionMode: 'mobile_drop_off' }]),
    ).toBe('undeclared-mode');
  });
});
