import ImageFileView from '../features/files/ImageFileView';
import PlainTextView from '../features/files/PlainTextView';
import { PlainTextDocument, type PlainTextReadMode } from '../features/files/plainTextDocument';
import { retireDeletedImage } from '../features/files/imageSession';
import { resolveLinkTarget } from '../features/editor/linkNavigation';
import { useApplyTheme } from '../features/theme/applyTheme';
import { flushThemeFiles } from '../features/theme/templateFiles';
import { flushThemePreferences } from '../features/theme/themeStore';
import { applyStoredDocumentChange, mapStoredSessionContext } from '../features/editor/storedDocumentChanges';
import { Transaction, type EditorState } from '@codemirror/state';
import { captureEditorView } from '../features/editor/editorViewSnapshot';
import { requestApi } from './api';
import { activeEditor } from '../features/editor/activeEditor';
import { trashPreviewTabPrefix, type EditorSession } from '../features/editor/editorSessionTypes';
import type { Dialog } from '../features/editor/editorDialogTypes';
import { useDocumentPersistence } from '../features/files/useDocumentPersistence';
import { listNormalizationEvent } from '../features/editor/normalizeOrderedLists';
import { useFileActions } from '../features/files/useFileActions';
import { useViewSnapshots } from '../features/workspace/useViewSnapshots';
import { PanelFrame, PanelControls, emptyPanelFooter, type PanelChrome } from '../features/workspace/PanelFrame';
import { AppHeader } from './AppHeader';
import { useOffice } from '../features/office/useOffice';
import OfficeCloseDialog, { type OfficeCloseChoice } from '../features/office/OfficeCloseDialog';
import { isOfficePath, isPlainTextPath } from '../features/files/fileKinds';
import { isDrivePath } from '../features/files/localDocumentPath';
import { WindowAnnotationProvider, useWindowAnnotations } from '../features/annotations/windowAnnotations';
import { useAnnotationActions } from '../features/annotations/useAnnotationActions';
import HistoryPage, { type HistoryPageProps, type HistoryTab } from '../features/history/HistoryPage';
import { historyTextChanges, planHistoryText } from '../features/history/historyText';
import type { HistoryActor, HistoryOutline, HistoryRecord, HistorySection } from '../features/history/historyTypes';
import { useHistoryJournal } from '../features/history/useHistoryJournal';
import { useHumanHistory } from '../features/history/useHumanHistory';
import { runEditorCommand } from '../features/ribbon/editorCommands';
// Load the complete style stack with App, including in already-open Vite sessions.
import "./styles.css";
import "../features/annotations/annotations.css";
import "../features/workspace/workbench-v3.css";
import "../features/workspace/free-workspace.css";
import "../features/workspace/panel-chrome.css";
import "../features/editor/editor-tabs.css";
import { documentMatchesText } from '../features/editor/documentText';
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState, type RefObject
} from "react";
import { WorkspaceProvider, useFileWorkspace, type WorkspaceInfo } from "../features/files/WorkspaceContext";
import EditorStatusBar, { useStatusPreferences } from "../features/editor/EditorStatusBar";
import "../features/files/files.css";
import TrashPanel, { type TrashRecord } from '../features/files/TrashPanel';
import TrashDocumentPreview, { loadTrashDocument } from '../features/files/TrashDocumentPreview';
import RepositoryPanel from '../features/files/RepositoryPanel';
import FileExplorer, { type FileAction } from "../features/files/FileExplorer";
import FilePicker from '../features/files/FilePicker';
import { readRecentDocuments, rememberRecentDocument } from '../features/files/recentDocuments';
import NewTabPage, { NewTabButton } from '../features/editor/NewTabPage';
import { flattenEntries, parentPath, type Entry } from "../features/files/explorerState";
import { applyWorkspaceTreeReport, initialWorkspaceTreeStatus, type WorkspaceTreeReport } from "../features/files/workspaceSync";
import QuickOpenPanel from '../features/files/QuickOpenPanel';
import { useQuickOpen } from '../features/files/useQuickOpen';
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { undo as undoDocument, redo as redoDocument } from '@codemirror/commands';
import {

    CheckCheck, ContentsPanel,
    DocumentsPanel,
    FileImage,
    Highlighter,
    Icon,
    iconComponent, NoteProperties,
    OutlinesPanel, ScratchPanel,
    Trash2,
    X
} from "../shared/icons";
import Editor, { rebindDocumentUpdates } from "../features/editor/Editor";
import { prepareDocumentTabClose } from '../features/editor/closeDocumentTab';
import FindReplacePanel from '../features/editor/FindReplacePanel';
import NotePropertiesPanel from '../features/editor/NotePropertiesDialog';
import EditorInsertDialog, { type InsertTarget } from '../features/editor/EditorInsertDialog';
import TableOfContents from '../features/outline/TableOfContentsPanel';
import type { RibbonCommand } from '../features/ribbon/Ribbon';
import Ribbon from "../features/ribbon/Ribbon";
import OfficeDocumentBar from '../features/ribbon/OfficeDocumentBar';
import WritingOutline from "../features/outline/WritingOutlineV2";
import { targetForNode, type WritingNode } from "../features/outline/writingNodes";
import { useWritingNodes } from "../features/outline/useWritingNodes";
import { usePanelWorkspace, type PanelWorkspacePlacement } from "../features/workspace/usePanelWorkspace";
import { isEditorPanel, OFFICE_EDITOR, PRIMARY_EDITOR } from "../features/workspace/workspacePolicy";
import { findPanelGroup, omitWorkspacePanels } from "../features/workspace/workspaceState";
import ViewControls from "../features/workspace/ViewControls";
import PanelIconRail from "../features/workspace/PanelIconRail";
import type { DockEdge } from "../features/workspace/panelLayout";
import { useReferenceSources } from '../features/chat/referenceSources';
import WorkspaceTabs from "../features/workspace/WorkspaceTabs";
import RailEdgeHandle from "../features/workspace/RailEdgeHandle";
import { ShortcutPreferencesProvider, useShortcutPreferences } from '../features/settings/ShortcutPreferences';
import { matchesShortcut, shortcutLabel } from '../features/settings/shortcuts';
import SettingsPage, { type SettingsSection } from "../features/settings/SettingsPage";
import { usePlugins } from '../features/settings/usePlugins';
import { freezeWorkspaceInput } from './freezeWorkspaceInput';
import { useAppearance } from "../features/settings/useAppearance";
import { useAnnotationPreferences } from '../features/settings/useAnnotationPreferences';
import { usePanelIconDragPreferences } from '../features/settings/usePanelIconDragPreferences';
import InlineAnnotationEditor, {
    type InlineAnnotationRequest,
} from "../features/annotations/InlineAnnotationEditor";
import ScratchPad from "../features/scratch/ScratchPad";
import { useTextAnnotations } from "../features/annotations/useTextAnnotations";
import AnnotationPanel from "../features/annotations/AnnotationPanel";
import { createPortal } from 'react-dom';
import { DesktopPanel, DesktopPanelsProvider, useDesktopPanels } from '../features/workspace/DesktopPanels';
import {
    type AnnotationSource
} from "../features/annotations/annotations";
import {
    headings,
    mapAnchor,
    minimalReplacement, type Anchor, type Proposal,
    type UndoEdit
} from "../shared/core";

const uid = () => crypto.randomUUID();
const pathLeaf = (path: string) => path.split(/[\\/]/).at(-1) || path;
const SCRATCH_TOOLBAR = 'scratch';
const releaseLocalText = (path: string) => { void window.hiveDesktop?.releaseLocalText?.(path).catch(() => {}); };

type OfficeCloseRequest = {
  id: string;
  sessionId: string;
  name: string;
  owner: Document;
  busy?: boolean;
  promise: Promise<boolean>;
  resolve: (closed: boolean) => void;
};
const FileTextIcon=iconComponent('file.text');
const railIcons:Record<string,typeof FileTextIcon>={
  files:DocumentsPanel,'quick-open':DocumentsPanel,repositories:iconComponent('panel.repositories'),
  outline:OutlinesPanel,toc:ContentsPanel,scratch:ScratchPanel,annotations:Highlighter,properties:NoteProperties,
  search:iconComponent('editor.findReplace'),trash:Trash2,
};

type RepositoryPanelPlacement=PanelWorkspacePlacement & {activeEditor:string};

export default function App() {
  useApplyTheme();
  const [current,setCurrent]=useState<{info:WorkspaceInfo;placement?:RepositoryPanelPlacement}|null>(null);
  const [error,setError]=useState(''),[attempt,setAttempt]=useState(0);
  const capturePlacement=useRef<(()=>RepositoryPanelPlacement)|null>(null);
  useEffect(()=>{let alive=true;fetch('/api/workspace').then(async response=>{const data=await response.json();if(!response.ok)throw new Error(data.error);if(alive){setCurrent({info:data});setError('');}}).catch(error=>{if(alive)setError(error.message);});return()=>{alive=false;};},[attempt]);
  if(!current)return <div className="workspace-loading" role="status">{error||'正在打开写作空间…'}{error&&<button onClick={()=>setAttempt(value=>value+1)}>重试</button>}</div>;
  const {info,placement}=current;
  function changeWorkspace(next:WorkspaceInfo){
    setCurrent({info:next,placement:next.id===info.id?placement:capturePlacement.current?.()});
  }
  return <WindowAnnotationProvider scopeKey={info.id}><DesktopPanelsProvider>
    <WorkspaceProvider key={info.id} info={info} onChange={changeWorkspace}><ShortcutPreferencesProvider>
      <WritingApp initialPlacement={placement} capturePlacement={capturePlacement}/>
    </ShortcutPreferencesProvider></WorkspaceProvider>
  </DesktopPanelsProvider></WindowAnnotationProvider>;
}
function WritingApp({initialPlacement,capturePlacement}:{
  initialPlacement?:RepositoryPanelPlacement;
  capturePlacement:RefObject<(()=>RepositoryPanelPlacement)|null>;
}) {
  const desktopPanels = useDesktopPanels();
  const latestDesktop = useRef(desktopPanels);
  latestDesktop.current = desktopPanels;
  const {bindings:shortcutBindings}=useShortcutPreferences();
  const {markedPanels}=useWindowAnnotations();
  const closing = useRef(false);
  const [closingWindow,setClosingWindow] = useState(false);
  const fileWorkspace=useFileWorkspace(),request=fileWorkspace.request;
  const showHiveAgent = async (page:'chat'|'models') => {
    if(!window.hiveDesktop?.openHiveAgent)throw new Error('请在 Windows 桌面版中打开 Hive-agent。');
    await window.hiveDesktop.openHiveAgent(page);
  };
  const openHiveAgent = () => {void showHiveAgent('chat').catch(failure=>setError((failure as Error).message));};
  const history=useHistoryJournal();
  const humanHistory=useHumanHistory(history);
  useEffect(()=>{void history.read();},[history.read]);
  const api=<T,>(url:string,body?:unknown)=>requestApi<T>(request,url,body);
  const statusPreferences=useStatusPreferences();
  const plugins=usePlugins();
  const statusPlugins=plugins.catalog?.plugins.filter(plugin=>plugin.enabled);
  const switching=useRef(false),structuring=useRef(false);
  const committingWorkspace=useRef(false);

  const workbenchRef = useRef<HTMLDivElement>(null);
  const activeTextSource = useRef<AnnotationSource>('document');
  const officeLocation = useRef<{ path: string; workspaceId?: string; tabId: string } | null>(null);
  const officeCloseRequest = useRef<OfficeCloseRequest | null>(null);
  const [officeClose,setOfficeClose] = useState<{request:OfficeCloseRequest;busy:boolean;error:string} | null>(null);
  useEffect(() => () => { officeCloseRequest.current?.resolve(false); }, []);
  const office = useOffice(()=>{
    if(activeSession.current===officeLocation.current?.tabId&&activeTextSource.current==='scratch'){
      activeTextSource.current='document';
      redraw();
    }
  });
  const openingOffice = useRef(false);
  const openingPlainText = useRef(new Map<string,Promise<void>>());
  const appearanceSettings=useAppearance();
  const annotationPreferences=useAnnotationPreferences();
  const panelIconDragPreferences=usePanelIconDragPreferences();
  const workspace = usePanelWorkspace(workbenchRef, id => {if(sessions.current.has(id))activateEditor(id);},28*appearanceSettings.appearance.uiScale/100,appearanceSettings.appearance.panelLockGesture,initialPlacement);
  const [initialSessions]=useState(()=>new Map<string,EditorSession>(
    [...new Set([PRIMARY_EDITOR,...(initialPlacement?.layout.open??[]),...(initialPlacement?.layout.minimized??[])])]
      .filter(isEditorPanel)
      .map(id=>[id,{id,disk:null,state:null,view:null,dirty:false,landing:true}]),
  ));
  const sessions = useRef(initialSessions);
  useEffect(() => () => {
    for (const session of sessions.current.values()) if (session.plainText) releaseLocalText(session.plainText.path);
  }, []);
  const [recentOwner,setRecentOwner]=useState<Document|null>(null),[newNoteBusy,setNewNoteBusy]=useState(false),[renameRequest,setRenameRequest]=useState<{path:string;key:string}>();
  const recentOpen=!!recentOwner;
  const [ownedSearch,setOwnedSearch]=useState<Record<string,{replace:boolean;token:number}>>({});
  const [propertiesOwner,setPropertiesOwner]=useState<string>();
  const creatingNote=useRef(false);
  const activeSession = useRef(initialPlacement?.activeEditor??PRIMARY_EDITOR), syncingSessions = useRef(false);
  useLayoutEffect(()=>{
    capturePlacement.current=()=>{
      const placement=workspace.capturePlacement();
      const layout=omitWorkspacePanels(placement.layout,id=>{
        const session=sessions.current.get(id);
        return id===PRIMARY_EDITOR||id!=='repositories'&&!session?.office&&!id.startsWith(trashPreviewTabPrefix)&&!session?.external&&!session?.plainText;
      });
      const openEditors=layout.open.filter(isEditorPanel);
      const primaryTab=findPanelGroup(layout.tree,PRIMARY_EDITOR)?.active??PRIMARY_EDITOR;
      const activeEditor=[activeSession.current,primaryTab].find(id=>openEditors.includes(id))??openEditors[0]??PRIMARY_EDITOR;
      // The repository owns the sessions. A retained editor slot starts on a blank landing page.
      return {...placement,layout,activeEditor};
    };
  });
  const active = useMemo(() => activeEditor(sessions, activeSession), [sessions, activeSession]);
  const {view, disk, editorState} = active;
  const activeEditorId = activeSession.current;
  const officeSelected = office.active && activeEditorId === officeLocation.current?.tabId;
  const officeActive = officeSelected && activeTextSource.current !== 'scratch';
  const currentSession = active.session;
  const plainTextSelected = !!currentSession?.plainText;
  const plainTextActive = plainTextSelected && activeTextSource.current !== 'scratch';
  const file = currentSession?.imagePath || currentSession?.disk?.path || "";
  const dirty = currentSession?.dirty ?? false;
  const sessionCallbacks = useRef({update: (_id: string, _update: ViewUpdate) => {}, ready: (_id: string, _view: EditorView | null) => {},prepareScratch:null as (()=>Promise<boolean>)|null});
  const sessionBindings = useRef(new Map<string, {onUpdate:(update:ViewUpdate)=>void;onReady:(view:EditorView|null)=>void}>());
  const sessionScrollBindings=useRef(new Map<string,()=>void>());
  function bindings(id: string) {
    if (!sessionBindings.current.has(id)) sessionBindings.current.set(id, {onUpdate: update => sessionCallbacks.current.update(id, update), onReady: view => sessionCallbacks.current.ready(id, view)});
    return sessionBindings.current.get(id)!;
  }
  const editorIds = [...sessions.current.keys()];
  const canDetachDocumentTab=desktopPanels.enabled&&editorIds.filter(id=>workspace.isOpen(id)).length>=2;
  function panelLabel(id:string) {
    const session=sessions.current.get(id);
    if(session?.office)return office.session?.name || 'Office 文档';
    if(session?.plainText)return pathLeaf(session.plainText.path);
    if(session?.trashPreview)return '回收站 · '+(session.trashPreview.path.split('/').at(-1)||session.trashPreview.path);
    if(session)return session.landing?'新标签页':(session.imagePath||session.disk?.path||session.external?.disk.path)?.split('/').at(-1)||'未命名稿';
    return ({files:'文档','quick-open':'快速打开文档',repositories:'仓库管理',conversation:'对话',outline:'大纲',toc:'标题目录',scratch:'草稿',annotations:'标注',basis:'依据',search:'查找替换',trash:'回收站',properties:'笔记属性'} as Record<string,string>)[id]||id;
  }
  const leftPanel = workspace.panel("files"), leftOpen = workspace.isOpen("files");
  const [focusFileSearch,setFocusFileSearch]=useState(false);
  function documentTabs(owner:Document=document){
    return workspace.documentTabIds(owner);
  }
  function documentOwner(owner:Document=document){
    return owner!==document&&documentTabs(owner).length?owner:document;
  }
  function canUseLanding(id:string,owner:Document=document){
    const session=sessions.current.get(id);
    return !!session?.landing&&!session.dirty&&!session.view?.composing&&!desktopPanels.isComposing()&&documentTabs(owner).includes(id);
  }
  function tabPlacement(owner:Document){
    const tabs=documentTabs(owner);
    const parent=tabs.includes(activeSession.current)?activeSession.current:tabs[0]??PRIMARY_EDITOR;
    const landing=[parent,...tabs].find(id=>canUseLanding(id,owner));
    const original=landing?sessions.current.get(landing):undefined,version=original?.contentVersion;
    const valid=()=>!!landing&&sessions.current.get(landing)===original&&original?.contentVersion===version&&canUseLanding(landing,owner);
    return {parent,landing,valid};
  }
  function activateOpenedTab(session:EditorSession,placement:ReturnType<typeof tabPlacement>){
    if(placement.landing===session.id){
      if(!placement.valid())return false;
      Object.assign(sessions.current.get(session.id)!,session,{landing:false});
      workspace.open(session.id);
      return true;
    }
    sessions.current.set(session.id,session);
    if(workspace.openDocumentTab(session.id,placement.parent)==='succeeded')return true;
    sessions.current.delete(session.id);
    return false;
  }
  useEffect(()=>{
    if(!focusFileSearch)return;
    const control=leftPanel.ref.current?.querySelector<HTMLInputElement|HTMLButtonElement>('input[aria-label="筛选文件"],button[aria-label="查找文件"]');
    if(!control?.isConnected||control.disabled||!control.getClientRects().length)return;
    if(control.ownerDocument!==document)desktopPanels.focus('files');
    if(control.tagName==='BUTTON')control.click();else control.focus({preventScroll:true});
    setFocusFileSearch(false);
  });
  const scratchView = useRef<EditorView | null>(null);
  const searchInScratch=activeTextSource.current==='scratch';
  useEffect(()=>{
    if(!workspace.isOpen('scratch')&&activeTextSource.current==='scratch'){
      activeTextSource.current='document';
      redraw();
    }
  });
  const searchEditor=searchInScratch?scratchView.current:view.current;
  const propertiesOpen=workspace.isOpen('properties');
  useEffect(()=>{if(!propertiesOpen)setPropertiesOwner(undefined);},[propertiesOpen]);
  const proposal=useRef<Proposal|null>(null),undo=useRef<UndoEdit[]>([]),requestAnchor=useRef<Anchor|null>(null);
  const [entries, setEntries] = useState<Entry[]>([]),
    [tick, setTick] = useState(0);
  const [treeStatus,setTreeStatus]=useState(initialWorkspaceTreeStatus);
  const reportTree=useCallback((report:WorkspaceTreeReport)=>setTreeStatus(current=>applyWorkspaceTreeReport(current,report)),[]);
  const quickOpen=useQuickOpen(fileWorkspace.info.id,entries);
  const [quickOpenError,setQuickOpenError]=useState('');
  useEffect(()=>{if(file)rememberRecentDocument(fileWorkspace.info.id,file);},[fileWorkspace.info.id,file]);
  const [scratchReady, setScratchReady] = useState(0);
  const [annotationFocus,setAnnotationFocus]=useState<{id:string;nonce:number}|null>(null);
  const [outline, setOutline] = useState<ReturnType<typeof headings>>([]),
    [selection, setSelection] = useState({ from: 0, to: 0, text: "" }),
    [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState(""),[trashRevision,setTrashRevision]=useState(0);
  const [writingNodeId, setWritingNodeId] = useState<string | null>(null),
    [inlineRequest, setInlineRequest] =
      useState<InlineAnnotationRequest | null>(null);
  const [annotationTool,setAnnotationTool]=useState(false);
  // Several panels in the same native group share its document and annotation UI.
  const annotationOwners=new Map<string,Document>([['',document]]);
  for(const [id,popup] of desktopPanels.windows)annotationOwners.set(desktopPanels.owner(id),popup.document);
  const [historyOpen,setHistoryOpen]=useState(false),[historyBusy,setHistoryBusy]=useState(false),[historyError,setHistoryError]=useState('');
  const [historyLaunch,setHistoryLaunch]=useState<{tab:HistoryTab;version:number}>({tab:'snapshot',version:0});
  const [historyConflict,setHistoryConflict]=useState<HistoryPageProps['conflict']>();
  const historyRunning=useRef(false);
  const [trashDeleteRequest,setTrashDeleteRequest]=useState<import('../features/files/TrashPanel').TrashConfirmationRequest|null>(null);
  const trashDocumentReads=useRef(new Map<string,AbortController>());
  useEffect(()=>()=>{for(const controller of trashDocumentReads.current.values())controller.abort();},[]);
  const dismissInlineRequest = useCallback((request: InlineAnnotationRequest) => {
    setInlineRequest(current => current?.nonce === request.nonce ? null : current);
  }, []);
  const viewApplying=useRef(false),appAlive=useRef(true);
  useEffect(()=>{appAlive.current=true;return()=>{appAlive.current=false;};},[]);
  useEffect(()=>fileWorkspace.register(async()=>{humanHistory.flushAll();await history.wait();}),[fileWorkspace]);
  const [settings,setSettings]=useState(false),[settingsSection,setSettingsSection]=useState<SettingsSection>('appearance'),[settingsRestoreKey,setSettingsRestoreKey]=useState(0);
  const [dialog, setDialog] = useState<Dialog | null>(null),
    [error, setErrorToast] = useState<{message:string;persistent:boolean} | null>(null),
    [notice, setNotice] = useState(""),
    [help, setHelp] = useState(false);
  const setError=useCallback((message:string,persistent=false)=>setErrorToast(message?{message,persistent}:null),[]);
  const [fileActivity, setFileActivity] = useState<'idle'|'opening'|'busy'>('idle'),
    [confirm, setConfirm] = useState<{
      text: string;
      action: () => void;
    } | null>(null);
  const fileBusy=fileActivity!=='idle';
  const setFileBusy=(busy:boolean,openingFile:boolean)=>setFileActivity(busy?(openingFile?'opening':'busy'):'idle');
  const references=useReferenceSources(fileWorkspace.info.id,file||'@'+activeEditorId);
  const annotations = useTextAnnotations(
    file,
    view,
    scratchView,
    scratchReady,
    setError,
  );
  const {markText,showLocalAnnotation,unmarkText,locateAnnotation,reanchorAnnotation,cancelAnnotations}=useAnnotationActions({
    annotations,view,scratchView,activeTextSource,disk,file,activeSession,workspace,chooseSidebar,setError,setInlineRequest,setAnnotationFocus:id=>setAnnotationFocus({id,nonce:Date.now()}),
  });
  const writingOutline = useWritingNodes(/\.md$/i.test(file)?file:'', view, setError);
  const redraw = () => setTick((t) => t + 1);
  const {captureView,applyView:applyWorkspaceView}=useViewSnapshots({
    workspace,sessions,activeSession,bindings,activateEditor,api,
    appearance:appearanceSettings,statusPreferences,appAlive,viewApplying,switching,
    fileBusy,filter,setFilter,collapsed,setCollapsed,redraw,
  });
  const chrome:PanelChrome={workspace,sessions,editorIds,panelLabel,
    closeEditor:id=>{if(sessions.current.get(id)?.office)void closeOfficeTab();else if(sessions.current.get(id)?.plainText)closePlainTextTab(id);else closeEditor(id);},
    minimizeEditor,activateEditor,redraw,activeTextSource,ribbonCommand};
  const applyView: typeof applyWorkspaceView = async view => {
    if(openingOffice.current)throw new Error('请等待 Office 文档打开后再应用视图。');
    const textTabs = [...sessions.current.values()].filter(session => session.plainText);
    if (textTabs.some(session => session.dirty || session.plainText?.busy))
      throw new Error('请先保存 TXT 修改或等待读写完成，再应用视图。');
    if (office.inspect() && !await closeOfficeTab(document)) throw new Error('请先处理 Office 文档的保存状态，再应用视图。');
    if ([...sessions.current.values()].some(session => session.plainText && (session.dirty || session.plainText.busy)))
      throw new Error('请先保存 TXT 修改或等待读写完成，再应用视图。');
    await applyWorkspaceView(view);
    for(const [id,session] of sessions.current)if(session.plainText)discardPlainTextTab(id,session.plainText.path);
  };
  const inform = (text: string) => {
    setNotice(text);
  };
  const dialogRef=useRef(dialog);dialogRef.current=dialog;
  function handleStoredChange(id:string,transaction:Transaction,mapAnnotations=true){
    const path=sessions.current.get(id)?.disk?.path;if(path&&mapAnnotations)annotations.mapStoredDocument(path,transaction);
    if(activeSession.current!==id)return;
    const derived=applyStoredDocumentChange({proposal,requestAnchor,undo},transaction);
    if(derived){setOutline(derived.outline);setSelection(derived.selection);}
  }
  function applyNoteTransaction(session:EditorSession,transaction:Transaction){
    if(session.view){session.view.dispatch(transaction);return;}
    function applyStored(owner:EditorSession,change:Transaction,updateMarks:boolean){
      owner.state=change.state;
      owner.dirty=!documentMatchesText(change.state.doc,owner.disk?.text||'');
      owner.contentVersion=(owner.contentVersion||0)+1;
      if(owner.disk?.path)humanHistory.track(owner.id,owner.disk.path,change);
      mapStoredSessionContext(owner.context,change);
      handleStoredChange(owner.id,change,updateMarks);
    }
    applyStored(session,transaction,true);
    syncingSessions.current=true;
    try{
      for(const other of sessions.current.values()){
        if(other===session||other.disk?.path!==session.disk?.path||!other.state?.doc.eq(transaction.startState.doc))continue;
        const annotations=transaction.isUserEvent(listNormalizationEvent)?Transaction.addToHistory.of(false):undefined;
        const effect={changes:transaction.changes,userEvent:'input.shared-document',annotations};
        if(other.view)other.view.dispatch(effect);
        else applyStored(other,other.state.update(effect),false);
      }
    }finally{syncingSessions.current=false;}
    redraw();
  }
  function recordHistory(record:Omit<HistoryRecord,'id'|'createdAt'|'status'>){
    const id=uid();
    void history.append({...record,id,createdAt:new Date().toISOString(),status:'applied'}).catch(error=>{
      if(appAlive.current)setError('操作已完成，历史记录保存失败：'+(error as Error).message);
    });
    return id;
  }
  // 建议只是正文里的预览，落盘时机必须由用户自己决定：有未确认的建议就不存盘。
  const proposalFor = useCallback((id: string) => id === activeSession.current ? proposal.current : sessions.current.get(id)?.context?.proposal ?? null, []);
  const pendingProposal = useCallback((id: string) => {
    if(proposalFor(id))return true;
    const path=sessions.current.get(id)?.disk?.path;
    return !!path&&[...sessions.current.values()].some(session=>session.disk?.path===path&&proposalFor(session.id));
  }, [proposalFor]);
  const {savingPaths,fileConflicts,saveSession:saveMarkdownSession,applyDiskFile}=useDocumentPersistence({
    api, appAlive, workspace: fileWorkspace.info, sessions, switching, structuring,
    fileBusy, tick, autoSave: fileWorkspace.info.autoSave, pendingProposal,
    setFileBusy, setEntries, reportTree, setError, inform, redraw, onStoredChange: handleStoredChange,applyFormatting:applyNoteTransaction,
  });
  function saveSession(id: string, quiet?: boolean) {
    const text = sessions.current.get(id)?.plainText;
    return text ? savePlainTextTab(id) : saveMarkdownSession(id, quiet);
  }
  async function saveDocumentTarget(id:string){
    if(id===SCRATCH_TOOLBAR){await sessionCallbacks.current.prepareScratch?.();return;}
    if(sessions.current.get(id)?.office){
      if(!officeCloseRequest.current&&office.editable)await office.save();
      return;
    }
    await saveSession(id);
  }
  const onUpdate = useCallback((update: ViewUpdate) => {
    annotations.map("document", update);
    if(update.selectionSet&&update.view.hasFocus)activeTextSource.current='document';
    if (update.docChanged) {
      if (proposal.current)
        proposal.current = mapAnchor(proposal.current, update.changes);
      if (requestAnchor.current)
        requestAnchor.current = mapAnchor(
          requestAnchor.current,
          update.changes,
        );
      undo.current = undo.current.map((a) => mapAnchor(a, update.changes));
      setOutline(headings(update.state));
      setTick((t) => t + 1);
    }
    if (update.docChanged || update.selectionSet) {
      if(update.selectionSet&&!update.docChanged)redraw();
      const s = update.state.selection.main;
      setSelection({
        from: s.from,
        to: s.to,
        text: update.state.sliceDoc(s.from, s.to),
      });
    }
  }, []);
  const onScratchEditor = useCallback((editor: EditorView | null,save?:()=>Promise<boolean>) => {
    scratchView.current = editor;
    sessionCallbacks.current.prepareScratch=save||null;
    if (editor) setScratchReady((value) => value + 1);
  }, []);
  const onScratchUpdate = useCallback((update: ViewUpdate) => {
    annotations.map("scratch", update);
    if(update.selectionSet&&update.view.hasFocus)activeTextSource.current='scratch';
    if(update.docChanged||update.selectionSet)redraw();
  }, []);
  function documentToolTarget(id:string):InsertTarget|null {
    if(id===SCRATCH_TOOLBAR){
      const editor=scratchView.current;
      return editor?{editor,file:'自由草稿.md',valid:()=>scratchView.current===editor,
        prepare:async()=>await sessionCallbacks.current.prepareScratch?.()||false}:null;
    }
    const session=sessions.current.get(id),editor=session?.view;
    if(!editor||!session||session.landing||session.trashPreview||session.imagePath||session.plainText||session.office)return null;
    const documentPath=session.external?.disk.path||session.disk?.path||'';
    return {editor,file:documentPath,valid:()=>sessions.current.get(id)===session&&session.view===editor&&
      (session.external?.disk.path||session.disk?.path||'')===documentPath};
  }
  function closeOwnedSearch(id:string){
    setOwnedSearch(previous=>{
      if(!previous[id])return previous;
      const next={...previous};delete next[id];return next;
    });
  }
  function ribbonCommand(id:string,command:RibbonCommand,replaceSearch=false){
    const target=documentToolTarget(id);
    if(!target)return;
    const external=sessions.current.get(id)?.external;
    const readOnly=target.editor.state.readOnly||!!external&&!external.editable;
    if(command!=='find'&&(readOnly||target.editor.composing||!target.valid()||command==='image'&&!!external))return;
    if(id===SCRATCH_TOOLBAR&&activeTextSource.current!=='scratch'){activeTextSource.current='scratch';redraw();}
    if(command==='properties'){setPropertiesOwner(id);workspace.open('properties');return;}
    runEditorCommand(command,{target,onDialog:setDialog,onError:setError,openSearch:()=>{
      if(workspace.isOpen('search'))workspace.close('search');
      setOwnedSearch(previous=>({...previous,[id]:{replace:replaceSearch,token:(previous[id]?.token??0)+1}}));
    }});
  }
  sessionCallbacks.current.ready = (id, next) => {
    const session = sessions.current.get(id);
    if (!next && session) captureEditorView(session);
    sessionScrollBindings.current.get(id)?.();sessionScrollBindings.current.delete(id);
    // The editor may unmount after its transient tab has removed the session.
    if (!session) return;
    session.view = next;
    if(next)session.state=next.state;
    if(next){
      const top=session.restoreScroll,left=session.restoreScrollLeft,target=session.restoreScrollTarget;
      if(target?.doc===next.state.doc){
        next.dispatch({effects:target.effect});
        // The layout query flushes CodeMirror's pending scroll measurement before paint.
        next.lineBlockAtHeight(top||0);
      }else if(top||left){
        // View presets store pixel offsets. Measure the new document before applying them.
        next.lineBlockAtHeight(top||0);
        next.scrollDOM.scrollTop=top||0;next.scrollDOM.scrollLeft=left||0;
      }
      const remember=()=>captureEditorView(session);next.scrollDOM.addEventListener('scroll',remember);
      sessionScrollBindings.current.set(id,()=>next.scrollDOM.removeEventListener('scroll',remember));
    }
    if(next&&session.external)redraw();
    else if (activeSession.current === id && next) {
      annotations.syncEditor("document", next, session.disk?.path);
      setScratchReady(value => value + 1);
    }
  };
  sessionCallbacks.current.update = (id, update) => {
    const session = sessions.current.get(id);
    if (!session) return;
    if(update.docChanged&&session.disk?.path&&!syncingSessions.current)
      for(const transaction of update.transactions)humanHistory.track(id,session.disk.path,transaction);
    session.state = update.state;
    if(update.docChanged)session.contentVersion=(session.contentVersion||0)+1;
    if(update.docChanged)session.dirty = !documentMatchesText(update.state.doc,session.external?.disk.text ?? session.disk?.text ?? "");
    if(session.external){if(update.docChanged||update.startState.readOnly!==update.state.readOnly)redraw();return;}
    if (update.docChanged && !syncingSessions.current && session.disk) {
      syncingSessions.current = true;
      try {
        for (const other of sessions.current.values()) {
          if (other.id === id || other.disk?.path !== session.disk.path || !other.state?.doc.eq(update.startState.doc)) continue;
          const annotations=update.transactions.some(transaction=>transaction.isUserEvent(listNormalizationEvent))?Transaction.addToHistory.of(false):undefined;
          const effect={changes:update.changes,userEvent:'input.shared-document',annotations};
          if (other.view) other.view.dispatch(effect);
          else {const transaction=other.state.update(effect);other.state=transaction.state;other.contentVersion=(other.contentVersion||0)+1;other.dirty=!documentMatchesText(other.state.doc,other.disk.text);mapStoredSessionContext(other.context,transaction);handleStoredChange(other.id,transaction,activeSession.current!==id);}
        }
      } finally { syncingSessions.current = false; }
    }
    if (activeSession.current !== id && update.docChanged && session.context) {
      if (session.context.proposal) session.context.proposal=mapAnchor(session.context.proposal,update.changes);
      session.context.undo=session.context.undo.map(value=>mapAnchor(value,update.changes));
    }
    if (activeSession.current === id) onUpdate(update);
    else if (update.docChanged || update.selectionSet) redraw();
  };
  function activateEditor(id: string) {
    const next=sessions.current.get(id)!;
    if(activeTextSource.current!=='document'){activeTextSource.current='document';if(id===activeSession.current)redraw();}
    if (id === activeSession.current) return;
    const previous = sessions.current.get(activeSession.current)!;
    captureEditorView(previous);
    previous.context = {proposal:proposal.current,undo:undo.current,writingNodeId};
    activeSession.current=id;
    proposal.current=next.context?.proposal||null; undo.current=next.context?.undo||[];
    setWritingNodeId(next.context?.writingNodeId||null);
    setOutline(next.state&&!next.external?headings(next.state):[]);
    const range=next.external?undefined:next.state?.selection.main;
    setSelection(range&&next.state?{from:range.from,to:range.to,text:next.state.sliceDoc(range.from,range.to)}:{from:0,to:0,text:""});
    setInlineRequest(null);setScratchReady(value=>value+1);setError("");
  }
  function showHistory(tab:HistoryTab='snapshot'){
    if(historyRunning.current)return;
    humanHistory.flushAll();
    setHistoryLaunch(previous=>({tab,version:previous.version+1}));
    if(tab==='ai'&&desktopPanels.windows.has('conversation'))window.hiveDesktop?.windowCommand('focus');
    setHistoryError('');setHistoryOpen(true);void history.read();
  }
  function closeHistory(){if(!historyRunning.current){setHistoryConflict(undefined);setHistoryOpen(false);}}
  async function historyTask(run:()=>Promise<void>){
    if(historyRunning.current)return;
    historyRunning.current=true;setHistoryBusy(true);setHistoryError('');
    try{await run();}
    catch(error){if(appAlive.current)setHistoryError((error as Error).message);}
    finally{historyRunning.current=false;if(appAlive.current)setHistoryBusy(false);}
  }
  function hasOtherHistoryProposal(session:EditorSession,permit?:(proposal:Proposal)=>boolean){
    const path=session.disk?.path;
    return [...sessions.current.values()].some(candidate=>{
      if(candidate.disk?.path!==path)return false;
      const pending=proposalFor(candidate.id);
      return !!pending&&(candidate!==session||!permit?.(pending));
    });
  }
  function historyTarget(path:string,permit?:(proposal:Proposal)=>boolean){
    const open=[...sessions.current.values()].filter(session=>session.disk?.path===path&&workspace.isOpen(session.id));
    const owner=open.find(session=>{const pending=proposalFor(session.id);return pending&&permit?.(pending);});
    const session=owner||open.find(session=>session.id===activeSession.current)||open[0];
    const state=session?.view?.state||session?.state;
    if(!session||!state)throw new Error('请先打开对应笔记。');
    if(hasOtherHistoryProposal(session,permit))throw new Error('这篇笔记还有未确认的建议，请先审阅。');
    if(savingPaths.current.has(path)||fileConflicts[path])throw new Error('请先完成保存，或处理这篇笔记的磁盘冲突。');
    return {session,state};
  }
  async function findHistoryTarget(path:string,permit?:(proposal:Proposal)=>boolean){
    if(permit){
      const owner=[...sessions.current.values()].find(session=>{
        const pending=session.disk?.path===path&&proposalFor(session.id);
        return pending&&permit(pending);
      });
      if(owner&&!workspace.isOpen(owner.id)&&workspace.openDocumentTab(owner.id)!=='succeeded')throw new Error('无法打开历史记录对应的建议标签页。');
    }
    if(![...sessions.current.values()].some(session=>session.disk?.path===path&&workspace.isOpen(session.id)))
      await openExplorerFile(path,true);
    return historyTarget(path,permit);
  }
  function verifyHistoryTarget(session:EditorSession,state:EditorState,permit?:(proposal:Proposal)=>boolean){
    if(!appAlive.current||sessions.current.get(session.id)!==session||!workspace.isOpen(session.id)||
      (session.view?.state||session.state)?.doc!==state.doc||hasOtherHistoryProposal(session,permit))
      throw new Error('等待期间笔记或建议已变化，请重新核对历史记录。');
    const path=session.disk?.path;
    if(path&&(savingPaths.current.has(path)||fileConflicts[path]))throw new Error('请先完成保存，或处理这篇笔记的磁盘冲突。');
  }
  async function saveHistoryOutline(actor:HistoryActor,nodes:WritingNode[]){
    const before=await writingOutline.readFor(file);
    const after=await writingOutline.save(nodes);
    if(JSON.stringify(before.nodes)!==JSON.stringify(after.nodes))recordHistory({actor,file,kind:'outline',label:'修改写作大纲',changes:{outline:{before,after}}});
  }
  async function createNoteSnapshot(session:EditorSession,state:EditorState,actor:HistoryActor){
    const path=session.disk?.path;
    if(!path)throw new Error('请先打开要创建快照的笔记。');
    const outline=await writingOutline.readFor(path);
    verifyHistoryTarget(session,state);
    if(session.disk?.path!==path)throw new Error('等待期间笔记路径已变化，请重试。');
    await history.saveSnapshot({id:uid(),file:path,actor,createdAt:new Date().toISOString(),label:actor==='ai'?'AI 创建的快照':'人工创建的快照',text:state.doc.toString(),outline});
  }
  async function restoreNoteSnapshot(id:string){
    const snapshot=await history.snapshot(id);
    const {session,state}=historyTarget(snapshot.file);
    const currentOutline=await writingOutline.readFor(snapshot.file);
    verifyHistoryTarget(session,state);
    if(state.readOnly)throw new Error('当前正文只读，请切换到可编辑的显示模式。');
    const sameOutline=JSON.stringify(currentOutline.nodes)===JSON.stringify(snapshot.outline.nodes);
    const after=sameOutline?currentOutline:await writingOutline.saveFor(snapshot.file,snapshot.outline.nodes,currentOutline.revision);
    const edit=minimalReplacement({from:0,to:state.doc.length,original:state.doc.toString(),file:snapshot.file,stale:false},snapshot.text);
    const latest=session.view?.state||session.state;
    let change:Transaction|undefined;
    try{
      verifyHistoryTarget(session,state);
      if(session.disk?.path!==snapshot.file||latest?.readOnly)throw new Error('等待期间笔记或编辑状态已变化。');
      if(snapshot.text!==state.doc.toString()){
        change=latest!.update({changes:{from:edit.from,to:edit.to,insert:edit.text},userEvent:'input.history.snapshot',annotations:Transaction.addToHistory.of(false)});
        applyNoteTransaction(session,change);
      }
    }catch(error){
      if(!sameOutline)await writingOutline.saveFor(snapshot.file,currentOutline.nodes,after.revision);
      throw error;
    }
    if(change||!sameOutline)recordHistory({actor:'human',file:snapshot.file,kind:'snapshot-restore',label:'还原文件快照',changes:{
      ...(change?{text:historyTextChanges(change)}:{}),...(!sameOutline?{outline:{before:currentOutline,after}}:{}),
    }});
  }
  function outlineHistoryText(outline:HistoryOutline){
    return outline.nodes.map(node=>'#'.repeat(node.level)+' '+node.title+(node.description?'\n'+node.description:'')).join('\n');
  }
  async function replayFileHistory(record:HistoryRecord,reverse:boolean){
    const change=record.changes.file;
    if(!change)throw new Error('这项操作没有可恢复的文件。');
    let action:FileAction;
    if(['create','duplicate','restore','trash'].includes(change.action)){
      const restore=change.action==='trash'?reverse:!reverse;
      if(restore&&!change.id)throw new Error('这次操作的回收站条目已不存在。');
      action=restore?{action:'restore',id:change.id}:{action:'trash',path:change.path};
    }else if((change.action==='move'||change.action==='rename')&&change.from){
      const path=reverse?change.path:change.from,to=reverse?change.from:change.path;
      action=change.action==='move'?{action:'move',path,parent:to.split('/').slice(0,-1).join('/')}:{action:'rename',path,name:to.split('/').at(-1)};
    }else throw new Error('这项操作没有可恢复的内容。');
    const next=reverse?'reverted':'applied';
    await history.setStatus(record.id,next,record.status);
    let result:Awaited<ReturnType<typeof manageFile>>;
    try{result=await manageFile(action,{quiet:true,actor:null});}
    catch(error){await history.setStatus(record.id,record.status,next);throw error;}
    if(result.id)await history.setStatus(record.id,next,next,false,result.id);
    if(action.action==='restore')setTrashRevision(value=>value+1);
  }
  async function replayHistory(actor:HistoryActor,id:string,reverse:boolean){
    const record=await history.entry(id);
    const expected=reverse?'applied':'reverted',next=reverse?'reverted':'applied';
    if(record.actor!==actor||record.status!==expected)throw new Error('操作历史状态已变化，请刷新后重试。');
    if(record.kind==='file'){await replayFileHistory(record,reverse);return;}
    if(!record.file||(!record.changes.text&&!record.changes.outline))throw new Error('这项操作没有可恢复的内容。');
    const {session,state}=await findHistoryTarget(record.file);
    if(record.changes.text&&state.readOnly)throw new Error('当前正文只读，请切换到可编辑的显示模式。');
    if(actor==='human'&&record.changes.text&&!record.changes.outline&&humanHistory.group(session.id,reverse)===id){
      const command=reverse?undoDocument:redoDocument;
      if(!command({state,dispatch:transaction=>applyNoteTransaction(session,transaction)}))throw new Error('当前正文无法执行这项撤销或重做。');
      await history.wait();
      return;
    }
    const path=record.file;
    const textPlan=record.changes.text?planHistoryText(state.doc,record.changes.text,reverse):null;
    const sections:HistorySection[]=[...(textPlan?.conflicts||[])];
    const outlineChange=record.changes.outline;
    const currentOutline=outlineChange?await writingOutline.readFor(path):null;
    const nextOutline=outlineChange?(reverse?outlineChange.before:outlineChange.after):null;
    if(outlineChange&&currentOutline&&nextOutline){
      const expectOutline=reverse?outlineChange.after:outlineChange.before;
      if(JSON.stringify(currentOutline.nodes)!==JSON.stringify(expectOutline.nodes))
        sections.push({title:'写作大纲',before:outlineHistoryText(currentOutline),after:outlineHistoryText(nextOutline)});
    }
    const apply=async()=>{
      verifyHistoryTarget(session,state);
      if(session.disk?.path!==path)throw new Error('历史记录对应的笔记路径已变化。');
      await history.setStatus(id,next,expected);
      let committedOutline:HistoryOutline|undefined;
      try{
        if(currentOutline&&nextOutline)committedOutline=await writingOutline.saveFor(path,nextOutline.nodes,currentOutline.revision);
        verifyHistoryTarget(session,state);
        const latest=session.view?.state||session.state;
        if(session.disk?.path!==path||!latest||textPlan&&latest.readOnly)throw new Error('等待期间笔记或编辑状态已变化。');
        if(textPlan){
            applyNoteTransaction(session,latest.update({changes:textPlan.changes,userEvent:'input.history.replay',annotations:Transaction.addToHistory.of(false)}));
        }
      }catch(error){
        try{if(committedOutline&&currentOutline)await writingOutline.saveFor(path,currentOutline.nodes,committedOutline.revision);}
        finally{await history.setStatus(id,expected,next);}
        throw error;
      }
      setHistoryConflict(undefined);
    };
    if(sections.length)setHistoryConflict({title:reverse?'撤回前核对冲突':'重新应用前核对冲突',sections,
      onCancel:()=>setHistoryConflict(undefined),onConfirm:()=>void historyTask(apply)});
    else await apply();
  }
  function closeEditor(id: string) {
    if(!desktopPanels.attach(id))return false;
    const session=sessions.current.get(id);if(session){captureEditorView(session);session.contentVersion=(session.contentVersion||0)+1;}
    if(workspace.close(id)!=='succeeded')return false;
    if(activeSession.current===id)workspace.open(editorIds.find(value=>value!==id&&workspace.isOpen(value))||'editor');
    return true;
  }
  function minimizeEditor(id:string) {
    if(!desktopPanels.attach(id))return;
    const session=sessions.current.get(id);if(session){captureEditorView(session);session.contentVersion=(session.contentVersion||0)+1;}
    workspace.minimize(id);
    if(activeSession.current===id){const next=editorIds.find(value=>value!==id&&workspace.isOpen(value));if(next)workspace.open(next);}
  }

  function finalizeTrashedSessions(affected:EditorSession[], safe:(session:EditorSession)=>boolean) {
    const disposable=affected.filter(session=>safe(session)&&!session.view?.composing&&!desktopPanels.isComposing()), kept=affected.filter(session=>!disposable.includes(session));
    const closing=new Set(disposable.map(session=>session.id));
    if(closing.has(activeSession.current)){
      const next=[...sessions.current.keys()].find(id=>!closing.has(id)&&workspace.isOpen(id)) || 'editor';
      if(next!==activeSession.current&&sessions.current.has(next)){workspace.open(next);activateEditor(next);}
    }
    let retained=0;
    for(const session of kept){
      if(retireDeletedImage(session))continue;
      retained++;
      session.disk=null;session.dirty=true;
    }
    for(const session of disposable){
      // A native host can refuse to return its editor (for example during IME
      // composition). Keep that live editor rather than discarding its state.
      if(session.id!=='editor'&&!closeEditor(session.id)){
        if(retireDeletedImage(session))continue;
        session.disk=null;session.dirty=true;retained++;
        continue;
      }
      session.contentVersion=(session.contentVersion||0)+1;
      session.imagePath=undefined;session.disk=null;session.state=null;session.view=null;session.dirty=false;session.landing=true;
      session.context=undefined;session.restoreScroll=undefined;session.restoreScrollLeft=undefined;session.restoreScrollTarget=undefined;
      if(activeSession.current===session.id){
        proposal.current=null;undo.current=[];
        setWritingNodeId(null);
        setOutline([]);setSelection({from:0,to:0,text:''});setInlineRequest(null);
      }
    }
    redraw();
    return retained;
  }

  const { refresh, openFile, safeSwitch, openSaveAs, openBlankTab, createQuickNote, openExplorerFile, openDocumentPath:openMarkdownPath, manageFile, preflightFileActions, reloadFromDisk, switchWorkspace, removeRepository, submitDialog } = useFileActions({
    api, appAlive, dialogRef, uid, workspace, sessions, activeSession, activeTextSource, documentTabs, canUseLanding,
    beforeWorkspaceCommit:()=>{
      const desktop=latestDesktop.current;
      const views=[...sessions.current.values()].flatMap(session=>session.view?[session.view]:[]);
      if(scratchView.current)views.push(scratchView.current);
      if(desktop.isComposing()||views.some(view=>view.composing))throw new Error('请先完成当前输入法组词，再切换文件夹。');
      const release=freezeWorkspaceInput([document,...[...desktop.windows.values()].map(popup=>popup.document)],views);
      committingWorkspace.current=true;
      return restoreFocus=>{
        try {release(restoreFocus);}
        finally {committingWorkspace.current=false;}
      };
    },
    prepareWorkspaceCommit:async()=>{
      if(openingOffice.current)throw new Error('请等待 Office 文档打开后再切换文件夹。');
      if([...sessions.current.values()].some(session=>session.plainText?.busy))throw new Error('请等待 TXT 读写完成，再切换文件夹。');
      if (office.inspect() && !await closeOfficeTab(document)) throw new Error('Office 文档仍有未保存的修改，请先处理后再切换文件夹。');
    },
    proposal, undo, dialog, structuring, switching, viewApplying,
    creatingNote, savingPaths, fileWorkspace, saveSession, finalizeTrashedSessions, applyDiskFile,applyFormatting:applyNoteTransaction,
    onApplied:(action,result,actor)=>{
      if(result.type==='folder'){
        if((action.action==='rename'||action.action==='move')&&result.from)quickOpen.updatePath(result.from,result.path);
        if(action.action==='trash')quickOpen.updatePath(result.path);
      }
      const label=({create:'创建文件或文件夹',trash:'移入回收站',restore:'从回收站恢复',rename:'重命名',move:'移动',duplicate:'复制'} as Record<string,string>)[action.action];
      if(label&&result.path&&(action.action!=='rename'&&action.action!=='move'||result.from))recordHistory({actor,kind:'file',file:result.path,label,
        changes:{file:{action:action.action,path:result.path,id:result.id||action.id,from:result.from}}});
    },
    annotations, references, bindings, redraw, inform, setError, setFileBusy, setNewNoteBusy,
    setEntries, reportTree, setConfirm, setDialog, setFilter, setRenameRequest, setCollapsed,
    setTrashRevision, setInlineRequest, setOutline, setSelection, setWritingNodeId,
  });
  function resetTransientTab(id:string){
    const session=sessions.current.get(id);
    if(id===PRIMARY_EDITOR&&session){
      session.office=undefined;session.plainText=undefined;session.dirty=false;session.landing=true;
      session.contentVersion=(session.contentVersion||0)+1;
    }else sessions.current.delete(id);
  }
  function retireOfficeTab(id:string){
    if(id!==PRIMARY_EDITOR&&sessions.current.has(id)&&!closeEditor(id)){
      // A document has already been released. Keep the window and its slot
      // if the panel cannot currently return from its native host.
      const session=sessions.current.get(id)!;
      session.office=undefined;session.landing=true;
    }else resetTransientTab(id);
    redraw();
  }
  async function finishOfficeClose(id:string,sessionId:string,discard=false){
    if(officeLocation.current?.tabId!==id||office.inspect()?.session.sessionId!==sessionId||
      !await office.close(sessionId,discard))return false;
    officeLocation.current=null;
    retireOfficeTab(id);
    return true;
  }
  async function closeOfficeTab(owner?:Document){
    const active=office.inspect(),location=officeLocation.current;
    if(!active||!location)return true;
    if(desktopPanels.isComposing()||active.composing){
      setError('请先完成输入法组词，再关闭 Office 文档。');
      return false;
    }
    if(officeCloseRequest.current)return officeCloseRequest.current.promise;
    if(active.busy||openingOffice.current){
      setError('请等待 Office 操作完成，再关闭文档。');
      return false;
    }
    const {sessionId,name}=active.session;
    if(!active.dirty){
      const closed=await finishOfficeClose(location.tabId,sessionId);
      if(!closed)setError(office.operationError()||'无法关闭 Office 文档，请完成当前操作后重试。');
      return closed;
    }
    let resolve!:(closed:boolean)=>void;
    const promise=new Promise<boolean>(done=>{resolve=done;});
    const request={id:location.tabId,sessionId,name,promise,resolve,
      owner:owner??workspace.panel(location.tabId).ref.current?.ownerDocument??document};
    officeCloseRequest.current=request;
    setOfficeClose({request,busy:false,error:''});
    return promise;
  }
  async function chooseOfficeClose(request:OfficeCloseRequest,choice:OfficeCloseChoice){
    if(officeCloseRequest.current!==request||request.busy)return;
    const finish=(closed:boolean)=>{
      officeCloseRequest.current=null;
      setOfficeClose(null);
      request.resolve(closed);
    };
    if(choice==='cancel'){finish(false);return;}
    if(office.inspect()?.session.sessionId!==request.sessionId){finish(false);return;}
    request.busy=true;
    setOfficeClose({request,busy:true,error:''});
    const saved=choice!=='save'||await office.save();
    if(saved&&await finishOfficeClose(request.id,request.sessionId,choice==='discard')){
      finish(true);
      return;
    }
    request.busy=false;
    setOfficeClose({request,busy:false,error:office.operationError()||
      (choice==='save'?'文档未能保存，请检查当前修改后重试。':'无法放弃修改，请完成当前 Office 操作后重试。')});
  }

  async function openOfficeTab(path:string, owner:Document, workspaceId?:string){
    if(!window.hiveDesktop?.openOffice)throw new Error('请在 HIVE 桌面应用中打开 Word 或 Excel 文档。');
    if(desktopPanels.isComposing())throw new Error('请先完成输入法组词，再打开 Office 文档。');
    if(openingOffice.current||officeCloseRequest.current||switching.current||viewApplying.current||structuring.current||closing.current)
      throw new Error('请等待当前打开、保存或切换操作完成。');
    const current=officeLocation.current;
    const leaf=path.split(/[\\/]/).at(-1);
    if(current&&current.workspaceId===workspaceId&&current.path.toLowerCase()===path.toLowerCase()&&
        office.inspect()?.session.name?.toLowerCase()===leaf?.toLowerCase()&&sessions.current.has(current.tabId)){
      workspace.open(current.tabId);
      return;
    }
    const placement=tabPlacement(owner);
    const priorTab=current?.tabId;
    const reusePrior=!!priorTab&&!placement.landing&&documentTabs(owner).includes(priorTab);
    const id=placement.landing??(reusePrior?priorTab:priorTab===OFFICE_EDITOR?'editor:'+uid():OFFICE_EDITOR);
    openingOffice.current=true;
    try{
      if(!await office.open(path,workspaceId,()=>appAlive.current&&!desktopPanels.isComposing()&&
        (!placement.landing||placement.valid())&&!owner.defaultView?.closed))return;
      officeLocation.current={path,workspaceId,tabId:id};
      if(reusePrior)workspace.open(id);
      else if(!activateOpenedTab({id,disk:null,state:null,view:null,dirty:false,office:true},placement)){
        if(current&&sessions.current.has(current.tabId)){
          officeLocation.current={path,workspaceId,tabId:current.tabId};
          workspace.open(current.tabId);
          redraw();
          return;
        }
        await office.close();
        officeLocation.current=null;
        throw new Error('正文区正在切换，请完成窗口操作后重试。');
      }
      if(priorTab&&priorTab!==id)retireOfficeTab(priorTab);
      workspace.open(id);
      if(workspaceId){rememberRecentDocument(workspaceId,path);quickOpen.visit(parentPath(path));}
      redraw();
    }finally{openingOffice.current=false;}
  }
  function repositoryOpenPath(path:string){
    if(!isDrivePath(path))return path;
    const root=fileWorkspace.info.root.replace(/\\/g,'/').replace(/\/$/,'')+'/';
    const local=path.replace(/\\/g,'/');
    return local.toLowerCase().startsWith(root.toLowerCase())?local.slice(root.length):undefined;
  }
  async function openDocumentPath(path:string, source?:'picker',owner:Document=document){
    const picked=source==='picker';
    if(isPlainTextPath(path)){
      const relative=picked&&!isDrivePath(path)?undefined:repositoryOpenPath(path);
      if(picked){
        try{if(appAlive.current)await openPlainTextTab(path,owner,relative);}
        finally{releaseUnusedLocalText(path);}
        return;
      }
      if(relative!==undefined)return openRepositoryPlainText(relative,owner);
      throw new Error('请通过「打开本地文件」选择仓库外的 TXT。');
    }
    if(isOfficePath(path)){
      const relative=picked&&!isDrivePath(path)?undefined:repositoryOpenPath(path);
      return relative===undefined?openOfficeTab(path,owner):openOfficeTab(relative,owner,fileWorkspace.info.id);
    }
    return openMarkdownPath(path,owner);
  }
  function releaseUnusedLocalText(path:string){
    if(!openingPlainText.current.has(path)&&![...sessions.current.values()].some(session=>session.plainText?.path===path))releaseLocalText(path);
  }
  function discardPlainTextTab(id:string,path:string){
    resetTransientTab(id);
    releaseUnusedLocalText(path);
    redraw();
  }
  function closePlainTextTab(id:string){
    const text=sessions.current.get(id)?.plainText;
    if(!text)return;
    if(text.busy==='save'||text.busy==='copy'){setError('请等待 TXT 保存完成，再关闭标签页。');return;}
    const close=()=>{
      if(sessions.current.get(id)?.plainText===text&&text.busy!=='save'&&text.busy!=='copy'&&
        !desktopPanels.isComposing()&&(id===PRIMARY_EDITOR||closeEditor(id)))
        discardPlainTextTab(id,text.path);
    };
    if(text.dirty){setConfirm({text:'这个 TXT 有未保存的修改。可以取消后先保存。',action:close});return;}
    close();
  }
  function readPlainTextTab(id: string, request: PlainTextReadMode) {
    const text = sessions.current.get(id)?.plainText;
    if (!text || text.busy || viewApplying.current || switching.current || closing.current) return;
    const read = () => {
      if (sessions.current.get(id)?.plainText === text && !viewApplying.current && !switching.current && !closing.current)
        void text.read(request, true);
    };
    if (text.dirty) setConfirm({ text: '重新读取 TXT 会放弃这个标签页的未保存修改。', action: read });
    else read();
  }
  async function savePlainTextTab(id: string, copy = false) {
    const text = sessions.current.get(id)?.plainText;
    if (!text || viewApplying.current) return false;
    if (desktopPanels.isComposing()) { setError('请先完成输入法组词，再保存 TXT。'); return false; }
    return text.save(copy);
  }
  async function openPlainTextTab(path:string, owner:Document, repositoryPath?: string){
    if(!window.hiveDesktop?.readLocalText)throw new Error('当前桌面版本无法读取 TXT。');
    if(switching.current||viewApplying.current||structuring.current||closing.current)
      throw new Error('请等待当前文件操作完成，再打开 TXT。');
    if(desktopPanels.isComposing())throw new Error('请先完成输入法组词，再打开 TXT。');
    const existing=[...sessions.current.values()].find(session=>session.plainText?.path.toLowerCase()===path.toLowerCase());
    const remember=()=>{
      if(repositoryPath){
        rememberRecentDocument(fileWorkspace.info.id,repositoryPath);
        quickOpen.visit(parentPath(repositoryPath));
      }
    };
    if(existing){
      if(repositoryPath && existing.plainText) existing.plainText.repositoryPath=repositoryPath;
      workspace.open(existing.id);
      remember();
      redraw();
      return;
    }
    const pending=openingPlainText.current.get(path);
    if(pending)return pending;
    const placement=tabPlacement(owner);
    if(!placement.landing&&workspace.capture().open.filter(id=>sessions.current.has(id)).length>=48)
      throw new Error('打开的文档标签已达 48 个，请先关闭不再使用的标签页。');
    let id=placement.landing??'editor:'+uid();
    const text = new PlainTextDocument(path, () => {
      const session = sessions.current.get(id);
      if (session?.plainText !== text) return;
      session.dirty = text.dirty;
      redraw();
    });
    text.repositoryPath=repositoryPath;
    const load=async()=>{
      if(placement.landing){
        await text.read('auto');
        if(!appAlive.current||switching.current||viewApplying.current||closing.current)return;
        // A TXT read error can be recoverable by choosing another encoding.
        // Keep that recovery surface and leave the empty slot available.
        if(!text.content){
          if(workspace.capture().open.filter(id=>sessions.current.has(id)).length>=48)
            throw new Error(text.error||'无法读取 TXT。');
          id='editor:'+uid();
        }
      }
      if(!activateOpenedTab({id,disk:null,state:null,view:null,dirty:false,plainText:text},placement))
        throw new Error('无法打开 TXT，请完成当前输入或窗口操作后重试。');
      remember();
      redraw();
      if(!placement.landing)await text.read('auto');
    };
    const operation=load().finally(()=>{openingPlainText.current.delete(path);releaseUnusedLocalText(path);});
    openingPlainText.current.set(path,operation);
    await operation;
  }
  async function openRepositoryPlainText(relative: string, owner:Document) {
    const desktop=window.hiveDesktop;
    if(!desktop?.openRepositoryText)throw new Error('请在 HIVE 桌面应用中打开仓库 TXT。');
    const id=fileWorkspace.info.id;
    const alreadyOpen=[...sessions.current.values()].find(session=>session.plainText?.repositoryPath===relative)?.plainText;
    if(alreadyOpen){await openPlainTextTab(alreadyOpen.path,owner,relative);return;}
    const path=await desktop.openRepositoryText(relative,id);
    if(!path)return;
    try{
      if(appAlive.current&&!switching.current&&fileWorkspace.info.id===id)await openPlainTextTab(path,owner,relative);
    }finally{releaseUnusedLocalText(path);}
  }
  const choosingLocalFile=useRef(false);
  async function chooseLocalDocument(owner:Document=document){
    if(choosingLocalFile.current)return;
    choosingLocalFile.current=true;
    const origin=documentOwner(owner);
    try{
      const path=await window.hiveDesktop?.chooseLocalFile?.();
      if(path&&(appAlive.current||isPlainTextPath(path)))await openDocumentPath(path,'picker',origin);
    }
    finally{choosingLocalFile.current=false;}
  }

  async function openAndCount(path:string,newTab=false,reuseExisting=false,owner:Document=document){
    const origin=documentOwner(owner);
    if(isOfficePath(path)||isPlainTextPath(path))return openDocumentPath(path,undefined,origin);
    const fromOffice=!!sessions.current.get(activeSession.current)?.office;
    await openExplorerFile(path,newTab||fromOffice,reuseExisting||fromOffice,origin);
    if(appAlive.current&&!switching.current&&[...sessions.current.values()].some(session=>session.disk?.path===path))quickOpen.visit(parentPath(path));
  }
  async function openTrashedDocument(item:TrashRecord){
    const unavailable=()=>structuring.current||switching.current||viewApplying.current;
    const checkRoom=()=>{
      if(workspace.capture().open.filter(id=>sessions.current.has(id)).length>=48)throw new Error('打开的文档标签已达 48 个，请先关闭不再使用的标签页。');
    };
    if(unavailable())throw new Error('请等待当前文稿操作完成，再打开回收站预览。');
    if(trashDocumentReads.current.has(item.id))return;
    const existing=[...sessions.current.values()].find(session=>session.trashPreview?.id===item.id&&workspace.isOpen(session.id));
    if(existing){workspace.reveal(existing.id);return;}
    checkRoom();
    const controller=new AbortController();
    trashDocumentReads.current.set(item.id,controller);
    try{
      const preview=await loadTrashDocument(request,item.id,controller.signal);
      if(controller.signal.aborted||!appAlive.current||switching.current)return;
      if(unavailable())throw new Error('当前文稿状态已变化，请重新打开回收站预览。');
      checkRoom();
      const id=trashPreviewTabPrefix+uid();
      sessions.current.set(id,{id,disk:null,state:null,view:null,dirty:false,trashPreview:preview});
      if(workspace.openDocumentTab(id,activeSession.current)!=='succeeded'){
        sessions.current.delete(id);
        throw new Error('无法打开回收站文稿，请完成当前窗口操作后重试。');
      }
      redraw();
    }finally{trashDocumentReads.current.delete(item.id);}
  }
  function openDocumentList() {
    workspace.open('files');
    setFocusFileSearch(true);
  }
  function exportMarkdown(id:string) {
    const session=sessions.current.get(id),state=session?.view?.state||session?.state;
    if(!state||!session||pendingProposal(id)||fileBusy)return;
    if(desktopPanels.isComposing()) {setError('请先完成当前输入法组词，再导出文档。');return;}
    const format=session.external?.disk||session.disk;
    const owner=session.view?.dom.ownerDocument||document;
    const host=owner.defaultView||window;
    const text=state.doc.toString();
    const contents=(format?.bom?'\uFEFF':'')+(format?.eol==='CRLF'?text.replace(/\r?\n/g,'\r\n'):text);
    const url=host.URL.createObjectURL(new Blob([contents],{type:'text/markdown;charset=utf-8'}));
    const link=owner.createElement('a');
    link.href=url;
    link.download=((format?pathLeaf(format.path):'未命名').replace(/\.md$/i,''))+'-副本.md';
    link.click();
    host.setTimeout(()=>host.URL.revokeObjectURL(url),1000);
  }
  const recentEntries=useMemo(()=>{
    if(!recentOpen)return [];
    const files=new Map(flattenEntries(entries).filter(entry=>entry.type==='file').map(entry=>[entry.path,entry]));
    return readRecentDocuments(fileWorkspace.info.id).flatMap(path=>{
      const entry=files.get(path);
      return entry?[entry]:[];
    });
  },[entries,fileWorkspace.info.id,recentOpen]);
  async function openRecentDocument(path:string) {
    if(isOfficePath(path))return openDocumentPath(path,undefined,documentOwner(recentOwner??document));
    const existing=[...sessions.current.values()].find(session=>(session.imagePath||session.disk?.path)===path&&workspace.isOpen(session.id));
    if(existing)workspace.open(existing.id);
    else await openAndCount(path,!sessions.current.get(activeSession.current)?.landing,false,recentOwner??document);
    const id=activeSession.current;
    requestAnimationFrame(()=>{if(activeSession.current===id)sessions.current.get(id)?.view?.focus();});
  }
  const closingDocumentTab=useRef(false),closeTabFileBusy=useRef(fileBusy);
  closeTabFileBusy.current=fileBusy;
  async function closeDocumentTab(id:string) {
    const session=sessions.current.get(id);
    if(session?.office){await closeOfficeTab();return;}
    if(session?.plainText){closePlainTextTab(id);return;}
    if(!session||closingDocumentTab.current)return;
    const originalPath=session.disk?.path,originalVersion=session.contentVersion||0,originalProposal=proposalFor(id);
    const valid=()=>sessions.current.get(id)===session&&session.disk?.path===originalPath&&(session.contentVersion||0)===originalVersion&&proposalFor(id)===originalProposal;
    const composing=()=>desktopPanels.isComposing()||!!session.view?.composing;
    const blocked=()=>structuring.current||switching.current||viewApplying.current||creatingNote.current||closeTabFileBusy.current||!!dialogRef.current;
    const retainedProposal=()=>!!originalProposal&&!!session.disk&&!!(session.view?.state||session.state);
    const pending=()=>!!proposalFor(id)&&!retainedProposal();
    const dirty=()=>session.dirty&&!retainedProposal();
    closingDocumentTab.current=true;
    try {
      const result=await prepareDocumentTabClose({blocked,composing,pending,dirty,save:()=>saveSession(id,true),valid});
      if(result!=='ready'){
        setError(result==='composing'?'请先完成当前输入法组词，再关闭标签页。':result==='blocked'?'请先停止正文生成或等待当前操作完成，再关闭标签页。':result==='pending'?'这条待审建议暂时无法保留，请先在正文中处理。':result==='unsaved'?'文档未能保存或保存期间有新修改，请先处理保存冲突或另存，再关闭标签页。':'标签页状态已变化，请处理当前操作后重试。');return;
      }
      if(composing()){setError('请先完成当前输入法组词，再关闭标签页。');return;}
      if(!valid()||blocked()||pending()||dirty()){setError('标签页状态已变化，请处理当前操作后重试。');return;}
      if(id!=='editor'&&!closeEditor(id))return;
      closeOwnedSearch(id);
      if(propertiesOwner===id)setPropertiesOwner(undefined);
      humanHistory.forget(id);
      setError('');
      if(session.trashPreview||session.external){sessions.current.delete(id);redraw();return;}
      if(originalProposal&&retainedProposal()){
        if(id!=='editor'){
          redraw();
          return;
        }
        // The primary slot must remain in the layout. Move the intact draft and
        // its undo history to a closed document session before showing the landing page.
        captureEditorView(session);
        const reviewId='editor:'+uid();
        const context=activeSession.current===id?{proposal:originalProposal,undo:undo.current,writingNodeId}:session.context!;
        const state=rebindDocumentUpdates(session.state!,bindings(reviewId).onUpdate);
        sessions.current.set(reviewId,{...session,id:reviewId,state,view:null,context});
      }
      session.contentVersion=(session.contentVersion||0)+1;
      session.imagePath=undefined;session.disk=null;session.state=null;session.view=null;session.dirty=false;session.landing=true;
      session.context=undefined;session.restoreScroll=undefined;session.restoreScrollLeft=undefined;session.restoreScrollTarget=undefined;
      if(activeSession.current===id){
        proposal.current=null;undo.current=[];
        setWritingNodeId(null);
        setOutline([]);setSelection({from:0,to:0,text:''});setInlineRequest(null);
      }
      redraw();
    } finally {closingDocumentTab.current=false;}
  }
  useEffect(()=>{void refresh().catch(()=>{/* The file tree retains its own error state. */});},[]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4200);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(()=>{
    if(!error||error.persistent)return;
    const timer=setTimeout(()=>setErrorToast(current=>current===error?null:current),2000);
    return ()=>clearTimeout(timer);
  },[error]);
  function chooseSidebar(next: "files" | "outline" | "scratch") {
    workspace.open(next);
  }
  useEffect(() => {
    const before = (event: BeforeUnloadEvent) => {
      if (office.dirty||[...sessions.current.values()].some(session => session.dirty||proposalFor(session.id))) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", before);
    return () => window.removeEventListener("beforeunload", before);
  }, [dirty,proposalFor,office.dirty]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if(committingWorkspace.current){event.preventDefault();event.stopImmediatePropagation();return;}
      if(event.defaultPrevented||event.isComposing||desktopPanels.isComposing())return;
      const target=event.target as HTMLElement|null;
      const doc=target?.ownerDocument||window.document;
      if(target?.closest?.('[data-panel-id="settings"]'))return;
      const dialogOpen=!!target?.closest?.('[role="dialog"],dialog[open]')||!!doc.querySelector('[role="dialog"]:not([data-panel-id="settings"]),dialog[open]');
      const matches=(id:Parameters<typeof matchesShortcut>[1])=>matchesShortcut(shortcutBindings,id,event);
      if(matches('callAI')&&!dialogOpen&&!event.repeat){
        event.preventDefault();event.stopPropagation();
        openHiveAgent();
        return;
      }
      const explicitOwner=target?.closest?.<HTMLElement>('[data-document-toolbar-owner]')?.dataset.documentToolbarOwner||
        target?.closest?.<HTMLElement>('[data-panel-id]')?.dataset.panelId;
      const owner=explicitOwner&&(explicitOwner===SCRATCH_TOOLBAR||sessions.current.has(explicitOwner))?explicitOwner:
        activeTextSource.current==='scratch'?SCRATCH_TOOLBAR:activeSession.current;
      if(sessions.current.get(owner)?.office){
        if(matches('save')){event.preventDefault();event.stopPropagation();if(!dialogOpen)void saveDocumentTarget(owner);}
        else if(matches('openFiles')&&!dialogOpen&&!event.repeat){event.preventDefault();event.stopPropagation();openDocumentList();}
        return;
      }
      const hasLocalTarget=target?.closest?.('.cm-content,.find-replace-content');
      const editing=target?.closest?.('input,textarea');
      if(!dialogOpen&&!dialog&&!confirm&&!help&&!recentOpen){
        if(matches('newNote')&&!target?.closest?.('.file-explorer [role="treeitem"]')){
          event.preventDefault();event.stopPropagation();
          if(!event.repeat&&!fileBusy&&!newNoteBusy)void createQuickNote(owner===SCRATCH_TOOLBAR?undefined:owner);
        }else if(matches('openFiles')){
          event.preventDefault();event.stopPropagation();
          if(!event.repeat)openDocumentList();
        }else if((matches('find')||matches('replace'))&&!hasLocalTarget&&!editing){
          event.preventDefault();event.stopPropagation();ribbonCommand(owner,'find',matches('replace'));
        }
      }
      if(matches('save')&&!dialogOpen&&!confirm){
        event.preventDefault();event.stopPropagation();
        void saveDocumentTarget(owner);
      }
      if(!hasLocalTarget&&event.shiftKey&&(event.ctrlKey||event.metaKey)&&!event.altKey&&event.key.toLowerCase()==='r')event.preventDefault();
    };
    const windows=[...new Set([window,...desktopPanels.windows.values()])];
    windows.forEach(win=>win.addEventListener("keydown",key,true));
    return () => windows.forEach(win=>win.removeEventListener("keydown",key,true));
  });

  useEffect(()=>window.hiveDesktop?.onServiceError(()=>setError('本地服务已停止。未保存内容仍保留在窗口中，请导出或复制备份后重新启动。')),[]);
  useEffect(()=>fileWorkspace.register(async()=>desktopPanels.isComposing()?'请先完成当前输入法组词，再切换文件夹或退出。':undefined));
  useEffect(()=>window.hiveDesktop?.onCloseRequested(()=>{
    if(closing.current)return;
    closing.current=true;
    void (async()=>{
      let timeout:ReturnType<typeof setTimeout>|undefined;
      let restoreInput:(()=>void)|undefined;
      try{
        if(switching.current||structuring.current||viewApplying.current||fileBusy)throw new Error('请等待当前文件操作完成，再退出。');
        if([...sessions.current.values()].some(session=>proposalFor(session.id)))throw new Error('请先处理待审建议，再退出。');
        if(desktopPanels.isComposing()||[...sessions.current.values()].some(session=>session.view?.composing)||scratchView.current?.composing)throw new Error('请先完成当前输入法组词，再退出。');
        if(savingPaths.current.size||[...sessions.current.values()].some(session=>session.plainText?.busy))throw new Error('文件正在读写，请稍后重试退出。');
        if(office.inspect()?.dirty&&!await closeOfficeTab(document)){window.hiveDesktop?.finishClose(false);return;}
        setClosingWindow(true);
        const documents=[document,...[...latestDesktop.current.windows.values()].map(popup=>popup.document)];
        const previousInert=documents.map(doc=>doc.body.inert);
        documents.forEach(doc=>{doc.body.inert=true;});
        restoreInput=()=>documents.forEach((doc,index)=>{doc.body.inert=previousInert[index];});
        const prepare=async()=>{
          if(!await office.prepareExit())throw new Error('Office 文档未能保存。请处理当前修改后再退出。');
          await fileWorkspace.flush();
          for(const session of sessions.current.values())if(session.dirty&&!await saveSession(session.id,true))throw new Error('有正文未能保存，请先处理冲突或另存副本，再退出。');
          await fileWorkspace.flush();
        };
        await Promise.race([prepare(),new Promise<never>((_resolve,reject)=>{timeout=setTimeout(()=>reject(new Error('保存等待超时，内容仍保留在窗口中。请检查服务和保存状态后重试退出。')),20000);})]);
        if([...sessions.current.values()].some(session=>session.dirty)||savingPaths.current.size)throw new Error('还有内容正在保存，请稍后重试退出。');
        flushThemePreferences();
        await flushThemeFiles();
        window.hiveDesktop?.finishClose(true);
      }catch(error){setError((error as Error).message);window.focus();window.hiveDesktop?.finishClose(false);}
      finally{clearTimeout(timeout);restoreInput?.();closing.current=false;setClosingWindow(false);}
    })();
  }));
  useEffect(()=>{
    if(!closingWindow)return;
    const block=(event:Event)=>{event.preventDefault();event.stopImmediatePropagation();};
    const documents=[document,...[...desktopPanels.windows.values()].map(popup=>popup.document)];
    for(const doc of documents)for(const type of ['beforeinput','keydown','paste','drop'])doc.addEventListener(type,block,true);
    return()=>{for(const doc of documents)for(const type of ['beforeinput','keydown','paste','drop'])doc.removeEventListener(type,block,true);};
  },[closingWindow,desktopPanels.windows]);
  useEffect(()=>{if(help||confirm||recentOpen||dialog&&!dialog.target)window.focus();},[settings,help,confirm,recentOpen,dialog]);

  function openSettings(section:SettingsSection='appearance') {setSettingsSection(section);setSettingsRestoreKey(value=>value+1);setSettings(true);if(settings)desktopPanels.focus('settings');}
  function openEditorDocument(id:string,target:string){
    try{
      const session=sessions.current.get(id);
      const path=resolveLinkTarget(session?.disk?.path||session?.external?.disk.path||'',target);
      activateEditor(id);
      void openDocumentPath(path,undefined,documentOwner(session?.view?.dom.ownerDocument)).catch(error=>setError(error.message));
    }catch(error){setError((error as Error).message);}
  }
  function locate(pos: number) {
    workspace.open(activeSession.current);
    const v = view.current;
    if (!v) return;
    v.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: "center" }),
    });
    v.focus();
  }
  const currentHeading = outline.filter((h) => h.from <= selection.from).at(-1);
  const currentWritingNode =
    writingOutline.nodes.find((node) => node.id === writingNodeId) ||
    writingOutline.nodes.find(
      (node) =>
        currentHeading &&
        targetForNode(node, outline)?.from === currentHeading.from,
    );
  function iconRail(edge:DockEdge){
    const items=workspace.autoHideItems.filter(item=>item.edge===edge).map(item=>{
      const session=sessions.current.get(item.id);
      return {...item,label:panelLabel(item.id),Icon:session?(session.imagePath?FileImage:FileTextIcon):railIcons[item.id]||FileTextIcon,number:session?editorIds.indexOf(item.id)+1:undefined};
    });
    if(!items.length)return null;
    const scale=appearanceSettings.appearance.uiScale/100;
    return <div className="rail-edge-wrap"><PanelIconRail minimumTriggerMs={panelIconDragPreferences.preferences.minimumTriggerMs} holdDelayMs={panelIconDragPreferences.preferences.holdDelayMs} holdStyle={panelIconDragPreferences.preferences.holdStyle} edge={edge} items={items} scale={scale} onToggle={workspace.toggleAutoHide} onMove={workspace.repositionAutoHide} onDock={workspace.openDocked}/>{(edge==='left'||edge==='right')&&<RailEdgeHandle edge={edge} scale={scale} disabled={!workspace.canPullRail(edge)} onCommit={width=>workspace.dockAutoHideRail(edge,width)}/>}</div>;
  }
  useEffect(()=>{if(office.openError)setError(office.openError);},[office.openError]);
  const propertiesId=propertiesOwner??(searchInScratch?SCRATCH_TOOLBAR:activeEditorId);
  const propertiesTarget=documentToolTarget(propertiesId);
  const propertiesSession=sessions.current.get(propertiesId);
  const editableProperties=propertiesTarget&&!propertiesTarget.editor.state.readOnly&&
    (!propertiesSession?.external||propertiesSession.external.editable)?propertiesTarget:null;
  function renderMarkdownTools(id:string,session?:EditorSession){
    const scratch=id===SCRATCH_TOOLBAR;
    const editor=scratch?scratchView.current:session?.view??null;
    const external=session?.external;
    const readOnly=!!editor?.state.readOnly||!!external&&!external.editable;
    const name=scratch?'自由草稿':panelLabel(id);
    const find=ownedSearch[id];
    return <>
      <Ribbon ownerId={id} label={name+' · '} visible={appearanceSettings.appearance.ribbonVisible}
        collapsed={appearanceSettings.appearance.ribbonCollapsed} editorReady={!!editor} readOnly={readOnly} allowImage={!external}
        onCommand={command=>ribbonCommand(id,command)}
        fileActions={scratch?undefined:{new:{run:()=>void createQuickNote(id),disabled:fileBusy||newNoteBusy},
          export:{run:()=>exportMarkdown(id),disabled:!(session?.view?.state||session?.state)||pendingProposal(id)||fileBusy}}}
        saveStatus={session?.disk&&!external&&!readOnly?(session.dirty?'未保存':'已保存'):undefined}
        onCollapsedChange={value=>appearanceSettings.setAppearance(old=>({...old,ribbonCollapsed:value}))}
        onVisibilityChange={value=>{appearanceSettings.setAppearance(old=>({...old,ribbonVisible:value}));
          if(!value){inform('已隐藏文档编辑栏，可在设置 → 界面中重新显示。');editor?.focus();}}}
        onSettings={()=>openSettings('appearance')}/>
      {find&&<div className="owned-find-replace" data-owned-search={id}>
        <FindReplacePanel editor={editor} open label={name} request={find} readOnly={readOnly} onClose={()=>closeOwnedSearch(id)}/>
      </div>}
    </>;
  }
  const saveOwner=searchInScratch?SCRATCH_TOOLBAR:activeEditorId;
  const saveLabel=searchInScratch?'保存自由草稿':officeActive?'保存 Office 文档':plainTextActive?'保存 TXT 文档':'保存正文';
  const canSave=searchInScratch?!!scratchView.current:officeActive?office.editable&&office.canSave:plainTextActive?
    !!currentSession?.plainText?.dirty&&!currentSession.plainText.busy:
    !!(currentSession?.disk||currentSession?.external?.editable)&&!fileBusy;
  return (
    <div className="app-shell" data-revision={tick}>
      <AppHeader
        workspace={workspace} openHiveAgent={openHiveAgent} openSettings={openSettings} annotationTool={annotationTool} toggleAnnotationTool={()=>setAnnotationTool(active=>!active)} openHistory={showHistory} switchRepository={switchWorkspace}
        save={()=>saveDocumentTarget(saveOwner)} saveLabel={saveLabel} canSave={canSave} fileWorkspace={fileWorkspace}
        plainTextActive={plainTextActive} showAutoSave={!officeActive&&!plainTextActive&&!searchInScratch}
        openingFile={saveLabel==='保存正文'&&!!file&&fileActivity==='opening'} leftOpen={leftOpen} setError={setError} setHelp={setHelp}
        workspaceViews={<ViewControls workspaceId={fileWorkspace.info.id} onCapture={captureView} onApply={applyView}/>}/>
      <div className="workbench-host nearby-workbench-host">
        <div className="nearby-workbench-middle">
        {iconRail('left')}
      <div className="workbench free-workbench" ref={workbenchRef}>
        <DesktopPanel id="files" title="文档" open={leftOpen}><aside
          data-panel-id="files" aria-label="文档面板"
          ref={leftPanel.ref}
          className={
            "sidebar workspace-panel " + (leftPanel.grouped?'panel-grouped ':'') +
            (leftPanel.floating ? "panel-floating" : "panel-docked")
          }
          style={leftPanel.style}
          onPointerDownCapture={leftPanel.raise}
        >
          <div
            className="sidebar-title panel-drag-header" data-window-annotation={markedPanels.indexOf('files')+1||undefined} data-lock-panel="files" data-position-locked={leftPanel.positionLocked||undefined}
            onPointerDown={leftPanel.beginDrag}
            title={leftPanel.lockHint}
          >
            <b>文档</b>
            <PanelControls chrome={chrome} id="files" />
            {leftPanel.positionLocked&&<Icon name="panel.positionLocked" className="panel-position-lock-icon" size={11}/>}
          </div>
          <div
            className="sidebar-content"
            id="sidebar-panel-files"
            aria-label="文档列表"
          >
            <FileExplorer onRefresh={refresh} entries={entries} workspaceId={fileWorkspace.info.id} root={fileWorkspace.info.root}
              file={officeSelected?officeLocation.current?.workspaceId===fileWorkspace.info.id?officeLocation.current.path:'':currentSession?.plainText?.repositoryPath||file} dirty={officeSelected?office.dirty:dirty}
              filter={filter} setFilter={setFilter} collapsed={collapsed} setCollapsed={setCollapsed} renameRequest={renameRequest}
              treeStatus={treeStatus} onOpenRepositories={()=>workspace.open('repositories')}
              onOpen={(path,newTab)=>openAndCount(path,newTab,false,leftPanel.ref.current?.ownerDocument)}
              onOpenPath={path=>openDocumentPath(path,undefined,documentOwner(leftPanel.ref.current?.ownerDocument))} onAction={manageFile} onPreflight={preflightFileActions}
              onOpenLocalFile={window.hiveDesktop?.chooseLocalFile?()=>chooseLocalDocument(leftPanel.ref.current?.ownerDocument):undefined} localFileBusy={office.busy||fileBusy}
              onFolderVisit={path=>quickOpen.visit(path)} onQuickOpenDrop={path=>setQuickOpenError(quickOpen.bind([path]))}/>
          </div>
          <div className="sidebar-trash-footer panel-status-footer" aria-label="文档底栏">
            <button className="sidebar-recent-documents" type="button" aria-label="最近使用" title="最近使用的文档"
              onClick={event=>setRecentOwner(event.currentTarget.ownerDocument)}><FileTextIcon size={14}/></button>
            <button type="button" aria-label="回收站" title="打开回收站" aria-pressed={workspace.isOpen('trash')} onClick={()=>workspace.open('trash')}><Trash2 size={14}/></button>
          </div>
          {leftPanel.handles}
        </aside></DesktopPanel>
        {editorIds.map((id,index)=>{
          const session=sessions.current.get(id)!,documentPanel=workspace.panel(id);
          const external=session.external,documentPath=session.disk?.path||external?.disk.path;
          return (<DesktopPanel key={id} id={id} title={`${panelLabel(id)} · 正文 ${index+1}`} open={workspace.isOpen(id)} visible={documentPanel.visible}><main data-panel-id={id} aria-label={`正文编辑区 ${index+1}`}
          className={
            "document-pane workspace-panel " + (session.office?'office-document-pane ':'') + (documentPanel.grouped?'panel-grouped ':'') + (activeEditorId === id ? "active-editor " : "") +
            (documentPanel.floating ? "panel-floating" : "panel-docked")
          }
          ref={documentPanel.ref}
          style={documentPanel.style}
          onPointerDownCapture={()=>{activateEditor(id);documentPanel.raise();}} onFocusCapture={()=>activateEditor(id)}
        >
          <div
            className="document-tabs panel-drag-header" data-window-annotation={markedPanels.indexOf(id)+1||undefined} data-lock-panel={id} data-position-locked={documentPanel.positionLocked||undefined}
            onPointerDown={documentPanel.beginDrag}
            title={documentPanel.primary?'正文主版面 · 位置固定':documentPanel.lockHint}
            data-position-fixed={!documentPanel.movable||undefined}
          >
            <div className="document-tab" data-document-tab={id} data-tab-detachable={canDetachDocumentTab||undefined} title={`${session.plainText?.path||(session.trashPreview?'只读 · '+session.trashPreview.path:session.landing?'新标签页':session.imagePath||documentPath||'未命名稿')}${canDetachDocumentTab?' · 拖动移出此标签':''}`} onPointerDown={event=>{
              if(!canDetachDocumentTab)return;event.stopPropagation();workspace.beginTabDrag(id,event,{fromTab:true,onFinish:()=>{}});
            }}>
              <span>{panelLabel(id)}</span>
              {(session.office?office.dirty:session.dirty) && <i className="dirty-dot" title="有未保存的修改" aria-label="有未保存的修改" />}
              <button type="button" className="document-tab-close" data-no-drag aria-label={`关闭${panelLabel(id)}标签页`} title="关闭标签页" onPointerDown={event=>event.stopPropagation()} onClick={event=>{event.stopPropagation();void closeDocumentTab(id);}}><X size={13}/></button>
            </div>
            <NewTabButton onClick={()=>openBlankTab(id)} disabled={newNoteBusy||fileBusy}/>
            <div className="tab-spacer" />
            <PanelControls chrome={chrome} id={id} />
            {documentPanel.positionLocked&&<Icon name="panel.positionLocked" className="panel-position-lock-icon" size={11}/>}
          </div>
          {documentPath&&fileConflicts[documentPath]&&<div className="file-conflict" role="alert"><span>{fileConflicts[documentPath]}</span><button type="button" onClick={()=>reloadFromDisk(id)}>重新读取磁盘</button>{!external&&<button type="button" onClick={()=>{activateEditor(id);openSaveAs(documentPath);}}>另存本地副本</button>}</div>}
          {session.office?<>{office.session&&<OfficeDocumentBar kind={office.session.kind} editable={office.editable} status={office.status} ready={office.ready} busy={office.busy} composing={office.composing} dirty={office.dirty}
              close={()=>void closeOfficeTab()}/>}{office.surface}</>:session.plainText?<>
            <PlainTextView model={session.plainText} ownerId={id} label={panelLabel(id)} onRead={encoding=>readPlainTextTab(id,encoding)} onSaveCopy={()=>void savePlainTextTab(id,true)}
              onEdit={value=>{if(!viewApplying.current&&!committingWorkspace.current&&!closing.current)session.plainText?.edit(value);}}
              onFocus={()=>activateEditor(id)}/>
            {emptyPanelFooter('TXT 纯文本')}
          </>:external?<><div className="external-document-bar">
            <span title={external.disk.path}>{external.editable?'仓库外文稿':'仓库外 · 只读预览'} · {external.disk.path}</span>
            {!external.editable&&<button type="button" onClick={()=>{external.editable=true;redraw();}}>切换到编辑</button>}
          </div>
            {renderMarkdownTools(id,session)}
            <Editor initialState={session.state} displayMode={external.editable?'live':'preview'}
              onReady={bindings(id).onReady} onUpdate={bindings(id).onUpdate} onError={setError}
              searchActive={!!ownedSearch[id]} onFind={replace=>ribbonCommand(id,'find',replace)}
              onOpenLink={target=>openEditorDocument(id,target)}/>
            {emptyPanelFooter(external.editable?(session.dirty?'有未保存的修改':'已保存'):'只读预览')}
          </>:session.trashPreview?<><TrashDocumentPreview preview={session.trashPreview}/>{emptyPanelFooter('回收站只读预览')}</>:session.imagePath?<><ImageFileView key={fileWorkspace.info.id+session.imagePath} path={session.imagePath} workspaceId={fileWorkspace.info.id}/>{emptyPanelFooter("图片")}</>:session.landing?<><NewTabPage active={activeEditorId===id} busy={newNoteBusy||fileBusy} onCreate={()=>void createQuickNote(id)} onOpen={openDocumentList}/>{emptyPanelFooter("新标签页")}</>:<>
          {renderMarkdownTools(id,session)}
                {<Editor initialState={session.state} keepAlive={!!dialog?.target&&dialog.target.editor===session.view} documentFile={session.disk?.path||''} onOpenLink={target=>openEditorDocument(id,target)} annotationTool={annotationTool} searchActive={!!ownedSearch[id]||workspace.isOpen('search')&&activeEditorId===id&&activeTextSource.current==='document'} onFind={replace=>ribbonCommand(id,'find',replace)} displayMode={session.displayMode||'live'} splitOrder={appearanceSettings.appearance.splitOrder} typewriter={!!session.typewriter} onReady={bindings(id).onReady} onUpdate={bindings(id).onUpdate} onFocus={()=>{if(activeTextSource.current!=='document'){activeTextSource.current='document';redraw();}}} onMarkSelection={()=>{activateEditor(id);markText('document',sessions.current.get(id)?.disk?.path||'');}} onUnmarkSelection={annotationId=>{activateEditor(id);unmarkText('document',annotationId,sessions.current.get(id)?.disk?.path||'');}} onShowAnnotations={context=>{activateEditor(id);showLocalAnnotation('document',context,sessions.current.get(id)?.disk?.path||'');}} onError={setError}/>}
          <EditorStatusBar status={session.disk?`自由写作 · ${session.dirty?'有未保存的修改':'已保存'}`:'未打开文档'} state={session.view?.state||session.state} eol={session.disk?.eol} bom={session.disk?.bom} preferences={statusPreferences} plugins={statusPlugins} onSettings={()=>openSettings('appearance')}/>
          </>}
          {documentPanel.handles}
        </main></DesktopPanel>
);
        })}
        <PanelFrame chrome={chrome} id="repositories" title="仓库管理" className="repositories-workspace">{workspace.isOpen('repositories')&&<RepositoryPanel onSwitch={switchWorkspace} onRemove={removeRepository} onReturn={()=>workspace.close('repositories')}/>}</PanelFrame>
        <PanelFrame chrome={chrome} id="quick-open" title="快速打开文档" className="quick-open-workspace">{workspace.isOpen('quick-open')&&
          <QuickOpenPanel workspaceId={fileWorkspace.info.id} indexes={quickOpen}
            onOpen={path=>openAndCount(path,false,true,workspace.panel('quick-open').ref.current?.ownerDocument)} onClose={()=>workspace.close('quick-open')} dropError={quickOpenError} onDropError={setQuickOpenError}/>}
        </PanelFrame>
        <PanelFrame chrome={chrome} id="toc" title="标题目录" className="toc-workspace"><TableOfContents key={activeEditorId+':'+file} file={file} items={outline} current={currentHeading?.from} onLocate={locate}/></PanelFrame>
        <PanelFrame chrome={chrome} id="outline" title="大纲" className="outline-workspace"><div className="sidebar-content">            <WritingOutline
              key={JSON.stringify([fileWorkspace.info.id,file])}
              items={outline}
              nodes={/\.md$/i.test(file)?writingOutline.nodes:[]}
              selectedId={currentWritingNode?.id || null}
              onSelect={setWritingNodeId}
              onSave={nodes=>saveHistoryOutline('human',nodes)}
              busy={writingOutline.busy}
              ready={/\.md$/i.test(file)&&writingOutline.ready}
              onRetry={writingOutline.retry}
              onLocate={locate}
            />
</div></PanelFrame>
        <PanelFrame chrome={chrome} id="scratch" title="草稿" className="scratch-workspace">{renderMarkdownTools(SCRATCH_TOOLBAR)}<ScratchPad keepAlive={!!dialog?.target&&dialog.target.editor===scratchView.current} annotationTool={annotationTool}
              active={workspace.isOpen("scratch")}
              onError={setError}
              onEditor={onScratchEditor}
              onEditorUpdate={onScratchUpdate}
              onMarkSelection={()=>markText('scratch')}
              onUnmarkSelection={annotationId=>unmarkText('scratch',annotationId)}
              onShowAnnotations={context=>showLocalAnnotation('scratch',context)}
              onEditorFocus={()=>{if(activeTextSource.current!=='scratch'){activeTextSource.current='scratch';redraw();}}}
              searchActive={!!ownedSearch[SCRATCH_TOOLBAR]||workspace.isOpen('search')&&activeTextSource.current==='scratch'}
              onFind={replace=>ribbonCommand(SCRATCH_TOOLBAR,'find',replace)}
              onSaved={() =>
                void refresh().catch((error) => setError(error.message))
              }
              onOpenFile={() => safeSwitch(() => void openFile("自由草稿.md"))}
            />
</PanelFrame>
        <PanelFrame chrome={chrome} id="annotations" title="标注" className="annotations-workspace"><AnnotationPanel focusRequest={annotationFocus}
                items={annotations.items}
                selected={annotations.selected}
                toggle={annotations.toggle}
                selectAll={annotations.selectAll}
                remove={annotations.remove}
                reorder={annotations.reorder}
                locate={locateAnnotation}
                reanchor={reanchorAnnotation}
                saveError={annotations.saveError}
                retrySave={annotations.retrySave}
              />
</PanelFrame>
        <PanelFrame chrome={chrome} id="properties" title="笔记属性" className="properties-workspace"><NotePropertiesPanel target={editableProperties}
          targetKey={propertiesId+':'+(editableProperties?.file||'')} onApplied={()=>inform('笔记属性已应用。')}/></PanelFrame>
        <PanelFrame chrome={chrome} id="trash" title="回收站" className="trash-workspace"><TrashPanel open={workspace.isOpen('trash')} refreshKey={trashRevision} onPreview={openTrashedDocument} onRestore={id=>manageFile({action:'restore',id})} onChanged={()=>setTrashRevision(value=>value+1)} deleteRequest={trashDeleteRequest} onDeleteRequestShown={shown=>setTrashDeleteRequest(current=>current===shown?null:current)}
          onDeleted={items=>{for(const item of items)recordHistory({actor:'human',kind:'file',file:item.path,label:'永久删除',changes:{file:{action:'permanent-delete',path:item.path,id:item.id}}});}}/></PanelFrame>
        <PanelFrame chrome={chrome} id="search" title="查找替换" className="find-replace-workspace"><FindReplacePanel editor={searchEditor} open={workspace.isOpen('search')} onClose={()=>workspace.close('search')} label={searchInScratch?'自由草稿.md':file.split('/').at(-1)||'未命名稿'}/></PanelFrame>
        {workspace.tabGroups.map(group=><WorkspaceTabs key={group.id} group={group} style={group.style} label={panelLabel} onSelect={workspace.open}
          positionLocked={workspace.isPositionLocked(group.active)} lockHint={workspace.panel(group.active).lockHint} onNewTab={group.panels.every(id=>sessions.current.has(id))?()=>openBlankTab(group.active):undefined} newTabDisabled={newNoteBusy||fileBusy}
          onTabDrag={canDetachDocumentTab&&group.panels.every(id=>sessions.current.has(id))?workspace.beginTabDrag:undefined} isDirty={id=>sessions.current.get(id)?.office?office.dirty:!!sessions.current.get(id)?.dirty}
          onCloseTab={group.panels.every(id=>sessions.current.has(id))?id=>void closeDocumentTab(id):undefined}
          onRaise={workspace.panel(group.active).raise} onDrag={workspace.beginGroupDrag} handles={workspace.panel(group.active).groupHandles} controls={<PanelControls chrome={chrome} id={group.active} groupMembers={group.panels} />}/>)}
        {workspace.chrome}
        {!workspace.openIds.length && <div className="empty-workspace"><p>单击边缘图标，或从「视图 → 面板」打开需要的面板。</p><button onClick={()=>workspace.open("editor")}>打开正文编辑区</button></div>}
      </div>
        {iconRail('right')}
        </div>
      </div>
      {[...annotationOwners].map(([host,ownerDocument])=><InlineAnnotationEditor key={host} ownerDocument={ownerDocument} scopeKey={JSON.stringify([fileWorkspace.info.id,activeEditorId,file])}
        items={annotations.items.filter(item=>(item.source==='document'?view.current:scratchView.current)?.dom.ownerDocument===ownerDocument)}
        request={inlineRequest&&annotations.items.some(item=>item.id===inlineRequest.id&&(item.source==='document'?view.current:scratchView.current)?.dom.ownerDocument===ownerDocument)?inlineRequest:null}
        editorFor={(source) => {const editor=source==='document'?view.current:scratchView.current;return editor?.dom.ownerDocument===ownerDocument?editor:null;}}
        onDismiss={dismissInlineRequest}
        onEdit={annotations.edit}
        onCancel={cancelAnnotations}
        onReveal={()=>window.hiveDesktop?.windowCommand('focus',host||undefined)}
        onRemove={annotations.remove} onFocusGlobal={id=>{setAnnotationFocus({id,nonce:Date.now()});}} onOpenGlobal={id=>{setAnnotationFocus({id,nonce:Date.now()});workspace.open('annotations');}}
        saving={annotations.saving}
        toolActive={annotationTool}
        bubblePlacement={annotationPreferences.preferences.bubblePlacement}
      />)}
      {closingWindow&&([document,...[...desktopPanels.windows.values()].map(popup=>popup.document)]).map((doc,index)=>createPortal(<div className="desktop-closing" role="status">正在保存并退出…</div>,doc.body,`closing-${index}`))}
      {officeClose&&<OfficeCloseDialog owner={officeClose.request.owner.defaultView?.closed?document:officeClose.request.owner}
        name={officeClose.request.name} busy={officeClose.busy} error={officeClose.error}
        onChoose={choice=>void chooseOfficeClose(officeClose.request,choice)}/>}
      {notice && (
        <div className="toast" role="status">
          <CheckCheck size={16} />
          {notice}
        </div>
      )}
      {error && (
        <div className="error-toast" role="alert">
          <span>{error.message}</span>
          {error.persistent&&<button type="button" className="text-button" onClick={()=>setError('')}>关闭</button>}
        </div>
      )}
      {historyOpen&&<dialog className="history-host" aria-label="历史记录" ref={node=>{if(node&&!node.open)node.showModal();}}
        onCancel={event=>{if(event.target!==event.currentTarget)return;event.preventDefault();closeHistory();}}>
        <button type="button" className="icon-button history-close" aria-label="关闭历史记录" disabled={historyBusy} onClick={closeHistory}><X size={17}/></button>
        <HistoryPage key={historyLaunch.version} initialTab={historyLaunch.tab} activeFile={currentSession?.disk?.path||''} busy={historyBusy} error={historyError||history.error}
          entries={{snapshot:history.summary.snapshots.filter(entry=>entry.file===currentSession?.disk?.path).map(entry=>({...entry,restorable:true})),
            human:history.summary.entries.filter(entry=>entry.actor==='human').map(entry=>({...entry,undoable:entry.reversible&&entry.status==='applied',redoable:entry.reversible&&entry.status==='reverted'})),
            ai:history.summary.entries.filter(entry=>entry.actor==='ai').map(entry=>({...entry,undoable:entry.reversible&&entry.status==='applied',redoable:entry.reversible&&entry.status==='reverted'}))}}
          onCreate={()=>void historyTask(async()=>{const {session,state}=historyTarget(file);await createNoteSnapshot(session,state,'human');})}
          onRestore={id=>void historyTask(()=>restoreNoteSnapshot(id))}
          onUndo={(actor,id)=>void historyTask(()=>replayHistory(actor,id,true))}
          onRedo={(actor,id)=>void historyTask(()=>replayHistory(actor,id,false))} conflict={historyConflict}/>
      </dialog>}
      {settings && <SettingsPage panelIconDragPreferences={panelIconDragPreferences} annotationPreferences={annotationPreferences} plugins={plugins} initialSection={settingsSection} restoreKey={settingsRestoreKey} appearance={appearanceSettings} statusPreferences={statusPreferences}
        historyLimits={history.summary.limits} onSaveHistoryLimits={async limits=>{humanHistory.flushAll();await history.setLimits(limits);}}
        openAgentModels={()=>showHiveAgent('models')} onClose={()=>setSettings(false)}/>}
      {recentOwner&&<FilePicker entries={recentEntries} owner={recentOwner} onOpen={openRecentDocument} onClose={()=>setRecentOwner(null)}/>}
      {dialog&&(dialog.kind==='image'||dialog.kind==='table')&&dialog.target&&<EditorInsertDialog kind={dialog.kind} target={dialog.target} onClose={()=>setDialog(null)} onInserted={()=>{const target=dialog.target!;setDialog(null);if(dialog.kind==='image')void refresh().catch(error=>setError(error.message));requestAnimationFrame(()=>{if(target.valid())target.editor.focus();});inform(dialog.kind==='image'?'已插入图片。':'已插入表格。');}}/>}
      {dialog && dialog.kind!=='image'&&dialog.kind!=='table'&&dialog.kind!=='properties'&&(
        <div className="modal-backdrop">
          <form className="modal small-modal" onSubmit={submitDialog}>
            <div className="simple-modal-heading">
              <h2>{dialog.title}</h2>
              <button
                type="button"
                className="icon-button"
                aria-label="关闭文件操作"
                onClick={() => setDialog(null)}
              >
                <X size={18} />
              </button>
            </div>
            <label>
              {dialog.kind === "folder" ? "文件夹名称" : "工作空间内的相对路径"}
              <input
                aria-label="文件路径"
                autoFocus
                value={dialog.value}
                onChange={(e) =>
                  setDialog({ ...dialog, value: e.target.value })
                }
              />
            </label>
            <p className="settings-note">
              {dialog.kind === "rename"
                ? "可填写「文件夹/文档.md」整理位置。同名文件不会被覆盖。"
                : dialog.kind === "saveAs"
                  ? "保存当前正文为新文件，同名文件不会被覆盖。"
                  : "可用「灵感收集/新想法.md」创建分组；仅处理 Markdown。"}
            </p>
            <div className="modal-footer">
              <button
                type="button"
                className="secondary-button"
                disabled={fileBusy}
                onClick={() => setDialog(null)}
              >
                取消
              </button>
              <button
                className="gold-button"
                disabled={fileBusy || !dialog.value.trim()}
              >
                {fileBusy ? "处理中…" : "确认"}
              </button>
            </div>
          </form>
        </div>
      )}
      {confirm && (
        <div className="modal-backdrop">
          <div className="modal small-modal">
            <h2>保留当前的手改？</h2>
            <p className="confirm-text">{confirm.text}</p>
            <div className="modal-footer">
              <button
                className="secondary-button"
                onClick={() => setConfirm(null)}
              >
                返回继续编辑
              </button>
              <button
                className="gold-button"
                onClick={() => {
                  const action = confirm.action;
                  setConfirm(null);
                  action();
                }}
              >
                放弃手改并继续
              </button>
            </div>
          </div>
        </div>
      )}
      {help && (
        <div className="modal-backdrop">
          <div className="modal help-modal">
            <div className="simple-modal-heading">
              <h2>从一个想法开始</h2>
              <button
                className="icon-button"
                aria-label="关闭使用指南"
                onClick={() => setHelp(false)}
              >
                <X size={18} />
              </button>
            </div>
            <p>从文件区打开文档。Markdown 文稿可用「目录」跳转到标题，也可以在「大纲」里组织写作结构。</p>
            <p>{shortcutLabel(shortcutBindings,'save')} 保存，{shortcutLabel(shortcutBindings,'find')} 查找，{shortcutLabel(shortcutBindings,'callAI')} 打开 Hive-agent。</p>
          </div>
        </div>
      )}
    </div>
  );
}
