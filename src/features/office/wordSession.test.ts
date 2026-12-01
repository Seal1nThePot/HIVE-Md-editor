import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseWordTransition, sendWordRequest, type WordRequest, type WordResult } from './wordSession';

const actionId = '11111111-1111-4111-8111-111111111111';
const insert: WordRequest = { kind: 'insertParagraph', generation: 3, actionId, args: { address: 'p/4', side: 'before' } };
const forward = { actionId, fromGeneration: 3, toGeneration: 4, previousFocusAddress: 'p/4', focusAddress: 'p/4', insertedIndex: 4, delta: 1 };
const state: WordResult = { content: { kind: 'word', sections: [], images: {}, warnings: [] }, generation: 4, revision: 0,
  dirty: true, canUndo: true, canRedo: false };
const url = 'http://127.0.0.1/api/office-preview/session/word';
const header = 'X-Hive-Word-Paragraph-Transition';

afterEach(() => vi.unstubAllGlobals());

describe('Word paragraph transition', () => {
  it('accepts the confirmed insertion and corresponding undo, including numeric address reuse', () => {
    expect(parseWordTransition(JSON.stringify(forward), insert, 4)).toEqual(forward);
    const undo: WordRequest = { actionId, kind: 'undo', generation: 4 };
    const reverse = { ...forward, fromGeneration: 4, toGeneration: 5, delta: -1 };
    expect(parseWordTransition(JSON.stringify(reverse), undo, 5)).toEqual(reverse);
  });

  it.each([
    { actionId: 'other-action' }, { fromGeneration: 2 }, { toGeneration: 5 }, { focusAddress: 'p/5' },
    { previousFocusAddress: 'p/3' }, { insertedIndex: 3000 }, { delta: -1 }, { focusAddress: 't/0/r/0/c/0/p/0' },
  ])('ignores an unrelated or invalid focus mapping (%o)', alteration => {
    expect(parseWordTransition(JSON.stringify({ ...forward, ...alteration }), insert, 4)).toBeUndefined();
  });

  it('uses the original body on retry and only accepts the exact next generation', async () => {
    const request = vi.fn().mockRejectedValueOnce(new Error('lost first response'))
      .mockResolvedValueOnce(new Response(JSON.stringify(state), { headers: { [header]: JSON.stringify(forward) } }));
    vi.stubGlobal('fetch', request);
    const result = await sendWordRequest(url, insert);
    expect(result.transition).toEqual(forward);
    expect(request.mock.calls.map(([target, options]) => [target, options.body])).toEqual([
      [url, JSON.stringify(insert)], [url, JSON.stringify(insert)],
    ]);
    request.mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ ...state, generation: 5 }))));
    await expect(sendWordRequest(url, insert)).rejects.toMatchObject({ requestUncertain: true });
  });

  it('commits confirmed state with a cleared focus when the expected mapping is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(state))));
    await expect(sendWordRequest(url, insert)).resolves.toMatchObject({ state, transition: undefined, unsafeTransition: true });
  });
});
