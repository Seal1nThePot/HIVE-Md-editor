import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { excelColumnName } from './excelSelection';
import type { ExcelFilterColumn, ExcelScalar, ExcelValidation } from './excelDailyTypes';

type PopupProps = { anchor: HTMLButtonElement; label: string; close: (restoreFocus?: boolean) => void; children: ReactNode };

function CellPopup({ anchor, label, close, children }: PopupProps) {
  const root = useRef<HTMLDivElement>(null);
  const dismiss = useRef(close);
  dismiss.current = close;

  useLayoutEffect(() => {
    const panel = root.current;
    const owner = anchor.ownerDocument;
    const window = owner.defaultView;
    if (!panel || !window) return;
    const position = () => {
      if (!anchor.isConnected) { dismiss.current(); return; }
      const bounds = anchor.getBoundingClientRect();
      const viewport = anchor.closest('.excel-daily-grid')?.getBoundingClientRect();
      if (viewport && (bounds.bottom <= viewport.top || bounds.top >= viewport.bottom ||
        bounds.right <= viewport.left || bounds.left >= viewport.right)) { dismiss.current(); return; }
      const margin = 6;
      panel.style.left = Math.max(margin, Math.min(bounds.left, window.innerWidth - panel.offsetWidth - margin)) + 'px';
      const below = bounds.bottom + margin;
      const above = bounds.top - panel.offsetHeight - margin;
      const bottom = window.innerHeight - panel.offsetHeight - margin;
      panel.style.top = Math.max(margin, Math.min(below <= bottom ? below : above, bottom)) + 'px';
    };
    function outside(event: Event) {
      const target = event.target as Node;
      if (!panel?.contains(target) && !anchor.contains(target)) dismiss.current();
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        dismiss.current(true);
      }
    }
    position();
    panel.querySelector<HTMLElement>('[data-excel-menu-focus]')?.focus({ preventScroll: true });
    const observer = new ResizeObserver(position);
    observer.observe(panel);
    owner.addEventListener('scroll', position, true);
    owner.addEventListener('pointerdown', outside);
    owner.addEventListener('focusin', outside);
    owner.addEventListener('keydown', escape);
    window.addEventListener('resize', position);
    return () => {
      observer.disconnect();
      owner.removeEventListener('scroll', position, true);
      owner.removeEventListener('pointerdown', outside);
      owner.removeEventListener('focusin', outside);
      owner.removeEventListener('keydown', escape);
      window.removeEventListener('resize', position);
    };
  }, [anchor]);

  return createPortal(<div className="excel-cell-popup" role="dialog" aria-label={label} ref={root}>{children}</div>, anchor.ownerDocument.body);
}

type FilterProps = Omit<PopupProps, 'label' | 'children'> & {
  column: ExcelFilterColumn; disabled: boolean; apply: (values: string[] | null) => Promise<void>;
};

export function ExcelFilterMenu({ anchor, column, disabled, close, apply }: FilterProps) {
  const [search, setSearch] = useState('');
  const [selection, setSelection] = useState(() => new Set((column.selected ?? column.options.map(option => option.value)).map(filterKey)));
  const options = [...column.options];
  const tokens = new Set(options.map(option => filterKey(option.value)));
  for (const value of column.selected ?? []) {
    if (!tokens.has(filterKey(value))) options.push({ value, label: value });
  }
  const label = (option: (typeof options)[number]) => option.value === '' ? '（空白）' : option.label;
  const query = search.trim().toLowerCase();
  const visible = options.filter(option => label(option).toLowerCase().includes(query) || option.value.toLowerCase().includes(query));
  const visibleChecked = visible.filter(option => selection.has(filterKey(option.value))).length;
  const allVisibleChecked = visible.length > 0 && visibleChecked === visible.length;
  const chosen = options.filter(option => selection.has(filterKey(option.value))).map(option => option.value);

  function change(values: typeof options, enabled: boolean) {
    const next = new Set(selection);
    for (const option of values) {
      const key = filterKey(option.value);
      if (enabled) next.add(key);
      else next.delete(key);
    }
    setSelection(next);
  }

  return <CellPopup anchor={anchor} label={excelColumnName(column.column) + ' 列筛选'} close={close}>
    <input type="search" aria-label="搜索筛选值" placeholder="搜索" value={search} data-excel-menu-focus
      onChange={event => setSearch(event.target.value)}/>
    <label><input type="checkbox" checked={allVisibleChecked} disabled={disabled || visible.length === 0}
      ref={node => { if (node) node.indeterminate = visibleChecked > 0 && !allVisibleChecked; }}
      onChange={event => change(visible, event.target.checked)}/>{query ? '全选搜索结果' : '全选'}</label>
    <div className="excel-cell-popup-options">
      {visible.map(option => <label className="excel-filter-value" key={option.value}>
        <input type="checkbox" checked={selection.has(filterKey(option.value))} disabled={disabled}
          onChange={event => change([option], event.target.checked)}/><span title={label(option)}>{label(option)}</span>
      </label>)}
      {visible.length === 0 && <span>没有匹配的值</span>}
    </div>
    <div className="excel-daily-command-row">
      <button type="button" disabled={disabled || chosen.length === 0}
        onClick={() => void apply(chosen.length === options.length ? null : chosen)}>应用</button>
      <button type="button" disabled={disabled || column.selected == null} onClick={() => void apply(null)}>清除本列筛选</button>
      <button type="button" onClick={() => close(true)}>取消</button>
    </div>
  </CellPopup>;
}

function filterKey(value: string) {
  return Array.from(value, character => {
    const upper = character.toUpperCase();
    return Array.from(upper).length === 1 ? upper : character;
  }).join('');
}

type ValidationProps = Omit<PopupProps, 'label' | 'children'> & {
  address: string; rule: ExcelValidation; disabled: boolean; choose: (value: ExcelScalar) => Promise<void>;
};

export function ExcelValidationMenu({ anchor, address, rule, disabled, close, choose }: ValidationProps) {
  const options: ExcelScalar[] = rule.allowBlank ? [...rule.options, { type: 'blank', value: '' }] : rule.options;
  return <CellPopup anchor={anchor} label={address + ' 下拉列表'} close={close}>
    <div className="excel-cell-popup-options excel-validation-options" onKeyDown={event => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      const buttons = [...event.currentTarget.querySelectorAll('button:not(:disabled)')] as HTMLButtonElement[];
      const current = buttons.indexOf(event.target as HTMLButtonElement);
      if (current < 0) return;
      event.preventDefault();
      buttons[(current + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus();
    }}>
      {options.map((option, index) => <button type="button" key={option.type + ':' + option.value + ':' + index} disabled={disabled}
        data-excel-menu-focus={index === 0 || undefined} onClick={() => void choose(option)}>
        {option.type === 'blank' ? '（清空）' : option.value}
      </button>)}
      {options.length === 0 && <span>列表暂无可选值</span>}
    </div>
    <button type="button" data-excel-menu-focus={options.length === 0 || undefined} onClick={() => close(true)}>取消</button>
  </CellPopup>;
}
