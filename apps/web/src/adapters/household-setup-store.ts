import {
  type HouseholdConfiguration,
  HouseholdConfigurationSchema,
  HouseholdProfileSchema,
} from '@abfall-radar/domain';

/** Only the local answers and their location binding. A v1 weekday never confirms the bins. */
export const HOUSEHOLD_SETUP_VERSION = 2;

export const HOUSEHOLD_SETUP_STORAGE_KEY = 'abfall-radar.household-setup';

/** ISO weekday numbering, 1 Monday through 7 Sunday, matching every other calculation. */
export type StoredWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface StoredHouseholdSetup extends HouseholdConfiguration {
  readonly version: number;
}

export interface HouseholdSetupStore {
  read(): StoredHouseholdSetup | null;
  write(setup: Omit<StoredHouseholdSetup, 'version'>): boolean;
  clear(): boolean;
}

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';

export const parseHouseholdSetup = (raw: string | null): StoredHouseholdSetup | null => {
  if (raw === null) {
    return null;
  }

  let value: unknown;

  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }

  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }

  const record = value as Record<string, unknown>;

  if (record.version !== 1 && record.version !== HOUSEHOLD_SETUP_VERSION) {
    return null;
  }

  const { providerId, serviceAreaId, weekday } = record;

  if (
    !isNonEmptyString(providerId) ||
    !isNonEmptyString(serviceAreaId) ||
    (record.version === 1 && weekday === null)
  )
    return null;
  const profile =
    record.version === 1 ? null : (HouseholdProfileSchema.safeParse(record.profile).data ?? null);
  const local = HouseholdConfigurationSchema.safeParse({
    providerId,
    serviceAreaId,
    weekday,
    profile,
  });
  return local.success ? { ...local.data, version: HOUSEHOLD_SETUP_VERSION } : null;
};

/**
 * The setup, but only when it belongs to the district currently selected.
 *
 * The comparison is the whole point of storing the identifiers, and it is why switching district
 * silently disables the calculated bins instead of silently recalculating them for a route nobody
 * confirmed.
 */
export const setupFor = (
  stored: StoredHouseholdSetup | null,
  selection: { readonly providerId: string; readonly serviceAreaId: string } | null,
): StoredHouseholdSetup | null =>
  stored !== null &&
  selection !== null &&
  stored.providerId === selection.providerId &&
  stored.serviceAreaId === selection.serviceAreaId
    ? stored
    : null;

/**
 * The browser implementation. Every access is guarded: a private window, blocked site data, or a full
 * quota makes `localStorage` throw, and none of that is a reason for the application to fail.
 */
export const browserHouseholdSetupStore: HouseholdSetupStore = {
  read() {
    try {
      const raw = window.localStorage.getItem(HOUSEHOLD_SETUP_STORAGE_KEY);
      const setup = parseHouseholdSetup(raw);
      if (setup && raw && JSON.parse(raw).version === 1) browserHouseholdSetupStore.write(setup);
      return setup;
    } catch {
      return null;
    }
  },
  write(setup) {
    try {
      window.localStorage.setItem(
        HOUSEHOLD_SETUP_STORAGE_KEY,
        JSON.stringify({ ...setup, version: HOUSEHOLD_SETUP_VERSION }),
      );
      return true;
    } catch {
      return false;
    }
  },
  clear() {
    try {
      window.localStorage.removeItem(HOUSEHOLD_SETUP_STORAGE_KEY);
      return true;
    } catch {
      return false;
    }
  },
};
