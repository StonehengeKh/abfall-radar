import { ZodError } from 'zod';
import { DeclarationConflict, SchemaError, StalePublication } from './store';

export const sourceFailure = (error: unknown) => {
  if (error instanceof StalePublication) return 'stale-plan';
  if (error instanceof DeclarationConflict) return error.problem;
  if (error instanceof SchemaError) throw error;
  if (error instanceof ZodError) return 'invalid-source-state';
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    if (error.code === '55P03') return 'lock-timeout';
    if (error.code === '40001' || error.code === '40P01') return 'transaction-conflict';
    if (!/^(22|23|P0)/.test(error.code)) throw error;
    return 'publication-rejected';
  }
  if (error instanceof Error && /connection|socket|timeout/i.test(error.message)) throw error;
  return 'invalid-source-state';
};
