import type { Pool } from 'pg';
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
const REVALIDATE_FULL_MS = 60000;

interface Group {
  key: Scope;
  clients: { resolve: (value: Head | undefined) => void; reject: (error: unknown) => void }[];
}

// Bound pending work independently of how many clients request the same
// scope. One statement in flight, one bounded group waiting for the next
// snapshot. Detach the group BEFORE dispatch, never after I/O.
export const headHints = (
  pool: Pool,
  { rate, query = readHeads }: { rate?: number; query?: typeof readHeads } = {},
): HeadReader => {
  const hints = new Map<string, { head: Head; until: number }>();
  const waiting = new Map<string, Group>();
  let clients = 0;
  let running = false;
  let next = 0;
  let deadline = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const rejectWaiting = () => {
    for (const g of waiting.values()) for (const c of g.clients) c.reject(new ReadBusy());
    waiting.clear();
    clients = 0;
  };
  const schedule = () => {
    if (timer || !waiting.size) return;
    const now = performance.now();
    const due = running ? deadline : Math.min(deadline, next);
    timer = setTimeout(
      () => {
        timer = undefined;
        void flush();
      },
      Math.max(0, Math.ceil(due - now)),
    );
  };
  const flush = async () => {
    if (!waiting.size) return;
    const now = performance.now();
    if (now >= deadline) return rejectWaiting();
    if (running || now < next) return schedule();
    const pending = Array.from(waiting, ([id, group]) => {
      const hint = hints.get(id);
      return { ...group, id, previous: hint && now < hint.until ? hint.head : undefined };
    });
    waiting.clear();
    clients = 0;
    running = true;
    next = now + (rate ? 1000 / rate : 0);
    try {
      const rows = await query(pool, pending);
      pending.forEach(({ clients: requested, id, previous }, index) => {
        try {
          const decode = rows[index];
          if (!decode) throw Error('Missing source result.');
          const head = decode();
          if (!head || head !== previous) {
            hints.delete(id);
            if (head && Buffer.byteLength(JSON.stringify(head)) <= MAX_HINT_BYTES) {
              if (hints.size >= MAX_SCOPES) hints.delete(hints.keys().next().value ?? '');
              hints.set(id, { head, until: performance.now() + REVALIDATE_FULL_MS });
            }
          }
          for (const c of requested) c.resolve(head);
        } catch (error) {
          for (const c of requested) c.reject(error);
        }
      });
    } catch (error) {
      for (const g of pending) for (const c of g.clients) c.reject(error);
    } finally {
      running = false;
      clearTimeout(timer);
      timer = undefined;
      schedule();
    }
  };
  return (client, key) => {
    if (client !== pool) throw Error('Incorrect reader pool.');
    const id = JSON.stringify([key.provider, key.scope]);
    const group = waiting.get(id);
    if (clients >= MAX_CLIENTS || (!group && waiting.size >= MAX_SCOPES))
      return Promise.reject(new ReadBusy());
    clients++;
    return new Promise<Head | undefined>((resolve, reject) => {
      if (!waiting.size) deadline = performance.now() + MAX_QUEUE_MS;
      if (group) group.clients.push({ resolve, reject });
      else waiting.set(id, { key, clients: [{ resolve, reject }] });
      schedule();
    });
  };
};
