import { z } from 'zod';
import type { GatewayFailure } from '@/src/messaging/contract';

// Only short, temporary transport / service interruptions. Never turn
// disputed evidence, a withdrawn area or a long embargo into a retry.
export const retryDelay = (failure: GatewayFailure): number | undefined => {
  if (failure.kind === 'network' || failure.kind === 'timeout') {
    if (failure.operation !== 'getHouseholdRules' && failure.operation !== 'listCollectionEvents')
      return;
  } else if (failure.kind === 'problem' || failure.kind === 'invalid_response') {
    if (failure.kind === 'problem' && failure.code === 'UPSTREAM_SOURCE_INVALID') return;
    if (![429, 502, 503, 504].includes(failure.status)) return;
    if (
      failure.kind === 'problem' &&
      failure.status === 503 &&
      !['SERVICE_BUSY', 'STORAGE_UNAVAILABLE'].includes(failure.code)
    )
      return;
  } else return;
  const minimum = ('retryAfterMs' in failure && failure.retryAfterMs) || 0;
  if (minimum > 2000) return;
  return Math.max(250, minimum) + Math.floor(Math.random() * 151);
};

// MV3 can lose a timer with its worker. A one-shot alarm carries only
// the original decision guards. It never authorizes or stores a payload.
const prefix = 'abfall-radar-recovery:';
const Ticket = z.strictObject({
  inputs: z.string().max(2048),
  start: z.number().int().nonnegative(),
});
export type Recovery = z.infer<typeof Ticket>;
export const recoveryFrom = (name: string): Recovery | undefined => {
  if (!name.startsWith(prefix) || name.length > 4096) return;
  try {
    return Ticket.parse(JSON.parse(name.slice(prefix.length)));
  } catch {
    return;
  }
};

export const armRecovery = async (ticket: Recovery) => {
  const name = prefix + JSON.stringify(ticket);
  try {
    await browser.alarms.create(name, { when: ticket.start + 30000 });
  } catch {
    // The short in-worker retry remains available without the fallback.
  }
  return async () => {
    try {
      await browser.alarms.clear(name);
    } catch {
      // A surviving alarm still faces the freshness and morning guards.
    }
  };
};
