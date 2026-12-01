import { useState, type ReactNode } from 'react';
import type { WordEditorModel } from './wordEditorTypes';
import type { WordParagraphSide } from './wordSession';

const accent = 'var(--hive-accent, #c2a970)';
const icons = {
  save: <><path d="M5 3h12l3 3v15H4V3h1Z"/><path d="M8 3v6h8V3M8 21v-7h8v7" stroke={accent}/></>,
  undo: <><path d="m9 5-5 5 5 5M4 10h10a5 5 0 0 1 0 10h-3"/><path d="M4 10h5" stroke={accent}/></>,
  redo: <><path d="m15 5 5 5-5 5m5-5H10a5 5 0 0 0 0 10h3"/><path d="M15 10h5" stroke={accent}/></>,
  edit: <><path d="M12 5H5v14h14v-7M10 14l1-4 7-7 3 3-7 7-4 1Z"/><path d="m16 5 3 3" stroke={accent}/></>,
  apply: <path d="m5 12 4 4L19 6" stroke={accent} strokeWidth="2.3"/>,
  cancel: <path d="m6 6 12 12M6 18 18 6"/>,
  retry: <><path d="M18.5 8a7 7 0 1 0 .3 7M19 4v5h-5"/><path d="M19 4v5h-5" stroke={accent}/></>,
  insertBefore: <><path d="M5 14h14M5 19h10"/><path d="M12 3v7M8.5 6.5h7" stroke={accent}/></>,
  insertAfter: <><path d="M5 5h14M5 10h10"/><path d="M12 14v7M8.5 17.5h7" stroke={accent}/></>,
  split: <><path d="M4 5h15M4 9h8M11 16h9M11 20h9"/><path d="M8 12v8m-3-3 3 3 3-3" stroke={accent}/></>,
  find: <><circle cx="10" cy="10" r="6"/><path d="m14.5 14.5 5 5" stroke={accent}/></>,
  minus: <path d="M5 12h14"/>,
  plus: <path d="M5 12h14M12 5v14"/>,
} satisfies Record<string, ReactNode>;

export const wordZoomLevels = [50, 65, 80, 100, 125, 150, 175, 200];

function Command({ icon, label, shortLabel = label, shortcut, disabled, iconOnly, expanded, controls, retainCaret, onClick }: {
  icon: keyof typeof icons; label: string; shortLabel?: string; shortcut?: string; disabled?: boolean; iconOnly?: boolean; onClick: () => void;
  expanded?: boolean; controls?: string;
  retainCaret?: boolean;
}) {
  return <button type="button" aria-label={label} title={shortcut ? `${label} · ${shortcut}` : label}
    aria-keyshortcuts={shortcut?.replace(/\s/g,'').replace('Ctrl+', 'Control+')} aria-expanded={expanded} aria-controls={controls}
    disabled={disabled} data-word-retain-caret={retainCaret || undefined}
    onPointerDown={retainCaret ? event => { if (event.button===0) event.preventDefault(); } : undefined} onClick={onClick}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"
      strokeLinejoin="round" focusable="false" aria-hidden="true">{icons[icon]}</svg>
    {!iconOnly && <span>{shortLabel}</span>}
  </button>;
}

export function WordToolbar({ editor, hasSelection, insertion, begin, insert, history, retry, zoom, setZoom, find, split }: {
  editor: WordEditorModel; hasSelection: boolean; insertion?: {before:boolean; after:boolean}; begin: () => void;
  insert: (side:WordParagraphSide) => void; history: (direction:'undo'|'redo') => void; retry: () => void;
  zoom: number; setZoom: (zoom: number) => void;
  find: { visible:boolean; id:string; shortcut:string; toggle:()=>void };
  split: { enabled:boolean; run:()=>void };
}) {
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const inputBlocked = editor.busy || editor.composing || editor.retryPending;
  const blocked = inputBlocked || editor.needsResync;
  const zoomIndex = wordZoomLevels.indexOf(zoom);
  return <div className="word-toolbar" role="group" aria-label="Word 文档操作">
    {editor.editable && <>
      <div className="word-toolbar-group" role="group" aria-label="文件">
        <Command icon="save" label="保存文档" disabled={blocked || !editor.canSave} onClick={() => void editor.save()}/>
        {editor.retryPending && <Command icon="retry" label="重试上一次操作" onClick={retry}/>}
        {editor.needsResync && !editor.draft && <Command icon="retry" label="重新读取编辑状态" disabled={inputBlocked} onClick={() => void editor.resync()}/>}
        {editor.canDiscard && <Command icon="cancel" label="放弃未保存修改" disabled={blocked} onClick={() => setConfirmDiscard(true)}/>}
      </div>
      <div className="word-toolbar-group" role="group" aria-label="编辑历史">
        <Command icon="undo" label="撤销" shortcut="Ctrl+Z" disabled={blocked || !editor.canUndo || !!editor.draft} onClick={() => history('undo')}/>
        <Command icon="redo" label="重做" shortcut="Ctrl+Y" disabled={blocked || !editor.canRedo || !!editor.draft} onClick={() => history('redo')}/>
      </div>
      <div className="word-toolbar-group" role="group" aria-label="段落">
        {editor.draft ? <>
          <Command icon="apply" label="应用段落" shortcut="Enter" disabled={blocked} onClick={() => void editor.apply()}/>
          <Command icon="cancel" label="取消段落编辑" shortcut="Escape" disabled={inputBlocked} onClick={editor.cancel}/>
          <Command icon="split" label="拆分段落" disabled={blocked || !split.enabled} retainCaret onClick={split.run}/>
        </> : <Command icon="edit" label="编辑段落" disabled={blocked || !hasSelection} onClick={begin}/>}
      </div>
      {insertion && <div className="word-toolbar-group" role="group" aria-label="插入段落">
        <Command icon="insertBefore" label="在前插入空白段落" shortLabel="前插空段" disabled={blocked || !!editor.draft || !insertion.before}
          onClick={() => insert('before')}/>
        <Command icon="insertAfter" label="在后插入空白段落" shortLabel="后插空段" disabled={blocked || !!editor.draft || !insertion.after}
          onClick={() => insert('after')}/>
      </div>}
    </>}
    <div className="word-toolbar-group word-toolbar-view" role="group" aria-label="页面视图">
      <Command icon="find" label="查找文档" shortLabel="查找" shortcut={find.shortcut} expanded={find.visible}
        controls={find.visible ? find.id : undefined} disabled={editor.composing} onClick={find.toggle}/>
      <Command icon="minus" label="缩小页面" iconOnly disabled={zoomIndex <= 0} onClick={() => setZoom(wordZoomLevels[zoomIndex - 1])}/>
      <select aria-label="页面缩放" value={zoom} onChange={event => setZoom(Number(event.currentTarget.value))}>
        {wordZoomLevels.map(level => <option key={level} value={level}>{level}%</option>)}
      </select>
      <Command icon="plus" label="放大页面" iconOnly disabled={zoomIndex >= wordZoomLevels.length - 1}
        onClick={() => setZoom(wordZoomLevels[zoomIndex + 1])}/>
    </div>
    <span className="word-toolbar-status" role="status">{editor.status}</span>
    {editor.canDiscard && confirmDiscard && <div className="word-toolbar-confirm" role="group" aria-label="确认放弃 Word 修改">
      <span>放弃此文档的全部未保存修改？</span>
      <Command icon="cancel" label="确认放弃" disabled={blocked} onClick={() => {
        void editor.discard().then(discarded => { if (discarded) setConfirmDiscard(false); });
      }}/>
      <Command icon="edit" label="继续编辑" onClick={() => setConfirmDiscard(false)}/>
    </div>}
  </div>;
}
