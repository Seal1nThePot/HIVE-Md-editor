import {initialDockTree,leaf,type DockTree} from './panelLayout';
import {defaultWorkspace,type WorkspaceLayout} from './workspaceState';

export function legacyDockTree(): DockTree {
  const tree=initialDockTree();
  if(tree.type!=='split')throw new Error('Expected the file and editor split');
  return {...tree,b:{type:'split',id:'initial-chat',axis:'x',ratio:.68,a:tree.b,b:leaf('conversation')}};
}

export function legacyWorkspace(): WorkspaceLayout {
  const layout=defaultWorkspace();
  return {...layout,tree:legacyDockTree(),open:[...layout.open,'conversation']};
}
