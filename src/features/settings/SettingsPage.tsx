import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ArrowLeft, Icon, Info, Keyboard, LayoutPanelTop, Minus, Palette, Plug, SlidersHorizontal, X, iconComponent } from '../../shared/icons';
import { DesktopPanel, useDesktopPanels } from '../workspace/DesktopPanels';
import { useWindowAnnotations } from '../annotations/windowAnnotations';
import { StatusBarSettings, type StatusPreferences } from '../editor/EditorStatusBar';
import HistoryRetentionSettings from '../history/HistoryRetentionSettings';
import type { HistoryLimits } from '../history/historyTypes';
import ThemeSettings from '../theme/ThemeSettings';
import type { usePlugins } from './usePlugins';
import type { useAppearance } from './useAppearance';
import type { useAnnotationPreferences } from './useAnnotationPreferences';
import type { usePanelIconDragPreferences } from './usePanelIconDragPreferences';
import AnnotationSettings from './AnnotationSettings';
import AppearanceSettings from './AppearanceSettings';
import AboutSettings from './AboutSettings';
import { aboutSearchKeywords } from './aboutInfo';
import PluginSettings from './PluginSettings';
import SettingRow from './SettingRow';
import ShortcutSettings from './ShortcutSettings';
import './settings.css';

const sections=[
  {id:'appearance',label:'界面',description:'顶部编辑栏、文字、正文排版与底部栏',Icon:LayoutPanelTop},
  {id:'appearance-reserved',label:'外观',description:'外观设置',Icon:Palette},
  {id:'features',label:'功能',description:'标注、面板与历史记录',Icon:SlidersHorizontal},
  {id:'shortcuts',label:'快捷键',description:'编辑与面板操作',Icon:Keyboard},
  {id:'plugins',label:'插件',description:'插件目录与写作区底部栏扩展',Icon:Plug},
  {id:'about',label:'关于',description:'版本、应用更新、离线帮助与诊断信息',keywords:aboutSearchKeywords,Icon:Info},
] as const;
const modelLink={id:'models',label:'模型',description:'打开 Hive-agent 模型设置',keywords:'AI 服务 密钥 模型',Icon:iconComponent('model.choose')} as const;
const navigation=[...sections.slice(0,3),modelLink,...sections.slice(3)];

export type SettingsSection=typeof sections[number]['id'];
type Props={
  panelIconDragPreferences:ReturnType<typeof usePanelIconDragPreferences>;
  annotationPreferences:ReturnType<typeof useAnnotationPreferences>;
  statusPreferences:StatusPreferences;
  initialSection:SettingsSection;
  restoreKey:number;
  appearance:ReturnType<typeof useAppearance>;
  plugins:ReturnType<typeof usePlugins>;
  historyLimits?:HistoryLimits;
  onSaveHistoryLimits?:(limits:HistoryLimits)=>Promise<void>;
  openAgentModels:()=>Promise<void>;
  onClose:()=>void;
};

export default function SettingsPage(props:Props){
  return <DesktopPanel id="settings" title="设置" open><SettingsContent {...props}/></DesktopPanel>;
}

function SettingsContent({panelIconDragPreferences,annotationPreferences,statusPreferences,initialSection,restoreKey,appearance,plugins,historyLimits,onSaveHistoryLimits,openAgentModels,onClose}:Props){
  const [section,setSection]=useState(initialSection),[search,setSearch]=useState(''),[error,setError]=useState('');
  const [openingAgent,setOpeningAgent]=useState(false);
  const closeButton=useRef<HTMLButtonElement>(null),panel=useRef<HTMLDivElement>(null);
  const desktop=useDesktopPanels(),{markedPanels}=useWindowAnnotations();
  const detached=desktop.windows.has('settings');
  const [position,setPosition]=useState({x:Math.max(8,window.innerWidth-820),y:48});
  const [minimized,setMinimized]=useState(false),[openingNative,setOpeningNative]=useState(desktop.enabled);
  const sectionInfo=sections.find(item=>item.id===section)!;
  const term=search.trim().toLowerCase();
  const results=navigation.filter(item=>(item.label+item.description+('keywords' in item?item.keywords:'')).toLowerCase().includes(term));

  useEffect(()=>{setSection(initialSection);setMinimized(false);},[initialSection,restoreKey]);
  useEffect(()=>{
    const close=(event:Event)=>{if((event as CustomEvent).detail!=='settings')return;event.preventDefault();onClose();};
    window.addEventListener('hive:panel-close-requested',close);
    return()=>window.removeEventListener('hive:panel-close-requested',close);
  },[onClose]);
  useEffect(()=>{
    if(!desktop.enabled)return;
    const timer=window.setTimeout(()=>{
      const rect=panel.current?.getBoundingClientRect();
      if(!rect){setOpeningNative(false);return;}
      const {x,y,width,height}=rect;
      desktop.detach('settings',{rect:()=>({x,y,width,height}),onReady:()=>setOpeningNative(false),onFailure:()=>setOpeningNative(false)});
    },0);
    return()=>window.clearTimeout(timer);
  },[]);
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null;
    closeButton.current?.focus();
    return()=>{if(previous?.isConnected)previous.focus();};
  },[]);

  function drag(event:ReactPointerEvent<HTMLElement>){
    if(event.button!==0||!event.isPrimary||(event.target as Element).closest('button'))return;
    if(detached){desktop.beginDrag('settings',event);return;}
    event.preventDefault();
    const target=event.currentTarget,win=target.ownerDocument.defaultView!,pointer=event.pointerId;
    const start={x:event.clientX,y:event.clientY},rect=panel.current!.getBoundingClientRect();
    target.setPointerCapture(pointer);
    const move=(next:PointerEvent)=>{
      if(next.pointerId!==pointer)return;
      setPosition({x:Math.max(0,Math.min(win.innerWidth-80,rect.left+next.clientX-start.x)),y:Math.max(0,Math.min(win.innerHeight-36,rect.top+next.clientY-start.y))});
    };
    const end=(next:PointerEvent)=>{
      if(next.pointerId!==pointer)return;
      target.removeEventListener('pointermove',move);
      target.removeEventListener('pointerup',end);
      target.removeEventListener('pointercancel',end);
      if(target.hasPointerCapture(pointer))target.releasePointerCapture(pointer);
    };
    target.addEventListener('pointermove',move);
    target.addEventListener('pointerup',end);
    target.addEventListener('pointercancel',end);
  }

  async function navigate(id:SettingsSection|'models'){
    setError('');
    if(id!=='models'){setSection(id);setSearch('');return;}
    setOpeningAgent(true);
    try{await openAgentModels();}
    catch(failure){setError((failure as Error).message);}
    finally{setOpeningAgent(false);}
  }

  return <div ref={panel} data-panel-id="settings" className={'settings-floating workspace-panel'+(minimized?' settings-floating-minimized':'')} role="dialog" aria-label="设置"
    style={{...(detached?{}:{left:position.x,top:position.y}),...(openingNative?{visibility:'hidden'}:{})}}
    onKeyDown={event=>{
      if(event.key!=='Escape'||panel.current?.querySelector('[data-status-dragging="true"]'))return;
      event.preventDefault();event.stopPropagation();onClose();
    }}>
    <div className="settings-floating-title panel-drag-header" data-window-annotation={markedPanels.indexOf('settings')+1||undefined} onPointerDown={drag}>
      <b>设置</b>
      <div className="settings-floating-actions">
        <button type="button" aria-label={minimized?'恢复设置':'最小化设置'} onClick={()=>detached?window.hiveDesktop?.windowCommand('minimize','settings'):setMinimized(value=>!value)}><Minus size={16}/></button>
        <button type="button" aria-label="关闭设置" onClick={onClose}><X size={16}/></button>
      </div>
    </div>
    {detached&&['n','s','e','w','ne','nw','se','sw'].map(edge=><div key={edge} className={'panel-resize panel-resize-'+edge} onPointerDown={event=>desktop.beginDrag('settings',event,edge)}/>)}
    <div className="settings-page" style={minimized?{display:'none'}:undefined}>
      <aside className="settings-sidebar">
        <div className="settings-brand"><span>H</span><b>HIVE</b><small>设置</small></div>
        <button ref={closeButton} type="button" className="settings-return" onClick={onClose}><ArrowLeft size={16}/>返回写作</button>
        <label className="settings-search"><Icon name="settings.search" size={15}/><input aria-label="搜索设置" placeholder="搜索设置…" value={search} onChange={event=>setSearch(event.target.value)}/></label>
        <nav aria-label="设置分类">{results.map(({id,label,description,Icon})=><button key={id} type="button" className={section===id?'active':''} title={description}
          aria-current={section===id?'page':undefined} disabled={id==='models'&&openingAgent} onClick={()=>void navigate(id)}><Icon size={16}/><span>{label}</span></button>)}</nav>
        {!results.length&&<p className="settings-nav-empty">没有匹配的设置分类</p>}
      </aside>
      <main className="settings-content"><div className="settings-content-scroll">
        <header className="settings-page-heading"><div className="settings-title-icon"><sectionInfo.Icon size={22}/></div><div><h1>{sectionInfo.label}</h1><p>{sectionInfo.description}</p></div></header>
        {error&&<p className="settings-feedback error" role="alert">{error}</p>}
        {section==='about'&&<AboutSettings/>}
        {section==='plugins'&&<PluginSettings plugins={plugins}/>}
        {section==='appearance'&&<>
          <section className="settings-card"><AppearanceSettings {...appearance} group="ribbon"/></section>
          <section className="settings-card"><AppearanceSettings {...appearance} group="text"/></section>
          <section className="settings-card"><AppearanceSettings {...appearance} group="typography"/></section>
          <StatusBarSettings preferences={statusPreferences}/>
        </>}
        {section==='appearance-reserved'&&<ThemeSettings/>}
        {section==='features'&&<>
          <section className="settings-card feature-settings"><h2>面板位置</h2>
            <SettingRow title="锁定与解锁手势" description="在面板标题栏操作。锁定后仍可打开、关闭和收纳。">
              <select aria-label="面板锁定手势" value={appearance.appearance.panelLockGesture||'doubleClick'} onChange={event=>appearance.setAppearance(old=>({...old,panelLockGesture:event.target.value==='longPress'?'longPress':'doubleClick'}))}>
                <option value="doubleClick">双击标题栏</option><option value="longPress">长按标题栏（0.6 秒）</option>
              </select>
            </SettingRow>
            <SettingRow title="图标拖动标识" description="长按侧栏图标拖动时，选择跟随指针的标识形状。">
              <select aria-label="图标拖动标识" value={panelIconDragPreferences.preferences.holdStyle} onChange={event=>panelIconDragPreferences.setPreferences(old=>({...old,holdStyle:event.target.value==='bar'?'bar':'circle'}))}>
                <option value="circle">圆形</option><option value="bar">长条</option>
              </select>
            </SettingRow>
            <SettingRow title="图标长按时间" description="设置 0.05–3 秒。短按仍可展开或收起面板。"><PanelIconDelay label="图标长按时间" value={panelIconDragPreferences.preferences.holdDelayMs} onChange={holdDelayMs=>panelIconDragPreferences.setPreferences(old=>({...old,holdDelayMs}))}/></SettingRow>
            <SettingRow title="最短触发时间" description="实际触发时间取长按时间与最短触发时间中较大的值。"><PanelIconDelay label="最短触发时间" value={panelIconDragPreferences.preferences.minimumTriggerMs} onChange={minimumTriggerMs=>panelIconDragPreferences.setPreferences(old=>({...old,minimumTriggerMs}))}/></SettingRow>
            {panelIconDragPreferences.saveError&&<p role="status">{panelIconDragPreferences.saveError}</p>}{appearance.saveError&&<p role="status">{appearance.saveError}</p>}
          </section>
          <AnnotationSettings {...annotationPreferences}/>
          {historyLimits&&onSaveHistoryLimits&&<HistoryRetentionSettings limits={historyLimits} onSave={onSaveHistoryLimits}/>}
        </>}
        {section==='shortcuts'&&<ShortcutSettings longPress={appearance.appearance.panelLockGesture==='longPress'}/>}
      </div></main>
    </div>
  </div>;
}

function PanelIconDelay({value,onChange,label}:{value:number;onChange:(value:number)=>void;label:string}){
  const [draft,setDraft]=useState(String(value/1000));
  useEffect(()=>setDraft(String(value/1000)),[value]);
  const apply=()=>{
    const seconds=Number(draft);
    if(!draft.trim()||!Number.isFinite(seconds)||seconds<.05||seconds>3){setDraft(String(value/1000));return;}
    const ms=Math.round(seconds*20)*50;
    setDraft(String(ms/1000));onChange(ms);
  };
  return <><input type="number" aria-label={label} min="0.05" max="3" step="0.05" value={draft} onChange={event=>setDraft(event.target.value)} onBlur={apply} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();event.currentTarget.blur();}}}/><span>秒</span></>;
}
