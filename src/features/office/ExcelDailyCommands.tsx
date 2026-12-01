import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ExcelConditionalRules, ExcelListRules } from './ExcelDailyRules';
import type { ExcelActionKind, ExcelAxis, ExcelAxisBlock, ExcelAxisMode, ExcelDailyCell, ExcelDailySheet, ExcelEditorResult } from './excelDailyTypes';
import { excelColumnName, excelRangeAddress, parseExcelAddress, parseExcelRange, rangeCellCount, type ExcelRange } from './excelSelection';

type Menu = 'formula' | 'format' | 'dimension' | 'data' | 'sheet';
type Commands = {
  sheet: ExcelDailySheet;
  sheets: ExcelDailySheet[];
  range: ExcelRange;
  filterDefaultRange?: string;
  merge?: ExcelRange;
  cell?: ExcelDailyCell;
  structureEditable: boolean;
  disabled: boolean;
  execute: (kind: ExcelActionKind, sheetId?: string, args?: object) => Promise<ExcelEditorResult | null>;
  startFormula: (text: string) => void;
  locate: (address: string) => boolean;
  notice: (message: string) => void;
  selectSheet: (sheetId: string) => void;
  autoFit: (axis: ExcelAxis) => Promise<boolean>;
  insertTracks: (axis: ExcelAxis, after: boolean, single?: boolean) => Promise<boolean>;
  axisSelection?: ExcelAxisBlock;
  reorderAxis: (axis: ExcelAxis, target: number, mode: ExcelAxisMode) => Promise<boolean>;
  restoreGridFocus: () => void;
};

const menus: Record<Menu, string> = { formula: '公式与填充', format: '格式', dimension: '行列', data: '数据', sheet: '工作表' };
const formats = {
  general: '常规', integer: '整数', number: '小数', currency: '货币', percent: '百分比',
  scientific: '科学计数', date: '日期', time: '时间', text: '文本',
};
const field = (data: FormData, key: string) => String(data.get(key) ?? '');
const formData = (event: FormEvent<HTMLFormElement>) => new FormData(event.currentTarget);
const buttonValue = (event: FormEvent<HTMLFormElement>) => ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value;

export function ExcelDailyCommands({ sheet, sheets, range, filterDefaultRange, merge, cell, structureEditable, disabled,
  execute, startFormula, locate, notice, selectSheet, autoFit, insertTracks, axisSelection, reorderAxis, restoreGridFocus }: Commands) {
  const [open, setOpen] = useState<Menu | null>(null);
  const [matches, setMatches] = useState<string[]>([]);
  const [matchIndex, setMatchIndex] = useState(0);
  const [deleteConfirmed, setDeleteConfirmed] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const selectedAddress = excelRangeAddress(range);
  const leftColumn = excelColumnName(range.left);
  const readOnly = disabled || !sheet.editable;
  const position = sheets.findIndex(candidate => candidate.id === sheet.id);

  useEffect(() => {
    const owner = root.current?.ownerDocument;
    if (!owner || !open) return;
    function outside(event: Event) {
      if (!root.current?.contains(event.target as Node)) setOpen(null);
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

  const panel = (name: Menu, children: ReactNode) => <div className="excel-daily-menu" key={name}>
    <button type="button" aria-expanded={open === name} aria-haspopup="true" onClick={() => {
      setMatches([]);
      setDeleteConfirmed(false);
      setOpen(open === name ? null : name);
    }}>{menus[name]}</button>
    {open === name && <div className="excel-daily-popover" role="group" aria-label={menus[name]}>
      {children}
    </div>}
  </div>;

  return <div className="excel-daily-command-groups" ref={root}>
    {panel('formula', <>
      <div className="excel-daily-command-row">
        <button type="button" disabled={readOnly} onClick={() => { startFormula('=SUM()'); setOpen(null); }}>SUM</button>
        <button type="button" disabled={readOnly} onClick={() => { startFormula('=AVERAGE()'); setOpen(null); }}>AVERAGE</button>
      </div>
      <form key={selectedAddress} onSubmit={event => {
        event.preventDefault();
        void update('fill', { source: field(formData(event), 'source'), target: selectedAddress });
      }}>
        <label>填充来源<input name="source" defaultValue={excelRangeAddress({
          top: range.top, left: range.left, bottom: range.top, right: range.left,
        })} required/></label>
        <button type="submit" disabled={readOnly || rangeCellCount(range) < 2}>填充至 {selectedAddress}</button>
      </form>
    </>)}
    {panel('format', <>
      <div className="excel-daily-command-row">
        <button type="button" disabled={readOnly} aria-pressed={!!cell?.style?.bold}
          onClick={() => void format({ bold: !cell?.style?.bold })}>粗体</button>
        <button type="button" disabled={readOnly} aria-pressed={!!cell?.style?.italic}
          onClick={() => void format({ italic: !cell?.style?.italic })}>斜体</button>
        <button type="button" disabled={readOnly} aria-pressed={!!cell?.style?.underline}
          onClick={() => void format({ underline: !cell?.style?.underline })}>下划线</button>
      </div>
      <div className="excel-daily-command-row">
        {Object.entries({ left: '左对齐', center: '居中', right: '右对齐' }).map(([value, label]) =>
          <button type="button" key={value} disabled={readOnly} aria-pressed={cell?.style?.align === value}
            onClick={() => void format({ horizontalAlignment: value })}>{label}</button>)}
      </div>
      <form onSubmit={event => { event.preventDefault(); void format({ numberFormat: field(formData(event), 'format') }); }}>
        <label>数字格式<select name="format" defaultValue="general">
          {Object.entries(formats).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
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
      <ExcelConditionalRules sheet={sheet} selectedAddress={selectedAddress} readOnly={readOnly} update={update} notice={notice}/>
    </>)}
    {panel('dimension', <>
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
        <button type="button" disabled={readOnly || range.top === 1 && range.left === 1}
          onClick={() => void update('freeze', { rows: range.top - 1, columns: range.left - 1 })}>冻结至当前单元格</button>
        <button type="button" disabled={readOnly || !(sheet.freeze?.rows || sheet.freeze?.columns)}
          onClick={() => void update('freeze', { rows: 0, columns: 0 })}>取消冻结</button>
      </div>
      <div className="excel-daily-command-row">
        <button type="button" disabled={readOnly}
          onClick={() => void insertTracks('row', false).then(ok => { if (ok) setOpen(null); })}>上方插入行</button>
        <button type="button" disabled={readOnly}
          onClick={() => void insertTracks('row', true).then(ok => { if (ok) setOpen(null); })}>下方插入行</button>
        <button type="button" disabled={readOnly}
          onClick={() => void insertTracks('row', true, true).then(ok => { if (ok) setOpen(null); })}>下方添加一行</button>
        <button type="button" disabled={readOnly}
          onClick={() => void update('deleteRows', { start: range.top, count: range.bottom - range.top + 1 })}>删除行</button>
        <button type="button" disabled={readOnly}
          onClick={() => void insertTracks('column', false).then(ok => { if (ok) setOpen(null); })}>左侧插入列</button>
        <button type="button" disabled={readOnly}
          onClick={() => void insertTracks('column', true).then(ok => { if (ok) setOpen(null); })}>右侧插入列</button>
        <button type="button" disabled={readOnly}
          onClick={() => void update('deleteColumns', { start: range.left, count: range.right - range.left + 1 })}>删除列</button>
      </div>
    </>)}
    {panel('data', <>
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
      <form key={'sort-' + leftColumn} onSubmit={sort}>
        <label>排序列<input name="column" defaultValue={leftColumn} maxLength={3} required/></label>
        <div className="excel-daily-command-row">
          <label><input name="header" type="checkbox" defaultChecked/>含标题</label>
          <button value="asc" type="submit" disabled={readOnly}>升序</button>
          <button value="desc" type="submit" disabled={readOnly}>降序</button>
        </div>
      </form>
    </>)}
    {panel('sheet', <>
      <form onSubmit={event => {
        event.preventDefault();
        const name = field(formData(event), 'name');
        void update('addSheet', { name }).then(result => {
          const added = result?.content.sheets.find(item => item.name === name);
          if (added) selectSheet(added.id);
        });
      }}>
        <label>新工作表名<input name="name" maxLength={31} required/></label>
        <button type="submit" disabled={disabled || !structureEditable}>新增</button>
      </form>
      <form key={sheet.id + sheet.name} onSubmit={event => {
        event.preventDefault();
        void update('renameSheet', { name: field(formData(event), 'name') });
      }}>
        <label>当前工作表名<input name="name" maxLength={31} defaultValue={sheet.name} required/></label>
        <button type="submit" disabled={disabled || !structureEditable}>重命名</button>
      </form>
      <div className="excel-daily-command-row">
        <button type="button" disabled={disabled || !structureEditable || position < 1}
          onClick={() => void update('moveSheet', { beforeSheetId: sheets[position - 1]?.id })}>左移</button>
        <button type="button" disabled={disabled || !structureEditable || position >= sheets.length - 1}
          onClick={() => void update('moveSheet', { beforeSheetId: sheets[position + 2]?.id })}>右移</button>
        {deleteConfirmed ? <button type="button" disabled={disabled} onClick={() => void update('deleteSheet', {})}>确认删除工作表</button>
          : <button type="button" disabled={disabled || !structureEditable || sheets.length < 2}
            onClick={() => setDeleteConfirmed(true)}>删除工作表</button>}
      </div>
    </>)}
  </div>;
}
