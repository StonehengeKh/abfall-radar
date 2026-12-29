import assert from 'node:assert/strict';
import { planCalendar } from '../../src/sources/calendars';
import { planHousehold } from '../../src/sources/household';
import { openPool } from '../../src/sources/postgres';
import { DeclarationConflict, publish } from '../../src/sources/store';
import { calendar, cross, event, fixture, original, sourceFor } from './fixtures';

const pool = openPool(process.env.SOURCE_REFRESH_DATABASE_URL);
const time = '2027-02-08T09:00:00Z';
const [kind, mode] = process.argv.slice(2);
const runtime = fixture(
  time,
  mode === 'cross' ? cross : mode === '304' ? 304 : mode === 'outage' ? 503 : original,
);
const fetch = runtime.fetch;
let leakedValidator = false;
runtime.fetch = async (input, init) => {
  if (String(input).includes('2028'))
    return new Response(calendar(event('future', '2028-04-04')), {
      headers: { 'content-type': 'text/calendar' },
    });
  if (String(input).includes('reissued') && mode === '304')
    leakedValidator ||= new Headers(init?.headers).has('if-none-match');
  return fetch(input, init);
};
const docs = fixture(time, 503, 503);
if (mode === 'verified')
  docs.fetch = async () =>
    new Response('test image', { headers: { 'content-type': 'image/jpeg' } });
try {
  const plan =
    kind === 'household'
      ? await planHousehold(pool, docs)
      : await planCalendar(pool, sourceFor(), runtime);
  assert(!leakedValidator);
  console.log(JSON.stringify(await publish(pool, plan)));
} catch (error) {
  console.error(error instanceof DeclarationConflict ? error.problem : 'publication failed');
  process.exitCode = 1;
} finally {
  await pool.end();
}
