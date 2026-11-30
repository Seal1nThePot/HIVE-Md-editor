import { FileOutput, Save, X } from '../../shared/icons';
import './office-document-bar.css';

type OfficeDocumentBarProps = {
  kind: 'word' | 'cell';
  preview?: boolean;
  editable?: boolean;
  status: string;
  ready: boolean;
  busy: boolean;
  composing: boolean;
  dirty: boolean;
  canSave: boolean;
  viewMode: 'original' | 'styled';
  setViewMode: (mode: 'original' | 'styled') => void;
  save: () => void;
  saveAs: () => void;
  close: () => void;
};

export default function OfficeDocumentBar({ kind, preview, editable, status, ready, busy, composing, dirty, canSave, viewMode, setViewMode, save, saveAs, close }: OfficeDocumentBarProps) {
  const documentToolsDisabled = !ready || busy || composing;
  return <div className="office-document-bar" data-office-kind={kind} aria-label={`${kind === 'word' ? 'Word' : 'Excel'} 文档操作`}>
    <div className="office-document-files" role="group" aria-label="文件操作">
      {(!preview || editable) && <button type="button" onClick={save} disabled={!canSave}><Save size={14}/><span>保存</span></button>}
      {!preview && <button type="button" onClick={saveAs} disabled={documentToolsDisabled}><FileOutput size={14}/><span>另存为</span></button>}
      <button type="button" onClick={close} disabled={busy || composing}><X size={14}/><span>关闭</span></button>
    </div>
    <span className="office-document-status" role="status">{busy ? '处理中…' : !ready ? '正在载入…' : dirty ? '未保存' :
      preview ? editable ? status || '局部编辑' : '只读预览' : '已保存'}</span>
    {!preview && <div className="office-document-views" role="group" aria-label="文档视图">
      <button type="button" aria-pressed={viewMode === 'original'} disabled={documentToolsDisabled} onClick={() => setViewMode('original')}>原视图</button>
      <button type="button" aria-pressed={viewMode === 'styled'} disabled={documentToolsDisabled} onClick={() => setViewMode('styled')}>风格化</button>
    </div>}
  </div>;
}
