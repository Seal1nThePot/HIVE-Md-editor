import { useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Clipboard, Copy, Eraser, Scissors } from 'lucide-react';
import { ExcelColorPalette, ExcelCustomColorPicker, excelHexColor } from './ExcelColorPalette';
import { ExcelRibbonIcon } from './ExcelRibbonIcon';
import { excelPopupBounds, excelPopupLeft } from './excelPopupBounds';
import './excel-quick-tools.css';

export type ExcelQuickToolStyle = { bold: boolean; family: string; points: number; textColor?: string; fillColor?: string };
type Formatting = { bold?: boolean; textColor?: string; fillColor?: string; fontFamily?: string; fontSize?: number };
type CellCommands = { mergeDisabled: boolean; merge: () => void; copy: () => void; cut: () => void; paste: () => void;
  pasteInternal?: () => void; clear: () => void };
type AnchorPoint = { x: number; top: number; bottom: number };
type Props = {
  id: string; anchor: HTMLElement; point: () => AnchorPoint | null; mode: 'text' | 'cell'; style: ExcelQuickToolStyle;
  themeColors?: string[]; disabled: boolean; commands?: CellCommands; close: (restoreFocus?: boolean) => void;
  format: (format: Formatting) => void;
};

const fontOptions = ['Aptos', 'Arial', 'Calibri', 'Cambria', 'Consolas', 'Georgia', 'Microsoft YaHei', 'Times New Roman',
  'Verdana', '微软雅黑', '宋体', '黑体', '等线'];
const sizeOptions = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];
const gap = 4;

export function ExcelQuickTools({ id, anchor, point, mode, style, themeColors, disabled, commands, close, format }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const secondary = useRef<HTMLDivElement>(null);
  const textButton = useRef<HTMLButtonElement>(null);
  const fillButton = useRef<HTMLButtonElement>(null);
  const [palette, setPalette] = useState<{ type: 'text' | 'fill'; custom: boolean } | null>(null);
  const latest = useRef({ point, close, palette });
  latest.current = { point, close, palette };
  const position = useRef<() => void>(() => {});

  useLayoutEffect(() => {
    const owner = anchor.ownerDocument;
    const view = owner.defaultView;
    const panel = anchor.closest<HTMLElement>('.office-panel');
    const box = group.current;
    const popup = root.current;
    if (!view || !panel || !box || !popup) return;
    function place() {
      if (!anchor.isConnected || !panel!.isConnected) { latest.current.close(); return; }
      const origin = latest.current.point();
      if (!origin) { box!.hidden = true; if (secondary.current) secondary.current.hidden = true; return; }
      const bounds = excelPopupBounds(panel!);
      box!.hidden = false;
      box!.style.maxWidth = Math.max(0, bounds.right - bounds.left) + 'px';
      box!.style.maxHeight = Math.max(0, bounds.bottom - bounds.top) + 'px';
      const width = box!.offsetWidth;
      const height = box!.offsetHeight;
      const below = bounds.bottom - origin.bottom;
      const above = origin.top - bounds.top;
      const belowPreferred = mode === 'text' ? above < height + gap && below >= above : below >= height + gap || below >= above;
      const y = belowPreferred ? origin.bottom + gap : origin.top - height - gap;
      box!.dataset.quickPlacement = belowPreferred ? 'below' : 'above';
      box!.style.left = excelPopupLeft(origin.x, width, bounds) + 'px';
      box!.style.top = Math.max(bounds.top, Math.min(y, bounds.bottom - height)) + 'px';
      const colors = secondary.current;
      const trigger = latest.current.palette?.type === 'fill' ? fillButton.current : textButton.current;
      if (!colors || !trigger) return;
      colors.hidden = false;
      colors.style.maxWidth = Math.max(0, bounds.right - bounds.left) + 'px';
      colors.style.maxHeight = Math.max(0, bounds.bottom - bounds.top) + 'px';
      const button = trigger.getBoundingClientRect();
      const options = colors.getBoundingClientRect();
      const rect = box!.getBoundingClientRect();
      const secondaryY = rect.bottom + gap + options.height <= bounds.bottom ? rect.bottom + gap : rect.top - gap - options.height;
      colors.style.left = excelPopupLeft(button.left, options.width, bounds) + 'px';
      colors.style.top = Math.max(bounds.top, Math.min(secondaryY, bounds.bottom - options.height)) + 'px';
    }
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (popup.contains(target) || mode === 'text' && anchor.contains(target)) return;
      latest.current.close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      if (latest.current.palette) {
        const type = latest.current.palette.type;
        setPalette(null);
        (type === 'fill' ? fillButton : textButton).current?.focus({ preventScroll: true });
      } else latest.current.close(true);
    };
    position.current = place;
    place();
    if (mode === 'cell') popup.querySelector<HTMLElement>('[data-quick-first]')?.focus({ preventScroll: true });
    const observer = new view.ResizeObserver(place);
    observer.observe(panel);
    observer.observe(box);
    observer.observe(anchor);
    owner.addEventListener('pointerdown', outside, true);
    owner.addEventListener('focusin', outside);
    owner.addEventListener('keydown', escape, true);
    owner.addEventListener('scroll', place, true);
    view.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      owner.removeEventListener('pointerdown', outside, true);
      owner.removeEventListener('focusin', outside);
      owner.removeEventListener('keydown', escape, true);
      owner.removeEventListener('scroll', place, true);
      view.removeEventListener('resize', place);
    };
  }, [anchor, mode]);

  useLayoutEffect(() => position.current(), [point, palette]);
  const preserveSelection = (event: MouseEvent<HTMLButtonElement>) => { if (mode === 'text') event.preventDefault(); };
  const textColor = excelHexColor.test(style.textColor ?? '') ? style.textColor! : '#000000';
  const fillColor = excelHexColor.test(style.fillColor ?? '') ? style.fillColor! : '#FFC000';
  const togglePalette = (type: 'text' | 'fill') => setPalette(old => old?.type === type ? null : { type, custom: false });
  const applyColor = (value: string) => {
    setPalette(null);
    if (!disabled) format(palette?.type === 'fill' ? { fillColor: value } : { textColor: value });
  };
  const colorButton = (type: 'text' | 'fill', label: string, color: string) => <button type="button" disabled={disabled}
    ref={type === 'text' ? textButton : fillButton} aria-label={label} title={label} aria-haspopup="dialog"
    aria-expanded={palette?.type === type} style={{ '--ribbon-ink': color } as CSSProperties}
    onMouseDown={preserveSelection} onClick={() => togglePalette(type)}>
    <ExcelRibbonIcon name={type}/><ExcelRibbonIcon name="arrow" small/>
  </button>;
  const menuItem = (label: string, icon: ReactNode, action: () => void, blocked = false, first = false) =>
    <button role="menuitem" type="button" disabled={blocked} onClick={action} data-quick-first={first || undefined}>{icon}{label}</button>;

  return createPortal(<div className="excel-quick-popup" ref={root} id={id}>
    <div className="excel-quick-group" ref={group} data-quick-mode={mode}>
      <div className="excel-quick-toolbar" role="toolbar" aria-label={mode === 'cell' ? '单元格快捷工具条' : '选中文字快捷工具条'}>
        <button type="button" aria-label="粗体" aria-pressed={style.bold} title="粗体" disabled={disabled}
          onMouseDown={preserveSelection} onClick={() => format({ bold: !style.bold })}><ExcelRibbonIcon name="bold"/></button>
        {colorButton('text', '文字颜色', textColor)}
        {commands && colorButton('fill', '文本框颜色', fillColor)}
        <select className="excel-quick-font" aria-label="字体" title="字体" value={style.family} disabled={disabled}
          onChange={event => format({ fontFamily: event.target.value })}>
          {[...new Set([style.family, ...fontOptions])].map(family => <option key={family} value={family}>{family}</option>)}
        </select>
        <select className="excel-quick-size" aria-label="字号" title="字号" value={style.points} disabled={disabled}
          onChange={event => format({ fontSize: Number(event.target.value) })}>
          {[...new Set([style.points, ...sizeOptions])].sort((a, b) => a - b).map(points => <option key={points} value={points}>{points}</option>)}
        </select>
        {commands && <button type="button" aria-label="合并单元格" title="合并单元格" disabled={disabled || commands.mergeDisabled}
          onClick={commands.merge}><ExcelRibbonIcon name="merge"/></button>}
      </div>
      {commands && <div className="excel-quick-menu" role="menu" aria-label="单元格右键菜单">
        {menuItem('复制', <Copy size={15}/>, commands.copy, false, true)}
        {menuItem('剪切', <Scissors size={15}/>, commands.cut, disabled)}
        {menuItem('粘贴', <Clipboard size={15}/>, commands.paste, disabled)}
        {commands.pasteInternal && menuItem('粘贴内部选区', <Clipboard size={15}/>, commands.pasteInternal, disabled)}
        {menuItem('清除内容', <Eraser size={15}/>, commands.clear, disabled)}
      </div>}
    </div>
    {palette && <div className={'excel-quick-colors excel-color-popover' + (palette.custom ? ' excel-custom-color' : '')} ref={secondary}
      role="dialog" aria-label={palette.custom ? '取色器' : palette.type === 'fill' ? '文本框颜色色板' : '文字颜色色板'}>
      {palette.custom ? <ExcelCustomColorPicker value={palette.type === 'fill' ? fillColor : textColor} choose={applyColor}
        back={() => setPalette({ ...palette, custom: false })}/> :
        <ExcelColorPalette value={palette.type === 'fill' ? fillColor : textColor} choose={applyColor} themeColors={themeColors}
          openCustom={() => setPalette({ ...palette, custom: true })}/>}
    </div>}
  </div>, anchor.ownerDocument.body);
}
