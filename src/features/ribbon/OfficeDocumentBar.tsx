import { Save, X } from '../../shared/icons';
import './office-document-bar.css';

type OfficeDocumentBarProps = {
  kind: 'word' | 'cell';
  editable?: boolean;
  status: string;
  ready: boolean;
  busy: boolean;
  composing: boolean;
  dirty: boolean;
  canSave: boolean;
  save: () => void;
  close: () => void;
};

export default function OfficeDocumentBar({ kind, editable, status, ready, busy, composing, dirty, canSave, save, close }: OfficeDocumentBarProps) {
  if (kind === 'word') return null;
  return <div className="office-document-bar" data-office-kind={kind} aria-label="Excel 文档操作">
    <div className="office-document-files" role="group" aria-label="文件操作">
      {editable && <button type="button" onClick={save} disabled={!canSave}><Save size={14}/><span>保存</span></button>}
      <button type="button" onClick={close} disabled={busy || composing}><X size={14}/><span>关闭</span></button>
    </div>
    <span className="office-document-status" role="status">{busy ? '处理中…' : !ready ? '正在载入…' : dirty ? '未保存' :
      editable ? status || '局部编辑' : '只读预览'}</span>
  </div>;
}
