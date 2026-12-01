import { useState, type FormEvent } from 'react';
import { excelConditionalOperators, type ExcelActionKind, type ExcelConditionalRule, type ExcelDailySheet,
  type ExcelEditorResult, type ExcelValidation } from './excelDailyTypes';
import { excelRangeAddress, parseExcelRange } from './excelSelection';

type Props = {
  sheet: ExcelDailySheet;
  selectedAddress: string;
  readOnly: boolean;
  update: (kind: ExcelActionKind, args: object) => Promise<ExcelEditorResult | null>;
  notice: (message: string) => void;
};

function worksheetRange(input: FormDataEntryValue | null) {
  const range = parseExcelRange(String(input ?? ''));
  return range ? excelRangeAddress(range) : null;
}

export function ExcelListRules({ sheet, selectedAddress, readOnly, update, notice }: Props) {
  const [rule, setRule] = useState<{ range: string; validation: ExcelValidation } | null>(null);
  const [source, setSource] = useState<'values' | 'range'>('values');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const range = worksheetRange(data.get('range'));
    if (!range) { notice('请输入有效的下拉列表目标范围。'); return; }
    const clear = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === 'clear';
    if (clear) { void update('validation', { range, clear: true }); return; }
    const allowBlank = data.has('allowBlank');
    if (source === 'range') {
      const sourceRange = worksheetRange(data.get('sourceRange'));
      if (!sourceRange) { notice('请输入当前工作表的来源范围。'); return; }
      void update('validation', { range, sourceRange, allowBlank });
      return;
    }
    const values = String(data.get('values') ?? '').split(/\r\n|\r|\n/).filter(value => value !== '');
    if (values.length === 0) { notice('请输入至少一个下拉选项。'); return; }
    void update('validation', { range, values, allowBlank });
  }

  return <details className="excel-daily-rules">
    <summary>下拉列表</summary>
    {!!sheet.validations?.length && <ul className="excel-rule-list">
      {sheet.validations.flatMap((validation, index) => validation.ranges.map(range => <li key={index + ':' + range}>
        <button type="button" disabled={readOnly || !validation.editable} onClick={() => {
          setRule({ range, validation }); setSource(validation.sourceRange ? 'range' : 'values');
        }}>编辑 {range}</button>
        {!validation.editable && <span>只读规则</span>}
      </li>))}
    </ul>}
    <form aria-label="下拉列表规则" key={rule ? 'edit-' + rule.range : 'new-' + selectedAddress} onSubmit={submit}>
      <label>目标范围<input name="range" defaultValue={rule?.range ?? selectedAddress} readOnly={!!rule} required/></label>
      <label>选项来源<select value={source} onChange={event => setSource(event.target.value === 'range' ? 'range' : 'values')}>
        <option value="values">手动输入</option><option value="range">当前工作表范围</option>
      </select></label>
      {source === 'values'
        ? <label>选项<textarea name="values" rows={3} placeholder="每行一项" defaultValue={rule?.validation.values?.join('\n')}/></label>
        : <label>来源范围<input name="sourceRange" placeholder="例如 H2:H8" defaultValue={rule?.validation.sourceRange}/></label>}
      <label><input name="allowBlank" type="checkbox" defaultChecked={rule?.validation.allowBlank ?? true}/>允许空值</label>
      <div className="excel-daily-command-row">
        <button type="submit" disabled={readOnly}>应用列表</button>
        <button type="submit" value="clear" disabled={readOnly || !sheet.validations?.length}>删除目标范围的列表</button>
        {rule && <button type="button" onClick={() => { setRule(null); setSource('values'); }}>新建列表</button>}
      </div>
    </form>
  </details>;
}

export function ExcelConditionalRules({ sheet, selectedAddress, readOnly, update, notice, initialOpen }: Props & { initialOpen?: boolean }) {
  const [editing, setEditing] = useState<ExcelConditionalRule | null>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const range = worksheetRange(data.get('range'));
    if (!range) { notice('请输入有效的条件格式范围。'); return; }
    if (!data.has('useFill') && !data.has('useColor')) { notice('请选择填充色或文字颜色。'); return; }
    void update('conditionalFormat', {
      range, priority: editing?.priority, operator: String(data.get('operator')), value: String(data.get('value') ?? ''),
      fill: data.has('useFill') ? String(data.get('fill')) : undefined,
      color: data.has('useColor') ? String(data.get('color')) : undefined,
    });
  }

  return <details className="excel-daily-rules" open={initialOpen || undefined}>
    <summary>条件格式</summary>
    {!!sheet.conditionalFormats?.length && <ul className="excel-rule-list">
      {sheet.conditionalFormats.map(rule => <li key={rule.priority}>
        <span>{rule.ranges.join('、')} {excelConditionalOperators[rule.operator]} {rule.value}</span>
        <button type="button" disabled={readOnly || rule.ranges.length !== 1} onClick={() => setEditing(rule)}>编辑</button>
        <button type="button" disabled={readOnly} onClick={() => void update('conditionalFormat', { priority: rule.priority, clear: true })}>删除</button>
      </li>)}
    </ul>}
    <form aria-label="条件格式规则" key={editing?.priority ?? selectedAddress} onSubmit={submit}>
      <label>应用范围<input name="range" defaultValue={editing?.ranges[0] ?? selectedAddress} required/></label>
      <label>条件<select name="operator" defaultValue={editing?.operator ?? 'greaterThan'}>
        {Object.entries(excelConditionalOperators).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>比较值<input name="value" defaultValue={editing?.value ?? ''} required/></label>
      <div className="excel-daily-command-row">
        <label><input type="checkbox" name="useFill" defaultChecked={editing ? !!editing.fill : true}/>填充</label>
        <input type="color" aria-label="条件填充色" name="fill" defaultValue={editing?.fill ?? '#ffeb9c'}/>
        <label><input type="checkbox" name="useColor" defaultChecked={!!editing?.color}/>文字</label>
        <input type="color" aria-label="条件文字颜色" name="color" defaultValue={editing?.color ?? '#9c0006'}/>
      </div>
      <div className="excel-daily-command-row">
        <button type="submit" disabled={readOnly}>应用条件格式</button>
        {editing && <button type="button" onClick={() => setEditing(null)}>新建规则</button>}
      </div>
    </form>
  </details>;
}
