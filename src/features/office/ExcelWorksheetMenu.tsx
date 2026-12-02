import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRightLeft, Copy, PencilLine, SquarePlus, SquareX } from 'lucide-react';
import type { ExcelActionKind, ExcelDailySheet, ExcelEditorResult } from './excelDailyTypes';
import './excel-worksheet-menu.css';

export type WorksheetCommands = {
  sheets: ExcelDailySheet[];
  editable: boolean;
  busy: boolean;
  addSheet: (beforeSheetId?: string) => Promise<boolean>;
  action: (kind: ExcelActionKind, id?: string, args?: object) => Promise<ExcelEditorResult | null>;
};

type Mode = 'actions' | 'rename' | 'delete' | 'move';

export function ExcelWorksheetMenu({ sheets, sheet, editable, busy, addSheet, action, close, initialMode = 'actions' }: WorksheetCommands & {
  sheet: ExcelDailySheet;
  close: () => void;
  initialMode?: Mode;
}) {
  const id = useId();
  const container = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState(initialMode);
  const [copy, setCopy] = useState(false);
  const [before, setBefore] = useState('');
  const disabled = busy || !editable;

  useLayoutEffect(() => {
    const root = container.current;
    (root?.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled), button:not(:disabled)') ?? root)?.focus({ preventScroll: true });
  }, [mode]);

  async function insert() {
    if (!disabled && await addSheet(sheet.id)) close();
  }

  async function duplicate() {
    const after = sheets[sheets.findIndex(item => item.id === sheet.id) + 1]?.id;
    if (!disabled && await action('copySheet', sheet.id, { beforeSheetId: after })) close();
  }

  async function remove() {
    if (!disabled && sheets.length > 1 && await action('deleteSheet', sheet.id)) close();
  }

  async function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name'));
    if (!disabled && await action('renameSheet', sheet.id, { name })) close();
  }

  async function relocate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const beforeSheetId = String(new FormData(event.currentTarget).get('before') ?? '') || undefined;
    if (!disabled && await action(copy ? 'copySheet' : 'moveSheet', sheet.id, { beforeSheetId })) close();
  }

  return <div className="excel-worksheet-menu" ref={container} tabIndex={-1}>
    {mode === 'actions' && <>
      <button type="button" disabled={disabled} onClick={() => void insert()}><SquarePlus/>插入工作表</button>
      <button type="button" disabled={disabled || sheets.length < 2} data-sheet-destructive
        onClick={() => setMode('delete')}><SquareX/>删除工作表</button>
      <button type="button" disabled={disabled} onClick={() => void duplicate()}><Copy/>创建副本</button>
      <button type="button" disabled={disabled} onClick={() => setMode('move')}><ArrowRightLeft/>移动或复制工作表</button>
      <button type="button" disabled={disabled} onClick={() => setMode('rename')}><PencilLine/>重命名</button>
    </>}
    {mode === 'rename' && <form onSubmit={event => void rename(event)}>
      <label htmlFor={id + '-name'}>工作表名称</label>
      <input id={id + '-name'} name="name" maxLength={31} required defaultValue={sheet.name} disabled={disabled}
        onFocus={event => event.currentTarget.select()}/>
      <div className="excel-worksheet-form-actions">
        <button type="submit" disabled={disabled}>应用名称</button><button type="button" onClick={close}>取消</button>
      </div>
    </form>}
    {mode === 'delete' && <div className="excel-worksheet-confirm">
      <p>删除「{sheet.name}」？</p>
      <div className="excel-worksheet-form-actions">
        <button type="button" onClick={close}>取消</button>
        <button type="button" disabled={disabled || sheets.length < 2} data-sheet-destructive
          onClick={() => void remove()}>确认删除工作表</button>
      </div>
    </div>}
    {mode === 'move' && <form onSubmit={event => void relocate(event)}>
      <p>在当前工作簿内移动或复制「{sheet.name}」</p>
      <label htmlFor={id + '-before'}>放到此工作表之前</label>
      <select id={id + '-before'} name="before" value={before} disabled={disabled}
        onChange={event => setBefore(event.currentTarget.value)}>
        {sheets.filter(item => copy || item.id !== sheet.id).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        <option value="">放到末尾</option>
      </select>
      <label className="excel-worksheet-copy-option"><input type="checkbox" checked={copy} disabled={disabled}
        onChange={event => {
          setCopy(event.currentTarget.checked);
          if (!event.currentTarget.checked && before === sheet.id) setBefore('');
        }}/>创建副本</label>
      <div className="excel-worksheet-form-actions">
        <button type="submit" disabled={disabled}>{copy ? '复制' : '移动'}</button><button type="button" onClick={close}>取消</button>
      </div>
    </form>}
  </div>;
}
