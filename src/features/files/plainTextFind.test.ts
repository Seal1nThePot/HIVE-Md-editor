import { describe, expect, it } from 'vitest';
import { plainTextMatches } from './plainTextFind';

const offsets = (draft: string, query: string) => Array.from(plainTextMatches(draft, query));

describe('TXT find offsets', () => {
  it('treats punctuation, whitespace, and tabs as literal text', () => {
    expect(offsets('.* one\t .*\n.**', '.*')).toEqual([0, 8, 11]);
    expect(offsets('a\t b  c', '\t ')).toEqual([1]);
    expect(offsets('a\t b  c', '  ')).toEqual([4]);
    expect(offsets('a\t b  c', '')).toEqual([]);
  });

  it('keeps UTF-16 offsets aligned with the textarea across case folds and mixed scripts', () => {
    const draft = 'İ🌾中文Σ\n中🌾文ςσ\n中文';
    expect(offsets(draft, '中文')).toEqual([3, 14]);
    expect(offsets(draft, 'σ')).toEqual([5, 11, 12]);
    expect(offsets(draft, 'i')).toEqual([]);
    expect(offsets(draft, '🌾')).toEqual([1, 8]);
  });

  it('finds adjacent matches without counting overlapping occurrences', () => {
    expect(offsets('aaaAA', 'aa')).toEqual([0, 2]);
    expect(offsets('Alpha aLPHA', 'alpha')).toEqual([0, 6]);
  });

  it('keeps every occurrence when a document exceeds the initial match buffer', () => {
    const draft = 'x'.repeat(20000) + '词'.repeat(15000);
    const matches = plainTextMatches(draft, '词');
    expect(matches.length).toBe(15000);
    expect(matches[0]).toBe(20000);
    expect(matches[14999]).toBe(34999);
  });
});
