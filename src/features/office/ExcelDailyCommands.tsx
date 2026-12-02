import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { ToolbarTooltip } from '../../shared/ToolbarTooltip';
import { ExcelConditionalRules, ExcelListRules } from './ExcelDailyRules';
import { ExcelRibbonColorArrow } from './ExcelRibbonColorArrow';
import { ExcelRibbonIcon, type ExcelRibbonIconName } from './ExcelRibbonIcon';
import { excelHexColor } from './ExcelColorPalette';
import type { ExcelActionKind, ExcelAxis, ExcelAxisBlock, ExcelAxisMode, ExcelDailyCell, ExcelDailySheet, ExcelEditorResult } from './excelDailyTypes';
import { excelPopupBounds, excelPopupLeft } from './excelPopupBounds';
import { DEFAULT_EXCEL_FONT_SIZE } from './excelTypography';
import { excelColumnName, excelRangeAddress, parseExcelAddress, parseExcelRange, rangeCellCount, type ExcelRange } from './excelSelection';

export type ExcelRibbonTab = 'home' | 'insert' | 'formula' | 'data' | 'view';
type Menu = 'formula' | 'dimension' | 'data' | 'sortFind' | 'insert' | 'view' | 'paste' | 'sheet' |
  'conditional' | 'rangeFill' | 'function' | 'sort' | 'filter' | 'freeze' | 'find';
type Commands = {
  tab: ExcelRibbonTab;
  sheet: ExcelDailySheet;
  sheets: ExcelDailySheet[];
  width: number;
  range: ExcelRange;
  filterDefaultRange?: string;
  merge?: ExcelRange;
  cell?: ExcelDailyCell;
  disabled: boolean;
  colorBusy: boolean;
  structureEditable: boolean;
  clipboard: { paste: () => void; pasteInternal?: () => void };
  brush: { armed: boolean; toggle: () => void };
  defaultFontFamily?: string;
  defaultFontSize?: number;
  themeColors?: string[];
  toggleWrap: () => void;
  clearContents: () => void;
  addSheet: () => Promise<void>;
  switchSheet: (sheetId: string) => Promise<boolean>;
  freezeFirst: () => void;
  execute: (kind: ExcelActionKind, sheetId?: string, args?: object) => Promise<ExcelEditorResult | null>;
  startFormula: (text: string) => void;
  locate: (address: string) => boolean;
  notice: (message: string) => void;
  autoFit: (axis: ExcelAxis) => Promise<boolean>;
  insertTracks: (axis: ExcelAxis, after: boolean, single?: boolean) => Promise<boolean>;
  axisSelection?: ExcelAxisBlock;
  reorderAxis: (axis: ExcelAxis, target: number, mode: ExcelAxisMode) => Promise<boolean>;
  restoreGridFocus: () => void;
};

const menus: Record<Menu, string> = { formula: '公式与填充', dimension: '行列', data: '筛选与验证',
  sortFind: '排序与查找', insert: '行插入选项', view: '冻结窗格', paste: '粘贴选项', sheet: '工作表', conditional: '条件格式',
  rangeFill: '填充', function: '函数', sort: '排序', filter: '筛选', freeze: '冻结', find: '查找' };
export const excelNumberFormats = {
  general: '常规', integer: '整数', number: '小数', currency: '货币', percent: '百分比',
  scientific: '科学计数', date: '日期', time: '时间', text: '文本',
};
const field = (data: FormData, key: string) => String(data.get(key) ?? '');
const formData = (event: FormEvent<HTMLFormElement>) => new FormData(event.currentTarget);
const buttonValue = (event: FormEvent<HTMLFormElement>) => ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value;

const ribbonHelp: Partial<Record<ExcelRibbonIconName, string>> = {
  brush: '点击后选择目标单元格，复制当前单元格的格式。',
  bold: '为所选单元格的文字添加或取消粗体。',
  italic: '为所选单元格的文字添加或取消斜体。',
  underline: '为所选单元格的文字添加或取消下划线。',
  strike: '为所选单元格的文字添加或取消删除线。',
  fontGrow: '将所选单元格的字号增大 1 磅。',
  fontShrink: '将所选单元格的字号减小 1 磅。',
  alignTop: '将内容对齐到单元格顶部。',
  alignMiddle: '将内容放在单元格的垂直中央。',
  alignBottom: '将内容对齐到单元格底部。',
  alignLeft: '将内容靠单元格左侧排列。',
  alignCenter: '将内容放在单元格的水平中央。',
  alignRight: '将内容靠单元格右侧排列。',
  wrap: '按列宽换行显示单元格内容。',
  merge: '将所选范围合并为一个单元格。',
  split: '将合并的区域恢复为独立单元格。',
  noFill: '清除所选单元格的背景填充。',
  text: '为所选单元格应用当前文字颜色。',
  fill: '为所选单元格应用当前填充颜色。',
  border: '为所选单元格现有边框着色。没有边框时应用下边框。',
  money: '以货币金额显示所选单元格的数值。',
  percent: '以百分比显示所选单元格的数值。',
  decimal: '以两位小数显示所选单元格的数值。',
  newSheet: '在当前工作簿中添加一张工作表。',
};

const menuHelp: Partial<Record<Menu, string>> = {
  dimension: '调整行高、列宽，或移动和交换行列。',
  paste: '将 HIVE 内部复制的选区粘贴到当前单元格。',
  sheet: '选择或管理当前工作簿的工作表。',
  conditional: '根据单元格内容设置文字或填充颜色。',
  sort: '按指定列对当前区域排序。',
  filter: '设置筛选范围或数据验证规则。',
  freeze: '滚动时保持指定的行或列可见。',
  find: '在当前工作表查找或替换内容。',
};

const ribbonTooltipAnchor = '.excel-ribbon-group[data-group-open] .excel-ribbon-group-tools, .excel-daily-actions';
const fontFamilies = ['Aptos', 'Arial', 'Calibri', 'Cambria', 'Consolas', 'Georgia', 'Times New Roman', 'Verdana', '微软雅黑', '宋体', '黑体', '等线'];

function RibbonField({ label, value, disabled, change, list, numeric }: {
  label: string; value: string; disabled: boolean; change: (value: string) => void; list?: string; numeric?: boolean;
}) {
  const [draft, setDraft] = useState<string>();
  function apply() {
    if (draft !== undefined && draft.trim() !== value) change(draft.trim());
    setDraft(undefined);
  }
  return <ToolbarTooltip label={label} description={numeric ? '设置所选单元格的字号，单位为磅。' : '为所选单元格选择或输入字体名称。'}
    anchor={ribbonTooltipAnchor}>{trigger =>
    <input {...trigger} className={'excel-ribbon-field' + (numeric ? ' excel-ribbon-point-size' : '')} aria-label={label}
      value={draft ?? value} disabled={disabled} list={list} inputMode={numeric ? 'decimal' : undefined}
      onChange={event => setDraft(event.currentTarget.value)}
      onBlur={event => { trigger.onBlur(event); apply(); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === 'Enter') { event.preventDefault(); apply(); }
        if (event.key === 'Escape' && draft !== undefined) { event.stopPropagation(); setDraft(undefined); }
      }}/>}
  </ToolbarTooltip>;
}

function RibbonButton({ icon, label, disabled, press, large = false, iconOnly = false, pressed }: {
  icon: ExcelRibbonIconName; label: string; disabled: boolean; press: () => void; large?: boolean; iconOnly?: boolean; pressed?: boolean;
}) {
  return <ToolbarTooltip label={label} description={ribbonHelp[icon] ?? '在当前工作表执行' + label + '。'}
    anchor={ribbonTooltipAnchor}>{trigger =>
    <button {...trigger} type="button" className={'excel-ribbon-button' + (large ? ' excel-ribbon-large' : '')} aria-label={label}
      aria-pressed={pressed} disabled={disabled} onClick={press}>
      <ExcelRibbonIcon name={icon} small={!large}/>{!iconOnly && <span>{label}</span>}
    </button>}
  </ToolbarTooltip>;
}

function RibbonColor({ icon, label, value, disabled, change, themeColors }: {
  icon: 'text' | 'fill' | 'border'; label: string; value: string; disabled: boolean; change: (color: string) => Promise<ExcelEditorResult | null>;
  themeColors?: string[];
}) {
  const callback = useRef(change);
  const [recent, setRecent] = useState<string>();
  const current = icon === 'fill' ? value : recent ?? value;
  const input = useRef<HTMLInputElement>(null);
  callback.current = change;
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    const apply = () => void callback.current(element.value);
    element.addEventListener('change', apply);
    return () => element.removeEventListener('change', apply);
  }, [value]);
  return <div className="excel-ribbon-color" style={{ '--ribbon-ink': current } as CSSProperties}>
    <RibbonButton icon={icon} label={'应用' + label} disabled={disabled} iconOnly press={() => void change(current)}/>
    {icon === 'fill' ? <ToolbarTooltip label={'选择' + label} description={'选择要应用到所选单元格的' + label + '。'} anchor={ribbonTooltipAnchor}>{trigger =>
      <label {...trigger} className="excel-ribbon-color-picker">
        <ExcelRibbonIcon name="arrow" small/><input key={value} type="color" ref={input} defaultValue={value} aria-label={label} disabled={disabled}/>
      </label>}
    </ToolbarTooltip> : <ExcelRibbonColorArrow label={label} value={current} disabled={disabled} themeColors={themeColors}
      tooltipAnchor={ribbonTooltipAnchor} choose={async color => {
        if (!await change(color)) return false;
        setRecent(color);
        return true;
      }}/>}
  </div>;
}

export function ExcelDailyCommands({ tab, sheet, sheets, width, range, filterDefaultRange, merge, cell, disabled, colorBusy, structureEditable,
  clipboard, brush, defaultFontFamily, defaultFontSize, themeColors, toggleWrap, clearContents, addSheet, switchSheet, freezeFirst, execute, startFormula, locate, notice, autoFit,
  insertTracks, axisSelection, reorderAxis, restoreGridFocus }: Commands) {
  const [open, setOpen] = useState<Menu | null>(null);
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [folded, setFolded] = useState<string[]>([]);
  const fontList = useId();
  const [matches, setMatches] = useState<string[]>([]);
  const [matchIndex, setMatchIndex] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const selectedAddress = excelRangeAddress(range);
  const leftColumn = excelColumnName(range.left);
  const readOnly = disabled || !sheet.editable;
  const home = tab === 'home';
  const insert = tab === 'insert';
  const points = Math.round((cell?.style?.fontSize ?? defaultFontSize ?? DEFAULT_EXCEL_FONT_SIZE) * 75) / 100;
  const family = cell?.style?.fontFamily ?? defaultFontFamily ?? 'Microsoft YaHei';

  useLayoutEffect(() => {
    const element = root.current;
    const view = element?.ownerDocument.defaultView;
    if ((!home && !insert) || !element || !view) return;
    const groups = [...element.querySelectorAll<HTMLElement>(':scope > .excel-ribbon-group')];
    const fullWidths = new Map<HTMLElement, number>();
    function fit() {
      const gap = parseFloat(view!.getComputedStyle(element!).columnGap) || 0;
      const sizes = groups.map(group => {
        const tools = group.querySelector<HTMLElement>(':scope > .excel-ribbon-group-tools')!;
        const trigger = group.querySelector<HTMLElement>(':scope > .excel-ribbon-group-trigger')!;
        if (!group.hasAttribute('data-group-open')) fullWidths.set(group, tools.offsetWidth);
        const activeWidth = group.hasAttribute('data-collapsed') ? trigger.offsetWidth : tools.offsetWidth;
        const chrome = group.offsetWidth - activeWidth;
        return {
          label: group.dataset.ribbonGroup!,
          full: (fullWidths.get(group) ?? tools.scrollWidth) + chrome,
          compact: trigger.offsetWidth + chrome,
        };
      });
      let used = sizes.reduce((total, group) => total + group.full, Math.max(0, sizes.length - 1) * gap);
      const labels: string[] = [];
      const rightToLeft = [...sizes].reverse();
      const order = rightToLeft.filter(group => group.label !== '字体').concat(rightToLeft.filter(group => group.label === '字体'));
      for (const group of order) {
        if (used <= element!.clientWidth) break;
        used -= group.full - group.compact;
        labels.push(group.label);
      }
      setFolded(previous => previous.join('|') === labels.join('|') ? previous : labels);
      setOpenGroup(previous => previous && labels.includes(previous) ? previous : null);
    }
    fit();
    const observer = new view.ResizeObserver(fit);
    observer.observe(element);
    for (const group of groups) observer.observe(group.querySelector('.excel-ribbon-group-tools')!);
    return () => observer.disconnect();
  }, [home, insert]);

  useLayoutEffect(() => {
    const ribbon = root.current;
    const owner = ribbon?.closest<HTMLElement>('.office-panel');
    const view = owner?.ownerDocument.defaultView;
    const popup = ribbon?.querySelector<HTMLElement>('.excel-daily-popover');
    const anchor = popup?.parentElement;
    const group = ribbon?.querySelector<HTMLElement>('.excel-ribbon-group[data-group-open]');
    const groupTrigger = group?.querySelector<HTMLElement>('.excel-ribbon-group-trigger');
    const groupTools = group?.querySelector<HTMLElement>('.excel-ribbon-group-tools');
    if (!ribbon || !owner || !view || !popup && !groupTools) return;
    const place = () => {
      const bounds = excelPopupBounds(owner);
      const available = Math.max(0, bounds.right - bounds.left);
      if (group && groupTools && groupTrigger) {
        const first = groupTrigger.getBoundingClientRect();
        const top = first.bottom + 4;
        groupTools.style.setProperty('--excel-group-max-width', available + 'px');
        groupTools.style.setProperty('--excel-group-max-height', Math.max(0, bounds.bottom - top) + 'px');
        groupTools.style.setProperty('--excel-group-left', excelPopupLeft(first.left, groupTools.offsetWidth, bounds) + 'px');
        groupTools.style.setProperty('--excel-group-top', top + 'px');
      }
      if (popup && anchor) {
        const point = anchor.getBoundingClientRect();
        const width = Math.min(320, available);
        const base = groupTools?.getBoundingClientRect().bottom ?? ((home || insert) ? ribbon.getBoundingClientRect().bottom : point.bottom);
        const top = Math.max(point.bottom, base) + 4;
        popup.style.width = width + 'px';
        popup.style.left = excelPopupLeft(point.left, width, bounds) + 'px';
        popup.style.top = top + 'px';
        popup.style.maxHeight = Math.max(0, Math.min(512, view.innerHeight / 2, bounds.bottom - top)) + 'px';
      }
    };
    place();
    const observer = new view.ResizeObserver(place);
    observer.observe(owner);
    ribbon.addEventListener('scroll', place, true);
    view.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      ribbon.removeEventListener('scroll', place, true);
      view.removeEventListener('resize', place);
    };
  }, [open, openGroup, home, insert, width, folded]);

  useEffect(() => {
    const owner = root.current?.ownerDocument;
    if (!owner || !open && !openGroup) return;
    function outside(event: Event) {
      const group = root.current?.querySelector('.excel-ribbon-group[data-group-open]');
      if (group?.contains(event.target as Node)) return;
      const trigger = root.current?.querySelector('.excel-daily-menu > button[aria-expanded=true]');
      if (!trigger?.parentElement?.contains(event.target as Node)) {
        setOpen(null);
        setOpenGroup(null);
      }
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      if (open) {
        root.current?.querySelector<HTMLButtonElement>('.excel-daily-menu > button[aria-expanded=true]')?.focus({ preventScroll: true });
        setOpen(null);
      } else {
        root.current?.querySelector<HTMLButtonElement>('.excel-ribbon-group-trigger[aria-expanded=true]')?.focus({ preventScroll: true });
        setOpenGroup(null);
      }
      event.stopPropagation();
      event.preventDefault();
    }
    owner.addEventListener('pointerdown', outside);
    owner.addEventListener('focusin', outside);
    owner.addEventListener('keydown', escape);
    return () => {
      owner.removeEventListener('pointerdown', outside);
      owner.removeEventListener('focusin', outside);
      owner.removeEventListener('keydown', escape);
    };
  }, [open, openGroup]);

  async function update(kind: ExcelActionKind, args?: object, sheetId: string | undefined = sheet.id) {
    const result = await execute(kind, sheetId, args);
    if (result) { notice(''); setOpen(null); restoreGridFocus(); }
    return result;
  }

  function format(args: object) {
    return update('format', { range: selectedAddress, ...args });
  }

  function sort(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = formData(event);
    const keyColumn = parseExcelAddress(field(fields, 'column').trim() + '1')?.column;
    if (keyColumn === undefined || keyColumn < range.left || keyColumn > range.right) {
      notice('排序列必须位于选区内。');
      return;
    }
    void update('sort', { range: selectedAddress, keyColumn, descending: buttonValue(event) === 'desc', header: fields.has('header') });
  }

  function enableFilter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = parseExcelRange(field(formData(event), 'filterRange'));
    if (!target || target.top === target.bottom) {
      notice('请选择包含标题和至少一行数据的筛选范围。');
      return;
    }
    void update('filter', { range: excelRangeAddress(target) });
  }

  function find(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = formData(event);
    const replace = buttonValue(event) === 'replace';
    const args = {
      query: field(fields, 'query'), replacement: replace ? field(fields, 'replacement') : undefined,
      range: fields.has('selected') ? selectedAddress : undefined, matchCase: fields.has('case'),
      wholeCell: fields.has('whole'), lookIn: field(fields, 'lookIn') === 'formulas' ? 'formulas' : 'values',
    };
    setMatches([]);
    void execute(replace ? 'replace' : 'find', sheet.id, args).then(result => {
      if (!result) return;
      const addresses = result.matches ?? [];
      setMatches(addresses);
      setMatchIndex(0);
      if (addresses[0]) locate(addresses[0]);
      if (!replace) notice(addresses.length ? '' : '未找到匹配项。');
    });
  }

  function moveMatch(step: number) {
    const next = (matchIndex + step + matches.length) % matches.length;
    setMatchIndex(next);
    locate(matches[next]);
  }

  const panel = (name: Menu, children: ReactNode, icon?: ExcelRibbonIconName, style?: 'large' | 'small' | 'arrow') => <div className="excel-daily-menu" key={name}>
    <ToolbarTooltip label={menus[name]} description={menuHelp[name] ?? '打开' + menus[name] + '选项。'}
      anchor={ribbonTooltipAnchor} disabled={open === name}>{trigger =>
      <button {...trigger} type="button" className={style ? 'excel-ribbon-button excel-ribbon-' + style : undefined}
        aria-expanded={open === name} aria-haspopup="true" aria-label={menus[name]} onClick={() => {
          setMatches([]);
          setOpen(open === name ? null : name);
        }}>
        {icon && <ExcelRibbonIcon name={icon} small={style !== 'large'}/>}
        {style !== 'arrow' && <span>{menus[name]}</span>}
        {style && <span className="excel-ribbon-caret"><ExcelRibbonIcon name="arrow" small/></span>}
      </button>}
    </ToolbarTooltip>
    {open === name && <div className="excel-daily-popover" role="group" aria-label={menus[name]}>
      {children}
    </div>}
  </div>;

  const functions = <>
      <div className="excel-daily-command-row">
        <button type="button" disabled={readOnly} onClick={() => { startFormula('=SUM()'); setOpen(null); }}>SUM</button>
        <button type="button" disabled={readOnly} onClick={() => { startFormula('=AVERAGE()'); setOpen(null); }}>AVERAGE</button>
      </div>
    </>;
  const fillRange = <>
      <form key={selectedAddress} onSubmit={event => {
        event.preventDefault();
        void update('fill', { source: field(formData(event), 'source'), target: selectedAddress });
      }}>
        <label>填充来源<input name="source" defaultValue={excelRangeAddress({
          top: range.top, left: range.left, bottom: range.top, right: range.left,
        })} required/></label>
        <button type="submit" disabled={readOnly || rangeCellCount(range) < 2}>填充至 {selectedAddress}</button>
      </form>
      {home && <button type="button" disabled={readOnly} onClick={() => { clearContents(); setOpen(null); }}>清除内容</button>}
    </>;
  const conditional = (openRule = false) => <ExcelConditionalRules sheet={sheet} selectedAddress={selectedAddress} readOnly={readOnly}
    update={update} notice={notice} initialOpen={openRule}/>;
  const dimensions = <div className="excel-dimension-actions">
      <div className="excel-daily-command-row">
        <button type="button" disabled={readOnly} onClick={() => void autoFit('row').then(ok => { if (ok) setOpen(null); })}>
          <ExcelRibbonIcon name="rowHeight" small/>自动行高
        </button>
        <button type="button" disabled={readOnly} onClick={() => void autoFit('column').then(ok => { if (ok) setOpen(null); })}>
          <ExcelRibbonIcon name="columnWidth" small/>自动列宽
        </button>
      </div>
      <form key={axisSelection?.axis ?? ''} onSubmit={event => {
        event.preventDefault();
        const data = formData(event);
        const axis = field(data, 'axis') === 'column' ? 'column' : 'row';
        const address = field(data, 'target').trim();
        const target = /^\d+$/.test(address) ? Number(address) :
          axis === 'column' ? parseExcelAddress(address + '1')?.column : undefined;
        if (target === undefined || !Number.isSafeInteger(target) || target < 1) {
          notice('请输入目标行号或列字母。');
          return;
        }
        void reorderAxis(axis, target, buttonValue(event) === 'swap' ? 'swap' : 'move').then(ok => { if (ok) setOpen(null); });
      }}>
        <label>移动或交换<select name="axis" defaultValue={axisSelection?.axis ?? 'row'}>
          <option value="row">行</option><option value="column">列</option>
        </select></label>
        <label>目标行号或列字母<input name="target" required/></label>
        <div className="excel-daily-command-row">
          <button value="move" type="submit" disabled={readOnly}><ExcelRibbonIcon name="axisMove" small/>移到目标前</button>
          <button value="swap" type="submit" disabled={readOnly}><ExcelRibbonIcon name="axisSwap" small/>等长交换</button>
        </div>
      </form>
      <form className="excel-dimension-size" onSubmit={event => { event.preventDefault(); void update('resizeRows', {
        start: range.top, end: range.bottom, size: Number(field(formData(event), 'size')),
      }); }}>
        <label>行高（磅）<input name="size" type="number" min="1" max="409" step=".5" defaultValue="18" required/></label>
        <button type="submit" disabled={readOnly}><ExcelRibbonIcon name="check" small/>应用</button>
      </form>
      <form className="excel-dimension-size" onSubmit={event => { event.preventDefault(); void update('resizeColumns', {
        start: range.left, end: range.right, size: Number(field(formData(event), 'size')),
      }); }}>
        <label>列宽（字符）<input name="size" type="number" min="1" max="255" step=".5" defaultValue="12" required/></label>
        <button type="submit" disabled={readOnly}><ExcelRibbonIcon name="check" small/>应用</button>
      </form>
      <div className="excel-daily-command-row excel-dimension-delete">
        <button type="button" disabled={readOnly} onClick={() => void update('deleteRows', { start: range.top, count: range.bottom - range.top + 1 })}>
          <ExcelRibbonIcon name="deleteRow" small/>删除行
        </button>
        <button type="button" disabled={readOnly} onClick={() => void update('deleteColumns', { start: range.left, count: range.right - range.left + 1 })}>
          <ExcelRibbonIcon name="deleteColumn" small/>删除列
        </button>
      </div>
    </div>;
  const freeze = <div className="excel-daily-command-row">
      {home && <button type="button" disabled={readOnly} aria-pressed={sheet.freeze?.rows === 1}
        onClick={() => { freezeFirst(); setOpen(null); }}>冻结首行</button>}
      <button type="button" disabled={readOnly || range.top === 1 && range.left === 1}
        onClick={() => void update('freeze', { rows: range.top - 1, columns: range.left - 1 })}>冻结至当前单元格</button>
      <button type="button" disabled={readOnly || !(sheet.freeze?.rows || sheet.freeze?.columns)}
        onClick={() => void update('freeze', { rows: 0, columns: 0 })}>取消冻结</button>
    </div>;
  const data = <>
      <form aria-label="筛选范围" key={sheet.filter?.range ?? filterDefaultRange} onSubmit={enableFilter}>
        <label>筛选范围<input name="filterRange" defaultValue={sheet.filter?.range ?? filterDefaultRange ?? selectedAddress}
          readOnly={!!sheet.filter} required/></label>
        <div className="excel-daily-command-row">
          {sheet.filter
            ? <button type="button" disabled={readOnly || !(sheet.filter.canClear ?? sheet.filter.editable)} onClick={() => void update('filter', { clear: true })}>关闭筛选</button>
            : <button type="submit" disabled={readOnly}>启用筛选</button>}
          {sheet.filter && !sheet.filter.editable && <span>该工作表的筛选为只读</span>}
        </div>
      </form>
      <ExcelListRules sheet={sheet} selectedAddress={selectedAddress} readOnly={readOnly} update={update} notice={notice}/>
    </>;
  const findPanel = <>
      <form onSubmit={find}>
        <label>查找<input name="query" required/></label>
        <label>替换为<input name="replacement"/></label>
        <label>内容<select name="lookIn"><option value="values">值</option><option value="formulas">公式</option></select></label>
        <div className="excel-daily-command-row">
          <label><input type="checkbox" name="selected"/>仅选区</label>
          <label><input type="checkbox" name="case"/>区分大小写</label>
          <label><input type="checkbox" name="whole"/>整格匹配</label>
        </div>
        <div className="excel-daily-command-row">
          <button value="find" type="submit" disabled={disabled}>查找</button>
          <button value="replace" type="submit" disabled={readOnly}>全部替换</button>
          {matches.length > 0 && <>
            <button type="button" onClick={() => moveMatch(-1)}>上一个</button>
            <button type="button" onClick={() => moveMatch(1)}>下一个</button>
            <output aria-live="polite">{matchIndex + 1}/{matches.length}</output>
          </>}
        </div>
      </form>
    </>;
  const sortPanel = <>
      <form key={'sort-' + leftColumn} onSubmit={sort}>
        <label>排序列<input name="column" defaultValue={leftColumn} maxLength={3} required/></label>
        <div className="excel-daily-command-row">
          <label><input name="header" type="checkbox" defaultChecked/>含标题</label>
          <button value="asc" type="submit" disabled={readOnly}>升序</button>
          <button value="desc" type="submit" disabled={readOnly}>降序</button>
        </div>
      </form>
    </>;
  const worksheet = <>
    <button type="button" disabled={disabled || !structureEditable} onClick={() => { setOpen(null); void addSheet(); }}>新增工作表</button>
    <label>切换工作表<select value={sheet.id} disabled={disabled} onChange={event => {
      void switchSheet(event.target.value).then(ok => { if (ok) { setOpen(null); restoreGridFocus(); } });
    }}>{sheets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
  </>;

  const tools = [
    { key: 'rangeFill', icon: 'fillRange', body: fillRange }, { key: 'function', icon: 'formula', body: functions },
    { key: 'sort', icon: 'sort', body: sortPanel }, { key: 'filter', icon: 'filter', body: data },
    { key: 'freeze', icon: 'freeze', body: freeze }, { key: 'find', icon: 'find', body: findPanel },
  ] as const;
  const group = (label: string, icon: ExcelRibbonIconName, children: ReactNode, variant = '') => {
    const collapsed = folded.includes(label);
    const expanded = collapsed && openGroup === label;
    return <div role="group" aria-label={label} className="excel-ribbon-group" data-ribbon-group={label}
      data-collapsed={collapsed || undefined} data-group-open={expanded || undefined}>
      <ToolbarTooltip label={label} description={'展开' + label + '工具。'} anchor={ribbonTooltipAnchor} disabled={expanded}>{trigger =>
        <button {...trigger} type="button" className="excel-ribbon-button excel-ribbon-group-trigger"
          aria-expanded={expanded} aria-hidden={!collapsed || undefined} tabIndex={collapsed ? 0 : -1}
          onClick={() => { setOpen(null); setOpenGroup(expanded ? null : label); }}>
          <ExcelRibbonIcon name={icon}/><span>{label}<ExcelRibbonIcon name="arrow" small/></span>
        </button>}
      </ToolbarTooltip>
      <div className={['excel-ribbon-group-tools', variant].filter(Boolean).join(' ')} inert={collapsed && !expanded || undefined}>
        {children}
      </div>
    </div>;
  };
  const ribbonRow = (children: ReactNode) => <div className="excel-ribbon-row">{children}</div>;
  const addButton = <RibbonButton icon="newSheet" label="新增工作表" large disabled={disabled || !structureEditable}
    press={() => { setOpen(null); void addSheet(); }}/>;
  const addTracks = (axis: ExcelAxis, after: boolean, single?: boolean) => {
    void insertTracks(axis, after, single).then(ok => { if (ok) setOpen(null); });
  };
  const color = (value: string | undefined, fallback: string) => value && excelHexColor.test(value) ? value : fallback;
  const borders = cell?.style?.borders;
  const borderColor = borders?.bottom?.color ?? borders?.top?.color ?? borders?.left?.color ?? borders?.right?.color;

  return <div className={'excel-daily-command-groups' + (home || insert ? ' excel-ribbon-band' : '')} ref={root}>
    {home && <>
      {group('剪贴板', 'brush', <>
        <RibbonButton icon="brush" label="格式刷" large disabled={readOnly} pressed={brush.armed} press={brush.toggle}/>
        {panel('paste', <>
          <button type="button" disabled={readOnly} onClick={() => { setOpen(null); clipboard.paste(); }}>粘贴</button>
          {clipboard.pasteInternal && <button type="button" disabled={readOnly} onClick={() => {
            setOpen(null); clipboard.pasteInternal?.();
          }}>粘贴内部选区</button>}
        </>, undefined, 'arrow')}
      </>)}
      {group('字体', 'text', <>
          {ribbonRow(<>
            <datalist id={fontList}>{fontFamilies.map(name => <option key={name} value={name}/>)}</datalist>
            <RibbonField label="字体" list={fontList} value={family} disabled={readOnly} change={value => {
              if (value.length > 64 || !/^[\p{L}\p{N}_ -]+$/u.test(value)) { notice('请输入有效的字体名称。'); return; }
              void format({ fontFamily: value });
            }}/>
            <RibbonField label="字号" numeric value={String(points)} disabled={readOnly} change={value => {
              const fontSize = Number(value);
              if (!Number.isFinite(fontSize) || fontSize < 1 || fontSize > 409) { notice('字号须在 1 到 409 磅之间。'); return; }
              void format({ fontSize });
            }}/>
            <RibbonButton icon="fontGrow" label="增大字号" disabled={readOnly || points >= 409} iconOnly
              press={() => void format({ fontSize: Math.min(409, points + 1) })}/>
            <RibbonButton icon="fontShrink" label="减小字号" disabled={readOnly || points <= 1} iconOnly
              press={() => void format({ fontSize: Math.max(1, points - 1) })}/>
          </>)}
          {ribbonRow(<>
            <RibbonButton icon="bold" label="粗体" disabled={readOnly} iconOnly pressed={!!cell?.style?.bold} press={() => void format({ bold: !cell?.style?.bold })}/>
            <RibbonButton icon="italic" label="斜体" disabled={readOnly} iconOnly pressed={!!cell?.style?.italic} press={() => void format({ italic: !cell?.style?.italic })}/>
            <RibbonButton icon="underline" label="下划线" disabled={readOnly} iconOnly pressed={!!cell?.style?.underline} press={() => void format({ underline: !cell?.style?.underline })}/>
            <RibbonButton icon="strike" label="删除线" disabled={readOnly} iconOnly pressed={!!cell?.style?.strike} press={() => void format({ strike: !cell?.style?.strike })}/>
            <RibbonColor icon="border" label="边框颜色" disabled={readOnly || colorBusy} value={color(borderColor, '#1b1c1e')}
              themeColors={themeColors} change={borderColor => format({ borderColor })}/>
            <RibbonColor icon="fill" label="填充颜色" disabled={readOnly || colorBusy} value={color(cell?.style?.fill, '#e8c76b')} change={fillColor => format({ fillColor })}/>
            <RibbonColor icon="text" label="文字颜色" disabled={readOnly || colorBusy} value={color(cell?.style?.color, '#f3c782')}
              themeColors={themeColors} change={textColor => format({ textColor })}/>
            <RibbonButton icon="noFill" label="取消填充" disabled={readOnly} iconOnly press={() => void format({ fillColor: 'none' })}/>
          </>)}
        </>, 'excel-ribbon-stack')}
        {group('对齐', 'alignCenter', <>
          {ribbonRow(<>
            {([[ 'alignTop', 'top', '顶部对齐' ], [ 'alignMiddle', 'center', '垂直居中' ], [ 'alignBottom', 'bottom', '底部对齐' ]] as const)
              .map(([icon, direction, label]) => <RibbonButton key={direction} icon={icon} label={label} disabled={readOnly} iconOnly
                pressed={(cell?.style?.verticalAlign ?? 'top') === direction} press={() => void format({ verticalAlignment: direction })}/>)}
            <RibbonButton icon="wrap" label="自动换行" disabled={readOnly} iconOnly pressed={!!cell?.style?.wrap} press={toggleWrap}/>
          </>)}
          {ribbonRow(<>
            {([[ 'alignLeft', 'left', '左对齐' ], [ 'alignCenter', 'center', '居中' ], [ 'alignRight', 'right', '右对齐' ]] as const)
              .map(([icon, direction, label]) => <RibbonButton key={direction} icon={icon} label={label} disabled={readOnly} iconOnly
                pressed={cell?.style?.align === direction} press={() => void format({ horizontalAlignment: direction })}/>)}
            <RibbonButton icon={merge ? 'split' : 'merge'} label={merge ? '拆分单元格' : '合并单元格'}
              disabled={readOnly || !merge && rangeCellCount(range) < 2} iconOnly
              press={() => void update(merge ? 'split' : 'merge', { range: merge ? excelRangeAddress(merge) : selectedAddress })}/>
          </>)}
        </>, 'excel-ribbon-stack')}
        {group('数字', 'decimal', <>
          <label className="excel-ribbon-select">
            <select value="" aria-label="数字格式" disabled={readOnly} onChange={event => void format({ numberFormat: event.target.value })}>
              <option value="" disabled>数字格式</option>
              {Object.entries(excelNumberFormats).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
            </select><ExcelRibbonIcon name="arrow" small/>
          </label>
          {ribbonRow(([[ 'money', 'currency', '设置货币格式' ], [ 'percent', 'percent', '设置百分比格式' ], [ 'decimal', 'number', '设置小数格式' ]] as const)
            .map(([icon, numberFormat, label]) => <RibbonButton key={numberFormat} icon={icon} label={label} disabled={readOnly} iconOnly
              press={() => void format({ numberFormat })}/>))}
        </>, 'excel-ribbon-stack')}
      {group('工作表结构', 'tracks', <>
        {panel('dimension', dimensions, 'tracks', 'small')}
        {panel('sheet', worksheet, 'sheet', 'small')}
      </>, 'excel-ribbon-stack')}
      {group('样式', 'condition', panel('conditional', conditional(true), 'condition', 'large'))}
      {group('编辑工具', 'find', tools.map(item => panel(item.key, item.body, item.icon, 'large')))}
    </>}
    {insert && <>
      {group('插入行', 'rowAbove', <>
        <div className="excel-ribbon-row">
          <RibbonButton icon="rowAbove" label="上方插入行" large disabled={readOnly} press={() => addTracks('row', false)}/>
          <RibbonButton icon="rowBelow" label="下方插入行" large disabled={readOnly} press={() => addTracks('row', true)}/>
        </div>
        {panel('insert', <button type="button" disabled={readOnly} onClick={() => addTracks('row', true, true)}>下方添加一行</button>, undefined, 'arrow')}
      </>)}
      {group('插入列', 'columnBefore', <div className="excel-ribbon-row">
        <RibbonButton icon="columnBefore" label="左侧插入列" large disabled={readOnly} press={() => addTracks('column', false)}/>
        <RibbonButton icon="columnAfter" label="右侧插入列" large disabled={readOnly} press={() => addTracks('column', true)}/>
      </div>)}
      {group('插入工作表', 'newSheet', addButton)}
    </>}
    {tab === 'formula' && panel('formula', <>{functions}{fillRange}</>)}
    {tab === 'data' && <>{panel('data', data)}{panel('sortFind', <>{findPanel}{sortPanel}</>)}</>}
    {tab === 'view' && panel('view', freeze)}
  </div>;
}
