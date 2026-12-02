import { useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { FloatingNotice } from '../../shared/FloatingNotice';
import { usePanelDocument } from '../../shared/panelDocument';
import { ExcelDailyEditor } from './ExcelDailyEditor';
import { ExcelPreview } from './ExcelPreview';
import { isExcelDailyDocument, type ExcelEditorModel } from './excelDailyTypes';
import { WordPreview } from './WordPreview';
import type { BeginOfficeEdit, OfficeEditDraft, PreviewContent } from './previewTypes';
import type { WordEditorModel } from './wordEditorTypes';
import './office-preview.css';

type PreviewEditing = {
  draft?: OfficeEditDraft;
  busy: boolean;
  composing: boolean;
  begin: BeginOfficeEdit;
  change: (value: string) => void;
  compose: (active: boolean) => void;
  cancel: () => void;
};

function DraftEditor({ editing, draft }: { editing: PreviewEditing; draft: OfficeEditDraft }) {
  const input = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const id = useId();
  const { target } = draft;
  const numeric = 'type' in target && target.type === 'number';
  const label = 'paragraph' in target ? '段落文本' : `${target.sheet} · ${target.address}`;

  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, [target]);

  const inputProps = {
    id, value: draft.value, readOnly: editing.busy, 'aria-describedby': id + '-hint',
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => editing.change(event.currentTarget.value),
    onCompositionStart: () => editing.compose(true), onCompositionEnd: () => editing.compose(false),
    onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      editing.cancel();
    },
  };

  return <div className="office-preview-edit" role="group" aria-label="当前编辑">
    <label htmlFor={id}>{label}</label>
    {'type' in target && target.type === 'text'
      ? <textarea ref={element => { input.current = element; }} rows={draft.original.includes('\n') ? 2 : 1} {...inputProps}/>
      : <input ref={element => { input.current = element; }} inputMode={numeric ? 'decimal' : undefined} {...inputProps}/>}
    <button type="button" disabled={editing.busy || editing.composing} onClick={editing.cancel}>
      {draft.original === draft.value ? '取消' : '放弃修改'}
    </button>
    <small id={id + '-hint'}>{numeric ? '输入原始数值，小数点用句点。保存后应用原有数字格式。' : '通过工具栏保存修改。'}</small>
  </div>;
}

export const excelNumberFormatWarning = '部分数字格式超出预览范围，按原始值显示。';

function ExcelNumberFormatNotice({ available, claim }: { available: boolean; claim: () => boolean }) {
  const owner = usePanelDocument();
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (available && claim()) setShow(true);
  }, [available, claim]);
  useEffect(() => {
    if (!show) return;
    const timer = setTimeout(() => setShow(false), 4200);
    return () => clearTimeout(timer);
  }, [show]);
  return show && createPortal(<FloatingNotice message={excelNumberFormatWarning} informational/>, owner.body);
}

export function OfficePreview({ content, editing, excel, word, numberWarningAtOpen, claimNumberWarning }: {
  content: PreviewContent; editing?: PreviewEditing; excel?: ExcelEditorModel; word?: WordEditorModel;
  numberWarningAtOpen: boolean; claimNumberWarning: () => boolean;
}) {
  if (content.kind === 'word') return word && <WordPreview document={content} editor={word}/>;
  const draft = editing?.draft;
  const target = draft?.target;
  const calculation = content.formulaCalculation;
  const warnings = content.warnings.filter(warning => warning !== excelNumberFormatWarning &&
    (!excel || warning !== '每张工作表显示前 300 行、前 60 列。'));
  return <>
    <ExcelNumberFormatNotice available={numberWarningAtOpen} claim={claimNumberWarning}/>
    {editing && <p className="office-preview-notice">双击或按 Enter 编辑单元格。保存时重算受影响且受支持的公式。</p>}
    {calculation && <p className="office-preview-notice" role="status">{calculation.limited ? '工作簿超过当前重算容量，已保存输入。' :
      `本次重算 ${calculation.recalculated} 个公式，${calculation.skipped} 个公式未重算。`}</p>}
    {warnings.length > 0 && <ul className="office-preview-notice" aria-label="Office 预览提示">
      {warnings.map(warning => <li key={warning}>{warning}</li>)}
    </ul>}
    {editing && draft && <DraftEditor editing={editing} draft={draft}/>}
    {excel && isExcelDailyDocument(content) ? <ExcelDailyEditor document={content} editor={excel}/> : <ExcelPreview document={content}
      onEdit={editing?.begin} editing={target && 'sheet' in target ? target.address : undefined}/>}
  </>;
}
