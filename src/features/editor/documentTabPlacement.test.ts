import { describe, expect, it, vi } from 'vitest';
import { documentTabPlacement } from './documentTabPlacement';
import type { EditorSession } from './editorSessionTypes';

function session(id: string, landing = false): EditorSession {
  return { id, disk: null, state: null, view: null, dirty: false, landing };
}

describe('document tab placement', () => {
  it('chooses a background blank from the initiating window and preserves its session identity', () => {
    const main = {} as Document, other = {} as Document;
    const blank = session('editor:blank', true);
    const source = session('editor');
    const sessions = { current: new Map([[source.id, source], [blank.id, blank]]) };
    const workspace = {
      documentTabIds: (owner: Document) => owner === main ? [source.id, blank.id] : ['editor:detached'],
      open: vi.fn(),
      openDocumentTab: vi.fn(() => 'succeeded' as const),
    };
    const tabs = documentTabPlacement(workspace, sessions, { current: 'editor:detached' }, () => false);
    const placement = tabs.capture(main);
    expect(placement).toMatchObject({ parent: source.id, landing: blank.id });
    expect(tabs.capture(other).landing).toBeUndefined();
    expect(tabs.activate({ ...session(blank.id), office: true }, placement)).toBe(true);
    expect(sessions.current.get(blank.id)).toBe(blank);
    expect(blank).toMatchObject({ landing: false, office: true });
    expect(workspace.open).toHaveBeenCalledWith(blank.id);
    expect(workspace.openDocumentTab).not.toHaveBeenCalled();
  });

  it('rejects a captured blank after its version or window changes', () => {
    const owner = {} as Document;
    const blank = session('editor', true);
    const sessions = { current: new Map([[blank.id, blank]]) };
    let present = true;
    const workspace = {
      documentTabIds: () => present ? [blank.id] : [],
      open: vi.fn(),
      openDocumentTab: vi.fn(() => 'succeeded' as const),
    };
    const tabs = documentTabPlacement(workspace, sessions, { current: blank.id }, () => false);
    const stale = tabs.capture(owner);
    tabs.clearTransient(blank.id);
    expect(tabs.activate({ ...session(blank.id), office: true }, stale)).toBe(false);
    const moved = tabs.capture(owner);
    present = false;
    expect(tabs.activate({ ...session(blank.id), office: true }, moved)).toBe(false);
    expect(sessions.current.get(blank.id)).toBe(blank);
    expect(blank.landing).toBe(true);
    expect(workspace.open).not.toHaveBeenCalled();
  });
});
