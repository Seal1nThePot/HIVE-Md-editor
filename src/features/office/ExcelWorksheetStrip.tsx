import { useEffect, useId, useRef, useState, type DragEvent, type FormEvent, type KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react';
import type { ExcelActionKind, ExcelDailySheet, ExcelEditorResult } from './excelDailyTypes';

type Props = {
  sheets: ExcelDailySheet[]; selected: string; editable: boolean; busy: boolean; gridId: string;
  switchSheet: (id: string) => Promise<boolean>;
  action: (kind: ExcelActionKind, id?: string, args?: object) => Promise<ExcelEditorResult | null>;
  zoom: number; changeZoom: (zoom: number) => void;
};

export function ExcelWorksheetStrip({ sheets, selected, editable, busy, gridId, switchSheet, action, zoom, changeZoom }: Props) {
  const id = useId();
  const strip = useRef<HTMLDivElement>(null);
  const menuPanel = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });
  const [menu, setMenu] = useState<{ sheet: string; rename: boolean; confirm: boolean; anchor: HTMLButtonElement } | null>(null);
  const [drop, setDrop] = useState<{ sheet: string; after: boolean } | null>(null);
  const dragging = useRef<string | null>(null);
  const canStructure = editable && !busy;
  const menuSheet = sheets.find(sheet => sheet.id === menu?.sheet);
  const position = sheets.findIndex(sheet => sheet.id === menu?.sheet);

  function checkOverflow() {
    const node = strip.current;
    if (!node) return;
    const left = node.scrollLeft > 1;
    const right = node.scrollLeft + node.clientWidth < node.scrollWidth - 1;
    setOverflow(previous => previous.left === left && previous.right === right ? previous : { left, right });
  }

  useEffect(() => {
    const list = strip.current;
    if (!list) return;
    const observer = new ResizeObserver(checkOverflow);
    observer.observe(list);
    for (const tab of list.children) observer.observe(tab);
    checkOverflow();
    const active = list.querySelector<HTMLElement>('[aria-selected=true]');
    if (active) {
      if (active.offsetLeft < list.scrollLeft) list.scrollLeft = active.offsetLeft;
      else if (active.offsetLeft + active.offsetWidth > list.scrollLeft + list.clientWidth)
        list.scrollLeft = active.offsetLeft + active.offsetWidth - list.clientWidth;
    }
    return () => observer.disconnect();
  }, [sheets, selected]);

  useEffect(() => {
    if (!menu) return;
    const owner = menu.anchor.ownerDocument;
    function outside(event: Event) {
      const target = event.target as Node;
      if (!menuPanel.current?.contains(target) && !menu?.anchor.contains(target)) setMenu(null);
    }
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing || !menu) return;
      event.preventDefault();
      setMenu(null);
      menu.anchor.focus({ preventScroll: true });
    }
    owner.addEventListener('pointerdown', outside);
    owner.addEventListener('focusin', outside);
    owner.addEventListener('keydown', escape);
    return () => {
      owner.removeEventListener('pointerdown', outside);
      owner.removeEventListener('focusin', outside);
      owner.removeEventListener('keydown', escape);
    };
  }, [menu]);

  async function activate(sheetId: string) {
    if (menu && menu.sheet !== sheetId) setMenu(null);
    if (sheetId === selected || await switchSheet(sheetId)) {
      const button = [...(strip.current?.querySelectorAll<HTMLButtonElement>('[role=tab]') ?? [])]
        .find(element => element.dataset.sheetId === sheetId);
      button?.focus({ preventScroll: true });
    }
  }

  async function add() {
    const existing = new Set(sheets.map(sheet => sheet.name.toLowerCase()));
    let index = 1;
    while (existing.has('工作表' + index)) index++;
    const name = '工作表' + index;
    const result = await action('addSheet', undefined, { name });
    const added = result?.content.sheets.find(sheet => sheet.name === name);
    if (added) await activate(added.id);
  }

  function showMenu(sheet: string, anchor: HTMLButtonElement, rename = false) {
    setMenu({ sheet, anchor, rename, confirm: false });
  }

  function tabKeys(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) {
      event.preventDefault();
      showMenu(sheets[index].id, event.currentTarget);
      return;
    }
    const next = event.key === 'ArrowLeft' ? (index + sheets.length - 1) % sheets.length : event.key === 'ArrowRight' ? (index + 1) % sheets.length :
      event.key === 'Home' ? 0 : event.key === 'End' ? sheets.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    void activate(sheets[next].id);
  }

  function closeMenu() {
    const trigger = menu?.anchor;
    setMenu(null);
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
  }

  async function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!menu || !canStructure) return;
    const name = String(new FormData(event.currentTarget).get('name') ?? '');
    if (await action('renameSheet', menu.sheet, { name })) closeMenu();
  }

  async function moveSheet(sheet: string, beforeSheetId?: string) {
    if (!canStructure || sheet === beforeSheetId) return;
    const from = sheets.findIndex(item => item.id === sheet);
    if (from < 0 || sheets[from + 1]?.id === beforeSheetId) return;
    if (await action('moveSheet', sheet, { beforeSheetId })) closeMenu();
  }

  function onTabDrag(event: DragEvent<HTMLButtonElement>, sheet: string) {
    if (!dragging.current || dragging.current === sheet || !canStructure) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const bounds = event.currentTarget.getBoundingClientRect();
    setDrop({ sheet, after: event.clientX > (bounds.left + bounds.right) / 2 });
  }

  function onTabDrop(event: DragEvent<HTMLButtonElement>, sheet: string) {
    const source = dragging.current;
    dragging.current = null;
    setDrop(null);
    if (!source || source === sheet || !canStructure) return;
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    const destination = event.clientX > (bounds.left + bounds.right) / 2 ? sheets[sheets.findIndex(item => item.id === sheet) + 1]?.id : sheet;
    void moveSheet(source, destination);
  }

  return <div className="excel-workbook-footer">
    <div className="excel-workbook-navigation">
      <button type="button" title="查看左侧工作表" aria-label="查看左侧工作表" disabled={!overflow.left}
        onClick={() => strip.current?.scrollBy({ left: -120, behavior: 'smooth' })}><ChevronLeft size={14}/></button>
      <button type="button" title="查看右侧工作表" aria-label="查看右侧工作表" disabled={!overflow.right}
        onClick={() => strip.current?.scrollBy({ left: 120, behavior: 'smooth' })}><ChevronRight size={14}/></button>
    </div>
    <div className="excel-preview-tabs excel-daily-tabs" role="tablist" aria-label="工作表" ref={strip} onScroll={checkOverflow}>
      {sheets.map((sheet, index) => <button type="button" key={sheet.id} role="tab" aria-controls={gridId} data-sheet-id={sheet.id}
        aria-selected={selected === sheet.id} aria-pressed={selected === sheet.id} aria-haspopup="dialog" aria-expanded={menu?.sheet === sheet.id}
        tabIndex={selected === sheet.id ? 0 : -1} disabled={busy} title={sheet.name}
        draggable={canStructure} data-drop-edge={drop?.sheet === sheet.id ? drop.after ? 'after' : 'before' : undefined}
        onClick={() => void activate(sheet.id)} onKeyDown={event => tabKeys(event, index)}
        onDoubleClick={event => { if (canStructure) showMenu(sheet.id, event.currentTarget, true); }}
        onContextMenu={event => { event.preventDefault(); showMenu(sheet.id, event.currentTarget); }}
        onDragStart={event => { dragging.current = sheet.id; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/x-hive-sheet', sheet.id); }}
        onDragOver={event => onTabDrag(event, sheet.id)} onDrop={event => onTabDrop(event, sheet.id)}
        onDragEnd={() => { dragging.current = null; setDrop(null); }}>{sheet.name}</button>)}
    </div>
    <button type="button" className="excel-add-sheet" title="新增工作表" aria-label="新增工作表" disabled={!canStructure} onClick={() => void add()}><Plus size={15}/></button>
    {menu && menuSheet && <div className="excel-sheet-menu" ref={menuPanel} role="dialog" aria-label={menuSheet.name + ' 工作表操作'}>
      {menu.rename ? <form onSubmit={event => void rename(event)}>
        <label htmlFor={id}>工作表名称</label><input autoFocus id={id} name="name" maxLength={31} required defaultValue={menuSheet.name}
          onFocus={event => event.currentTarget.select()}/>
        <button type="submit" disabled={!canStructure}>应用名称</button><button type="button" onClick={closeMenu}>取消</button>
      </form> : <>
        <button autoFocus type="button" disabled={!canStructure} onClick={() => setMenu({ ...menu, rename: true })}>重命名</button>
        <button type="button" disabled={!canStructure || position <= 0} onClick={() => void moveSheet(menu.sheet, sheets[position - 1]?.id)}>左移</button>
        <button type="button" disabled={!canStructure || position >= sheets.length - 1} onClick={() => void moveSheet(menu.sheet, sheets[position + 2]?.id)}>右移</button>
        {menu.confirm ? <button type="button" disabled={!canStructure} onClick={async () => {
          if (await action('deleteSheet', menu.sheet)) closeMenu();
        }}>确认删除工作表</button> : <button type="button" disabled={!canStructure || sheets.length < 2}
          onClick={() => setMenu({ ...menu, confirm: true })}>删除工作表</button>}
      </>}
    </div>}
    <div className="excel-workbook-zoom" role="group" aria-label="工作表缩放">
      <output aria-live="polite">{zoom}%</output>
      <button type="button" title="缩小" aria-label="缩小" disabled={zoom <= 25} onClick={() => changeZoom(zoom - 10)}><Minus size={14}/></button>
      <input type="range" aria-label="缩放比例" aria-valuetext={zoom + '%'} min={25} max={200} value={zoom}
        onChange={event => changeZoom(Number(event.currentTarget.value))}/>
      <button type="button" title="放大" aria-label="放大" disabled={zoom >= 200} onClick={() => changeZoom(zoom + 10)}><Plus size={14}/></button>
      <button type="button" title="恢复 100%" aria-label="恢复 100%" onClick={() => changeZoom(100)}>100%</button>
    </div>
  </div>;
}
