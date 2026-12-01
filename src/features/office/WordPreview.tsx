import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import type { PageLayout, WordBlock, WordDocument, WordParagraph } from './previewTypes';
import { WordInlineEditor, wordInputIsComposing, wordSelection } from './WordInlineEditor';
import { WordToolbar } from './WordToolbar';
import type { WordEditorModel, WordSelection } from './wordEditorTypes';

const fonts = '"Microsoft YaHei", "Noto Sans CJK SC", sans-serif';

type WordParagraphActions = {
  editor: WordEditorModel;
  selected?: string;
  select: (paragraph: WordParagraph, element?: HTMLElement) => void;
  begin: (paragraph: WordParagraph, selection?: WordSelection) => void;
};

const readOnlyText = {
  document: '此文档以只读模式打开', field: '字段内容只读', link: '链接所在段落只读',
  revision: '修订内容只读', protected: '受保护的段落只读', structure: '此段落结构暂不支持编辑',
};

function editableParagraphs(document: WordDocument) {
  const addresses = new Map<string, WordParagraph>();
  for (const { blocks } of document.sections) {
    for (const { paragraph, table } of blocks) {
      if (paragraph?.editAddress !== undefined) addresses.set(paragraph.editAddress, paragraph);
      for (const row of table?.rows ?? []) {
        for (const cell of row.cells) {
          for (const paragraph of cell.paragraphs) {
            if (paragraph.editAddress !== undefined) addresses.set(paragraph.editAddress, paragraph);
          }
        }
      }
    }
  }
  return addresses;
}

function Paragraph({ paragraph, images, actions }: {
  paragraph: WordParagraph; images: WordDocument['images']; actions?: WordParagraphActions;
}) {
  const { align, before, after, left, right, firstLine, lineHeight, fixedLineHeight, fontSize } = paragraph;
  const Tag = (paragraph.heading ? 'h' + paragraph.heading : 'p') as 'p' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
  const address = paragraph.editAddress;
  const blank = address !== undefined && !paragraph.runs.some(run => run.text);
  const editable = actions && address !== undefined && paragraph.editText !== undefined ? actions : undefined;
  const editing = !!editable?.editor.draft && editable.editor.draft.address === address;
  const begin = editable && !editing ? (selection?: WordSelection) => editable.begin(paragraph, selection) : undefined;
  const children = !blank && paragraph.runs.length ? paragraph.runs.map((run, index) => {
      if (run.lineBreak) return <br key={index}/>;
      if (run.image !== undefined) return <img key={index} src={images[run.image]} alt={run.alt ?? '文档图片'}
        style={{ width: run.width, aspectRatio: run.width && run.height ? run.width + ' / ' + run.height : undefined }}/>;
      const style = run.style;
      return <span key={index} style={style && {
        color: style.color, fontSize: style.fontSize, fontWeight: style.bold ? 700 : undefined,
        fontStyle: style.italic ? 'italic' : undefined, fontFamily: style.font ? '"' + style.font + '", ' + fonts : undefined,
        textDecoration: [style.underline && 'underline', style.strike && 'line-through'].filter(Boolean).join(' ') || undefined,
      }}>{run.text}</span>;
  }) : <br/>;
  return <Tag className="word-preview-paragraph" style={{ textAlign: align, paddingTop: before, paddingBottom: after,
    marginLeft: left, marginRight: right, textIndent: firstLine, lineHeight: fixedLineHeight && lineHeight ? lineHeight + 'px' : lineHeight,
    fontSize }} data-edit-paragraph={editable ? address : undefined} data-office-editing={editing || undefined}
    data-word-selected={editable && editable.selected === address || undefined}
    tabIndex={begin ? 0 : undefined} title={begin ? '双击或按 Enter 编辑段落' : actions && paragraph.readOnlyReason && readOnlyText[paragraph.readOnlyReason]}
    aria-keyshortcuts={begin ? 'Enter' : undefined}
    aria-label={begin && blank ? '空白段落' : undefined}
    onFocus={begin ? () => editable?.select(paragraph) : undefined}
    onPointerUp={begin ? event => editable?.select(paragraph, event.currentTarget) : undefined}
    onDoubleClick={begin ? event => begin(wordSelection(event.currentTarget)) : undefined}
    onKeyDown={begin ? event => {
      if (event.key !== 'Enter' || event.repeat || wordInputIsComposing(event, !!editable?.editor.composing)) return;
      event.preventDefault();
      begin();
    } : undefined}>
    {editing ? <WordInlineEditor editor={editable.editor}>{children}</WordInlineEditor> : children}
  </Tag>;
}

function Block({ block, images, actions }: {
  block: WordBlock; images: WordDocument['images']; actions?: WordParagraphActions;
}) {
  if (block.paragraph) return <Paragraph paragraph={block.paragraph} images={images} actions={actions}/>;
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
        {cell.paragraphs.map((paragraph, p) => <Paragraph key={p} paragraph={paragraph} images={images} actions={actions}/>)}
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

export function WordPreview({ document, editor }: {
  document: WordDocument; editor: WordEditorModel;
}) {
  const ruler = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [pagination, setPagination] = useState<{ content: WordDocument; pages: Pages }>();
  const pages = pagination?.content === document ? pagination.pages : undefined;
  const [zoom, setZoom] = useState(100);
  const [selected, setSelected] = useState<WordParagraph>();
  const currentSelection = useRef<{ paragraph: WordParagraph; offsets?: WordSelection } | undefined>(undefined);
  const lastDraft = useRef<string | undefined>(undefined);
  const addresses = useMemo(() => editableParagraphs(document), [document]);
  const measureBlocks = useMemo(() => document.sections.map(({ layout, blocks }, section) =>
    <div key={section} style={{ width: layout.width - layout.left - layout.right }}>
      {blocks.map((block, index) => <div className="word-preview-block" key={index}><Block block={block} images={document.images}/></div>)}
    </div>), [document]);

  function select(paragraph: WordParagraph, element?: HTMLElement) {
    currentSelection.current = { paragraph, offsets: element ? wordSelection(element) : undefined };
    setSelected(paragraph);
  }

  function begin(paragraph: WordParagraph, offsets?: WordSelection) {
    const { editAddress: address, editText } = paragraph;
    if (address === undefined || editText === undefined || editor.busy || editor.composing || editor.retryPending) return;
    if (editor.draft) {
      if (editor.draft.address === address) return;
      void editor.apply().then(applied => {
        if (applied) editor.begin(address, editText, offsets);
      });
    } else editor.begin(address, editText, offsets);
    currentSelection.current = { paragraph, offsets };
    setSelected(paragraph);
  }

  function selectedParagraph(address: string) {
    return scroll.current?.querySelector<HTMLElement>(`[data-edit-paragraph="${CSS.escape(address)}"]`);
  }

  function beginSelected() {
    const selected = currentSelection.current;
    if (selected?.paragraph.editAddress === undefined) return;
    const paragraph = addresses.get(selected.paragraph.editAddress);
    if (paragraph) begin(paragraph, paragraph === selected.paragraph ? selected.offsets : undefined);
  }

  function historyShortcut(event: KeyboardEvent) {
    if (event.defaultPrevented || wordInputIsComposing(event, editor.composing) || !(event.ctrlKey || event.metaKey) || event.altKey ||
      (event.target as HTMLElement).closest('.word-inline-editor, select')) return;
    const key = event.key.toLowerCase();
    const undo = key === 'z' && !event.shiftKey;
    const redo = key === 'y' || key === 'z' && event.shiftKey;
    if (!editor.editable || (!undo && !redo)) return;
    event.preventDefault();
    event.stopPropagation();
    if (editor.busy || editor.retryPending || editor.draft || event.repeat) return;
    if (undo && editor.canUndo) void editor.undo();
    if (redo && editor.canRedo) void editor.redo();
  }

  useLayoutEffect(() => {
    const element = ruler.current;
    if (!element) return;
    const measure = () => setPagination({ content: document, pages: paginate(document, element) });
    measure();
    const observer = new ResizeObserver(measure);
    for (const section of element.children) observer.observe(section);
    element.addEventListener('load', measure, true);
    return () => {
      observer.disconnect();
      element.removeEventListener('load', measure, true);
    };
  }, [document]);

  useLayoutEffect(() => {
    if (editor.draft) {
      lastDraft.current = editor.draft.address;
    } else if (pages && lastDraft.current !== undefined) {
      const paragraph = selectedParagraph(lastDraft.current);
      lastDraft.current = undefined;
      const owner = scroll.current?.ownerDocument;
      if (paragraph && owner?.activeElement === owner?.body) {
        paragraph.focus({ preventScroll: true });
        paragraph.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
  }, [editor.draft, pages]);

  const actions = editor.editable ? { editor, selected: selected?.editAddress, select, begin } : undefined;
  return <div className="word-document" onKeyDown={historyShortcut}>
    <WordToolbar editor={editor} hasSelection={selected?.editAddress !== undefined && addresses.has(selected.editAddress)}
      begin={beginSelected} zoom={zoom} setZoom={setZoom}/>
    {editor.error && <p className="office-error" role="alert">{editor.error}</p>}
    {document.warnings.length > 0 && <ul className="office-preview-notice" aria-label="Office 预览提示">
      {document.warnings.map(warning => <li key={warning}>{warning}</li>)}
    </ul>}
    <div className="word-preview-scroll" ref={scroll} tabIndex={0} aria-label="Word 页面">
      <div ref={ruler} className="word-preview-measure" aria-hidden="true">{measureBlocks}</div>
      {pages?.oversized && <p className="office-preview-notice" role="status">超长段落或表格连续显示，页长可能超过原稿。</p>}
      <div className="word-preview-pages" style={{ zoom: zoom / 100 }}>
        {pages?.items.map(({ section, blocks }, index) => <article key={index} className="word-preview-page"
          style={paperStyle(document.sections[section].layout)} aria-label={'第 ' + (index + 1) + ' 页'}>
          {blocks.map(block => <div className="word-preview-block" key={block}>
            <Block block={document.sections[section].blocks[block]} images={document.images} actions={actions}/>
          </div>)}
        </article>)}
      </div>
    </div>
  </div>;
}
