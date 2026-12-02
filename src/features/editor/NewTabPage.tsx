import {useEffect,useId,useRef} from 'react';
import {FileSpreadsheet,FileText} from 'lucide-react';
import {DocumentsPanel,Icon,Plus} from "../../shared/icons";
import './new-tab.css';

export function NewTabButton({onClick,disabled=false}:{onClick:()=>void;disabled?:boolean}){
  return <button type="button" className="document-new-tab" aria-label="新建标签页" title="新建标签页" disabled={disabled}
    onPointerDown={event=>event.stopPropagation()} onDoubleClick={event=>event.stopPropagation()} onClick={event=>{event.stopPropagation();onClick();}}><Plus size={14}/></button>;
}

export type NewFileFormat = 'md' | 'xlsx' | 'docx';

export default function NewTabPage({active,busy,choosing,onChoice,onCreate,onOpen}:{
  active:boolean;busy:boolean;choosing:boolean;onChoice:(open:boolean)=>void;
  onCreate:(format:NewFileFormat,owner:Document)=>void;onOpen:()=>void;
}){
  const page=useRef<HTMLDivElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  const options=useRef<HTMLDivElement>(null);
  const pickerId=useId();
  useEffect(()=>{if(active)page.current?.focus({preventScroll:true});},[active]);
  useEffect(()=>{
    if(choosing)options.current?.querySelector('button')?.focus({preventScroll:true});
  },[choosing]);
  return <div ref={page} className="document-new-page" tabIndex={-1} aria-label="新标签页" aria-busy={busy}
    onBlur={event=>{if(choosing&&!event.currentTarget.contains(event.relatedTarget))onChoice(false);}}
    onKeyDown={event=>{
      if(choosing&&event.key==='Escape'&&!event.nativeEvent.isComposing){
        event.preventDefault();event.stopPropagation();onChoice(false);trigger.current?.focus({preventScroll:true});
      }
    }}>
    <div className="new-tab-actions">
      <button ref={trigger} type="button" disabled={busy} onClick={()=>onChoice(!choosing)} aria-keyshortcuts="Control+N"
        aria-expanded={choosing} aria-controls={choosing?pickerId:undefined}>
        <Icon name="file.newNote" size={17}/><span>新建文件</span><kbd>Ctrl + N</kbd>
      </button>
      {choosing&&<div ref={options} id={pickerId} className="new-tab-file-types" role="group" aria-label="选择文件类型">
        <button type="button" disabled={busy} onClick={event=>onCreate('md',event.currentTarget.ownerDocument)}>
          <Icon name="file.newNote" size={16}/><span>Markdown</span><small>.md</small>
        </button>
        <button type="button" disabled={busy} onClick={event=>onCreate('xlsx',event.currentTarget.ownerDocument)}>
          <FileSpreadsheet size={16}/><span>Excel</span><small>.xlsx</small>
        </button>
        <button type="button" disabled={busy} onClick={event=>onCreate('docx',event.currentTarget.ownerDocument)}>
          <FileText size={16}/><span>Word</span><small>.docx</small>
        </button>
      </div>}
      <button type="button" onClick={onOpen} aria-keyshortcuts="Control+O"><DocumentsPanel size={17}/><span>打开文件</span><kbd>Ctrl + O</kbd></button>
    </div>
  </div>;
}
