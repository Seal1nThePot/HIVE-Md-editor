import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp } from '../../shared/icons';
import { excelColumnName, excelRangeAddress, type ExcelRange } from './excelSelection';
import './excel-sort-dialog.css';

export type ExcelSortCriterion = { keyColumn: number; descending: boolean };
export type ExcelSortRequest = { range: string; criteria: ExcelSortCriterion[]; header: boolean; caseSensitive: boolean; completeRecords?: boolean };
type CriterionRow = ExcelSortCriterion & { id: number };

type Props = {
  owner: Document;
  range: ExcelRange;
  initialColumn: number;
  initialHeader?: boolean;
  headerLabel?: (column: number) => string | undefined;
  onApply: (args: ExcelSortRequest) => Promise<boolean>;
  onCancel: () => void;
  restoreFocus?: () => void;
};

const MAX_SORT_LEVELS = 16_384;

export default function ExcelSortDialog({ owner, range, initialColumn, initialHeader, headerLabel, onApply, onCancel, restoreFocus }: Props) {
  const heading = useId();
  const optionsId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const optionsButton = useRef<HTMLButtonElement>(null);
  const caseCheckbox = useRef<HTMLInputElement>(null);
  const columnControls = useRef(new Map<number, HTMLSelectElement>());
  const nextId = useRef(1);
  const pending = useRef(false);
  const focusRule = useRef<number | undefined>(undefined);
  const fallbackFocus = useRef(restoreFocus);
  fallbackFocus.current = restoreFocus;
  const [rows, setRows] = useState<CriterionRow[]>(() => [{ id: 0, keyColumn: Math.max(range.left, Math.min(range.right, initialColumn)), descending: false }]);
  const [activeId, setActiveId] = useState(0);
  const [header, setHeader] = useState(initialHeader ?? range.bottom - range.top >= 2);
  const [options, setOptions] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = rows.findIndex(row => row.id === activeId);
  const columns = Array.from({ length: range.right - range.left + 1 }, (_, index) => range.left + index);
  const rangeLabel = excelRangeAddress(range);
  const enoughRows = range.bottom - range.top >= (header ? 2 : 1);
  const containsDuplicate = new Set(rows.map(row => row.keyColumn)).size < rows.length;

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const previous = owner.activeElement as HTMLElement | null;
    element.showModal();
    columnControls.current.get(0)?.focus({ preventScroll: true });
    return () => {
      const restore = element.contains(owner.activeElement) || owner.activeElement === owner.body;
      element.close();
      if (restore) {
        if (previous && previous !== owner.body && previous.isConnected && previous.getClientRects().length) previous.focus({ preventScroll: true });
        if (!previous || previous === owner.body || owner.activeElement !== previous) fallbackFocus.current?.();
      }
    };
  }, [owner]);

  useLayoutEffect(() => {
    if (focusRule.current === undefined) return;
    const field = columnControls.current.get(focusRule.current);
    focusRule.current = undefined;
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [rows]);

  useLayoutEffect(() => {
    if (options) caseCheckbox.current?.focus();
  }, [options]);

  function update(next: CriterionRow[], active: number) {
    focusRule.current = active;
    setError('');
    setActiveId(active);
    setRows(next);
  }

  function add(copy: boolean) {
    const current = rows[selected];
    const used = new Set(rows.map(row => row.keyColumn));
    const keyColumn = copy ? current.keyColumn : columns.find(column => !used.has(column)) ?? current.keyColumn;
    const row = { id: nextId.current++, keyColumn, descending: copy && current.descending };
    const next = [...rows];
    next.splice(selected + 1, 0, row);
    update(next, row.id);
  }

  function remove() {
    const next = rows.filter(row => row.id !== activeId);
    update(next, next[Math.min(selected, next.length - 1)].id);
  }

  function move(direction: -1 | 1) {
    const next = [...rows];
    const target = selected + direction;
    [next[selected], next[target]] = [next[target], next[selected]];
    update(next, activeId);
  }

  function change(id: number, patch: Partial<ExcelSortCriterion>) {
    setError('');
    setRows(current => current.map(row => row.id === id ? { ...row, ...patch } : row));
  }

  function cancel() {
    if (pending.current) return;
    if (options) {
      setOptions(false);
      optionsButton.current?.focus({ preventScroll: true });
    } else onCancel();
  }

  async function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || !enoughRows) return;
    pending.current = true;
    setBusy(true);
    setError('');
    const criteria = rows.map(({ keyColumn, descending }) => ({ keyColumn, descending }));
    try {
      const applied = await onApply({ range: rangeLabel, criteria, header, caseSensitive });
      if (!applied) setError('未能排序，请检查选区和排序条件后重试。');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '未能排序，请重试。');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return createPortal(<dialog ref={dialog} className="excel-sort-dialog" aria-labelledby={heading} aria-busy={busy}
    onCancel={event => { event.preventDefault(); cancel(); }}>
    <form onSubmit={apply}>
      <header className="excel-sort-heading">
        <h2 id={heading}>自定义排序</h2>
        <span title="排序范围">{rangeLabel}</span>
      </header>
      <div className="excel-sort-actions">
        <button type="button" className="secondary-button" disabled={busy || rows.length >= MAX_SORT_LEVELS} onClick={() => add(false)}>添加条件</button>
        <button type="button" className="secondary-button" disabled={busy || rows.length <= 1} onClick={remove}>删除条件</button>
        <button type="button" className="secondary-button" disabled={busy || rows.length >= MAX_SORT_LEVELS} onClick={() => add(true)}>复制条件</button>
        <button type="button" className="secondary-button" disabled={busy || selected <= 0} onClick={() => move(-1)} aria-label="上移条件" title="上移条件"><ArrowUp size={14}/></button>
        <button type="button" className="secondary-button" disabled={busy || selected >= rows.length - 1} onClick={() => move(1)} aria-label="下移条件" title="下移条件"><ArrowDown size={14}/></button>
        <button type="button" className="secondary-button" ref={optionsButton} disabled={busy} aria-expanded={options} aria-controls={options ? optionsId : undefined}
          onClick={() => setOptions(open => !open)}>选项</button>
        <label className="excel-sort-header"><input type="checkbox" checked={header} disabled={busy} onChange={event => { setHeader(event.target.checked); setError(''); }}/>数据包含标题</label>
      </div>
      {options && <div className="excel-sort-options" id={optionsId}>
        <label><input type="checkbox" ref={caseCheckbox} checked={caseSensitive} disabled={busy}
          onChange={event => { setCaseSensitive(event.target.checked); setError(''); }}/>区分大小写</label>
      </div>}
      <div className="excel-sort-levels">
        <div className="excel-sort-level-header" aria-hidden="true"><span>优先级</span><span>列</span><span>依据</span><span>顺序</span></div>
        <ol className="excel-sort-criteria" aria-label="排序条件">
          {rows.map((row, index) => {
            const priority = `条件 ${index + 1}`;
            return <li key={row.id} className="excel-sort-level" data-active={row.id === activeId || undefined}
              onFocus={() => setActiveId(row.id)} onPointerDown={() => setActiveId(row.id)}>
              <span className="excel-sort-priority">{priority}</span>
              <select aria-label={priority + '的列'} value={row.keyColumn} disabled={busy} ref={element => {
                if (element) columnControls.current.set(row.id, element);
                else columnControls.current.delete(row.id);
              }} onChange={event => change(row.id, { keyColumn: Number(event.target.value) })}>
                {columns.map(column => {
                  const letter = `${excelColumnName(column)} 列`;
                  const label = header ? headerLabel?.(column)?.trim() : undefined;
                  return <option value={column} key={column}>{label ? `${label}（${letter}）` : letter}</option>;
                })}
              </select>
              <span className="excel-sort-basis">单元格值</span>
              <select aria-label={priority + '的顺序'} value={row.descending ? 'descending' : 'ascending'} disabled={busy}
                onChange={event => change(row.id, { descending: event.target.value === 'descending' })}>
                <option value="ascending">升序</option>
                <option value="descending">降序</option>
              </select>
            </li>;
          })}
        </ol>
      </div>
      {!enoughRows && <p className="excel-sort-message" role="status">{header ? '去掉标题行后，至少需要两行数据。' : '请选择至少两行数据。'}</p>}
      {enoughRows && containsDuplicate && <p className="excel-sort-message" role="status">同一列按最靠前的条件排序。</p>}
      {error && <p className="excel-sort-message excel-sort-error" role="alert">{error}</p>}
      <footer className="excel-sort-footer">
        <button type="button" className="secondary-button" disabled={busy} onClick={onCancel}>取消</button>
        <button type="submit" className="gold-button" disabled={busy || !enoughRows}>{busy ? '正在排序…' : '确定'}</button>
      </footer>
    </form>
  </dialog>, owner.body);
}
