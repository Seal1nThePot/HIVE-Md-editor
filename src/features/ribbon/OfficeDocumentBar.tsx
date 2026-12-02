import './office-document-bar.css';

type OfficeDocumentBarProps = {
  kind: 'word' | 'cell';
  editable?: boolean;
  status: string;
  ready: boolean;
  busy: boolean;
  dirty: boolean;
};

export default function OfficeDocumentBar({ kind, editable, status, ready, busy, dirty }: OfficeDocumentBarProps) {
  if (kind === 'word') return null;
  const message = busy ? '处理中…' : !ready ? '正在载入…' : dirty ? '未保存' : editable ? status : '只读预览';
  return message && <div className="office-document-bar" data-office-kind={kind}>
    <span className="office-document-status" role="status">{message}</span>
  </div>;
}
