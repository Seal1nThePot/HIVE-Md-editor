import { useShortcutPreferences } from '../features/settings/ShortcutPreferences';
import { shortcutLabel } from '../features/settings/shortcuts';
import { CircleHelp, Icon, Lock, LockOpen, Save, Settings2, Minus, Square, X } from "../shared/icons";
import type { PanelWorkspaceApi } from '../features/workspace/PanelFrame';
import type { useFileWorkspace } from '../features/files/WorkspaceContext';
import RecentRepositoryMenu from '../features/files/RecentRepositoryMenu';
import PanelSwitcher, { type PanelCategory } from '../features/workspace/PanelSwitcher';
import type { SettingsSection } from '../features/settings/SettingsPage';
import { useDesktopPanels } from '../features/workspace/DesktopPanels';
import { ToolbarTooltip } from '../shared/ToolbarTooltip';
import type { ComponentProps, ReactNode } from 'react';

type AppHeaderProps = {
    workspace: PanelWorkspaceApi;
    openSettings: (section?: SettingsSection) => void;
    openHistory: () => void;
    switchRepository:(root:string)=>Promise<void>;
    save: () => Promise<void>;
    openHiveAgent: () => void;
    annotationTool: boolean;
    toggleAnnotationTool: () => void;
    plainTextActive?: boolean;
    showAutoSave: boolean;
    fileWorkspace: ReturnType<typeof useFileWorkspace>;
    saveLabel: string;
    canSave: boolean;
    openingFile: boolean;
    leftOpen: boolean;
    setError: (message: string) => void;
    setHelp: (open: boolean) => void;
    workspaceViews: ReactNode;
};

function HeaderButton({label,description,children,...props}:ComponentProps<'button'>&{label:string;description:string}){
  return <ToolbarTooltip label={label} description={description} anchor=".app-header">
    {trigger=><button type="button" {...trigger} {...props} aria-label={label}>{children}</button>}
  </ToolbarTooltip>;
}

/** 顶栏：写作空间、保存/自动保存、帮助、模型、面板切换器、锁定/设置。 */
export function AppHeader({ workspace, openSettings, openHistory, switchRepository, save, fileWorkspace, saveLabel, canSave, openingFile, leftOpen, setError, setHelp, openHiveAgent, annotationTool, toggleAnnotationTool, plainTextActive, showAutoSave, workspaceViews }: AppHeaderProps) {
    const desktop=useDesktopPanels(),{bindings}=useShortcutPreferences();
    return (
        <header className="app-header" onPointerDown={event=>{if(desktop.enabled)desktop.beginDrag('$main',event);}}
          onDoubleClick={event=>{if(desktop.enabled&&!(event.target as Element).closest('button,input,label,a,select,[data-no-drag]'))window.hiveDesktop?.windowCommand('maximize');}}>
        <div className="header-workspace">
        <div className="user-avatar" aria-label="用户头像">我</div>
        <RecentRepositoryMenu info={fileWorkspace.info} onSwitch={switchRepository} onManage={()=>workspace.reveal('repositories')} onError={setError}/>
        <div className="quick-file-actions" aria-label="文档保存与帮助操作">
          <div className="save-with-autosave">
            <HeaderButton className="header-save-button" label={saveLabel} description={`保存当前文档 · ${shortcutLabel(bindings,'save')}`}
              disabled={!canSave} data-opening-file={openingFile||undefined} onClick={()=>void save()}><Save size={16}/></HeaderButton>
            {showAutoSave&&<ToolbarTooltip label="自动保存正文" description={fileWorkspace.info.autoSave?'自动保存已开启。点击关闭。':'自动保存已关闭。点击开启。'} anchor=".app-header">
              {trigger=><label className="auto-save-toggle" data-no-drag onMouseEnter={trigger.onMouseEnter} onMouseLeave={trigger.onMouseLeave}>
                <input type="checkbox" role="switch" aria-label="自动保存正文" aria-describedby={trigger['aria-describedby']}
                  data-toolbar-highlight={trigger['data-toolbar-highlight']} onFocus={trigger.onFocus} onBlur={trigger.onBlur}
                  checked={fileWorkspace.info.autoSave} onChange={event=>void fileWorkspace.update({autoSave:event.target.checked}).catch(error=>setError(error.message))}/>
              </label>}
            </ToolbarTooltip>}
          </div>
          <HeaderButton className="header-help" label="使用指南" description="查看界面操作与键盘快捷键。" onClick={()=>setHelp(true)}><CircleHelp size={17}/></HeaderButton>
          <HeaderButton className="header-help" label="历史记录" description="查看笔记快照、人工修改和 AI 操作。" onClick={()=>openHistory()}><Icon name="history.open" size={17}/></HeaderButton>
        </div>
        </div>
        <div className="header-right"><div className="header-actions">

          <HeaderButton className="connection" label="打开 Hive-agent" description="打开独立的 Hive-agent 对话窗口。" onClick={openHiveAgent}>打开 Hive-agent</HeaderButton>
          <HeaderButton className={'icon-button'+(annotationTool?' active':'')} label="标注工具" description="开启或关闭正文选区标注。" aria-pressed={annotationTool} disabled={plainTextActive} onClick={toggleAnnotationTool}><Icon name="annotation.markSelection" size={16}/></HeaderButton>
          <span className="header-divider" />
          <PanelSwitcher workspaceViews={workspaceViews} items={[
            {id:"files",label:"文档（文件列表）",open:leftOpen,category:'files',keywords:['目录','文件夹','浏览器']},
            {id:'quick-open',label:'快速打开文档',open:workspace.isOpen('quick-open'),category:'files',keywords:['常用','文件夹','索引']},
            {id:'repositories',label:'仓库管理',open:workspace.isOpen('repositories'),category:'files',keywords:['仓库','项目','目录','切换']},
            {id:"trash",label:"回收站",open:workspace.isOpen('trash'),category:'files',keywords:['恢复','删除','清理']},
            {id:"annotations",label:"标注",open:workspace.isOpen("annotations"),category:'writing',keywords:['选区','批注']},
            {id:"outline",label:"大纲",open:workspace.isOpen("outline"),category:'writing',keywords:['节点','章节']},
            {id:'properties',label:'笔记属性',open:workspace.isOpen('properties'),category:'writing',keywords:['文档属性','元数据','frontmatter']},
            {id:"toc",label:"标题目录",open:workspace.isOpen("toc"),category:'writing',keywords:['标题','导航']},
            {id:"scratch",label:"草稿",open:workspace.isOpen("scratch"),category:'writing',keywords:['草稿纸','临时']},
            {id:"basis",label:"依据",open:workspace.isOpen("basis"),category:'ai',keywords:['参考','资料','上下文']},
            {id:"search",label:"查找替换",open:workspace.isOpen("search"),category:'tools',keywords:['查找','搜索','替换']},
          ].map(item=>({...item,category:item.category as PanelCategory,locked:workspace.isPositionLocked(item.id)}))} onToggleLock={workspace.togglePositionLock} onReveal={id=>{if(id==='quick-open')workspace.reveal(id);else workspace.open(id);workspace.panel(id).raise();requestAnimationFrame(()=>{const element=workspace.panel(id).ref.current;if(element){element.tabIndex=-1;element.focus({preventScroll:true});element.classList.add('panel-located');setTimeout(()=>element.classList.remove('panel-located'),1200);}});}} onToggle={id=>workspace.toggle(id)}/>
          <HeaderButton
            className={'icon-button workspace-lock-button'+(workspace.locked?' active':'')}
            description={workspace.locked?'允许重新调整停靠面板的位置。':'固定停靠面板的位置，浮窗仍可移动。'}
            label={workspace.locked?'解锁工作区位置':'锁定工作区位置'}
            aria-pressed={workspace.locked}
            onClick={workspace.toggleLocked}
          >{workspace.locked?<Lock size={16}/>:<LockOpen size={16}/>}</HeaderButton>
          <HeaderButton
            className="icon-button"
            label="设置"
            description="调整外观、功能和键盘快捷键。"
            onClick={() => {
              openSettings('appearance');
            }}
          >
            <Settings2 size={17} />
          </HeaderButton>
        </div>{desktop.enabled&&<div className="header-window-controls" aria-label="软件窗口操作">
          <HeaderButton className="icon-button" label="最小化主窗口" description="将主窗口收起到任务栏。" onClick={()=>window.hiveDesktop?.windowCommand('minimize')}><Minus size={16}/></HeaderButton>
          <HeaderButton className="icon-button" label="最大化或还原主窗口" description="切换主窗口的大小。" onClick={()=>window.hiveDesktop?.windowCommand('maximize')}><Square size={15}/></HeaderButton>
          <HeaderButton className="icon-button header-window-close" label="保存并退出软件" description="处理未保存的文档并退出 HIVE。" onClick={()=>window.hiveDesktop?.windowCommand('close')}><X size={17}/></HeaderButton>
        </div>}</div>
      </header>
    );
}
