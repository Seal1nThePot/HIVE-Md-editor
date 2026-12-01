import type { PlainTextDocument, PlainTextReadMode, LocalPlainText } from './plainTextDocument';
import { Save } from '../../shared/icons';
import './plain-text-view.css';

const encodingNames: Record<LocalPlainText['encoding'], string> = {
  'utf-8': 'UTF-8',
  'utf-16le': 'UTF-16 LE',
  'utf-16be': 'UTF-16 BE',
  gb18030: 'GB18030',
};

type PlainTextViewProps = {
  model: PlainTextDocument;
  ownerId: string;
  label: string;
  onRead: (encoding: PlainTextReadMode) => void;
  onSave: (copy?: boolean) => void;
  onEdit: (value: string) => void;
  onFocus: () => void;
};

export default function PlainTextView({ model, ownerId, label, onRead, onSave, onEdit, onFocus }: PlainTextViewProps) {
  const { content, busy, error, notice, request, dirty } = model;
  const status = busy === 'read' ? '正在读取…' : busy ? '正在保存…' : dirty ?
    notice === '已保存' ? '已更新磁盘，仍有未保存的修改' : [notice, '有未保存的修改'].filter(Boolean).join(' · ') : notice;

  return <section className="plain-text-view" aria-label="TXT 文档" onFocus={onFocus}>
    <div className="plain-text-heading" role="toolbar" aria-label={label+' · TXT 文档操作'} data-document-toolbar={ownerId} data-toolbar-format="txt">
      {content && <>
        <button type="button" onClick={() => onSave()} disabled={!dirty || !!busy}><Save size={14}/>保存</button>
        <button type="button" onClick={() => onSave(true)} disabled={!!busy}>另存副本</button>
      </>}
      <label>
        编码
        <select value={request} disabled={!!busy} onChange={event => onRead(event.target.value as PlainTextReadMode)}>
          <option value="auto">自动检测</option>
          <option value="utf-8">UTF-8</option>
          <option value="gb18030">GB18030</option>
        </select>
      </label>
      {content && <output aria-label="当前编码">{encodingNames[content.encoding]}</output>}
      {status && <span className="plain-text-status" role="status">{status}</span>}
    </div>
    {error && <div className="plain-text-state">
      <p role="alert">{error}</p>
      <button type="button" onClick={() => onRead(request)} disabled={!!busy}>重新读取</button>
    </div>}
    {content && <textarea key={model.revision} className="plain-text-content" aria-label="TXT 正文" value={model.draft}
      onChange={event => onEdit(event.target.value)} readOnly={busy === 'read'} wrap="off" spellCheck={false} />}
  </section>;
}
