import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { ExcelConditionalRules, ExcelListRules } from './ExcelDailyRules';
import { ExcelRibbonIcon, type ExcelRibbonIconName } from './ExcelRibbonIcon';
import type { ExcelActionKind, ExcelAxis, ExcelAxisBlock, ExcelAxisMode, ExcelDailyCell, ExcelDailySheet, ExcelEditorResult } from './excelDailyTypes';
import { excelColumnName, excelRangeAddress, parseExcelAddress, parseExcelRange, rangeCellCount, type ExcelRange } from './excelSelection';

export type ExcelRibbonTab = 'home' | 'insert' | 'formula' | 'data' | 'view';
type Menu = 'formula' | 'format' | 'dimension' | 'data' | 'sortFind' | 'insert' | 'view' | 'paste' | 'sheet' |
  'conditional' | 'rangeFill' | 'function' | 'sort' | 'filter' | 'freeze' | 'find' | 'more';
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
  structureEditable: boolean;
  canCopy: boolean;
  clipboard: { copy: (cutting: boolean) => void; paste: () => void; pasteInternal?: () => void };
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

const menus: Record<Menu, string> = { formula: '公式与填充', format: '格式', dimension: '行列', data: '筛选与验证',
  sortFind: '排序与查找', insert: '行插入选项', view: '冻结窗格', paste: '粘贴选项', sheet: '工作表', conditional: '条件格式',
  rangeFill: '填充', function: '函数', sort: '排序', filter: '筛选', freeze: '冻结', find: '查找', more: '更多' };
export const excelNumberFormats = {
  general: '常规', integer: '整数', number: '小数', currency: '货币', percent: '百分比',
  scientific: '科学计数', date: '日期', time: '时间', text: '文本',
};
const field = (data: FormData, key: string) => String(data.get(key) ?? '');
const formData = (event: FormEvent<HTMLFormElement>) => new FormData(event.currentTarget);
const buttonValue = (event: FormEvent<HTMLFormElement>) => ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value;

function RibbonButton({ icon, label, disabled, press, large = false, iconOnly = false, pressed }: {
  icon: ExcelRibbonIconName; label: string; disabled: boolean; press: () => void; large?: boolean; iconOnly?: boolean; pressed?: boolean;
}) {
  return <button type="button" className={'excel-ribbon-button' + (large ? ' excel-ribbon-large' : '')} aria-label={label} title={label}
    aria-pressed={pressed} disabled={disabled} onClick={press}>
    <ExcelRibbonIcon name={icon} small={!large}/>{!iconOnly && <span>{label}</span>}
  </button>;
}

function RibbonColor({ icon, label, value, disabled, change }: {
  icon: 'text' | 'fill'; label: string; value: string; disabled: boolean; change: (color: string) => void;
}) {
  const callback = useRef(change);
  const input = useRef<HTMLInputElement>(null);
  callback.current = change;
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    const apply = () => callback.current(element.value);
    element.addEventListener('change', apply);
    return () => element.removeEventListener('change', apply);
  }, [value]);
  return <div className="excel-ribbon-color" style={{ '--ribbon-ink': value } as CSSProperties}>
    <RibbonButton icon={icon} label={'应用' + label} disabled={disabled} iconOnly press={() => change(value)}/>
    <label className="excel-ribbon-color-picker" title={'选择' + label}>
      <ExcelRibbonIcon name="arrow" small/><input key={value} type="color" ref={input} defaultValue={value} aria-label={label} disabled={disabled}/>
    </label>
  </div>;
}

export function ExcelDailyCommands({ tab, sheet, sheets, width, range, filterDefaultRange, merge, cell, disabled, structureEditable,
  canCopy, clipboard, toggleWrap, clearContents, addSheet, switchSheet, freezeFirst, execute, startFormula, locate, notice, autoFit,
  insertTracks, axisSelection, reorderAxis, restoreGridFocus }: Commands) {
  const [open, setOpen] = useState<Menu | null>(null);
  const [matches, setMatches] = useState<string[]>([]);
  const [matchIndex, setMatchIndex] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const selectedAddress = excelRangeAddress(range);
  const leftColumn = excelColumnName(range.left);
  const readOnly = disabled || !sheet.editable;
  const home = tab === 'home';
  const insert = tab === 'insert';
  const fullHome = width >= 940;
  const richHome = width >= 655;

  useLayoutEffect(() => {
    const owner = root.current?.closest<HTMLElement>('.office-panel');
    const popup = root.current?.querySelector<HTMLElement>('.excel-daily-popover');
    const anchor = popup?.parentElement;
    if (!open || !owner || !popup || !anchor) return;
    const place = () => {
      const panel = owner.getBoundingClientRect();
      const point = anchor.getBoundingClientRect();
      const width = Math.min(320, panel.width - 12);
      popup.style.width = Math.max(0, width) + 'px';
      popup.style.left = Math.max(panel.left + 6 - point.left, Math.min(0, panel.right - 6 - width - point.left)) + 'px';
      if (home || insert) popup.style.top = (root.current!.getBoundingClientRect().bottom - point.top + 4) + 'px';
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(owner);
    return () => observer.disconnect();
  }, [open, home, insert, width]);

  useEffect(() => {
    const owner = root.current?.ownerDocument;
    if (!owner || !open) return;
    function outside(event: Event) {
      const trigger = root.current?.querySelector('.excel-daily-menu > button[aria-expanded=true]');
      if (!trigger?.parentElement?.contains(event.target as Node)) setOpen(null);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      setOpen(null);
      root.current?.querySelector<HTMLButtonElement>('button[aria-expanded=true]')?.focus({ preventScroll: true });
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
  }, [open]);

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
    <button type="button" className={style ? 'excel-ribbon-button excel-ribbon-' + style : undefined} aria-expanded={open === name}
      aria-haspopup="true" aria-label={menus[name]} title={menus[name]} onClick={() => {
      setMatches([]);
      setOpen(open === name ? null : name);
    }}>
      {icon && <ExcelRibbonIcon name={icon} small={style !== 'large'}/>}
      {style !== 'arrow' && <span>{menus[name]}</span>}
      {style && <span className="excel-ribbon-caret"><ExcelRibbonIcon name="arrow" small/></span>}
    </button>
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
  const formatPanel = <>
      <div className="excel-daily-command-row">
        <button type="button" disabled={readOnly} aria-pressed={!!cell?.style?.bold}
          onClick={() => void format({ bold: !cell?.style?.bold })}>粗体</button>
        <button type="button" disabled={readOnly} aria-pressed={!!cell?.style?.italic}
          onClick={() => void format({ italic: !cell?.style?.italic })}>斜体</button>
        <button type="button" disabled={readOnly} aria-pressed={!!cell?.style?.underline}
          onClick={() => void format({ underline: !cell?.style?.underline })}>下划线</button>
      </div>
      <div className="excel-daily-command-row">
        <button type="button" disabled={readOnly} aria-pressed={!!cell?.style?.wrap}
          onClick={() => { toggleWrap(); setOpen(null); }}>自动换行</button>
      </div>
      <div className="excel-daily-command-row">
        {Object.entries({ left: '左对齐', center: '居中', right: '右对齐' }).map(([value, label]) =>
          <button type="button" key={value} disabled={readOnly} aria-pressed={cell?.style?.align === value}
            onClick={() => void format({ horizontalAlignment: value })}>{label}</button>)}
      </div>
      <form onSubmit={event => { event.preventDefault(); void format({ numberFormat: field(formData(event), 'format') }); }}>
        <label>数字格式<select name="format" defaultValue="general">
          {Object.entries(excelNumberFormats).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
        </select></label>
        <button type="submit" disabled={readOnly}>应用</button>
      </form>
      <form onSubmit={event => {
        event.preventDefault();
        const data = formData(event);
        const kind = buttonValue(event);
        void format(kind === 'none' ? { fillColor: 'none' } : { [kind ?? 'textColor']: field(data, 'color') });
      }}>
        <label>颜色<input name="color" type="color" defaultValue={cell?.style?.fill ?? '#263c68'}/></label>
        <button value="textColor" type="submit" disabled={readOnly}>文字</button>
        <button value="fillColor" type="submit" disabled={readOnly}>填充</button>
        <button value="none" type="submit" disabled={readOnly}>取消填充</button>
      </form>
      <div className="excel-daily-command-row">
        <button type="button" disabled={readOnly || rangeCellCount(range) < 2}
          onClick={() => void update('merge', { range: selectedAddress })}>合并单元格</button>
        <button type="button" disabled={readOnly || !merge}
          onClick={() => { if (merge) void update('split', { range: excelRangeAddress(merge) }); }}>拆分单元格</button>
      </div>
      {conditional()}
    </>;
  const dimensions = <>
      <div className="excel-daily-command-row">
        <button type="button" disabled={readOnly} onClick={() => void autoFit('row').then(ok => { if (ok) setOpen(null); })}>自动行高</button>
        <button type="button" disabled={readOnly} onClick={() => void autoFit('column').then(ok => { if (ok) setOpen(null); })}>自动列宽</button>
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
          <button value="move" type="submit" disabled={readOnly}>移到目标前</button>
          <button value="swap" type="submit" disabled={readOnly}>等长交换</button>
        </div>
      </form>
      <form onSubmit={event => { event.preventDefault(); void update('resizeRows', {
        start: range.top, end: range.bottom, size: Number(field(formData(event), 'size')),
      }); }}>
        <label>行高（磅）<input name="size" type="number" min="1" max="409" step=".5" defaultValue="18" required/></label>
        <button type="submit" disabled={readOnly}>应用</button>
      </form>
      <form onSubmit={event => { event.preventDefault(); void update('resizeColumns', {
        start: range.left, end: range.right, size: Number(field(formData(event), 'size')),
      }); }}>
        <label>列宽（字符）<input name="size" type="number" min="1" max="255" step=".5" defaultValue="12" required/></label>
        <button type="submit" disabled={readOnly}>应用</button>
      </form>
      <div className="excel-daily-command-row">
        <button type="button" disabled={readOnly} onClick={() => void update('deleteRows', { start: range.top, count: range.bottom - range.top + 1 })}>删除行</button>
        <button type="button" disabled={readOnly} onClick={() => void update('deleteColumns', { start: range.left, count: range.right - range.left + 1 })}>删除列</button>
      </div>
    </>;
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
  const compactItems = [
    ...(width < 500 ? [{ key: 'sheet' as const, icon: 'sheet' as const, body: worksheet }] : []),
    ...(width < 415 ? [{ key: 'conditional' as const, icon: 'condition' as const, body: conditional(true) }] : []),
    ...tools,
  ];

  const group = (label: string, children: ReactNode, variant = '') => <div role="group" aria-label={label}
    className={['excel-ribbon-group', variant].filter(Boolean).join(' ')}>{children}</div>;
  const ribbonRow = (children: ReactNode) => <div className="excel-ribbon-row">{children}</div>;
  const addButton = <RibbonButton icon="newSheet" label="新增工作表" large disabled={disabled || !structureEditable}
    press={() => { setOpen(null); void addSheet(); }}/>;
  const addTracks = (axis: ExcelAxis, after: boolean, single?: boolean) => {
    void insertTracks(axis, after, single).then(ok => { if (ok) setOpen(null); });
  };
  const clipboardPaste = <RibbonButton icon="paste" label="粘贴" large disabled={readOnly} press={clipboard.paste}/>;
  const color = (value: string | undefined, fallback: string) => value && /^#[\da-f]{6}$/i.test(value) ? value : fallback;

  return <div className={'excel-daily-command-groups' + (home || insert ? ' excel-ribbon-band' : '')} ref={root}>
    {home && <>
      {group('剪贴板', <>
        {clipboardPaste}
        <div className="excel-ribbon-stack">
          <RibbonButton icon="cut" label="剪切" disabled={readOnly} iconOnly press={() => clipboard.copy(true)}/>
          <RibbonButton icon="copy" label="复制" disabled={!canCopy || disabled} iconOnly press={() => clipboard.copy(false)}/>
        </div>
        {clipboard.pasteInternal && panel('paste', <button type="button" disabled={readOnly} onClick={() => {
          setOpen(null); clipboard.pasteInternal?.();
        }}>粘贴内部选区</button>, undefined, 'arrow')}
      </>)}
      {richHome ? <>
        {group('字体', <>
          {ribbonRow(<>
            <RibbonButton icon="bold" label="粗体" disabled={readOnly} iconOnly pressed={!!cell?.style?.bold} press={() => void format({ bold: !cell?.style?.bold })}/>
            <RibbonButton icon="italic" label="斜体" disabled={readOnly} iconOnly pressed={!!cell?.style?.italic} press={() => void format({ italic: !cell?.style?.italic })}/>
            <RibbonButton icon="underline" label="下划线" disabled={readOnly} iconOnly pressed={!!cell?.style?.underline} press={() => void format({ underline: !cell?.style?.underline })}/>
          </>)}
          {ribbonRow(<>
            <RibbonColor icon="text" label="文字颜色" disabled={readOnly} value={color(cell?.style?.color, '#f3c782')} change={textColor => void format({ textColor })}/>
            <RibbonColor icon="fill" label="填充颜色" disabled={readOnly} value={color(cell?.style?.fill, '#e8c76b')} change={fillColor => void format({ fillColor })}/>
            <RibbonButton icon="noFill" label="取消填充" disabled={readOnly} iconOnly press={() => void format({ fillColor: 'none' })}/>
            {panel('format', formatPanel, undefined, 'small')}
          </>)}
        </>, 'excel-ribbon-stack')}
        {group('对齐', <>
          {ribbonRow(([[ 'alignLeft', 'left', '左对齐' ], [ 'alignCenter', 'center', '居中' ], [ 'alignRight', 'right', '右对齐' ]] as const)
            .map(([icon, direction, label]) => <RibbonButton key={direction} icon={icon} label={label} disabled={readOnly} iconOnly
              pressed={cell?.style?.align === direction} press={() => void format({ horizontalAlignment: direction })}/>))}
          {ribbonRow(<>
            <RibbonButton icon="wrap" label="自动换行" disabled={readOnly} iconOnly pressed={!!cell?.style?.wrap} press={toggleWrap}/>
            <RibbonButton icon={merge ? 'split' : 'merge'} label={merge ? '拆分单元格' : '合并单元格'}
              disabled={readOnly || !merge && rangeCellCount(range) < 2} iconOnly
              press={() => void update(merge ? 'split' : 'merge', { range: merge ? excelRangeAddress(merge) : selectedAddress })}/>
          </>)}
        </>, 'excel-ribbon-stack')}
        {group('数字', <>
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
      </> : group('单元格格式', panel('format', formatPanel, 'text', 'large'))}
      {group('工作表结构', <>
        {panel('dimension', dimensions, 'tracks', 'small')}
        {width >= 500 && panel('sheet', worksheet, 'sheet', 'small')}
      </>, 'excel-ribbon-stack')}
      {width >= 415 && group('样式', panel('conditional', conditional(true), 'condition', 'large'))}
      {fullHome ? group('编辑工具', tools.map(item => panel(item.key, item.body, item.icon, 'large'))) :
        group('编辑工具', panel('more', compactItems.map(item => <details key={item.key} className="excel-ribbon-overflow-item">
          <summary><ExcelRibbonIcon name={item.icon} small/>{menus[item.key]}</summary>{item.body}
        </details>), 'more', 'large'))}
    </>}
    {insert && <>
      {group('插入行', <>
        <div className={width < 510 ? 'excel-ribbon-stack' : 'excel-ribbon-row'}>
          <RibbonButton icon="rowAbove" label="上方插入行" large={width >= 510} disabled={readOnly} press={() => addTracks('row', false)}/>
          <RibbonButton icon="rowBelow" label="下方插入行" large={width >= 510} disabled={readOnly} press={() => addTracks('row', true)}/>
        </div>
        {panel('insert', <button type="button" disabled={readOnly} onClick={() => addTracks('row', true, true)}>下方添加一行</button>, undefined, 'arrow')}
      </>)}
      {group('插入列', <div className={width < 510 ? 'excel-ribbon-stack' : 'excel-ribbon-row'}>
        <RibbonButton icon="columnBefore" label="左侧插入列" large={width >= 510} disabled={readOnly} press={() => addTracks('column', false)}/>
        <RibbonButton icon="columnAfter" label="右侧插入列" large={width >= 510} disabled={readOnly} press={() => addTracks('column', true)}/>
      </div>)}
      {group('插入工作表', addButton)}
    </>}
    {tab === 'formula' && panel('formula', <>{functions}{fillRange}</>)}
    {tab === 'data' && <>{panel('data', data)}{panel('sortFind', <>{findPanel}{sortPanel}</>)}</>}
    {tab === 'view' && panel('view', freeze)}
  </div>;
}
