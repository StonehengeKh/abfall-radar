import type { HouseholdProfile } from '@abfall-radar/domain';
import type { ScheduleMessages } from '@abfall-radar/schedule-format';
import { useId } from 'react';

export const HouseholdProfileChoices = ({
  copy,
  value,
  onChange,
}: {
  readonly copy: ScheduleMessages['household'];
  readonly value: HouseholdProfile | null;
  readonly onChange: (profile: HouseholdProfile) => void;
}) => {
  const name = useId();
  return (
    <fieldset className="mt-3 min-w-0 w-full text-sm text-ar-text">
      <legend className="max-w-full wrap-anywhere font-semibold">{copy.profileQuestion}</legend>
      {(['both', 'grey', 'unsure'] as const).map((profile) => (
        <label key={profile} className="flex min-h-11 cursor-pointer items-center gap-2">
          <input
            type="radio"
            name={name}
            value={profile}
            checked={value === profile}
            onChange={() => onChange(profile)}
            className="size-4 shrink-0 accent-ar-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ar-focus"
          />
          <span className="min-w-0 wrap-anywhere">{copy[profile]}</span>
        </label>
      ))}
      <p className="wrap-anywhere text-xs text-ar-text-muted" role="status">
        {value && value !== 'both' ? copy.unsupportedProfile : copy.applicability}
      </p>
    </fieldset>
  );
};
