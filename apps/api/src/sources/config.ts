import { connectionOptions } from './postgres';

/** Development remains zero-config. A production process must select its
 * authority explicitly. Database credentials are only consumed by the API. */
export const sourceConfig = (env: NodeJS.ProcessEnv) => {
  const url = env.SOURCE_READ_DATABASE_URL;
  const mode =
    env.SOURCE_STORAGE ??
    (url !== undefined ? 'postgres' : env.NODE_ENV === 'production' ? undefined : 'local');
  if (mode === 'local' && url === undefined) return {};
  if (mode !== 'postgres' || !url)
    throw Error('Select SOURCE_STORAGE=local or configure postgres with SOURCE_READ_DATABASE_URL.');
  connectionOptions(url);
  const rate = env.SOURCE_READS_PER_SECOND;
  if (rate === undefined) return { sourceReadUrl: url };
  if (!/^(?:[1-9]\d?|100)$/.test(rate)) throw Error('SOURCE_READS_PER_SECOND must be 1–100.');
  return { sourceReadUrl: url, sourceReadsPerSecond: Number(rate) };
};
