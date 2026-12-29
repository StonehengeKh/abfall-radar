import type { HouseholdProfile } from '@abfall-radar/domain';
import {
  announcementsReviewedThroughFor,
  formatCalendarDate,
  formatCalendarPeriod,
  formatInstant,
  uncoveredNoticeKind,
  withheldNoticeKind,
} from '@abfall-radar/schedule-format';
import { HouseholdProfileChoices } from '@abfall-radar/ui';
import { useEffect, useId, useRef, useState } from 'react';
import type { StoredWeekday } from '@/src/adapters/household-setup-store';
import type { HouseholdState } from '@/src/hooks/use-household-schedule';
import { useLocale } from '@/src/i18n/context';

/**
 * Turning the household bins on, and saying what they are.
 *
 * The operator publishes no calendar for the brown and grey bins, and no per-address weekday — that is
 * only available by telephone. So this panel asks for bin availability and weekday, and is explicit about what
 * it does with it: the dates below are **calculated** from the operator's published rules, not retrieved
 * from a calendar.
 *
 * It is opt-in and reversible. Nothing is calculated until somebody confirms a weekday, and switching it
 * off forgets it. The qualifications that matter — where the published rules stop, and whether the
 * published table still matches the transcription — are shown here rather than buried, because they are
 * the difference between a date worth acting on and one worth checking.
 */

const WEEKDAYS: readonly StoredWeekday[] = [1, 2, 3, 4, 5, 6, 7];

const CONTROL =
  'min-h-11 rounded-ar-md border border-ar-border bg-ar-surface px-[min(0.875rem,4vw)] py-2 text-sm font-medium text-ar-text transition hover:border-ar-text-muted focus-visible:outline-ar-focus motion-reduce:transition-none';

export const HouseholdPanel = ({
  state,
  onEnable,
  onDisable,
  onRetry,
  storageError,
}: {
  readonly state: HouseholdState;
  readonly storageError?: boolean;
  readonly onEnable: (weekday: StoredWeekday | null, profile: HouseholdProfile) => void;
  readonly onDisable: () => void;
  readonly onRetry: () => void;
}) => {
  const { locale, messages } = useLocale();
  const copy = messages.household;
  const fieldId = useId();
  const hintId = useId();
  /*
   * The oldest reading across the editions on screen. Two editions transcribed at different times do
   * not average into a newer one: what a person can rely on is the earliest of them.
   */
  const announcementsReviewedThrough =
    state.status === 'ready'
      ? announcementsReviewedThroughFor(state.schedule.applicableEditions)
      : null;
  /** The weekday being chosen, before it is confirmed. Nothing is calculated from a draft. */
  const [draft, setDraft] = useState<StoredWeekday | null>(null);
  const [profile, setProfile] = useState<HouseholdProfile | null>(null);
  const [editing, setEditing] = useState(false);
  const editRef = useRef<HTMLButtonElement>(null);
  const chooserRef = useRef<HTMLSelectElement>(null);
  const moveFocus = useRef(false);
  const edit = (open: boolean) => {
    if (open) {
      setProfile(
        state.status === 'off' ? null : state.status === 'ineligible' ? state.profile : 'both',
      );
      setDraft(state.status === 'off' ? null : state.weekday);
    }
    moveFocus.current = true;
    setEditing(open);
  };
  useEffect(() => {
    if (moveFocus.current) {
      moveFocus.current = false;
      (editing ? chooserRef : editRef).current?.focus();
    }
  }, [editing, state.status]);

  const chooser = (
    <div className="mt-3 flex flex-wrap items-end gap-3">
      <div className="min-w-0 w-full">
        <label className="block text-sm font-medium text-ar-text" htmlFor={fieldId}>
          {copy.weekdayLabel}
        </label>
        <select
          aria-describedby={hintId}
          className={`${CONTROL} mt-1 w-full`}
          id={fieldId}
          onChange={(event) => setDraft(Number(event.target.value) as StoredWeekday)}
          ref={chooserRef}
          value={draft ?? ''}
        >
          <option value="" disabled>
            {copy.selectDay}
          </option>
          {WEEKDAYS.map((weekday) => (
            <option key={weekday} value={weekday}>
              {copy.weekdays[weekday]}
            </option>
          ))}
        </select>
      </div>
      <HouseholdProfileChoices copy={copy} value={profile} onChange={setProfile} />
      <button
        disabled={profile === null || (profile === 'both' && draft === null)}
        data-testid="household-confirm"
        className={`${CONTROL} disabled:opacity-60 bg-ar-brand text-ar-on-brand hover:bg-ar-brand-strong`}
        onClick={() => {
          if (profile === null || (profile === 'both' && draft === null)) return;
          onEnable(draft, profile);
          edit(false);
        }}
        type="button"
      >
        {copy.confirm}
      </button>
    </div>
  );

  return (
    <section
      aria-labelledby={`${fieldId}-heading`}
      className="rounded-ar-xl border border-ar-border min-w-0 wrap-anywhere bg-ar-surface p-[min(1rem,4vw)] text-sm shadow-ar-sm"
      data-testid="household-panel"
    >
      <h3 className="font-semibold text-ar-text" id={`${fieldId}-heading`}>
        {copy.heading}
      </h3>
      <p className="mt-1 text-ar-text-muted">{copy.intro}</p>
      <p className="mt-1 text-xs text-ar-text-muted" id={hintId}>
        {!editing && copy.applicability} {copy.weekdayHint}
      </p>

      {storageError && (
        <p role="alert" className="text-ar-danger">
          {copy.saveFailed}
        </p>
      )}
      {state.status === 'off' ? (
        editing ? (
          chooser
        ) : (
          <button
            className={`${CONTROL} mt-3`}
            data-testid="household-enable"
            ref={editRef}
            onClick={() => edit(true)}
            type="button"
          >
            {copy.enable}
          </button>
        )
      ) : (
        <>
          <p className="mt-3 text-ar-text" data-testid="household-weekday">
            <strong>
              {state.status === 'ineligible'
                ? state.profile
                  ? copy[state.profile]
                  : copy.profileQuestion
                : copy.both}
            </strong>
            {state.weekday && <> · {copy.weekdays[state.weekday]}</>}
            {!editing && state.status === 'ineligible' && (
              <span className="mt-1 block">
                {state.profile && state.profile !== 'both'
                  ? copy.unsupportedProfile
                  : copy.completeProfile}
              </span>
            )}
          </p>

          {editing ? (
            chooser
          ) : (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                data-testid="household-change"
                className={CONTROL}
                ref={editRef}
                onClick={() => edit(true)}
                type="button"
              >
                {copy.change}
              </button>
              <button
                className={CONTROL}
                data-testid="household-disable"
                onClick={() => {
                  onDisable();
                  edit(false);
                }}
                type="button"
              >
                {copy.disable}
              </button>
            </div>
          )}

          {state.status === 'loading' && (
            <p className="mt-3 text-ar-text-muted" role="status">
              {copy.loading}
            </p>
          )}

          {state.status === 'unavailable' && (
            <div className="mt-3">
              {/*
                The setup survives the outage: an unreachable source is not a reason to forget a weekday
                somebody confirmed, and the bins reappear by themselves once the rules can be read.
              */}
              <p className="text-ar-danger" role="alert">
                {state.retryable ? copy.unavailable : copy.notOffered}
              </p>
              {state.retryable && (
                <button className={`${CONTROL} mt-2`} onClick={onRetry} type="button">
                  {messages.actions.retry}
                </button>
              )}
            </div>
          )}

          {state.status === 'ready' && (
            <div className="mt-3 flex flex-col gap-1 text-xs text-ar-text-muted">
              {/*
                One sentence per uncovered period, chosen by where that period sits in the published
                record rather than by a single verdict over the whole answer.

                `uncoveredNoticeKind` places the period from both of the facts that bear on it — where
                it sits, and whether a moved collection lands in it — because asking those in sequence
                is what printed "nothing is published beyond this" beside an arriving date. The horizon
                sentence names `publishedThrough`, the end of the whole record, and not `coveredThrough`,
                which stops at the first hole: with a 2028 edition on screen, "nothing published beyond
                December 2026" is disproved by the list beside it. A hole names its own days, because a
                period nobody published is only actionable if somebody can see which days it is.
              */}
              {state.schedule.uncoveredRanges.map((gap) => {
                const horizon = state.schedule.publishedThrough;
                const notice = uncoveredNoticeKind(gap, horizon);
                const key = `${gap.from}:${gap.to}`;

                if (
                  horizon !== null &&
                  (notice === 'horizon' || notice === 'horizonWithArrivals')
                ) {
                  const date = formatCalendarDate(locale, horizon);

                  return (
                    <p data-testid="household-coverage" key={key}>
                      {notice === 'horizonWithArrivals'
                        ? copy.limitedCoverageWithArrivals(date)
                        : copy.limitedCoverage(date)}
                    </p>
                  );
                }

                return (
                  <p data-testid="household-coverage-gap" key={key}>
                    {(notice === 'gapWithArrivals'
                      ? copy.coverageGapWithArrivals
                      : copy.coverageGap)(formatCalendarPeriod(locale, gap.from, gap.to))}
                  </p>
                );
              })}
              {state.schedule.verification === 'unverified' && <p>{copy.unverified}</p>}
              {/*
                One alert per withheld period, each naming the days it covers and why they are missing.
                The other editions' dates are on screen above, so an undated "these dates are not
                current" would be read against a list that still has dates in it. A superseded table and
                two sources contradicting each other are different events and are worded as such.
              */}
              {state.schedule.withheld.map((period) => (
                <p
                  className="text-ar-danger"
                  data-testid="household-withheld"
                  key={`${period.editionId}:${period.reason}`}
                  role="alert"
                >
                  {copy[withheldNoticeKind(period.reason)](
                    formatCalendarPeriod(locale, period.from, period.to),
                  )}
                </p>
              ))}
              {/*
                The automatic check and the manual reading, in the shared wording both applications use.
                Shown in every ready state, including the one where everything succeeded: a calculated
                date is only as good as these two facts, and the reading where somebody is most likely to
                act on it must not be the one reading that never states them.
              */}
              <p data-testid="household-checked">
                {copy.sourceChecked[state.schedule.verification](
                  `${formatInstant(locale, state.rules.checkedAt)} UTC`,
                )}
              </p>
              {/*
                The part nothing automatic covers. A notice published after this date could amend a row,
                and saying so is the difference between "checked" and "checked as far as a machine can".
              */}
              {announcementsReviewedThrough !== null && (
                <p data-testid="household-announcements">
                  {copy.announcementsReviewed(
                    formatCalendarDate(locale, announcementsReviewedThrough),
                  )}
                </p>
              )}
              {/*
                One link per edition the dates rest on. The year is part of the link text because two
                published tables now stand behind one schedule, and "the source" would name neither.
              */}
              <p className="flex flex-wrap gap-x-3">
                {state.schedule.applicableEditions.map((edition) => (
                  <a
                    className="text-ar-brand underline"
                    href={edition.replacementsSourceUrl}
                    key={edition.editionId}
                    rel="noreferrer noopener"
                    target="_blank"
                  >
                    {`${copy.sourceLink} ${edition.weekYear}`}
                  </a>
                ))}
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
};
