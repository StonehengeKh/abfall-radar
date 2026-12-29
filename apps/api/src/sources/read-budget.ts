import type { Pool } from 'pg';
import { QUERY_TIMEOUT_MS } from './postgres';
import { type Head, type HeadReader, readHeads, type Scope } from './store';

// Process-local admission, independent of client IPs and reverse proxy headers.
// Use monotonic time even when the source clock moves or is simulated.
export const admission = (rate: number, burst: number, now = () => performance.now()) => {
  let tokens = burst;
  let last = now();
  return () => {
    const at = now();
    tokens = Math.min(burst, tokens + (Math.max(0, at - last) * rate) / 1000);
    last = at;
    if (tokens < 1) return false;
    tokens--;
    return true;
  };
};

// Only combine requests which arrived BEFORE issuing the SQL statement.
// Never attach a new caller to a query which might predate a publication.
export const batch = <T>(run: () => Promise<T>) => {
  let queued: Promise<T> | undefined;
  return () => {
    queued ??= new Promise<T>((resolve, reject) => {
      setImmediate(() => {
        queued = undefined;
        run().then(resolve, reject);
      });
    });
    return queued;
  };
};

export class ReadBusy extends Error {}

const MAX_CLIENTS = 512;
const MAX_SCOPES = 48;
const MAX_QUEUE_MS = 1500;
const MAX_HINT_BYTES = 512 * 1024;
// A burst progresses in slices. Bound both stalled admission and the whole
// read (the original queue plus driver budget), even on repeated changes.
const MAX_PAYLOADS = 6;
const MAX_READ_MS = MAX_QUEUE_MS + QUERY_TIMEOUT_MS;

interface Group {
  key: Scope;
  expires: number;
  clients: { resolve: (value: Head | undefined) => void; reject: (error: unknown) => void }[];
}

const rejectGroup = (group: Group, error: unknown) => {
  for (const client of group.clients) client.reject(error);
};

interface Active extends Group {
  timeout: ReturnType<typeof setTimeout>;
}

// LRU bounds residency, never freshness. Every reuse requires SQL confirmation.
// A large publication can be served without displacing all the other areas.
const remember = (hints: Map<string, Head>, id: string, head: Head | undefined) => {
  const prior = hints.get(id);
  hints.delete(id);
  if (!head || (head !== prior && Buffer.byteLength(JSON.stringify(head)) > MAX_HINT_BYTES)) return;
  if (hints.size >= MAX_SCOPES) hints.delete(hints.keys().next().value ?? '');
  hints.set(id, head);
};

export const headHints = (
  pool: Pool,
  { rate, query = readHeads }: { rate?: number; query?: typeof readHeads } = {},
): HeadReader => {
  const hints = new Map<string, Head>();
  const waiting = new Map<string, Group>();
  // No request can join active work while SQL is in flight. Admit waiting
  // callers between slices only, before taking the next MVCC snapshot.
  const active = new Map<string, Active>();
  let waitingClients = 0;
  let running = false;
  let next = 0;
  let queueTimeout: ReturnType<typeof setTimeout> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const admit = () => {
    let count = 0;
    for (const group of active.values()) count += group.clients.length;
    for (const [id, group] of waiting) {
      const current = active.get(id);
      if (count + group.clients.length > MAX_CLIENTS || (!current && active.size >= MAX_SCOPES))
        break;
      waiting.delete(id);
      count += group.clients.length;
      waitingClients -= group.clients.length;
      if (current) current.clients.push(...group.clients);
      else {
        const timeout = setTimeout(
          () => {
            active.delete(id);
            rejectGroup(group, new ReadBusy());
          },
          Math.max(0, Math.ceil(group.expires - performance.now())),
        );
        active.set(id, { ...group, timeout });
      }
    }
    if (!waiting.size) clearTimeout(queueTimeout);
  };

  const schedule = () => {
    if (timer || running || (!waiting.size && !active.size)) return;
    timer = setTimeout(
      () => {
        timer = undefined;
        void flush();
      },
      Math.max(0, Math.ceil(next - performance.now())),
    );
  };

  const finish = (id: string, group: Active) => {
    clearTimeout(group.timeout);
    active.delete(id);
  };

  const flush = async () => {
    if (performance.now() < next) return schedule();
    admit();
    if (!active.size) return;
    const pending = [];
    // The first scopes can fetch publications. Extra warm keys may only
    // confirm a head or retrieve metadata for an identical publication.
    for (const [id, group] of active) {
      const previous = hints.get(id);
      const checkOnly: boolean = pending.length >= MAX_PAYLOADS;
      if (checkOnly && !previous) continue;
      pending.push({ id, group, key: group.key, previous, checkOnly });
    }
    running = true;
    next = performance.now() + (rate ? 1000 / rate : 0);
    try {
      const rows = await query(pool, pending);
      for (const [index, item] of pending.entries()) {
        const { id, group } = item;
        if (!active.has(id)) continue;
        const decode = rows[index];
        if (decode === null && item.checkOnly) {
          // A new fingerprint needs a payload slot. Keep queue position
          // and deadline, then read all fields again in a fresh snapshot.
          hints.delete(id);
          continue;
        }
        finish(id, group);
        try {
          if (!decode) throw Error('Missing source result.');
          if (performance.now() >= group.expires) throw new ReadBusy();
          const head = decode();
          remember(hints, id, head);
          for (const client of group.clients) client.resolve(head);
        } catch (error) {
          rejectGroup(group, error);
        }
      }
    } catch (error) {
      for (const { id, group } of pending) {
        finish(id, group);
        rejectGroup(group, error);
      }
    } finally {
      running = false;
      schedule();
    }
  };

  return (client, key) => {
    if (client !== pool) throw Error('Incorrect reader pool.');
    const id = JSON.stringify([key.provider, key.scope]);
    const group = waiting.get(id);
    if (waitingClients >= MAX_CLIENTS || (!group && waiting.size >= MAX_SCOPES))
      return Promise.reject(new ReadBusy());
    waitingClients++;
    return new Promise<Head | undefined>((resolve, reject) => {
      if (!waiting.size) {
        queueTimeout = setTimeout(() => {
          for (const group of waiting.values()) rejectGroup(group, new ReadBusy());
          waiting.clear();
          waitingClients = 0;
        }, MAX_QUEUE_MS);
      }
      if (group) group.clients.push({ resolve, reject });
      else
        waiting.set(id, {
          key,
          expires: performance.now() + MAX_READ_MS,
          clients: [{ resolve, reject }],
        });
      schedule();
    });
  };
};
