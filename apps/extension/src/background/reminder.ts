import {
  type CollectionEvent,
  collapseIdentities,
  eligibleHousehold,
  eventViolation,
  HouseholdBinSchema,
  isPermittedCollectionMode,
  wasteLabels,
} from '@abfall-radar/domain';
import {
  compareEvents,
  formatCollectionWindow,
  householdCollectionsIn,
  toCollectionEvent,
} from '@abfall-radar/schedule-format';
import { tryToDomainCollectionEvents } from '@/src/adapters/collection-event';
import type { Gateway } from '@/src/background/gateway';
import { consoleGatewayLogger, type GatewayLogger } from '@/src/background/logger';
import {
  type CollectionEventPayload,
  declaresCollectionMode,
  type GatewayFailure,
  type ScheduleProvenance,
} from '@/src/messaging/contract';
import type { SourceCalendar } from '@/src/schedule/capability';
import { isAvailable, type SourceWindow, toSourceCalendar } from '@/src/schedule/capability';
import {
  addCalendarDays,
  deriveLocalDate,
  deriveTargetRange,
  isWithinRange,
} from '@/src/schedule/schedule-range';
import {
  acceptReminder,
  forgetAcceptedReminder,
  recordReminderShown,
  toReminderKey,
  wasReminderShown,
} from '@/src/storage/reminder-state';
import { holdingCache } from '@/src/storage/schedule-cache';
import type { AppSettings, ServiceAreaSelection } from '@/src/storage/settings';
import {
  decideWithSettings,
  invalidateSelectionIfMatches,
} from '@/src/storage/settings-repository';
import {
  currentWithdrawalEpoch,
  withdrawalStatus,
  withdrawnSince,
} from '@/src/storage/withdrawal-epoch';
import { armRecovery, type Recovery, retryDelay } from './reminder-recovery';

/**
 * The collection reminder.
 *
 * Keeps its alarm name, its schedule, and its behavior. Only its data source changed: it reads settings
 * through the repository and the schedule through the worker gateway, and it never reads a provider
 * directly.
 *
 * A notification is unprompted and tells someone to act, so the rules here are stricter than for the
 * popup:
 *
 * - with no selection, nothing is shown, because there is nothing trustworthy to remind anyone about;
 * - only events **inside the safe display range** are considered, and the absence of an event outside it is
 *   never read as nothing being scheduled;
 * - a reminder derived from demo data would be the most damaging possible form of presenting sample data
 *   as official, which is why the extension no longer reads a demo provider at all.
 *
 * It does **not** depend on the popup having been opened. The cache is a fast path, not a prerequisite: when
 * nothing cached covers the day being reminded about — nothing stored, expired, evicted as inconsistent, or
 * simply served for an earlier window — this fetches a schedule itself through the same gateway the popup
 * uses. Every request, every validation, every cache write and every failure translation happens in that
 * gateway; the only thing added here is the order to ask in, and the rule that a provider is confirmed before
 * anything provider-specific is requested.
 */

export const REMINDER_ALARM = 'abfall-radar-reminder';

export const getNextReminderTimestamp = (time: string, referenceDate = new Date()): number => {
  const [hour = 18, minute = 0] = time.split(':').map(Number);
  const nextReminder = new Date(referenceDate);

  nextReminder.setHours(hour, minute, 0, 0);

  if (nextReminder.getTime() <= referenceDate.getTime()) {
    nextReminder.setDate(nextReminder.getDate() + 1);
  }

  return nextReminder.getTime();
};

export interface ReminderDependencies {
  readonly gateway: Gateway;
  readonly waitForRetry?: (ms: number) => Promise<void>;
  readonly now?: () => Date;
  readonly logger?: GatewayLogger;
}

/**
 * Brings the reminder alarm into line with the settings. The **one** place its lifecycle is decided.
 *
 * Every path that can change whether a reminder is possible ends here: installation and startup, settings
 * hydration and migration, every successful settings mutation (through the repository watcher), authoritative
 * invalidation of the selection, and the alarm callback itself once it has fired. Deciding it in one function is
 * what makes "there is an alarm exactly when a reminder could be produced" true rather than a property each call
 * site has to remember.
 *
 * It **clears first, unconditionally**, and only then decides whether to create. That is what keeps it idempotent:
 * calling it twice cannot leave two alarms, and every ineligible case ends with no alarm rather than with whatever
 * was scheduled before.
 *
 * Two things make a reminder impossible, and both now clear the alarm:
 *
 * - reminders switched off, which is the person's own instruction;
 * - **no selection**, which was the gap. An alarm was created from `remindersEnabled` alone, so a fresh install, an
 *   unknown legacy district migrated to no selection, and an area withdrawn by an authoritative response all left
 *   a recurring alarm firing against nothing. Each firing woke the service worker, read the settings, found no
 *   selection and returned — work with no possible outcome, repeating for as long as the extension was installed.
 */
export const scheduleNextReminder = async (settings?: AppSettings): Promise<void> => {
  if (settings === undefined) {
    const state = await decideWithSettings((value) => value);
    if (!state) {
      // Do not clear an existing alarm or schedule from defaults on a failed read.
      consoleGatewayLogger.warn('AbfallRadar could not read reminder settings', {
        operation: 'scheduleNextReminder',
      });
      return;
    }

    if (state.status === 'unsupported_version') {
      /**
       * No alarm is scheduled from defaults a newer build did not choose. The existing alarm is cleared first, so
       * a reminder scheduled by the newer build does not keep firing against settings this build cannot read.
       */
      await browser.alarms.clear(REMINDER_ALARM);

      return;
    }

    return scheduleNextReminder(state.settings);
  }

  const currentSettings = settings;

  await browser.alarms.clear(REMINDER_ALARM);

  if (!currentSettings.remindersEnabled) {
    return;
  }

  if (currentSettings.selection === null) {
    // Nothing to remind about, so nothing to wake up for. `showReminder` already refuses to notify without a
    // selection; this is what stops the alarm existing in the first place.
    return;
  }

  await browser.alarms.create(REMINDER_ALARM, {
    when: getNextReminderTimestamp(currentSettings.reminderTime),
  });
};

/**
 * A schedule reduced to the three things deciding a reminder: whose zone it is in, what period it can speak
 * for, and what it holds.
 *
 * One shape for both sources, so the selection rules below are written once. The cache and a live response
 * disagree only about *which* field states the safe period — a restored entry carries an intersection, a live
 * response was served for exactly the range requested — and mapping that here is the whole difference.
 */
interface ReminderSchedule {
  readonly provenance: ScheduleProvenance;
  /** The period this schedule may be read as complete. Nothing outside it means anything. */
  readonly displayRange: SourceWindow;
  readonly events: readonly CollectionEventPayload[];
}

/**
 * Whether a schedule can answer for the day being reminded about, and which collection is due.
 *
 * `null` covers three different situations that must all be silent: the day lies outside what this schedule
 * covers, no collection falls on it, or the one that does is a waste type the person asked not to see. Only
 * the first is a reason to look further — and the caller distinguishes them by asking again with a refreshed
 * schedule rather than by being told which it was.
 */
const dueCollections = (
  schedule: ReminderSchedule,
  settings: AppSettings,
  /**
   * The day being reminded about, derived once per run by the caller in the zone the **source** publishes in, so the
   * official and the calculated collections are about the same day (closure review of revision 3, finding F).
   */
  reminderDate: string,
): readonly CollectionEvent[] => {
  // The day itself has to be inside what this schedule covers. Outside it there is no data, so an absence of
  // events there says nothing at all and must never be read as nothing being scheduled.
  if (!isWithinRange(reminderDate, schedule.displayRange)) {
    return [];
  }

  /**
   * The last boundary before an instruction is formed, applied to **each event object itself** before anything is
   * grouped (closure review of revision 2, findings 1 and 1b).
   *
   * Every boundary before this one already refuses what is checked here — the HTTP client, the gateway's mapping, the
   * stored entry's schema — and this one exists because a reminder is the one surface that tells somebody to act. An
   * event is kept only when it stays inside its own declaration **and** the product's policy, and, for a drop-off,
   * when its window lies on the day it claims, in the source's zone, at a named place. Revision 2 approved identities
   * here and then kept any event carrying an approved one, so a second record reusing a paper collection's identity
   * could carry a curbside hazardous instruction through; nothing is looked up by identity now.
   *
   * One identity is one collection: an exact repetition is one, and two records of one identity that disagree say
   * nothing reliable about that collection, so neither is used — while every other collection that morning still is.
   */
  const timeZone = schedule.provenance.timeZone;
  // Contradictions are found across **every** record, before anything is judged safe: a record dropped as unsafe
  // still says its identity is not what the other record claims.
  const identities = collapseIdentities(schedule.events);
  const conflicting = new Set(identities.ok ? [] : identities.conflicting);
  const safe = schedule.events.filter(
    (event) =>
      !conflicting.has(event.id) &&
      isWithinRange(event.date, schedule.displayRange) &&
      declaresCollectionMode(schedule.provenance, event.wasteType, event.collectionMode) &&
      eventViolation(event, timeZone) === undefined,
  );
  const single = collapseIdentities(safe);
  const mapped = single.ok ? tryToDomainCollectionEvents([...single.events]) : null;

  if (mapped === null) {
    /**
     * The schedule could not be mapped onto the domain, so nothing is announced.
     *
     * Reported rather than thrown: this runs inside an alarm handler, where a rejection is invisible and would
     * silently end the run. Saying nothing is the correct outcome for a schedule this build cannot interpret —
     * a notification is unprompted and tells someone to act.
     */
    return [];
  }

  const events = mapped;

  /**
   * Calendar-date arithmetic throughout: both sides are `YYYY-MM-DD`, so no instant and no ambient zone is
   * involved in deciding which collection is due.
   *
   * Ordered before choosing, because more than one visible collection can fall on the same day. Taking the
   * first match meant the notification named whichever waste type the response happened to list first, so two
   * runs over the same data could announce different things. The order is the product's one total event order
   * from `@abfall-radar/schedule-format` — the same one the popup and the website feature by — so the
   * collection the notification names is the one both of them call next.
   *
   * Every one of them, not only the first: a drop-off that takes Schadstoffe and Elektrokleinteile on the
   * same morning is two collections, and naming one would send somebody out with half of what is due.
   * One collection listed twice is still one: the id is its content identity, so a repeat is dropped
   * rather than named twice.
   */
  const seen = new Set<string>();

  return events
    .filter(
      (candidate) =>
        candidate.date === reminderDate && settings.visibleWasteTypes.includes(candidate.type),
    )
    .filter((candidate) => {
      if (seen.has(candidate.id)) {
        return false;
      }

      seen.add(candidate.id);

      return true;
    })
    .sort(compareEvents);
};

/**
 * Every setting a notification's *eligibility or content* depends on, reduced to one comparable string.
 *
 * A run reads settings once and then performs several awaited requests — the cache, possibly a schedule
 * refresh, the household rules — so seconds pass between deciding what to say and saying it. In that gap
 * the person can switch the bins off, move to another district, change the weekday, turn reminders off,
 * change the lead time or the configured time, or hide a waste type, and the run in flight would still
 * deliver a notification assembled from settings that no longer exist.
 *
 * Changes to the location, alarm or waste filter supersede the entire run. Recheck
 * the household separately so a bin withdrawal never drops a valid official action.
 * The queue covers the final read and invocation, not the notification promise.
 */
const reminderInputsOf = (settings: AppSettings): string =>
  JSON.stringify([
    settings.selection === null
      ? null
      : [settings.selection.providerId, settings.selection.serviceAreaId],
    settings.remindersEnabled,
    settings.reminderDaysBefore,
    settings.reminderTime,
    [...settings.visibleWasteTypes].sort(),
  ]);

/**
 * The calculated household collections due on the reminder day, if any.
 *
 * Independent of the official schedule on purpose: these bins have no calendar to fail, so an unreachable
 * or uncovered official schedule must not silence them, and their own source failing must not silence the
 * official ones. What they share is the day being reminded about, which is why the zone is taken from the
 * rules' own source rather than from a schedule that may not exist.
 *
 * Silent — an empty list — in every case where the popup would withhold the dates:
 *
 * - the bins are off, or the stored weekday belongs to another district;
 * - the rules could not be read at all;
 * - the operator has published something other than what was transcribed (`changed`);
 * - the day lies outside the period the published rules cover.
 *
 * That last one is what stops a reminder outliving its rules: the coverage window is applied here exactly
 * as it is on screen, so an expired transcription simply stops producing days.
 */
interface DueHousehold {
  /** The zone the rules' own source publishes in, which decided `date`. */
  readonly timeZone: string;
  readonly date: string;
  readonly events: readonly CollectionEvent[];
}

const dueHouseholdCollections = async (
  gateway: Gateway,
  settings: AppSettings,
  selection: ServiceAreaSelection,
  now: Date,
  /** The official calendar's zone when it is known. Rules in another zone answer for another day, so they say nothing. */
  officialZone: string | undefined,
  onFailure: (failure: GatewayFailure) => void,
): Promise<DueHousehold | null> => {
  const setup = settings.household;

  if (!eligibleHousehold(setup, selection)) {
    return null;
  }

  const result = await gateway.getHouseholdRules(setup.providerId);

  if (!result.ok) {
    onFailure(result.failure);
    // Unreadable says nothing at all, and an unprompted message naming a day somebody should act on
    // must never be a guess.
    return null;
  }

  const rules = result.data;
  /*
   * The zone comes from the rules rather than from the device, because a collection day is a date in the
   * operator's zone.
   *
   * Every edition must agree on it. Taking the first one's would be an assumption nothing enforces, and
   * the day a provider published two zones it would silently pick one: a reminder is unprompted and
   * tells someone to act, so disagreement says nothing rather than guessing which half is right.
   */
  const zones = new Set(rules.editions.map((edition) => edition.source.timeZone));
  const timeZone = zones.size === 1 ? [...zones][0] : undefined;

  /*
   * One notification names one morning. Revision 3 derived the official day in the calendar's zone and the calculated
   * day in the rules' zone independently, so with two zones one notification announced collections of two different
   * days as "tomorrow" (finding F). Rules in another zone than the official calendar are left out instead.
   */
  if (timeZone === undefined || (officialZone !== undefined && timeZone !== officialZone)) {
    return null;
  }

  let today: string;

  try {
    today = deriveLocalDate(timeZone, now);
  } catch {
    return null;
  }

  const reminderDate = addCalendarDays(today, settings.reminderDaysBefore);
  /*
   * The calculation withholds per edition, so a date whose own year the operator has moved on from
   * simply is not produced — while a neighbouring verified year still reminds. Checking one
   * schedule-wide verdict here used to silence every reminder because some *other* year changed.
   */
  const { collections } = householdCollectionsIn(rules, setup, {
    from: reminderDate,
    to: reminderDate,
  });

  return {
    timeZone,
    date: reminderDate,
    events: collections
      // A calculated day is a curbside instruction, so only a household bin may become one — whatever the rules say.
      .filter((collection) => HouseholdBinSchema.safeParse(collection.type).success)
      .filter((collection) => settings.visibleWasteTypes.includes(collection.type))
      .map((collection) => toCollectionEvent(collection, setup.serviceAreaId)),
  };
};

/** A restored cache entry, read as a reminder schedule. Its safe period is the intersection it recorded. */
const fromRestored = (restored: {
  readonly schedule: {
    readonly provenance: ScheduleProvenance;
    readonly events: readonly CollectionEventPayload[];
  };
  readonly displayRange: SourceWindow;
}): ReminderSchedule => ({
  provenance: restored.schedule.provenance,
  displayRange: restored.displayRange,
  events: restored.schedule.events,
});

/**
 * Withdraws everything the extension holds for a selection a **successful** response says it cannot serve.
 *
 * One helper for all three authoritative absences, because they are the same conclusion reached at three points
 * in the same chain and they were not being treated alike: an area reported `unavailable` invalidated both the
 * cache and the selection, while a provider missing from a successful catalogue and an area missing from a
 * successful area list simply returned — leaving a stored selection nothing can serve and a cache that kept
 * answering the next alarm from it, indefinitely, for anyone who never opens the popup.
 *
 * What makes all three authoritative is the same thing: the response was fetched, validated, and *complete*. A
 * provider or an area absent from a complete list is absent, not unknown.
 *
 * The order matters. The cache is evicted **first**, so if only one of the two writes can land it is the one
 * that stops a later alarm reading the withdrawn schedule — the selection surviving only costs a repeated
 * discovery, whereas the cache surviving a cleared selection would be data with nothing left to check it
 * against. Both are attempted independently and both swallow their storage failure: neither may take down an
 * alarm handler, and the authoritative fact holds regardless of whether storage cooperated. A failure simply
 * leaves the next run to reach the same conclusion, which is why nothing here is retried in place.
 *
 * The selection is cleared by **compare-and-clear**, never unconditionally: this decision is always about a
 * selection observed earlier in a chain that can run for seconds, and somebody may have chosen a different area
 * in the meantime. Their choice is newer and stands on its own merits.
 */
const invalidateAuthoritativelyUnsupportedSelection = async (
  gateway: Gateway,
  target: ServiceAreaSelection,
): Promise<void> => {
  try {
    // Cache first, and awaited: advancing the generation is what makes a response already in flight unusable, and
    // awaiting it is what makes that a barrier rather than a hope. The eviction itself is best-effort inside the
    // worker, so this resolves whether or not storage cooperated.
    await gateway.invalidateCachedSchedule(target);
  } catch {
    // Nothing about the rejection is surfaced or retried, and it does not stop the clear below: the area
    // publishing nothing is true whether or not the entry could be removed, and a selection left pointing at it
    // would keep every later alarm rediscovering the same conclusion.
  }

  try {
    await invalidateSelectionIfMatches(target);
  } catch {
    // Storage refused the write. The selection stays, no notification is produced, and the next alarm — or the
    // popup — reaches the same conclusion and tries again.
  }
};

/**
 * What a refresh found out.
 *
 * - `withdrawn`: a **successful** catalogue or area list says this build can never serve the selection, and everything
 *   held for it was withdrawn. The run ends there: revision 3 returned the same `null` as an unreachable network, so
 *   the run went on to announce a calculated bin for the very area it had just withdrawn whenever clearing the
 *   selection was refused (closure review of revision 3, finding C).
 * - `refreshed`: the cache was brought up to date for the target range (whatever it decided).
 * - `unavailable`: nothing could be learned — a failed request, an unusable zone, a window that has passed.
 *
 * The official zone comes with it when the area list stated one, so the day is decided in it even without a schedule.
 */
type RefreshOutcome =
  | { readonly kind: 'withdrawn' }
  | { readonly kind: 'refreshed' | 'unavailable'; readonly timeZone?: string };

/**
 * Brings the cache up to date for the selected area, in the same order and under the same rules as the popup.
 *
 * Nothing provider-specific is requested until a **successful** catalogue has confirmed the provider exists and is not
 * demo data: a stored selection is schema-valid but its provider is only an identifier, and a reminder built from demo
 * data would be the most damaging possible form of presenting sample data as official. No rejection escapes into the
 * alarm handler. What the schedule says is read afterwards from the cache, in the final hold, never from here.
 */
const refreshSchedule = async (
  gateway: Gateway,
  selection: ServiceAreaSelection,
  now: Date,
  onFailure: (failure: GatewayFailure) => void,
): Promise<RefreshOutcome> => {
  const providers = await gateway.listProviders();

  if (!providers.ok) {
    onFailure(providers.failure);
    return { kind: 'unavailable' };
  }

  const provider = providers.data.find((candidate) => candidate.id === selection.providerId);

  if (provider === undefined || provider.sourceKind === 'demo') {
    /**
     * A successful catalogue that does not offer this provider, or offers it only as demo data, is a conclusion
     * and not a gap: this build will never serve either one. No area request and no events request follows, and
     * what is held for it is withdrawn rather than left to be rediscovered every alarm.
     */
    await invalidateAuthoritativelyUnsupportedSelection(gateway, selection);

    return { kind: 'withdrawn' };
  }

  const areas = await gateway.listServiceAreas(selection.providerId);

  if (!areas.ok) {
    onFailure(areas.failure);
    return { kind: 'unavailable' };
  }

  const area = areas.data.find((candidate) => candidate.id === selection.serviceAreaId);

  if (area === undefined || !isAvailable(area.collectionEvents)) {
    // A complete area list that does not contain this area, or reports it publishing no calendar any more, is the same
    // authoritative conclusion as the catalogue's, withdrawn through the same helper. The alarm may be the first to
    // learn it.
    await invalidateAuthoritativelyUnsupportedSelection(gateway, selection);

    return { kind: 'withdrawn' };
  }

  const calendar: SourceCalendar | undefined = toSourceCalendar(area.collectionEvents);

  if (calendar === undefined) {
    return { kind: 'unavailable' };
  }

  const target = deriveTargetRange(calendar, now);

  if (target.kind !== 'covered') {
    // Outside the declared window, or a zone that cannot decide a date. Neither is a range to request.
    return { kind: 'unavailable', timeZone: calendar.timeZone };
  }

  const events = await gateway.listCollectionEvents({
    providerId: selection.providerId,
    serviceAreaId: selection.serviceAreaId,
    from: target.range.from,
    to: target.range.to,
  });

  if (!events.ok) onFailure(events.failure);
  return { kind: events.ok ? 'refreshed' : 'unavailable', timeZone: calendar.timeZone };
};

/** The curbside instruction, named so the mobile-drop-off tests can assert its exact absence. */
export const CURBSIDE_REMINDER_MESSAGE =
  'Heute Abend bereitstellen, damit morgen nichts vergessen wird.';

/**
 * What a notification tells someone to **do**, decided by the collection mode.
 *
 * The two modes are opposite instructions, and using one for the other is worse than saying nothing. A curbside
 * collection is taken from the kerb, so the act is putting the waste out the evening before and leaving it. A
 * mobile drop-off is a vehicle or a stand that is somewhere for a bounded window, so the act is carrying the waste
 * there and being there in time — nothing is collected from anyone's kerb, and no amount of putting a box outside
 * achieves it. Every drop-off reminder used to carry the curbside sentence, which told people to do the one thing
 * that guarantees the waste is not collected.
 *
 * A drop-off message therefore states the window and the place, because those are what make it actionable and
 * neither is inferable. The window is formatted by the same shared function the dashboard uses, in the source's
 * own zone.
 *
 * Exhaustive over the union: a new collection mode cannot be added without deciding what it tells someone to do.
 *
 * Exported for its own tests. The `null` branch is otherwise unreachable from outside: every boundary an event can
 * arrive through validates both instants and the zone, so a schedule that reaches here formats — and a value that
 * did not would be refused by the domain adapter one layer above, for a different reason and with a different
 * outcome. Testing the branch through `showReminder` therefore proves the adapter's guard rather than this one.
 */
export const notificationMessageFor = (due: CollectionEvent): string | null => {
  switch (due.collectionMode) {
    case 'curbside':
      return CURBSIDE_REMINDER_MESSAGE;
    case 'mobile_drop_off': {
      const window = formatCollectionWindow(due.timing);

      if (window === null) {
        /**
         * The window could not be formatted, so **no** notification is produced for this event.
         *
         * Deliberately not a fallback to the curbside sentence, and not a drop-off message with the window left
         * out. Both would be worse than silence: the first tells someone to put waste outside for a collection
         * that will never come to them, and the second tells them to go somewhere without saying when — an
         * instruction that cannot be followed, delivered unprompted. Saying nothing leaves the popup, which shows
         * the same event with the same data, as the place this is discovered.
         */
        return null;
      }

      return `Mobile Annahmestelle: ${due.location.name}. Geöffnet ${window.text}. Bitte selbst dorthin bringen.`;
    }
  }
};

/** Joins labels the way the title always has: commas, and " und " before the last. */
const joinLabels = (labels: readonly string[]): string =>
  labels.length <= 1
    ? (labels[0] ?? '')
    : `${labels.slice(0, -1).join(', ')} und ${labels.at(-1) ?? ''}`;

/** The waste-type labels of some events, each once, in the order the events are given. */
const uniqueLabels = (events: readonly CollectionEvent[]): string[] => [
  ...new Set(events.map((event) => wasteLabels[event.type])),
];

/** The calculation disclosure. Scoped to named bins whenever anything else shares the notification. */
const CALCULATED_DISCLOSURE =
  'Berechnet aus den Regeln des Betriebs und deinem bestätigten Abfuhrtag';

/**
 * One thing to do, and the collections it applies to.
 *
 * Curbside collections share one action — put them out the evening before — whether official or calculated.
 * A mobile drop-off is an appointment at one place in one window, so drop-offs share an action only when both
 * the window and the place are identical: two windows on one morning are two different things to do, and merging
 * them would lose one of them.
 */
type ReminderAction =
  | { readonly kind: 'curbside'; readonly events: readonly CollectionEvent[] }
  | {
      readonly kind: 'drop_off';
      readonly key: string;
      readonly place: string;
      readonly window: string;
      readonly events: readonly CollectionEvent[];
    };

/**
 * The actions due, in the order of their first collection. A drop-off whose window cannot be stated has no action
 * and is left out, so no category is ever named without an instruction that applies to it.
 *
 * Revision 1 of Phase 3 withheld the whole notification instead, which silenced every independently valid
 * collection of the morning because one window could not be formatted.
 */
const actionsOf = (due: readonly CollectionEvent[]): ReminderAction[] => {
  const curbside: CollectionEvent[] = [];
  const dropOffs = new Map<string, { place: string; window: string; events: CollectionEvent[] }>();
  const order: string[] = [];

  for (const event of due) {
    switch (event.collectionMode) {
      case 'curbside': {
        if (curbside.length === 0) {
          order.push('curbside');
        }

        curbside.push(event);
        break;
      }
      case 'mobile_drop_off': {
        const window = formatCollectionWindow(event.timing);

        if (window === null) {
          // Nothing correct can be said about this one collection, so it is left out — and with it its category,
          // because the title names only what the message tells someone to do. Every other collection due that
          // morning is independently valid and is still announced.
          continue;
        }

        // Exact instants, zone and place: the identity of one appointment.
        const key = JSON.stringify([
          event.timing.startsAt,
          event.timing.endsAt,
          event.timing.timeZone,
          event.location.name,
        ]);
        const group = dropOffs.get(key);

        if (group === undefined) {
          dropOffs.set(key, { place: event.location.name, window: window.text, events: [event] });
          order.push(key);
        } else {
          group.events.push(event);
        }

        break;
      }
    }
  }

  return order.flatMap((key): ReminderAction[] => {
    if (key === 'curbside') {
      return [{ kind: 'curbside', events: curbside }];
    }

    const group = dropOffs.get(key);

    return group === undefined ? [] : [{ kind: 'drop_off', key, ...group }];
  });
};

/**
 * The title and message of the one notification for one morning, or `null` when nothing correct can be said.
 *
 * Four things are kept apart: the **categories** (the title, each named once), the **method** each is collected
 * by, the **presentation** (one notification per area and morning), and the **action** that applies to each
 * category. The instruction comes from the method and is only ever stated next to the categories it applies to.
 * It used to come from whichever collection sorted first and was then applied to everything in the title, which
 * told people to put hazardous waste and electrical equipment out at the kerb whenever a bin was due the same day.
 *
 * - One action: the established wording, which the title already scopes.
 * - Several actions: each sentence names its own categories, so no category is ever covered by another's action.
 * - The calculation disclosure is scoped to the calculated bins whenever anything else is in the notification.
 *
 * Nothing is invented: places and windows are the operator's, and two published windows are stated as two,
 * without claiming that either one is sufficient.
 */
export const reminderNotificationFor = (
  due: readonly CollectionEvent[],
  calculatedIds: ReadonlySet<string>,
): { readonly title: string; readonly message: string } | null => {
  // One collection listed twice is one: the id is its content identity.
  const actions = actionsOf([...new Map(due.map((event) => [event.id, event])).values()]);

  if (actions.length === 0) {
    return null;
  }

  // What the notification speaks about: exactly the collections an action covers, in their order.
  const unique = actions.flatMap((action) => action.events).sort(compareEvents);

  const calculated = unique.filter((event) => calculatedIds.has(event.id));
  const allCalculated = calculated.length === unique.length;
  const disclosure =
    calculated.length === 0
      ? ''
      : allCalculated
        ? ` ${CALCULATED_DISCLOSURE}.`
        : ` ${CALCULATED_DISCLOSURE}: ${joinLabels(uniqueLabels(calculated))}.`;
  const single = actions.length === 1;

  const sentences: string[] = [];

  for (const action of actions) {
    const [lead] = action.events;
    // With one action the title already scopes it, so the established single-mode wording is kept verbatim.
    const established = single && lead !== undefined ? notificationMessageFor(lead) : null;

    if (single && established === null) {
      return null;
    }

    const labels = joinLabels(uniqueLabels(action.events));

    switch (action.kind) {
      case 'curbside':
        sentences.push(
          `${established ?? `${labels}: heute Abend zur Abholung bereitstellen.`}${disclosure}`,
        );
        break;
      case 'drop_off':
        sentences.push(
          established ??
            `${labels}: Mobile Annahmestelle ${action.place}, geöffnet ${action.window}. Bitte selbst dorthin bringen.`,
        );
        break;
    }
  }

  return {
    title: `Morgen: ${joinLabels(uniqueLabels(unique))}`,
    message: sentences.join(' '),
  };
};

/**
 * Whether this run may still give the area any instruction: the area is not known to be withdrawn (or its withdrawal
 * status unknown), and no withdrawal of it began after the run captured `since`. Synchronous.
 */
const areaWithheld = (selection: ServiceAreaSelection, since: number): boolean =>
  withdrawalStatus(selection) !== 'present' || withdrawnSince(selection, since);

/** The source-local date at an instant, or `undefined` when the zone cannot decide one. Never throws. */
const localDateOrUndefined = (timeZone: string, at: Date): string | undefined => {
  try {
    return deriveLocalDate(timeZone, at);
  } catch {
    return undefined;
  }
};

type RunOutcome = 'done' | 'rolled_over' | 'gained' | { delay: number; ticket: Recovery };

interface Decision {
  readonly since: number;
  inputs?: string;
  recovered: boolean;
}

// Never wait while holding the cache or settings lock. Each re-entry
// spends a different, non-renewable allowance and recomputes both parts
// for the same selection, including any intervening cancellation.
export const showReminder = async (
  dependencies: ReminderDependencies,
  resume?: Recovery,
): Promise<void> => {
  const now = dependencies.now ?? (() => new Date());
  const decision: Decision = {
    since: currentWithdrawalEpoch(),
    recovered: !!resume,
    ...(resume ? { inputs: resume.inputs } : {}),
  };
  const current = (ticket: Recovery) => {
    const age = now().getTime() - ticket.start;
    return age >= 0 && age <= 60000;
  };
  if (resume && !current(resume)) return;
  let rechecked = false;
  let rolled = false;
  let disarm: (() => Promise<void>) | undefined;
  try {
    for (;;) {
      const outcome = await remindOnce(dependencies, decision);
      if (outcome === 'done') return;
      if (outcome === 'rolled_over') {
        if (rolled) return;
        rolled = true;
      } else if (outcome === 'gained') {
        if (rechecked) return;
        rechecked = true;
      } else {
        if (decision.recovered) return;
        decision.recovered = true;
        disarm = await armRecovery(outcome.ticket);
        const wait =
          dependencies.waitForRetry ??
          ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
        await wait(outcome.delay);
        if (!current(outcome.ticket)) return;
      }
    }
  } finally {
    await disarm?.();
  }
};
const remindOnce = async (
  { gateway, now = () => new Date(), logger = consoleGatewayLogger }: ReminderDependencies,
  decision: Decision,
): Promise<RunOutcome> => {
  /*
   * Captured before anything the run decides from is read, so a withdrawal of the area that begins at any later point —
   * during the settings read, a refresh, the household rules or the final hold — is seen by the last check (finding C).
   */
  const { since } = decision;
  const unreadable = () => {
    logger.warn('AbfallRadar could not read reminder settings', { operation: 'showReminder' });
    return 'done' as const;
  };
  const state = await decideWithSettings((value) => value);
  if (!state) return unreadable();

  if (state.status === 'unsupported_version') {
    /**
     * The stored settings were written by a newer build, so this build does not know what they say.
     *
     * The migration answers such a value with *defaults*, and a reminder built from those would be a notification
     * assembled from settings nobody chose — the invented-default case this whole guard exists for. Nothing is
     * requested and nothing is shown.
     */
    return 'done';
  }

  const settings = state.settings;

  if (!settings.remindersEnabled) {
    // Switched off: nothing is requested, nothing is shown and nothing is recorded (closure review of revision 2,
    // finding 6).
    return 'done';
  }

  if (settings.selection === null) {
    // No selection blocks a notification as firmly as it blocks a schedule request. Nothing is requested.
    return 'done';
  }

  const selection = settings.selection;
  /*
   * What this run is about to be computed from, captured before the first await. Compared against storage
   * again at the final decision point, so a run overtaken by a save says nothing.
   */
  const inputs = reminderInputsOf(settings);
  const reconsider = decision.inputs !== undefined;
  decision.inputs ??= inputs;
  if (inputs !== decision.inputs) return 'done';
  let delay: number | undefined;
  const onFailure = (failure: GatewayFailure) => {
    if (!decision.recovered) delay = retryDelay(failure);
  };
  /**
   * One reading of the clock for the whole decision. Every derivation below reads this value, and the final check
   * compares the day it gives against a fresh reading, so a run cannot decide in one source-local day and act in the next.
   */
  const at = now();
  /** The one day this run reminds about, asked of the cache directly rather than through a 90-day window (finding E). */
  const day = { daysAhead: settings.reminderDaysBefore, at };

  /**
   * The cache first, and it is a fast path rather than a prerequisite. Restoring also brings this worker's knowledge of
   * the area's withdrawal up to date — including one recorded by an earlier worker — before anything is decided.
   */
  const restored = await gateway.restoreCachedSchedule(selection, undefined, day);

  /*
   * A withdrawn area has nothing restorable, so it goes straight to the refresh below. That is deliberate: when clearing
   * the selection was refused, this alarm is the only thing that can learn the area publishes again — a successful
   * answer stored durably lifts the withdrawal — and an area still withdrawn ends the run there. Nothing is announced
   * for it unless the checks after the refresh, and the final ones, find it present.
   */
  let officialZone = restored?.schedule.provenance.timeZone;
  const restoredDate =
    restored === null || officialZone === undefined
      ? undefined
      : localDateOrUndefined(officialZone, at);
  const cachedDue =
    restored === null || restoredDate === undefined
      ? []
      : dueCollections(
          fromRestored(restored),
          settings,
          addCalendarDays(restoredDate, settings.reminderDaysBefore),
        );

  /**
   * Nothing due from the cache — the day unread, or read without a collection this person sees — refreshes once, so a
   * correction published since the cache was written is still discovered. One schedule refresh. Only split backend snapshots require a covering read.
   */
  // The durable reader does no municipal I/O. Consult it even for a
  // positive cache hit so an accepted cancellation can stop delivery.
  if (reconsider || cachedDue.length === 0 || restored?.schedule.provenance.publication) {
    const refreshed = await refreshSchedule(gateway, selection, at, onFailure);

    if (refreshed.kind === 'withdrawn') {
      return 'done';
    }

    officialZone ??= refreshed.timeZone;
  }

  if (areaWithheld(selection, since)) {
    return 'done';
  }

  if (delay !== undefined) return { delay, ticket: { inputs, start: now().getTime() } };
  const household = await dueHouseholdCollections(
    gateway,
    settings,
    selection,
    at,
    officialZone,
    onFailure,
  );
  if (delay !== undefined) return { delay, ticket: { inputs, start: now().getTime() } };
  const originallyEligible = eligibleHousehold(settings.household, selection);

  /**
   * The final decision, taken where no cache write of this worker can overtake it.
   *
   * Everything above only prepares. Inside one hold of the cache (`holdingCache`), restored through the gateway's own
   * withdrawal checks, the official collections due on the day are read again from what is stored now, the settings
   * are read again, the morning is checked against what was already shown, and the notification is created — so a
   * cancellation stored by a concurrent refresh either lands before this decision and is honoured, or waits until the
   * notification exists.
   *
   * Settings saves through this worker are serialized through notification submission. Other worker
   * instances and direct external storage writes are outside that queue.
   * Across a worker that is killed between creating the notification and recording it, the morning can be
   * notified again on restart: delivery is at least once, never exactly once.
   */
  return holdingCache(async (read): Promise<RunOutcome> => {
    if (areaWithheld(selection, since)) {
      return 'done';
    }

    const current = await gateway.restoreCachedSchedule(selection, read, day);
    // The day is decided in the official calendar's zone whenever one is known; calculated bins in another zone were
    // already left out, and are checked again below against the zone actually used.
    const zone = current?.schedule.provenance.timeZone ?? officialZone ?? household?.timeZone;
    const today = zone === undefined ? undefined : localDateOrUndefined(zone, at);

    if (zone === undefined || today === undefined) {
      return 'done';
    }

    const reminderDate = addCalendarDays(today, settings.reminderDaysBefore);
    const official =
      current === null ? [] : dueCollections(fromRestored(current), settings, reminderDate);
    const calculated =
      household !== null && household.timeZone === zone && household.date === reminderDate
        ? household.events
        : [];
    /**
     * Everything due that day, in the product's one total order.
     *
     * Official and calculated collections land in one list rather than producing a notification each: two
     * notifications for one morning is how an unprompted channel becomes noise, and naming only the first
     * would leave somebody putting out one bin when two are due. So there is exactly one notification, and
     * it names them all.
     *
     * Every calculated event is held to the product policy before anything is grouped, like the official ones in
     * `dueCollections`: a household bin, permitted at the kerb, told to go out at the kerb.
     */
    const due = [
      ...official,
      ...calculated.filter(
        (event) =>
          HouseholdBinSchema.safeParse(event.type).success &&
          event.collectionMode === 'curbside' &&
          isPermittedCollectionMode(event.type, event.collectionMode),
      ),
    ].sort(compareEvents);

    if (due.length === 0) {
      if (originallyEligible) return 'done';
      return decideWithSettings((latest) =>
        latest?.status === 'ready' &&
        reminderInputsOf(latest.settings) === inputs &&
        eligibleHousehold(latest.settings.household, selection)
          ? ('gained' as const)
          : ('done' as const),
      );
    }

    const notification = reminderNotificationFor(due, new Set(calculated.map((event) => event.id)));

    if (notification === null) {
      // Nothing this build can say correctly about anything due, so nothing is said — and nothing is recorded
      // as shown either, so a later run with formattable data still reminds about it.
      return 'done';
    }

    /*
     * Keyed on the area and the morning the run decided about — the same day every collection in it falls on. Checked
     * inside the hold, so two alarms for one morning are serialized and the second one sees the first.
     */
    const reminderKey = toReminderKey(selection.serviceAreaId, reminderDate);

    if (await wasReminderShown(reminderKey)) {
      return 'done';
    }

    // A changed household answer invalidates only the calculated part. Rebuild
    // the instructions from official events alone, including any drop-offs.
    const action = await decideWithSettings((latest) => {
      if (!latest) return unreadable();
      if (
        latest.status !== 'ready' ||
        !latest.settings.remindersEnabled ||
        reminderInputsOf(latest.settings) !== inputs
      )
        return 'done' as const;
      const active = latest.settings.household;
      const eligible = eligibleHousehold(active, selection);
      if (eligible && !originallyEligible) return 'gained' as const;
      // A replacement weekday can add a different bin to this morning. Do
      // not consume its deduplication key with a decision for the old day.
      if (eligible && active.weekday !== settings.household?.weekday) return 'done' as const;
      const payload =
        calculated.length === 0 || eligible
          ? notification
          : reminderNotificationFor(official, new Set());
      if (!payload) return 'done' as const;
      if (areaWithheld(selection, since)) {
        return 'done' as const;
      }

      if (localDateOrUndefined(zone, now()) !== today) {
        return 'rolled_over' as const;
      }

      acceptReminder(reminderKey);

      try {
        return {
          submitted: browser.notifications.create(reminderKey, {
            type: 'basic',
            iconUrl: browser.runtime.getURL('/icons/128.png'),
            title: payload.title,
            message: payload.message,
          }),
        };
      } catch {
        forgetAcceptedReminder(reminderKey);
        logger.warn('AbfallRadar could not show a reminder', { operation: 'showReminder' });
        return 'done' as const;
      }
    });
    if (typeof action === 'string') return action;
    try {
      await action.submitted;
    } catch {
      // Refused by the browser — permission withdrawn, or the platform declined it. Reported without its error,
      // which can carry platform detail, and **not** recorded as shown, so a later alarm reminds again.
      forgetAcceptedReminder(reminderKey);
      logger.warn('AbfallRadar could not show a reminder', { operation: 'showReminder' });

      return 'done';
    }

    try {
      await recordReminderShown(reminderKey);
    } catch {
      // Kept as accepted in this worker, and recorded by the next run that finds it unrecorded.
      logger.warn('AbfallRadar could not record a shown reminder', { operation: 'showReminder' });
    }

    return 'done';
  });
};
