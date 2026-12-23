import { storage } from 'wxt/utils/storage';
import { z } from 'zod';
import { type CacheKeyParts, toCacheKey } from './cache-key';
import { type Knowledge, KnowledgeSchema } from './schedule-knowledge';

/** Fallback for one area. On a normal read a refused record write leaves
 * one complete decision here. If the record cannot be read, only merge
 * into this writer's component. Never infer ownership from write time.
 * An explicit withdrawal replaces this item and the record independently.
 */
/** Components beyond this are folded into one, which the knowledge's own bound keeps small. */
export const MAX_GUARD_COMPONENTS = 8;

const GUARD_PREFIX = 'local:schedule-tombstones:' as const;

/** The writer id of a component folded from several workers': nobody's own. */
export const FOLDED_WRITER = 'folded';

const ComponentSchema = z.strictObject({
  writer: z.string().min(1),
  knowledge: KnowledgeSchema,
});

export type GuardComponent = z.infer<typeof ComponentSchema>;

export const GuardSchema = z.strictObject({
  version: z.literal(1),
  origin: z.string().min(1),
  providerId: z.string().min(1),
  serviceAreaId: z.string().min(1),
  // The opposite barrier this complete decision superseded. Used only
  // when a split withdrawal left the two items in different histories.
  replaces: z.string().min(1).optional(),
  detached: z.literal(true).optional(),
  floor: KnowledgeSchema.optional(),
  withdrawal: z.strictObject({ id: z.string().min(1) }).optional(),
  components: z.array(ComponentSchema).max(MAX_GUARD_COMPONENTS),
});

export type Guard = z.infer<typeof GuardSchema>;

/**
 * The withdrawal identity a guard that cannot be parsed is read as. A guard is only ever written to protect, so one that
 * is present and unreadable is taken to withdraw everything the record holds; the next answer recovers the area under
 * this identity and replaces the guard.
 */
export const UNREADABLE_GUARD = 'unreadable-guard';

export const guardKeyOf = (parts: CacheKeyParts): `local:${string}` =>
  `${GUARD_PREFIX}${toCacheKey(parts)}`;

export const emptyGuard = (parts: CacheKeyParts): Guard => ({
  version: 1,
  origin: parts.origin,
  providerId: parts.providerId,
  serviceAreaId: parts.serviceAreaId,
  components: [],
});

/**
 * The area's guard: `undefined` when it has none. Rejects when storage refuses the read. A guard that does not parse,
 * claims another identity, or holds knowledge `isValid` refuses is read as a withdrawal (`UNREADABLE_GUARD`).
 */
export const readGuard = async (
  parts: CacheKeyParts,
  isValid: (knowledge: Knowledge) => boolean,
): Promise<Guard | undefined> => {
  // A plain read: a defined item would add a read of its own on first use, outside the caller's retry.
  const raw = await storage.getItem<unknown>(guardKeyOf(parts));

  if (raw === null) {
    return undefined;
  }

  const parsed = GuardSchema.safeParse(raw);

  if (
    parsed.success &&
    parsed.data.origin === parts.origin &&
    parsed.data.providerId === parts.providerId &&
    parsed.data.serviceAreaId === parts.serviceAreaId &&
    (parsed.data.floor === undefined ||
      (isValid(parsed.data.floor) && parsed.data.floor.witnesses.every((w) => w.opaque))) &&
    parsed.data.components.every((component) => isValid(component.knowledge))
  ) {
    return parsed.data;
  }

  return { ...emptyGuard(parts), withdrawal: { id: UNREADABLE_GUARD } };
};

/** Writes the guard, or removes it when `guard` says nothing. Rejects when storage refuses. */
export const writeGuard = async (parts: CacheKeyParts, guard: Guard | undefined): Promise<void> => {
  if (guard === undefined || (guard.withdrawal === undefined && guard.components.length === 0)) {
    await storage.removeItem(guardKeyOf(parts));

    return;
  }

  await storage.setItem(guardKeyOf(parts), guard);
};

/** The guard with `writer`'s component set to `knowledge`, other writers' kept, folded when there are too many. */
export const withComponent = (
  guard: Guard,
  writer: string,
  knowledge: Knowledge,
  fold: (components: readonly Knowledge[]) => Knowledge | undefined,
): Guard => {
  const components = [
    ...guard.components.filter((component) => component.writer !== writer),
    { writer, knowledge },
  ];

  if (components.length <= MAX_GUARD_COMPONENTS) {
    return { ...guard, components };
  }

  const folded = fold(components.map((component) => component.knowledge));

  return {
    ...guard,
    components: folded === undefined ? [] : [{ writer: FOLDED_WRITER, knowledge: folded }],
  };
};
