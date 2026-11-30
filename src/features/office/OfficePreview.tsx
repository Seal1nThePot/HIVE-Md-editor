import { ExcelPreview } from './ExcelPreview';
import { WordPreview } from './WordPreview';
import type { PreviewContent } from './previewTypes';
import './office-preview.css';

export function OfficePreview({ content }: { content: PreviewContent }) {
  return <>
    {content.warnings.length > 0 && <ul className="office-preview-notice" aria-label="Office 预览提示">
      {content.warnings.map(warning => <li key={warning}>{warning}</li>)}
    </ul>}
    {content.kind === 'word' ? <WordPreview document={content}/> : <ExcelPreview document={content}/>}
  </>;
}
