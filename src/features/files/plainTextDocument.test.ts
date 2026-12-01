import { describe, expect, it } from 'vitest';
import { updatePlainText } from './plainTextDocument';

describe('editing TXT line endings', () => {
  it('keeps existing mixed endings and gives inserted lines the document ending', () => {
    const original = 'A\r\nB\nC\r';
    expect(updatePlainText('A\nB\nC\n', original, 'new\nA\nB\nC\n', '\r\n')).toBe('new\r\n' + original);
  });

  it('keeps both visible breaks when deleting the text between a lone CR and LF', () => {
    const draft = 'a\n\nb';
    const saved = updatePlainText('a\nX\nb', 'a\rX\nb', draft, '\r');
    expect(saved).toBe('a\r\r\nb');
    expect(saved.replace(/\r\n?/g, '\n')).toBe(draft);
  });
});
