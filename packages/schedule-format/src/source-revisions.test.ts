import { describe, expect, it } from 'vitest';
import { revisionVetoes, type SourceRevision } from './source-revisions';

const entry = (
  sequence: number,
  id: string,
  cancelled = false,
  modified: string | null = null,
): SourceRevision => ({ key: 'x', sequence, ids: [id], cancelled, modified });

describe('observed source authority across providers', () => {
  const first = entry(1, 'november');
  const moved = entry(2, 'december');
  const cancellation = entry(3, 'december', true);
  const restored = entry(4, 'december');
  it('orders a move, cancellation and reinstatement independently of arrival and repetition', () => {
    const independent = { ...first, key: 'z', ids: ['other'] };
    for (const history of [
      [first, moved],
      [moved, first, moved],
    ]) {
      expect([...revisionVetoes([...history, independent]).rejected]).toEqual(['november']);
      expect(revisionVetoes([cancellation, ...history, independent]).rejected).toEqual(
        new Set(['november', 'december']),
      );
      expect(revisionVetoes([restored, ...history, independent, cancellation]).rejected).toEqual(
        new Set(['november']),
      );
    }
  });
  it('keeps an undated cancellation beside a dated one until the sequence advances', () => {
    const dated = entry(3, 'december', true, '2026-11-29T08:00:00Z');
    const recent = entry(3, 'december', false, '2026-11-29T08:00:01Z');
    expect(revisionVetoes([dated, recent]).rejected.size).toBe(0);
    const old = revisionVetoes([dated, cancellation]);
    expect(revisionVetoes([...old.revisions, recent]).rejected.has('december')).toBe(true);
    expect(revisionVetoes([...old.revisions, recent, restored]).rejected.size).toBe(0);
  });
  it('vetoes both forms of an incomparable move and refuses cross-key cancellation conflicts', () => {
    expect(revisionVetoes([first, entry(1, 'moved')]).rejected).toEqual(
      new Set(['november', 'moved']),
    );
    expect(revisionVetoes([restored, { ...cancellation, key: 'other' }]).rejected).toEqual(
      new Set(['december']),
    );
  });
});
