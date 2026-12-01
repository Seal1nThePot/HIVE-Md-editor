import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { usePanelActivity } from '../../shared/panelActivity';
import { usePanelDocument } from '../../shared/panelDocument';
import { useShortcutPreferences } from '../settings/ShortcutPreferences';
import { matchesShortcut, shortcutLabel } from '../settings/shortcuts';
import type { PageLayout, WordBlock, WordDocument, WordParagraph, WordSection, WordStory, WordStoryRegion, WordStorySlot } from './previewTypes';
import { selectWordText, WordInlineEditor, wordInputIsComposing, wordSelection } from './WordInlineEditor';
import { WordToolbar } from './WordToolbar';
import { WordFindBar } from './WordFindBar';
import type { WordEditorModel, WordFocusUpdate, WordSelection } from './wordEditorTypes';
import type { WordParagraphSide } from './wordSession';
import { wordPageStorySlot, wordStoryAt, wordStoryBand, wordStoryImages } from './wordPageStories';
import { wordFindIndex, wordFindMatches, type WordFindTarget } from './wordFind';
import { isWordSplitOffset } from './wordSplit';

const fonts = '"Microsoft YaHei", "Noto Sans CJK SC", sans-serif';

type WordParagraphActions = {
  editor: WordEditorModel;
  selected?: string;
  resume?: {address:string; offset:number};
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

function Paragraph({ paragraph, images, actions, findCurrent }: {
  paragraph: WordParagraph; images: WordDocument['images']; actions?: WordParagraphActions; findCurrent?: boolean;
}) {
  const { align, before, after, left, right, firstLine, lineHeight, fixedLineHeight, fontSize } = paragraph;
  const Tag = (paragraph.heading ? 'h' + paragraph.heading : 'p') as 'p' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
  const address = paragraph.editAddress;
  const blank = address !== undefined && paragraph.editText === '';
  const editable = actions && address !== undefined && paragraph.editText !== undefined ? actions : undefined;
  const editing = !!editable?.editor.draft && editable.editor.draft.address === address;
  const begin = editable && !editing ? (selection?: WordSelection) => editable.begin(paragraph, selection) : undefined;
  const children = !blank && paragraph.runs.length ? paragraph.runs.map((run, index) => {
      if (run.lineBreak) return address === undefined ? <br key={index}/> : <span key={index}>{'\n'}</span>;
      if (run.image !== undefined) return Object.hasOwn(images, run.image) ?
        <img key={index} src={images[run.image]} alt={run.alt ?? '文档图片'}
          style={{ width: run.width, aspectRatio: run.width && run.height ? run.width + ' / ' + run.height : undefined }}/> : null;
      const style = run.style;
      return <span key={index} style={style && {
        color: style.color, fontSize: style.fontSize, fontWeight: style.bold ? 700 : undefined,
        fontStyle: style.italic ? 'italic' : undefined, fontFamily: style.font ? '"' + style.font + '", ' + fonts : undefined,
        textDecoration: [style.underline && 'underline', style.strike && 'line-through'].filter(Boolean).join(' ') || undefined,
      }}>{run.text}</span>;
  }) : null;
  return <Tag className="word-preview-paragraph" style={{ textAlign: align, paddingTop: before, paddingBottom: after,
    marginLeft: left, marginRight: right, textIndent: firstLine, lineHeight: fixedLineHeight && lineHeight ? lineHeight + 'px' : lineHeight,
    fontSize }} data-edit-paragraph={editable ? address : undefined} data-office-editing={editing || undefined}
    data-word-selected={editable && editable.selected === address || undefined}
    data-word-find-current={findCurrent || undefined}
    tabIndex={begin ? 0 : undefined} title={begin ? '双击或按 Enter 编辑段落' : actions && paragraph.readOnlyReason && readOnlyText[paragraph.readOnlyReason]}
    aria-keyshortcuts={begin ? 'Enter' : undefined}
    aria-label={begin && blank ? '空白段落' : undefined}
    onFocus={begin ? () => editable?.select(paragraph) : undefined}
    onPointerUp={begin ? event => editable?.select(paragraph, event.currentTarget) : undefined}
    onDoubleClick={begin ? event => begin(wordSelection(event.currentTarget)) : undefined}
    onKeyDown={begin ? event => {
      if (event.key !== 'Enter' || event.repeat || wordInputIsComposing(event, !!editable?.editor.composing)) return;
      event.preventDefault();
      const resume = editable?.resume;
      begin(resume && resume.address===address ? {start:resume.offset,end:resume.offset} : undefined);
    } : undefined}>
    {editing ? <WordInlineEditor editor={editable.editor}>{children}</WordInlineEditor> :
      <>{children}{(!children || paragraph.editText?.endsWith('\n')) && <br aria-hidden="true"/>}</>}
  </Tag>;
}

function Block({ block, images, actions, find }: {
  block: WordBlock; images: WordDocument['images']; actions?: WordParagraphActions; find?: WordFindTarget;
}) {
  if (block.paragraph) return <Paragraph paragraph={block.paragraph} images={images} actions={actions} findCurrent={!!find}/>;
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
        {cell.paragraphs.map((paragraph, p) => <Paragraph key={p} paragraph={paragraph} images={images} actions={actions}
          findCurrent={find?.table?.row===rowIndex && find.table.cell===index && find.table.paragraph===p}/>)}
      </td>)}</tr>)}</tbody>
  </table>;
}

type Page = { section: number; blocks: number[]; first: boolean; oversized: boolean; parityKnown: boolean };
type Pages = { items: Page[]; oversized: boolean };
type FindCursor = {source:WordDocument; query:string; index:number; ownerEpoch:number};

function paginate(document: WordDocument, measurements: HTMLElement): Pages {
  const items: Pages['items'] = [];
  let oversized = false;
  document.sections.forEach(({ layout, blocks }, section) => {
    const limit = layout.height - layout.top - layout.bottom;
    const heights = Array.from(measurements.children[section].children,
      element => element.getBoundingClientRect().height);
    let page: number[] = [];
    let height = 0;
    let first = true;
    let pageOversized = false;
    const nextPage = () => {
      items.push({ section, blocks: page, first, oversized: pageOversized, parityKnown: !oversized });
      oversized ||= pageOversized;
      first = false;
      pageOversized = false;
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
      pageOversized ||= blockHeight > limit + .5;
    });
    nextPage();
  });
  return { items, oversized };
}

function paperStyle(layout: PageLayout): CSSProperties {
  return { width: layout.width, minHeight: layout.height, padding: [layout.top, layout.right, layout.bottom, layout.left].map(px => px + 'px').join(' ') };
}

const regions: WordStoryRegion[] = ['header', 'footer'];

function pageStories(section: WordSection, slot: WordStorySlot | undefined, stories: WordDocument['stories']) {
  if (!slot || !section.stories) return [];
  const options = section.stories;
  return regions.flatMap(region => {
    const story = wordStoryAt(stories, options[region]?.[slot]);
    const distance = region === 'header' ? options.headerDistance : options.footerDistance;
    const style = wordStoryBand(section.layout, region, distance);
    return story?.blocks.length && style ? [{ region, story, style }] : [];
  });
}

function StoryBand({ region, story, slot, style }: {
  region: WordStoryRegion; story: WordStory; slot: WordStorySlot; style: CSSProperties;
}) {
  const images = useMemo(() => wordStoryImages(story.images), [story.images]);
  return <div className="word-preview-story" data-word-story-region={region} data-word-story-slot={slot} style={style}
    role="group" aria-label={region === 'header' ? '页眉，只读' : '页脚，只读'}>
    {story.blocks.map((block, index) => <div className="word-preview-block" key={index}><Block block={block} images={images}/></div>)}
  </div>;
}

function useVisibleStoryPages(scroll: { readonly current: HTMLElement | null }, owner: Document, pages: Pages | undefined,
  enabled: boolean) {
  const [near, setNear] = useState<ReadonlySet<number> | null>(() => new Set());
  useLayoutEffect(() => {
    const container = scroll.current;
    const Observer = owner.defaultView?.IntersectionObserver;
    if (!enabled || !pages || !container) return;
    if (!Observer) { setNear(null); return; }
    const observer = new Observer(entries => {
      setNear(previous => {
        const next = new Set(previous);
        for (const entry of entries) {
          const page = Number(entry.target.getAttribute('data-word-story-page'));
          if (entry.isIntersecting) next.add(page);
          else next.delete(page);
        }
        return next;
      });
    }, { root: container, rootMargin: '900px 0px' });
    container.querySelectorAll('[data-word-story-page]').forEach(page => observer.observe(page));
    return () => observer.disconnect();
  }, [enabled, owner, pages, scroll]);
  return near;
}

export function WordPreview({ document, editor }: {
  document: WordDocument; editor: WordEditorModel;
}) {
  const root = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const visible = usePanelActivity();
  const ownerDocument = usePanelDocument();
  const { bindings } = useShortcutPreferences();
  const [measured, setMeasured] = useState<{ source: WordDocument; pages: Pages }>();
  const pages = measured?.source === document ? measured.pages : undefined;
  const storySlots = useMemo(() => pages?.items.map(({ section, ...page }, index) => {
    const stories = document.sections[section]?.stories;
    return stories && wordPageStorySlot(stories, { ...page, number: index + 1 });
  }), [document, pages]);
  const uncertainStories = pages?.oversized && pages.items.some((page, index) => {
    const story = document.sections[page.section]?.stories;
    return story && story.pageVariantsReliable !== false && (story.header || story.footer) && !storySlots?.[index];
  });
  const storyPagesInView = useVisibleStoryPages(scroll, ownerDocument, pages, visible && !!document.stories);
  const [zoom, setZoom] = useState(100);
  const [selected, setSelected] = useState<WordParagraph>();
  const currentSelection = useRef<{ paragraph: WordParagraph; offsets?: WordSelection } | undefined>(undefined);
  const splitResume = useRef<{paragraph:WordParagraph; offset:number} | undefined>(undefined);
  const [splitOffset,setSplitOffset] = useState<number>();
  const lastDraft = useRef<{address: string; ownerEpoch: number} | undefined>(undefined);
  const handledFocus = useRef<WordFocusUpdate | undefined>(undefined);
  const ownerEpoch = useRef(0);
  const findId = useId();
  const findInput = useRef<HTMLInputElement>(null);
  const findComposing = useRef(false);
  const findReturnFocus = useRef<{ element:HTMLElement; range?:Range } | null>(null);
  const handledFind = useRef<FindCursor>(undefined);
  const [findOpen,setFindOpen] = useState(false);
  const [findQuery,setFindQuery] = useState('');
  const [findCursor,setFindCursor] = useState<FindCursor>();
  const findEntries = useMemo(() => findOpen ? wordFindIndex(document) : [],[document,findOpen]);
  const found = useMemo(() => wordFindMatches(findEntries,findQuery),[findEntries,findQuery]);
  const foundIndex = findCursor?.source===document && findCursor.query===findQuery ? findCursor.index : 0;
  const findTarget = found.targets[foundIndex];
  const focusIntent = useRef<{sessionId: string; generation: number; ownerEpoch: number} | undefined>(undefined);
  const latestEditor = useRef(editor);
  latestEditor.current = editor;
  const addresses = useMemo(() => editableParagraphs(document), [document]);
  const hasInsertion = useMemo(() => [...addresses.values()].some(paragraph => !!paragraph.paragraphInsertion), [addresses]);
  const measureBlocks = useMemo(() => document.sections.map(({ layout, blocks }, section) =>
    <div key={section} style={{ width: layout.width - layout.left - layout.right }}>
      {blocks.map((block, index) => <div className="word-preview-block" key={index}><Block block={block} images={document.images}/></div>)}
    </div>), [document]);

  function select(paragraph: WordParagraph, element?: HTMLElement) {
    if (editor.needsResync || awaitingFocus()) return;
    splitResume.current = undefined;
    currentSelection.current = { paragraph, offsets: element ? wordSelection(element) : undefined };
    setSelected(paragraph);
  }

  function awaitingFocus() { return !!editor.focusUpdate && editor.focusUpdate !== handledFocus.current; }

  function clearSelection() {
    currentSelection.current = undefined;
    splitResume.current = undefined;
    setSelected(undefined);
  }

  function begin(paragraph: WordParagraph, offsets?: WordSelection) {
    const { editAddress: address, editText } = paragraph;
    if (address === undefined || editText === undefined || editor.busy || editor.composing || editor.retryPending ||
      editor.needsResync || awaitingFocus()) return;
    splitResume.current = undefined;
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
    const focused = scroll.current?.ownerDocument.activeElement?.closest<HTMLElement>('[data-edit-paragraph]');
    const address = focused && scroll.current?.contains(focused) ? focused.dataset.editParagraph : selected?.paragraph.editAddress;
    const paragraph = address === undefined ? undefined : addresses.get(address);
    if (paragraph) begin(paragraph, paragraph === selected?.paragraph ? selected.offsets : undefined);
  }

  function currentParagraph() {
    const address = !editor.needsResync && !awaitingFocus() ? selected?.editAddress : undefined;
    return address === undefined ? undefined : addresses.get(address);
  }

  function insertSelected(side: WordParagraphSide) {
    const paragraph = currentParagraph();
    const address = paragraph?.editAddress;
    if (!address || paragraph.paragraphInsertion?.[side] !== true) return;
    void withFocus(() => editor.insertParagraph({sessionId:editor.sessionId, generation:editor.generation, address, side}));
  }

  function readSplitOffset() {
    const draft = editor.draft;
    if (!visible || !draft || editor.busy || editor.retryPending || editor.needsResync || editor.composing ||
      addresses.get(draft.address)?.canSplit!==true) return;
    const inline = selectedParagraph(draft.address)?.querySelector<HTMLElement>('.word-inline-editor');
    const owner = inline?.ownerDocument;
    const active = owner?.activeElement;
    const control = root.current?.querySelector('[data-word-retain-caret]');
    if (!inline || inline.textContent!==draft.original || (active!==inline && active!==control)) return;
    const selection = owner?.getSelection();
    if (selection?.rangeCount!==1 || !selection.isCollapsed) return;
    const offset = wordSelection(inline)?.start;
    if (offset!==undefined && isWordSplitOffset(draft.original,offset)) return offset;
  }

  function splitSelected() {
    const offset = readSplitOffset();
    const address = editor.draft?.address;
    if (offset===undefined || !address) return;
    void withFocus(() => editor.splitParagraph({sessionId:editor.sessionId,generation:editor.generation,address,offset}));
  }

  function withFocus(action: () => Promise<boolean>) {
    focusIntent.current = {sessionId:editor.sessionId, generation:editor.generation + 1, ownerEpoch:ownerEpoch.current};
    return action();
  }

  function canRestoreFocus(epoch: number) {
    const element = root.current;
    const owner = element?.ownerDocument;
    const focused = owner?.activeElement;
    return visible && epoch === ownerEpoch.current && !!owner && (focused === owner.body || !!element?.contains(focused ?? null));
  }

  function openFind() {
    if (!visible || editor.composing || findComposing.current) return;
    if (findOpen) {
      findInput.current?.focus({preventScroll:true});
      findInput.current?.select();
      return;
    }
    const owner = root.current;
    const focused = owner?.ownerDocument.activeElement as HTMLElement | null;
    if (focused && owner?.contains(focused)) {
      const selection = owner.ownerDocument.getSelection();
      const selected = focused.isContentEditable && selection?.rangeCount ? selection.getRangeAt(0) : undefined;
      findReturnFocus.current = {element:focused,range:selected && focused.contains(selected.commonAncestorContainer) ?
        selected.cloneRange() : undefined};
    }
    setFindOpen(true);
  }

  function closeFind() {
    if (findComposing.current || editor.composing) return;
    setFindOpen(false);
    setFindQuery('');
    setFindCursor(undefined);
    const owner = root.current;
    const prior = findReturnFocus.current;
    findReturnFocus.current = null;
    if (visible && owner?.contains(owner.ownerDocument.activeElement)) {
      if (prior && owner.contains(prior.element)) {
        prior.element.focus({preventScroll:true});
        if (prior.range && prior.element.contains(prior.range.commonAncestorContainer)) {
          const selection = owner.ownerDocument.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(prior.range);
        }
      } else owner.querySelector<HTMLElement>('.word-toolbar [aria-expanded]')?.focus({preventScroll:true});
    }
  }

  function chooseFind(query: string, index: number) {
    setFindCursor({source:document,query,index,ownerEpoch:ownerEpoch.current});
  }

  function changeFindQuery(query: string) {
    if (query===findQuery) return;
    setFindQuery(query);
    chooseFind(query,0);
  }

  function moveFind(direction: -1 | 1) {
    const count = found.targets.length;
    if (!count || editor.composing || findComposing.current) return;
    chooseFind(findQuery,(foundIndex+direction+count)%count);
  }

  function documentShortcut(event: KeyboardEvent) {
    if (event.defaultPrevented || !visible || wordInputIsComposing(event, editor.composing || findComposing.current)) return;
    if (matchesShortcut(bindings,'find',event.nativeEvent)) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) openFind();
      return;
    }
    const previous = findOpen && matchesShortcut(bindings,'findPrevious',event.nativeEvent);
    if (previous || findOpen && matchesShortcut(bindings,'findNext',event.nativeEvent)) {
      event.preventDefault();
      event.stopPropagation();
      moveFind(previous ? -1 : 1);
      return;
    }
    if (!(event.target as HTMLElement).closest('.word-find-bar')) historyShortcut(event);
  }

  function refocusParagraph(address: string, epoch: number) {
    const owner = root.current?.ownerDocument;
    const paragraph = selectedParagraph(address);
    if (paragraph && owner && owner.activeElement === owner.body && canRestoreFocus(epoch)) {
      paragraph.focus({ preventScroll: true });
      paragraph.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function historyShortcut(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    if (event.defaultPrevented || wordInputIsComposing(event, editor.composing) || target.closest('.word-inline-editor, select')) return;
    if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !editor.draft) {
      if (!currentSelection.current) return;
      event.preventDefault();
      clearSelection();
      if (target.closest('[data-edit-paragraph]')) scroll.current?.focus({preventScroll:true});
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    const undo = key === 'z' && !event.shiftKey;
    const redo = key === 'y' || key === 'z' && event.shiftKey;
    if (!editor.editable || (!undo && !redo)) return;
    event.preventDefault();
    event.stopPropagation();
    if (editor.busy || editor.retryPending || editor.needsResync || editor.draft || event.repeat) return;
    if ((undo && editor.canUndo) || (redo && editor.canRedo)) {
      const address = target.closest<HTMLElement>('[data-edit-paragraph]')?.dataset.editParagraph;
      const { sessionId, generation } = editor;
      const epoch = ownerEpoch.current;
      void withFocus(undo ? editor.undo : editor.redo).then(applied => {
        if (applied && address !== undefined) scroll.current?.ownerDocument.defaultView?.requestAnimationFrame(() => {
          const model = latestEditor.current;
          if (model.sessionId === sessionId && model.generation === generation + 1 && model.focusUpdate?.generation !== model.generation)
            refocusParagraph(address, epoch);
        });
      });
    }
  }

  useLayoutEffect(() => {
    const changedOwner = () => { ownerEpoch.current++; };
    const interaction = (event: Event) => {
      if (!root.current?.contains(event.target as Node | null)) changedOwner();
    };
    const window = ownerDocument.defaultView;
    ownerDocument.addEventListener('pointerdown', interaction, true);
    ownerDocument.addEventListener('focusin', interaction, true);
    window?.addEventListener('blur', changedOwner);
    return () => {
      changedOwner();
      ownerDocument.removeEventListener('pointerdown', interaction, true);
      ownerDocument.removeEventListener('focusin', interaction, true);
      window?.removeEventListener('blur', changedOwner);
    };
  }, [ownerDocument, visible]);

  useLayoutEffect(() => {
    const sync = () => setSplitOffset(readSplitOffset());
    sync();
    const surface = root.current;
    const view = ownerDocument.defaultView;
    const blur = () => setSplitOffset(undefined);
    if (!editor.draft || !visible || editor.busy || editor.retryPending || editor.needsResync) return;
    ownerDocument.addEventListener('selectionchange',sync);
    ownerDocument.addEventListener('focusin',sync,true);
    surface?.addEventListener('input',sync,true);
    view?.addEventListener('blur',blur);
    view?.addEventListener('focus',sync);
    return () => {
      ownerDocument.removeEventListener('selectionchange',sync);
      ownerDocument.removeEventListener('focusin',sync,true);
      surface?.removeEventListener('input',sync,true);
      view?.removeEventListener('blur',blur);
      view?.removeEventListener('focus',sync);
    };
  }, [addresses, editor.busy, editor.composing, editor.draft, editor.needsResync, editor.retryPending, ownerDocument, pages, visible]);

  useLayoutEffect(() => {
    const element = ruler.current;
    if (!element) return;
    const measure = () => setMeasured({source:document, pages:paginate(document, element)});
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
    if (findOpen && visible) findInput.current?.focus({preventScroll:true});
  }, [findOpen]);

  useLayoutEffect(() => {
    const viewport = scroll.current;
    if (!viewport || !findCursor || !findTarget || !pages || !findOpen || handledFind.current===findCursor ||
      findCursor.source!==document || findCursor.query!==findQuery || !canRestoreFocus(findCursor.ownerEpoch)) return;
    const page = viewport.querySelector('[data-word-find-page]');
    if (!page) return;
    const reveal = () => {
      if (!canRestoreFocus(findCursor.ownerEpoch)) return false;
      const paragraph = page.querySelector('[data-word-find-current]');
      if (!paragraph) return false;
      paragraph.scrollIntoView({block:'center',inline:'nearest'});
      handledFind.current = findCursor;
      return true;
    };
    if (reveal()) return;
    page.scrollIntoView({block:'start',inline:'nearest'});
    const Observer = ownerDocument.defaultView?.MutationObserver;
    if (!Observer) return;
    const observer = new Observer(() => { if (reveal()) observer.disconnect(); });
    observer.observe(page,{subtree:true,childList:true,attributes:true,attributeFilter:['data-word-find-current']});
    return () => observer.disconnect();
  }, [document, findCursor, findOpen, findQuery, findTarget, ownerDocument, pages, visible]);

  useLayoutEffect(() => {
    const update = editor.focusUpdate;
    if (!update || handledFocus.current === update || update.sessionId !== editor.sessionId || update.generation !== editor.generation) return;
    if (update.address && !pages) return;
    handledFocus.current = update;
    lastDraft.current = undefined;
    const container = scroll.current;
    const focused = container?.ownerDocument.activeElement;
    const intent = focusIntent.current;
    focusIntent.current = undefined;
    const ownsFocus = !!intent && intent.sessionId === update.sessionId && (!update.address || intent.generation === update.generation) &&
      canRestoreFocus(intent.ownerEpoch);
    const paragraph = update.address ? addresses.get(update.address) : undefined;
    const element = update.address ? selectedParagraph(update.address) : null;
    if (!paragraph || !element) {
      clearSelection();
      if (ownsFocus && !editor.draft && focused?.closest('[data-edit-paragraph]')) container?.focus({preventScroll:true});
      return;
    }
    const caret = update.caret===undefined ? undefined : {start:update.caret,end:update.caret};
    if (ownsFocus) {
      element.focus({preventScroll:true});
      element.scrollIntoView({block:'nearest', inline:'nearest'});
      if (caret) selectWordText(element,caret);
    }
    currentSelection.current = {paragraph,offsets:caret};
    splitResume.current = ownsFocus && update.caret!==undefined ? {paragraph,offset:update.caret} : undefined;
    setSelected(paragraph);
  }, [addresses, editor.draft, editor.focusUpdate, editor.generation, editor.sessionId, pages, visible]);

  useLayoutEffect(() => {
    if (editor.draft) {
      if (lastDraft.current?.address !== editor.draft.address)
        lastDraft.current = {address:editor.draft.address, ownerEpoch:ownerEpoch.current};
    } else if (pages && lastDraft.current) {
      refocusParagraph(lastDraft.current.address, lastDraft.current.ownerEpoch);
      lastDraft.current = undefined;
    }
  }, [editor.draft, pages]);

  const paragraph = currentParagraph();
  const resumed = splitResume.current;
  const resume = resumed && resumed.paragraph===paragraph && paragraph?.editAddress ?
    {address:paragraph.editAddress,offset:resumed.offset} : undefined;
  const actions = editor.editable ? { editor, selected: paragraph?.editAddress, resume, select, begin } : undefined;
  const insertion = paragraph ? paragraph.paragraphInsertion : hasInsertion ? {before:false, after:false} : undefined;
  return <div ref={root} className="word-document" onKeyDown={documentShortcut}>
    <WordToolbar editor={editor} hasSelection={!!paragraph} insertion={insertion} begin={beginSelected}
      insert={insertSelected} history={direction => void withFocus(direction === 'undo' ? editor.undo : editor.redo)}
      retry={() => void withFocus(editor.retry)} zoom={zoom} setZoom={setZoom}
      find={{visible:findOpen,id:findId,shortcut:shortcutLabel(bindings,'find'),toggle:findOpen ? closeFind : openFind}}
      split={{enabled:splitOffset!==undefined,run:splitSelected}}/>
    {findOpen && <WordFindBar id={findId} input={findInput} query={findQuery} count={found.targets.length} active={foundIndex} limited={found.limited}
      composing={findComposing} onQuery={changeFindQuery} move={moveFind} close={closeFind}/>}
    {editor.error && <p className="office-error" role="alert">{editor.error}</p>}
    {document.warnings.length > 0 && <ul className="office-preview-notice" aria-label="Office 预览提示">
      {document.warnings.map(warning => <li key={warning}>{warning}</li>)}
    </ul>}
    <div className="word-preview-scroll" ref={scroll} tabIndex={0} aria-label="Word 页面" onPointerDown={event => {
      if (!(event.target as HTMLElement).closest('[data-edit-paragraph]')) clearSelection();
    }}>
      <div ref={ruler} className="word-preview-measure" aria-hidden="true">{measureBlocks}</div>
      {pages?.oversized && <p className="office-preview-notice" role="status">超长段落或表格连续显示，页长可能超过原稿。</p>}
      {uncertainStories && <p className="office-preview-notice" role="status">正文分页超长，相关首页或奇偶页的页眉页脚留空。</p>}
      <div className="word-preview-pages" style={{ zoom: zoom / 100 }}>
        {pages?.items.map(({ section, blocks }, index) => {
          const source = document.sections[section];
          if (!source) return null;
          const slot = storySlots?.[index];
          const bands = pageStories(source, slot, document.stories);
          const showStories = visible && slot && (!storyPagesInView || storyPagesInView.has(index));
          const foundBlock = findTarget?.section===section ? findTarget.block : undefined;
          return <article key={index} className="word-preview-page" style={paperStyle(source.layout)} aria-label={'第 ' + (index + 1) + ' 页'}
            data-word-find-page={foundBlock!==undefined && blocks.includes(foundBlock) || undefined}
            data-word-story-page={bands.length ? index : undefined}>
            {showStories && bands.filter(band => band.region === 'header').map(band => <StoryBand key={band.region} {...band} slot={slot}/>)}
            {blocks.map(block => source.blocks[block] && <div className="word-preview-block" key={block}>
              <Block block={source.blocks[block]} images={document.images} actions={actions} find={block===foundBlock ? findTarget : undefined}/>
            </div>)}
            {showStories && bands.filter(band => band.region === 'footer').map(band => <StoryBand key={band.region} {...band} slot={slot}/>)}
          </article>;
        })}
      </div>
    </div>
  </div>;
}
