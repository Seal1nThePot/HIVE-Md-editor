import { useId, useLayoutEffect, useRef, type ChangeEvent, type KeyboardEvent } from 'react';
import { ExcelPreview } from './ExcelPreview';
import { WordPreview } from './WordPreview';
import type { BeginOfficeEdit, OfficeEditDraft, PreviewContent } from './previewTypes';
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

export function OfficePreview({ content, editing }: { content: PreviewContent; editing?: PreviewEditing }) {
  const draft = editing?.draft;
  const target = draft?.target;
  return <>
    {editing && <p className="office-preview-notice">
      {content.kind === 'word' ? '双击可编辑的段落，或选中后按 Enter。' : '双击可编辑的文本或数值单元格，或选中后按 Enter。公式显示文件中的缓存结果，编辑后可能过时。'}
    </p>}
    {content.warnings.length > 0 && <ul className="office-preview-notice" aria-label="Office 预览提示">
      {content.warnings.map(warning => <li key={warning}>{warning}</li>)}
    </ul>}
    {editing && draft && <DraftEditor editing={editing} draft={draft}/>}
    {content.kind === 'word' ? <WordPreview document={content} onEdit={editing?.begin}
      editing={target && 'paragraph' in target ? target.paragraph : undefined}/> : <ExcelPreview document={content}
      onEdit={editing?.begin} editing={target && 'sheet' in target ? target.address : undefined}/>}
  </>;
}
