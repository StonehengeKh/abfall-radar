import { z } from 'zod';
import { calendarDateIn, compareTimestamps } from './timestamp';
import { type WasteType, WasteTypeSchema } from './waste';

/**
 * What the product itself is willing to tell somebody to do with a category, whatever a source declares.
 *
 * A schedule response declares how its source collects each category (`collectionModes`), and that declaration is
 * useful: it narrows what a well-behaved source can send. It cannot also be the authority that makes an event safe to
 * act on, because it arrives in the same response as the event — a corrupted or hostile response that relabels a
 * paper collection as hazardous waste can rewrite the declaration next to it just as easily. So two independent
 * bounds apply to every event before it is served, stored, shown or turned into a notification:
 *
 * - **the declaration narrows:** the event's mode is one its own source declares for its category;
 * - **the policy bounds:** the event's mode is one this product permits for the category at all.
 *
 * Neither can widen the other. The policy is deliberately small: the only categories it constrains are the ones a
 * household must never be told to put outside (`hazardous`, `small_electronics`), which are accepted only at a staffed
 * drop-off. Everything else may arrive either way.
 */

export type CollectionMode = 'curbside' | 'mobile_drop_off';

const EITHER: readonly CollectionMode[] = ['curbside', 'mobile_drop_off'];
const DROP_OFF_ONLY: readonly CollectionMode[] = ['mobile_drop_off'];

export const PERMITTED_COLLECTION_MODES: Readonly<Record<WasteType, readonly CollectionMode[]>> = {
  residual: EITHER,
  bio: EITHER,
  paper: EITHER,
  yellow_bag: EITHER,
  green_waste: EITHER,
  christmas_tree: EITHER,
  hazardous: DROP_OFF_ONLY,
  small_electronics: DROP_OFF_ONLY,
};

/** Whether the product permits telling somebody to handle `wasteType` by `mode`. Unknown values are never permitted. */
export const isPermittedCollectionMode = (wasteType: string, mode: string): boolean => {
  const parsed = WasteTypeSchema.safeParse(wasteType);

  return (
    parsed.success &&
    PERMITTED_COLLECTION_MODES[parsed.data].some((permitted) => permitted === mode)
  );
};

/**
 * The bins a household puts out on a calculated day: the only categories a household rule may name.
 *
 * A household calculation is always turned into a curbside instruction ("put it out tonight"), so a rule naming any
 * other category would be an instruction this product has no basis for — and for a drop-off-only category, a
 * dangerous one.
 */
export const HouseholdBinSchema = z.enum(['residual', 'bio']);

export type HouseholdBin = z.infer<typeof HouseholdBinSchema>;

/** The parts of a collection that decide what somebody is told to do, in the transport and worker vocabulary. */
export interface ActionableEvent {
  readonly id: string;
  readonly wasteType: string;
  readonly date: string;
  readonly collectionMode: string;
  readonly timing: {
    readonly kind: string;
    readonly startsAt?: string;
    readonly endsAt?: string;
    readonly timeZone?: string;
  };
  readonly location?: { readonly name: string };
}

export type EventViolation =
  /** The product does not permit this mode for this category, whatever the source declares. */
  | 'mode-not-permitted'
  /** The timing or place does not belong to the mode: a curbside window, or a drop-off without a window or place. */
  | 'timing-mismatch'
  /** The window closes before it opens, compared at full precision. Equal ends are an instant, and allowed. */
  | 'window-order'
  /** The window is stated in another zone than the source publishes in. */
  | 'window-zone'
  /** The window starts on another source-local day than the date the event claims. */
  | 'window-date'
  /** The place is missing, blank or untrimmed. */
  | 'place';

/**
 * Why acting on this one event would mislead, or `undefined` when it is safe to act on.
 *
 * Checked per event, on the event object itself — never through an identity looked up elsewhere — so another record
 * that reuses an approved identity cannot carry an unapproved action through. An overnight window is legitimate: only
 * its start decides the date.
 */
export const eventViolation = (
  event: ActionableEvent,
  sourceTimeZone: string,
): EventViolation | undefined => {
  if (!isPermittedCollectionMode(event.wasteType, event.collectionMode)) {
    return 'mode-not-permitted';
  }

  const { timing } = event;

  if (event.collectionMode === 'curbside') {
    return timing.kind === 'all_day' && event.location === undefined
      ? undefined
      : 'timing-mismatch';
  }

  if (
    timing.kind !== 'time_window' ||
    timing.startsAt === undefined ||
    timing.endsAt === undefined ||
    timing.timeZone === undefined
  ) {
    return 'timing-mismatch';
  }

  const order = compareTimestamps(timing.startsAt, timing.endsAt);

  if (!order.ok || order.order === 1) {
    return 'window-order';
  }

  if (timing.timeZone !== sourceTimeZone) {
    return 'window-zone';
  }

  if (calendarDateIn(sourceTimeZone, new Date(timing.startsAt)) !== event.date) {
    return 'window-date';
  }

  const place = event.location?.name;

  return place === undefined || place.length === 0 || place !== place.trim() ? 'place' : undefined;
};

/** A canonical serialization, so two records compare by everything they say and not by member order. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, member: unknown) =>
    member !== null && typeof member === 'object' && !Array.isArray(member)
      ? Object.fromEntries(
          Object.entries(member).toSorted(([left], [right]) =>
            left < right ? -1 : left > right ? 1 : 0,
          ),
        )
      : member,
  );

/** Whether two records say exactly the same thing. */
export const sameRecord = (left: unknown, right: unknown): boolean =>
  canonical(left) === canonical(right);

export type IdentityCheck<T> =
  | { readonly ok: true; readonly events: readonly T[] }
  | { readonly ok: false; readonly conflicting: readonly string[] };

/**
 * One record per identity: exact repetitions collapse into their first occurrence; two records of one identity that
 * disagree in anything are a contradiction, reported rather than settled by array order.
 */
export const collapseIdentities = <T extends { readonly id: string }>(
  events: readonly T[],
): IdentityCheck<T> => {
  const first = new Map<string, T>();
  const conflicting = new Set<string>();

  for (const event of events) {
    const seen = first.get(event.id);

    if (seen === undefined) {
      first.set(event.id, event);
    } else if (!sameRecord(seen, event)) {
      conflicting.add(event.id);
    }
  }

  return conflicting.size > 0
    ? { ok: false, conflicting: [...conflicting].toSorted() }
    : { ok: true, events: [...first.values()] };
};

export interface DeclaredCoverage {
  readonly wasteTypes: readonly string[];
  readonly collectionModes: readonly {
    readonly wasteType: string;
    readonly modes: readonly string[];
  }[];
}

export type CoverageViolation =
  /** The declaration is not one entry per declared category, without repetition, in the order of `wasteTypes`. */
  | 'declaration-shape'
  /** The declaration claims a mode the product does not permit for the category. */
  | 'declaration-not-permitted'
  /** An event's category is not one the source declares. */
  | 'undeclared-type'
  /** An event's mode is not one its own source declares for its category. */
  | 'undeclared-mode';

/** Whether a declaration and the events it accompanies agree, and stay inside the product's policy. */
export const coverageViolation = (
  coverage: DeclaredCoverage,
  events: readonly Pick<ActionableEvent, 'wasteType' | 'collectionMode'>[],
): CoverageViolation | undefined => {
  const { wasteTypes, collectionModes } = coverage;

  if (
    new Set(wasteTypes).size !== wasteTypes.length ||
    collectionModes.length !== wasteTypes.length ||
    collectionModes.some(
      (entry, index) =>
        entry.wasteType !== wasteTypes[index] ||
        entry.modes.length === 0 ||
        new Set(entry.modes).size !== entry.modes.length,
    )
  ) {
    return 'declaration-shape';
  }

  if (
    collectionModes.some((entry) =>
      entry.modes.some((mode) => !isPermittedCollectionMode(entry.wasteType, mode)),
    )
  ) {
    return 'declaration-not-permitted';
  }

  for (const event of events) {
    const declared = collectionModes.find((entry) => entry.wasteType === event.wasteType);

    if (declared === undefined) {
      return 'undeclared-type';
    }

    if (!declared.modes.includes(event.collectionMode)) {
      return 'undeclared-mode';
    }
  }

  return undefined;
};
