import { memo, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { BeginOfficeEdit, PageLayout, WordBlock, WordDocument, WordParagraph } from './previewTypes';

const fonts = '"Microsoft YaHei", "Noto Sans CJK SC", sans-serif';

function Paragraph({ paragraph, images, onEdit, editing }: {
  paragraph: WordParagraph; images: WordDocument['images']; onEdit?: BeginOfficeEdit; editing?: number;
}) {
  const { align, before, after, left, right, firstLine, lineHeight, fixedLineHeight, fontSize } = paragraph;
  const Tag = (paragraph.heading ? 'h' + paragraph.heading : 'p') as 'p' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
  const index = paragraph.editIndex;
  const blank = index !== undefined && !paragraph.runs.some(run => run.text);
  const begin = onEdit && index !== undefined ? (element: HTMLElement) =>
    onEdit({ paragraph: index }, paragraph.runs.map(run => run.text ?? '').join(''), element) : undefined;
  return <Tag className="word-preview-paragraph" style={{ textAlign: align, paddingTop: before, paddingBottom: after,
    marginLeft: left, marginRight: right, textIndent: firstLine, lineHeight: fixedLineHeight && lineHeight ? lineHeight + 'px' : lineHeight,
    fontSize }} data-edit-paragraph={begin ? index : undefined} data-office-editing={begin && editing === index || undefined}
    tabIndex={begin ? 0 : undefined} title={begin ? '双击或按 Enter 编辑段落' : undefined} aria-keyshortcuts={begin ? 'Enter' : undefined}
    aria-label={begin && blank ? '空白段落' : undefined}
    onDoubleClick={begin ? event => begin(event.currentTarget) : undefined}
    onKeyDown={begin ? event => {
      if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
      event.preventDefault();
      begin(event.currentTarget);
    } : undefined}>
    {!blank && paragraph.runs.length ? paragraph.runs.map((run, index) => {
      if (run.lineBreak) return <br key={index}/>;
      if (run.image !== undefined) return <img key={index} src={images[run.image]} alt={run.alt ?? '文档图片'}
        style={{ width: run.width, aspectRatio: run.width && run.height ? run.width + ' / ' + run.height : undefined }}/>;
      const style = run.style;
      return <span key={index} style={style && {
        color: style.color, fontSize: style.fontSize, fontWeight: style.bold ? 700 : undefined,
        fontStyle: style.italic ? 'italic' : undefined, fontFamily: style.font ? '"' + style.font + '", ' + fonts : undefined,
        textDecoration: [style.underline && 'underline', style.strike && 'line-through'].filter(Boolean).join(' ') || undefined,
      }}>{run.text}</span>;
    }) : <br/>}
  </Tag>;
}

function Block({ block, images, onEdit, editing }: {
  block: WordBlock; images: WordDocument['images']; onEdit?: BeginOfficeEdit; editing?: number;
}) {
  if (block.paragraph) return <Paragraph paragraph={block.paragraph} images={images} onEdit={onEdit} editing={editing}/>;
  const table = block.table;
  if (!table) return null;
  const sum = table.columns.reduce((total, width) => total + width, 0);
  return <table className="word-preview-table" style={{
    width: table.percentage ? table.percentage + '%' : table.width,
    marginLeft: table.align ? 'auto' : undefined, marginRight: table.align === 'center' ? 'auto' : undefined,
  }}>
    {sum > 0 && <colgroup>{table.columns.map((width, index) =>
      <col key={index} style={{ width: width / sum * 100 + '%' }}/>)}</colgroup>}
    <tbody>{table.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.cells.map((cell, index) =>
      <td key={index} colSpan={cell.span} style={{ backgroundColor: cell.fill }}>
        {cell.paragraphs.map((paragraph, p) => <Paragraph key={p} paragraph={paragraph} images={images}/>)}
      </td>)}</tr>)}</tbody>
  </table>;
}

type Pages = { items: { section: number; blocks: number[] }[]; oversized: boolean };

function paginate(document: WordDocument, measurements: HTMLElement): Pages {
  const items: Pages['items'] = [];
  let oversized = false;
  document.sections.forEach(({ layout, blocks }, section) => {
    const limit = layout.height - layout.top - layout.bottom;
    const heights = Array.from(measurements.children[section].children,
      element => element.getBoundingClientRect().height);
    let page: number[] = [];
    let height = 0;
    const nextPage = () => {
      items.push({ section, blocks: page });
      page = [];
      height = 0;
    };
    blocks.forEach((block, index) => {
      if (block.pageBreak) {
        if (block.pageBreak === 'explicit' || page.length > 0) nextPage();
        return;
      }
      const blockHeight = heights[index];
      const keepNext = block.paragraph?.keepNext && blocks[index + 1] && !blocks[index + 1].pageBreak;
      const required = blockHeight + (keepNext ? heights[index + 1] : 0);
      if (page.length && height + (required <= limit ? required : blockHeight) > limit + .5) nextPage();
      page.push(index);
      height += blockHeight;
      oversized ||= blockHeight > limit + .5;
    });
    nextPage();
  });
  return { items, oversized };
}

function paperStyle(layout: PageLayout): CSSProperties {
  return { width: layout.width, minHeight: layout.height, padding: [layout.top, layout.right, layout.bottom, layout.left].map(px => px + 'px').join(' ') };
}

export const WordPreview = memo(function WordPreview({ document, onEdit, editing }: {
  document: WordDocument; onEdit?: BeginOfficeEdit; editing?: number;
}) {
  const ruler = useRef<HTMLDivElement>(null);
  const [pages, setPages] = useState<Pages | null>(null);

  useLayoutEffect(() => {
    const element = ruler.current;
    if (!element) return;
    const measure = () => setPages(paginate(document, element));
    measure();
    const observer = new ResizeObserver(measure);
    for (const section of element.children) observer.observe(section);
    element.addEventListener('load', measure, true);
    return () => {
      observer.disconnect();
      element.removeEventListener('load', measure, true);
    };
  }, [document]);

  return <div className="word-preview-scroll" tabIndex={0} aria-label="Word 页面">
    <div ref={ruler} className="word-preview-measure" aria-hidden="true">
      {document.sections.map(({ layout, blocks }, section) => <div key={section} style={{ width: layout.width - layout.left - layout.right }}>
        {blocks.map((block, index) => <div className="word-preview-block" key={index}><Block block={block} images={document.images}/></div>)}
      </div>)}
    </div>
    {pages?.oversized && <p className="office-preview-notice" role="status">超长段落或表格连续显示，页长可能超过原稿。</p>}
    <div className="word-preview-pages">
      {pages?.items.map(({ section, blocks }, index) => <article key={index} className="word-preview-page"
        style={paperStyle(document.sections[section].layout)} aria-label={'第 ' + (index + 1) + ' 页'}>
        {blocks.map(block => <div className="word-preview-block" key={block}>
          <Block block={document.sections[section].blocks[block]} images={document.images} onEdit={onEdit} editing={editing}/>
        </div>)}
      </article>)}
    </div>
  </div>;
});
