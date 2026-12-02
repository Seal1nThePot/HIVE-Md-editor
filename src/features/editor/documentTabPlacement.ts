import type { RefObject } from 'react';
import type { PanelWorkspaceApi } from '../workspace/PanelFrame';
import { PRIMARY_EDITOR } from '../workspace/workspacePolicy';
import type { EditorSession } from './editorSessionTypes';

export function selectDocumentTab(
  preferred: string,
  windowTabs: readonly string[] | undefined,
  fallbackTabs: readonly string[],
  canUseLanding: (id: string) => boolean,
) {
  const parent = !windowTabs || windowTabs.includes(preferred) ? preferred : windowTabs[0] ?? PRIMARY_EDITOR;
  const landing = [parent, ...(windowTabs ?? fallbackTabs)].find(canUseLanding);
  return { parent, landing };
}

type Placement = ReturnType<typeof selectDocumentTab> & { valid: () => boolean };
type Workspace = Pick<PanelWorkspaceApi, 'documentTabIds' | 'open' | 'openDocumentTab'>;

export function documentTabPlacement(
  workspace: Workspace,
  sessions: RefObject<Map<string, EditorSession>>,
  active: RefObject<string>,
  isComposing: () => boolean,
) {
  function ids(owner = document) {
    return workspace.documentTabIds(owner);
  }

  function ownerForOpen(owner = document) {
    return owner !== document && ids(owner).length ? owner : document;
  }

  function canUseLanding(id: string, owner = document) {
    const session = sessions.current.get(id);
    return !!session?.landing && !session.dirty && !session.view?.composing && !isComposing() && ids(owner).includes(id);
  }

  function capture(owner: Document, preferred = active.current): Placement {
    const decision = selectDocumentTab(preferred, ids(owner), [], id => canUseLanding(id, owner));
    const { landing } = decision;
    const original = landing ? sessions.current.get(landing) : undefined;
    const version = original?.contentVersion;
    const valid = () => !!landing && sessions.current.get(landing) === original &&
      original?.contentVersion === version && canUseLanding(landing, owner);
    return { ...decision, valid };
  }

  function activate(session: EditorSession, placement: Placement) {
    if (placement.landing === session.id) {
      if (!placement.valid()) return false;
      Object.assign(sessions.current.get(session.id)!, session, { landing: false });
      workspace.open(session.id);
      return true;
    }
    sessions.current.set(session.id, session);
    if (workspace.openDocumentTab(session.id, placement.parent) === 'succeeded') return true;
    sessions.current.delete(session.id);
    return false;
  }

  function clearTransient(id: string) {
    const session = sessions.current.get(id);
    if (id === PRIMARY_EDITOR && session) {
      session.office = undefined;
      session.plainText = undefined;
      session.dirty = false;
      session.landing = true;
      session.contentVersion = (session.contentVersion || 0) + 1;
    } else {
      sessions.current.delete(id);
    }
  }

  return { ids, ownerForOpen, canUseLanding, capture, activate, clearTransient };
}

export type DocumentTabPlacement = ReturnType<typeof documentTabPlacement>;
