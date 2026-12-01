import {useShortcutPreferences} from '../settings/ShortcutPreferences';
import {shortcutLabel,type ShortcutId} from '../settings/shortcuts';
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePanelActivity } from '../../shared/panelActivity';
import { usePanelDocument } from '../../shared/panelDocument';
import "./ribbon-display.css";
import {
  ChevronDown, ChevronUp, EyeOff, iconComponent, MoreVertical, NoteProperties, Save, Settings2,
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  FileOutput,
  Image,
  Italic,
  Link2,
  List,
  ListOrdered,
  Underline,
  Undo2,Redo2,Quote,Minus,SquareCheck,Strikethrough,Table2,
} from "../../shared/icons";
import type {Alignment,InlineFormat} from '../editor/formatting';
export type RibbonCommand=InlineFormat|Alignment|'bullet'|'numbered'|'quote'|'task'|'codeBlock'|'link'|'rule'|'details'|'find'|'image'|'table'|'properties'|'undo'|'redo'|0|1|2|3|4;
export type RibbonFileActions = Partial<Record<'new' | 'export', { run: () => void; disabled?: boolean }>>;
const fileActionNames: Partial<Record<string, keyof RibbonFileActions>> = {
  新建: 'new',
  导出: 'export',
};
const commands:Partial<Record<string,RibbonCommand>>={'撤销':'undo','重做':'redo','加粗':'bold','倾斜':'italic','下划线':'underline','切换高亮':'highlight','删除线':'strike','行内代码':'inlineCode','代码块':'codeBlock','链接':'link','分隔线':'rule','待办列表':'task','左对齐':'left','居中':'center','右对齐':'right','项目符号':'bullet','编号':'numbered','引用':'quote','查找替换':'find','查找':'find','插入图片':'image','插入表格':'table','折叠块':'details','插入笔记属性':'properties','文档属性':'properties'};
const shortcuts:Partial<Record<string,ShortcutId>>={'加粗':'bold','倾斜':'italic','下划线':'underline','左对齐':'alignLeft','居中':'alignCenter','右对齐':'alignRight','撤销':'undo','重做':'redo','查找替换':'find'};
const descriptions: Partial<Record<string,string>> = {
  '新建':'在当前仓库中新建 Markdown 文稿。',
  '导出':'将当前文稿导出为 Markdown 副本。',
  '撤销':'撤销上一步操作。','重做':'重做上一步撤销的操作。',
  '加粗':'将所选内容字体加粗。','倾斜':'将所选内容设为斜体。','下划线':'为所选内容添加下划线。','切换高亮':'添加或取消所选文字的高亮。','删除线':'为所选内容添加删除线。','行内代码':'将所选内容设为行内代码。',
  '左对齐':'将当前段落左对齐。','居中':'将当前段落居中对齐。','右对齐':'将当前段落右对齐。',
  '项目符号':'将当前内容设为项目符号列表。','编号':'将当前内容设为编号列表。','引用':'将当前内容设为引用。',
  '代码块':'插入或切换代码块。','链接':'为内容添加链接。','分隔线':'插入分隔线。','待办列表':'将当前内容设为待办列表。',
  '查找替换':'在当前文稿中查找和替换内容。','查找':'在当前文稿中查找内容。',
  '插入图片':'插入图片。','插入表格':'插入表格。','折叠块':'插入可展开和收起的折叠块。','插入笔记属性':'编辑文稿属性。','文档属性':'编辑文稿属性。',
};


const NewNoteIcon=iconComponent('file.newNote');
const HighlightIcon=iconComponent('format.highlight');
const InlineCodeIcon=iconComponent('format.inlineCode');
const CodeBlockIcon=iconComponent('insert.codeBlock');
const FindReplaceIcon=iconComponent('editor.findReplace');
const DetailsIcon=iconComponent('insert.details');

const content = {
  文件: [
    {
      name: "文档",
      items: [
        ["新建", NewNoteIcon],
        ["导出", FileOutput],
      ],
    },
    {
      name: "信息",
      items: [
        ["文档属性", NoteProperties],
      ],
    },
  ],
  开始: [
    {
      name: "历史",
      items: [
        ["撤销", Undo2],
        ["重做", Redo2],
      ],
    },
    {
      name: "字体",
      items: [
        ["加粗", Bold],
        ["倾斜", Italic],
        ["下划线", Underline],
        ["切换高亮", HighlightIcon],
        ["删除线", Strikethrough],
        ["行内代码", InlineCodeIcon],
      ],
    },
    {
      name: "段落",
      items: [
        ["左对齐", AlignLeft],
        ["居中", AlignCenter],
        ["右对齐", AlignRight],
        ["项目符号", List],
        ["编号", ListOrdered],
        ["引用", Quote],
      ],
    },
    {name:'结构',items:[['代码块',CodeBlockIcon],['链接',Link2],['分隔线',Minus],['待办列表',SquareCheck]]},
    {
      name: "编辑",
      items: [
        ["查找替换", FindReplaceIcon],
      ],
    },
  ],
  插入: [
    {
      name: "内容",
      items: [
        ["插入图片", Image],
        ["插入表格", Table2],
        ["折叠块", DetailsIcon],
        ["插入笔记属性", NoteProperties],
        ["链接", Link2],
      ],
    },
  ],
  审阅: [
    {
      name: "校对",
      items: [
        ["查找", FindReplaceIcon],
      ],
    },
  ],
} as const;
type ToolbarProps = {
  ownerId: string;
  label: string;
  visible: boolean;
  collapsed: boolean;
  editorReady: boolean;
  readOnly?: boolean;
  allowImage?: boolean;
  fileActions?: RibbonFileActions;
  save?: { run: () => void; disabled: boolean; status: string };
  onVisibilityChange: (value: boolean) => void;
  onCollapsedChange: (value: boolean) => void;
  onSettings: () => void;
  onCommand: (command: RibbonCommand) => void;
};

export default function Ribbon({ ownerId, label, visible, collapsed, onVisibilityChange, onCollapsedChange,
  onSettings, onCommand, editorReady, readOnly, allowImage = true, fileActions, save }: ToolbarProps) {
  const { bindings } = useShortcutPreferences();
  const panelDocument = usePanelDocument();
  const panelActive = usePanelActivity();
  const id = useId();
  const [tab, setTab] = useState<keyof typeof content>('开始');
  const [menuDocument, setMenuOwner] = useState<Document | null>(null);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const menuButton = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [tooltipState, setTooltip] = useState<{
    owner: Document; target: HTMLElement; name: string; x: number; y: number; description: string;
  } | null>(null);
  const showOverlays = visible && panelActive;
  const menuOwner = showOverlays && menuDocument === panelDocument ? menuDocument : null;
  const tooltip = showOverlays && !collapsed && tooltipState?.owner === panelDocument ? tooltipState : null;
  const tabs = Object.keys(content).filter(name => name !== '文件' || !!fileActions) as (keyof typeof content)[];
  const activeTab = tabs.includes(tab) ? tab : '开始';
  const tooltipId = id + '-tooltip';
  const toolsId = id + '-tools';

  function showTooltip(name: string, target: HTMLElement, description: string) {
    const owner = target.ownerDocument;
    const view = owner.defaultView;
    if (!showOverlays || collapsed || owner !== panelDocument || !view) return;
    const rect = target.getBoundingClientRect();
    const width = Math.min(260, view.innerWidth - 16);
    setTooltip({ owner, target, name, x: Math.max(8, Math.min(rect.left, view.innerWidth - width - 8)),
      y: Math.max(8, Math.min(rect.bottom + 10, view.innerHeight - 96)), description });
  }

  useLayoutEffect(() => { setTooltip(null); setMenuOwner(null); }, [activeTab, showOverlays, collapsed, editorReady, ownerId, panelDocument]);
  useEffect(() => {
    if (!tooltip) return;
    const { owner, target } = tooltip;
    const view = owner.defaultView;
    if (!view) return;
    const close = () => setTooltip(current => current === tooltip ? null : current);
    const dismiss = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    const outside = (event: Event) => { if (!target.contains(event.target as Node)) close(); };
    owner.addEventListener('keydown', dismiss);
    owner.addEventListener('pointerdown', outside, true);
    owner.addEventListener('focusin', outside, true);
    view.addEventListener('resize', close);
    view.addEventListener('scroll', close, true);
    return () => {
      owner.removeEventListener('keydown', dismiss);
      owner.removeEventListener('pointerdown', outside, true);
      owner.removeEventListener('focusin', outside, true);
      view.removeEventListener('resize', close);
      view.removeEventListener('scroll', close, true);
    };
  }, [tooltip]);
  useLayoutEffect(() => {
    const anchor = menuButton.current;
    const view = menuOwner?.defaultView;
    if (!anchor || !view) return;
    const rect = anchor.getBoundingClientRect();
    setPosition({ x: Math.max(8, Math.min(view.innerWidth - 220, rect.right - 212)),
      y: Math.max(8, Math.min(view.innerHeight - 128, rect.bottom + 3)) });
    menu.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  }, [menuOwner]);
  useEffect(() => {
    const view = menuOwner?.defaultView;
    if (!menuOwner || !view) return;
    const outside = (event: Event) => {
      const node = event.target as Node;
      if (!menu.current?.contains(node) && !menuButton.current?.contains(node)) setMenuOwner(null);
    };
    const resize = () => setMenuOwner(null);
    menuOwner.addEventListener('pointerdown', outside, true);
    menuOwner.addEventListener('focusin', outside, true);
    view.addEventListener('resize', resize);
    view.addEventListener('blur', resize);
    return () => {
      menuOwner.removeEventListener('pointerdown', outside, true);
      menuOwner.removeEventListener('focusin', outside, true);
      view.removeEventListener('resize', resize);
      view.removeEventListener('blur', resize);
    };
  }, [menuOwner]);

  function selectTab(next: keyof typeof content) {
    setTab(next);
    if (collapsed) onCollapsedChange(false);
  }

  function finish(action: () => void) {
    setMenuOwner(null);
    menuButton.current?.focus({ preventScroll: true });
    action();
  }

  if (!visible) return null;
  return <section className={'office-ribbon owned-document-ribbon' + (collapsed ? ' ribbon-collapsed' : '')}
    aria-label={label + '编辑栏'} data-document-toolbar={ownerId} data-toolbar-format="markdown">
    <div className="ribbon-tabs" role="tablist" aria-label={label + '功能区'}>
      {tabs.map((name, index) => <button key={name} type="button" role="tab" id={id + '-' + index} aria-controls={toolsId}
        tabIndex={name === activeTab ? 0 : -1} aria-selected={name === activeTab} onClick={() => selectTab(name)} onKeyDown={event => {
          const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ?
            (index + tabs.length - 1) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
          if (next < 0) return;
          event.preventDefault();
          selectTab(tabs[next]);
          event.currentTarget.ownerDocument.getElementById(id + '-' + next)?.focus({ preventScroll: true });
        }}>{name}</button>)}
      <div className="document-ribbon-actions">
        {save && <><button className="document-ribbon-save" type="button" onClick={save.run} disabled={save.disabled}>
          <Save size={14}/><span>保存</span></button><span className="document-ribbon-status" role="status">{save.status}</span></>}
        {!save && readOnly && <span className="document-ribbon-status">只读预览</span>}
        <button ref={menuButton} type="button" className="ribbon-options-button" aria-label={label + '编辑栏选项'} title="编辑栏选项"
          aria-haspopup="menu" aria-expanded={!!menuOwner}
          onClick={event => setMenuOwner(menuOwner ? null : event.currentTarget.ownerDocument)}
          onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); setMenuOwner(event.currentTarget.ownerDocument); } }}>
          <MoreVertical size={15}/>
        </button>
      </div>
    </div>
    <div id={toolsId} role="tabpanel" aria-labelledby={id + '-' + tabs.indexOf(activeTab)} hidden={collapsed}
      className={'ribbon-body' + (activeTab === '开始' ? ' home-ribbon' : '')}>
      {content[activeTab].map(group => <div className="ribbon-group" data-ribbon-group={group.name} key={group.name}>
        <div className="ribbon-tools">
          {group.name === '字体' && <select className="ribbon-heading-select" aria-label="段落样式" value=""
            disabled={!editorReady || readOnly} onChange={event => onCommand(Number(event.target.value) as 0 | 1 | 2 | 3 | 4)}>
            <option value="" disabled>标题 / 正文</option><option value="0">正文</option><option value="1">标题 1</option>
            <option value="2">标题 2</option><option value="3">标题 3</option><option value="4">标题 4</option>
          </select>}
          {group.items.map(([name, Icon]) => {
            const fileKind = fileActionNames[name];
            const file = fileKind && fileActions?.[fileKind];
            const command = commands[name];
            if (!file && command === undefined) return null;
            const blockedImage = !allowImage && command === 'image';
            const disabled = file ? !!file.disabled : !editorReady || !!readOnly && command !== 'find' || blockedImage;
            const unavailable = blockedImage ? '图片附件只能插入仓库文稿或自由草稿。' :
              readOnly && command !== 'find' && !file ? '当前文稿为只读。' : '当前文稿暂不可用。';
            const description = disabled ? unavailable : descriptions[name] ?? '执行此操作。';
            return <div key={name} className="ribbon-tool-trigger" tabIndex={disabled ? 0 : undefined}
              aria-label={disabled ? name + '（' + unavailable + '）' : undefined} aria-disabled={disabled || undefined}
              aria-describedby={disabled && tooltip?.name === name ? tooltipId : undefined}
              onMouseEnter={event => showTooltip(name, event.currentTarget, description)} onMouseLeave={() => setTooltip(null)}
              onFocus={event => showTooltip(name, event.currentTarget, description)} onBlur={() => setTooltip(null)}>
              <button type="button" disabled={disabled} aria-label={name}
                aria-describedby={!disabled && tooltip?.name === name ? tooltipId : undefined}
                onMouseDown={event => { if (command !== undefined) event.preventDefault(); }}
                onClick={() => { if (file) file.run(); else if (command !== undefined) onCommand(command); }}>
                <Icon size={16}/><span>{name}</span>
              </button>
            </div>;
          })}
        </div>
        <small>{group.name}</small>
      </div>)}
    </div>
    {tooltip && createPortal(<div id={tooltipId} className="ribbon-tool-tooltip" role="tooltip"
      data-document-toolbar-owner={ownerId} style={{ left: tooltip.x, top: tooltip.y }}>
      <strong>{tooltip.name}{shortcuts[tooltip.name] ? ' (' + shortcutLabel(bindings, shortcuts[tooltip.name]!) + ')' : ''}</strong>
      <span>{tooltip.description}</span>
    </div>, tooltip.owner.body)}
    {menuOwner && createPortal(<div ref={menu} className="panel-control-menu ribbon-display-menu" role="menu"
      data-document-toolbar-owner={ownerId} aria-label={label + '编辑栏操作'} style={{ left: position.x, top: position.y }} onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(() => {}); return; }
        if (event.key === 'Tab') { setMenuOwner(null); return; }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
        const focused = items.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
          (focused + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
        items[next]?.focus();
      }}>
      <button type="button" role="menuitem" onClick={() => finish(() => onCollapsedChange(!collapsed))}>
        {collapsed ? <ChevronDown size={14}/> : <ChevronUp size={14}/>}<span>{collapsed ? '展开工具区' : '折叠工具区'}</span>
      </button>
      <button type="button" role="menuitem" onClick={() => finish(() => onVisibilityChange(false))}>
        <EyeOff size={14}/><span>隐藏文档编辑栏</span>
      </button>
      <hr/><button type="button" role="menuitem" onClick={() => finish(onSettings)}><Settings2 size={14}/><span>编辑栏设置</span></button>
    </div>, menuOwner.body)}
  </section>;
}
