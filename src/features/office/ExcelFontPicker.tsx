import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ToolbarTooltip } from '../../shared/ToolbarTooltip';
import { excelPopupBounds, excelPopupLeft } from './excelPopupBounds';
import { ExcelRibbonIcon } from './ExcelRibbonIcon';
import { excelFontFamily } from './excelTypography';
import './excel-font-picker.css';

type SystemFont = { name: string; aliases: string[] };

export function ExcelFontPicker({ value, disabled, choose, tooltipAnchor }: {
  value: string; disabled: boolean; choose: (name: string) => Promise<boolean>; tooltipAnchor: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const options = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [draft, setDraft] = useState<string>();
  const [open, setOpen] = useState(false);
  const [fonts, setFonts] = useState<SystemFont[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState<number>();
  const [applying, setApplying] = useState(false);
  const requested = query.trim().toLocaleLowerCase();
  const visible = fonts?.filter(font => [font.name, ...font.aliases].some(name => name.toLocaleLowerCase().includes(requested))) ?? [];
  const selected = Math.max(0, visible.findIndex(font => font.name === value || font.aliases.includes(value)));
  const active = index ?? selected;
  const optionId = (position: number) => listId + '-' + position;

  useEffect(() => {
    if (!open || fonts !== null) return;
    let valid = true;
    const load = window.hiveDesktop?.listSystemFonts;
    if (load) {
      void load().then(result => {
        if (!valid) return;
        if (!result.length) setFailed(true);
        else setFonts([...result].sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: 'base' })));
      }, () => { if (valid) setFailed(true); });
    } else setFailed(true);
    return () => { valid = false; };
  }, [open, fonts]);

  useLayoutEffect(() => {
    const anchor = root.current;
    const panel = anchor?.closest<HTMLElement>('.office-panel');
    const node = popup.current;
    const view = panel?.ownerDocument.defaultView;
    if (!open || !anchor || !node || !panel || !view) return;
    const place = () => {
      const bounds = excelPopupBounds(panel);
      const rect = anchor.getBoundingClientRect();
      const width = Math.max(0, Math.min(300, bounds.right - bounds.left));
      const top = Math.max(bounds.top, rect.bottom + 4);
      node.style.left = excelPopupLeft(rect.left, width, bounds) + 'px';
      node.style.top = top + 'px';
      node.style.width = width + 'px';
      node.style.maxHeight = Math.max(0, Math.min(340, bounds.bottom - top)) + 'px';
    };
    place();
    search.current?.focus({ preventScroll: true });
    const observer = new view.ResizeObserver(place);
    observer.observe(panel);
    const band = anchor.closest('.excel-ribbon-band');
    const group = anchor.closest('.excel-ribbon-group-tools');
    band?.addEventListener('scroll', place);
    group?.addEventListener('scroll', place);
    view.addEventListener('resize', place);
    const frame = view.requestAnimationFrame(place);
    return () => {
      observer.disconnect();
      view.cancelAnimationFrame(frame);
      band?.removeEventListener('scroll', place);
      group?.removeEventListener('scroll', place);
      view.removeEventListener('resize', place);
    };
  }, [open]);

  useLayoutEffect(() => {
    const list = options.current;
    const option = list?.children[active] as HTMLElement | undefined;
    if (!list || !option) return;
    const bottom = option.offsetTop + option.offsetHeight;
    if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [active, fonts, open, requested]);

  useEffect(() => {
    const owner = root.current?.ownerDocument;
    if (!open || !owner) return;
    const outside = (event: Event) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    owner.addEventListener('pointerdown', outside);
    owner.addEventListener('focusin', outside);
    return () => {
      owner.removeEventListener('pointerdown', outside);
      owner.removeEventListener('focusin', outside);
    };
  }, [open]);

  function show() {
    setDraft(undefined);
    setIndex(undefined);
    setQuery('');
    setFailed(false);
    setOpen(true);
  }

  function applyManual() {
    if (draft !== undefined && draft.trim() !== value) void choose(draft.trim());
    setDraft(undefined);
  }

  async function apply(name: string) {
    if (disabled || applying) return;
    setApplying(true);
    try {
      if (await choose(name)) setOpen(false);
    } finally {
      setApplying(false);
    }
  }

  return <div className="excel-font-picker" ref={root} onKeyDown={event => {
    if (!open || event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }}>
    <ToolbarTooltip label="字体" description="为所选单元格输入字体名称。" anchor={tooltipAnchor}>{props =>
      <input {...props} className="excel-ribbon-field excel-font-field" aria-label="字体" value={draft ?? value} disabled={disabled}
        onChange={event => setDraft(event.currentTarget.value)}
        onBlur={event => { props.onBlur(event); if (!root.current?.contains(event.relatedTarget)) applyManual(); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Enter') { event.preventDefault(); applyManual(); }
          if (event.key === 'ArrowDown' && !event.ctrlKey && !event.metaKey) { event.preventDefault(); show(); }
          if (event.key === 'Escape' && draft !== undefined) { event.stopPropagation(); setDraft(undefined); }
        }}/>
    }</ToolbarTooltip>
    <ToolbarTooltip label="选择字体" description="查找并预览本机已安装的字体。" anchor={tooltipAnchor} disabled={open}>{props =>
      <button {...props} type="button" ref={trigger} className="excel-ribbon-button excel-font-trigger" aria-label="选择字体"
        aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? listId + '-popup' : undefined} disabled={disabled}
        onClick={() => open ? setOpen(false) : show()}><ExcelRibbonIcon name="arrow" small/></button>
    }</ToolbarTooltip>
    {open && <div className="excel-font-popover" ref={popup} id={listId + '-popup'} role="dialog" aria-label="本机字体">
      <input type="text" ref={search} role="combobox" aria-label="搜索字体" autoComplete="off" placeholder="搜索字体"
        aria-expanded="true" aria-controls={listId} aria-autocomplete="list" aria-activedescendant={visible[active] ? optionId(active) : undefined}
        value={query} onChange={event => { setQuery(event.currentTarget.value); setIndex(0); }} onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229 || !visible.length) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setIndex(Math.max(0, Math.min(visible.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1))));
          } else if (event.key === 'Enter' && visible[active]) {
            event.preventDefault();
            void apply(visible[active].name);
          }
        }}/>
      <div className="excel-font-list" id={listId} ref={options} role="listbox" aria-label="已安装字体">
        {visible.map((font, position) => <button type="button" tabIndex={-1} key={font.name} id={optionId(position)} role="option"
          className="excel-font-option" aria-selected={position === active} aria-label={font.name} disabled={applying || disabled}
          onMouseDown={event => event.preventDefault()} onClick={() => void apply(font.name)}>
          <span title={font.name}>{font.name}</span><span aria-hidden="true" style={{ fontFamily: excelFontFamily(font.name) }}>Aa 123 中文</span>
        </button>)}
      </div>
      {!visible.length && <p role="status">{failed ? '无法读取本机字体，仍可手动输入名称。' : fonts ? '没有匹配的字体。' : '正在读取本机字体…'}</p>}
    </div>}
  </div>;
}
