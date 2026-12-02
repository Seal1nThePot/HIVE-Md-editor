import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react';
import { ExcelWorksheetMenu, type WorksheetCommands } from './ExcelWorksheetMenu';

type Props = WorksheetCommands & {
  selected: string; gridId: string;
  switchSheet: (id: string) => Promise<boolean>;
  zoom: number; changeZoom: (zoom: number) => void;
};

export function ExcelWorksheetStrip({ sheets, selected, editable, busy, gridId, switchSheet, addSheet, action, zoom, changeZoom }: Props) {
  const strip = useRef<HTMLDivElement>(null);
  const menuPanel = useRef<HTMLDivElement>(null);
  const zoomGroup = useRef<HTMLDivElement>(null);
  const zoomTrigger = useRef<HTMLButtonElement>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });
  const [menu, setMenu] = useState<{ sheet: string; rename: boolean; anchor: HTMLButtonElement } | null>(null);
  const [drop, setDrop] = useState<{ sheet: string; after: boolean } | null>(null);
  const [zoomOpen, setZoomOpen] = useState(false);
  const dragging = useRef<string | null>(null);
  const canStructure = editable && !busy;
  const menuSheet = sheets.find(sheet => sheet.id === menu?.sheet);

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
    const update = () => {
      const active = list.querySelector<HTMLElement>('[aria-selected=true]');
      if (active) {
        if (active.offsetLeft < list.scrollLeft) list.scrollLeft = active.offsetLeft;
        else if (active.offsetLeft + active.offsetWidth > list.scrollLeft + list.clientWidth)
          list.scrollLeft = active.offsetLeft + active.offsetWidth - list.clientWidth;
      }
      checkOverflow();
    };
    const observer = new ResizeObserver(update);
    observer.observe(list);
    for (const tab of list.children) observer.observe(tab);
    update();
    return () => observer.disconnect();
  }, [sheets, selected]);

  useEffect(() => {
    const group = zoomGroup.current;
    if (!zoomOpen || !group) return;
    const owner = group.ownerDocument;
    const outside = (event: Event) => { if (!group.contains(event.target as Node)) setZoomOpen(false); };
    owner.addEventListener('pointerdown', outside);
    owner.addEventListener('focusin', outside);
    return () => {
      owner.removeEventListener('pointerdown', outside);
      owner.removeEventListener('focusin', outside);
    };
  }, [zoomOpen]);

  useLayoutEffect(() => {
    const anchor = menu?.anchor;
    const popup = menuPanel.current;
    const footer = popup?.parentElement;
    const panel = footer?.closest('.office-panel');
    const list = strip.current;
    if (!anchor || !popup || !footer || !panel || !list) return;

    const place = () => {
      if (!anchor.isConnected) return;
      const tab = anchor.getBoundingClientRect();
      const area = panel.getBoundingClientRect();
      const tabs = list.getBoundingClientRect();
      const origin = footer.getBoundingClientRect();
      if (tab.right <= tabs.left || tab.left >= tabs.right) { setMenu(null); return; }
      const width = Math.max(0, Math.min(232, area.width - 12));
      const left = Math.max(area.left + 6, Math.min(Math.max(tab.left, tabs.left), area.right - width - 6));
      popup.style.width = `${width}px`;
      popup.style.left = `${left - origin.left}px`;
      popup.style.top = `${tab.top - origin.top - footer.clientTop - 4}px`;
      popup.style.maxHeight = `${Math.max(0, tab.top - area.top - 10)}px`;
    };

    place();
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    observer.observe(anchor);
    observer.observe(list);
    list.addEventListener('scroll', place);
    return () => { observer.disconnect(); list.removeEventListener('scroll', place); };
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const owner = menu.anchor.ownerDocument;
    function outside(event: Event) {
      const target = event.target as Node;
      if (!menuPanel.current?.contains(target) && !menu?.anchor.contains(target)) setMenu(null);
    }
    function escape(event: globalThis.KeyboardEvent) {
      if (event.defaultPrevented || event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || !menu) return;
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

  function showMenu(sheet: string, anchor: HTMLButtonElement, rename = false) {
    setMenu({ sheet, anchor, rename });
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
    setMenu(current => current === menu ? null : current);
    if (!trigger) return;
    requestAnimationFrame(() => {
      if (menuPanel.current) return;
      const fallback = strip.current?.querySelector<HTMLButtonElement>('[aria-selected=true]');
      (trigger.isConnected ? trigger : fallback)?.focus({ preventScroll: true });
    });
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
    <button type="button" className="excel-add-sheet" title="新增工作表" aria-label="新增工作表" disabled={!canStructure} onClick={() => void addSheet()}><Plus size={15}/></button>
    {menu && menuSheet && <div className="excel-worksheet-context" ref={menuPanel} role="dialog" aria-label={menuSheet.name + ' 工作表操作'}>
      <ExcelWorksheetMenu key={menuSheet.id + ':' + menu.rename} sheet={menuSheet} sheets={sheets} editable={editable} busy={busy}
        addSheet={addSheet} action={action} close={closeMenu} initialMode={menu.rename ? 'rename' : 'actions'}/>
    </div>}
    <div className="excel-workbook-zoom" data-open={zoomOpen || undefined} ref={zoomGroup}
      onKeyDown={event => {
        if (event.key !== 'Escape' || !zoomOpen || !zoomTrigger.current?.getClientRects().length) return;
        event.preventDefault();
        event.stopPropagation();
        setZoomOpen(false);
        zoomTrigger.current.focus({ preventScroll: true });
      }}>
      <button type="button" className="excel-zoom-trigger" ref={zoomTrigger} title="工作表缩放"
        aria-label={'工作表缩放 ' + zoom + '%'} aria-expanded={zoomOpen} aria-controls={gridId + '-zoom-controls'}
        onClick={() => setZoomOpen(open => !open)}>{zoom}%</button>
      <div className="excel-zoom-controls" id={gridId + '-zoom-controls'} role="group" aria-label="工作表缩放">
        <output aria-live="polite">{zoom}%</output>
        <button type="button" title="缩小" aria-label="缩小" disabled={zoom <= 25} onClick={() => changeZoom(zoom - 10)}><Minus size={14}/></button>
        <input type="range" aria-label="缩放比例" aria-valuetext={zoom + '%'} min={25} max={200} value={zoom}
          onChange={event => changeZoom(Number(event.currentTarget.value))}/>
        <button type="button" title="放大" aria-label="放大" disabled={zoom >= 200} onClick={() => changeZoom(zoom + 10)}><Plus size={14}/></button>
        <button type="button" title="恢复 100%" aria-label="恢复 100%" onClick={() => changeZoom(100)}>重置</button>
      </div>
    </div>
  </div>;
}
