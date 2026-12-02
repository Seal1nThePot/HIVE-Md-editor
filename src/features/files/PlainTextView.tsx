import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Search, X } from '../../shared/icons';
import { usePanelDocument } from '../../shared/panelDocument';
import { useShortcutPreferences } from '../settings/ShortcutPreferences';
import { matchesShortcut, shortcutLabel } from '../settings/shortcuts';
import type { PlainTextDocument, PlainTextReadMode, LocalPlainText } from './plainTextDocument';
import { measurePlainTextMatch, plainTextMatches, revealPlainTextMatch } from './plainTextFind';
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
  findRequest?: number;
  onRead: (encoding: PlainTextReadMode) => void;
  onSaveCopy: () => void;
  onEdit: (value: string) => void;
  onFocus: () => void;
};

type FindCursor = { draft: string; revision: number; index: number };
type FindDisplay = ReturnType<typeof revealPlainTextMatch> & { cursor: FindCursor; scrollLeft: number; scrollTop: number; width: number; height: number };

export default function PlainTextView({ model, ownerId, label, findRequest, onRead, onSaveCopy, onEdit, onFocus }: PlainTextViewProps) {
  const { content, busy, error, notice, request, dirty, draft, revision } = model;
  const ownerDocument = usePanelDocument();
  const { bindings } = useShortcutPreferences();
  const findId = useId();
  const root = useRef<HTMLElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const composing = useRef(false);
  const [findOpen, setFindOpen] = useState(false);
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState<FindCursor>();
  const [display, setDisplay] = useState<FindDisplay>();
  const matches = useMemo(() => plainTextMatches(draft, findOpen ? query : ''), [draft, findOpen, query]);
  const index = cursor?.draft === draft && cursor.revision === revision && matches.length ? cursor.index : -1;
  const current = index >= 0 && display?.cursor === cursor ? display : undefined;
  const status = busy === 'read' ? '正在读取…' : busy ? '正在保存…' : dirty ?
    notice === '已保存' ? '已更新磁盘，仍有未保存的修改' : [notice, '有未保存的修改'].filter(Boolean).join(' · ') : notice;
  const findStatus = !query ? '输入要查找的文字' : !matches.length ? '没有匹配项' : index < 0 ?
    `${matches.length.toLocaleString()} 处匹配` : `${(index + 1).toLocaleString()} / ${matches.length.toLocaleString()}`;

  function openFind() {
    if (composing.current) return;
    if (findInput.current) {
      findInput.current.focus({ preventScroll: true });
      findInput.current.select();
      return;
    }
    const focused = root.current?.ownerDocument.activeElement as HTMLElement | null;
    returnFocus.current = root.current?.contains(focused) ? focused : null;
    setFindOpen(true);
  }

  function closeFind() {
    if (composing.current) return;
    setFindOpen(false);
    setInput('');
    setQuery('');
    setCursor(undefined);
    const prior = returnFocus.current;
    returnFocus.current = null;
    if (root.current?.contains(root.current.ownerDocument.activeElement)) {
      (prior && root.current.contains(prior) ? prior : textarea.current)?.focus({ preventScroll: true });
    }
  }

  function changeQuery(value: string) {
    if (value === query) return;
    setQuery(value);
    setCursor(value ? { draft, revision, index: 0 } : undefined);
  }

  function moveMatch(direction: -1 | 1) {
    if (composing.current || !matches.length) return;
    const next = index < 0 ? (direction === 1 ? 0 : matches.length - 1) : (index + direction + matches.length) % matches.length;
    setCursor({ draft, revision, index: next });
  }

  useLayoutEffect(() => {
    if (findRequest !== undefined) openFind();
  }, [findRequest]);

  useLayoutEffect(() => {
    if (findOpen) findInput.current?.focus({ preventScroll: true });
  }, [findOpen]);

  useLayoutEffect(() => {
    const body = textarea.current;
    if (!body || !cursor || index < 0) {
      setDisplay(undefined);
      return;
    }
    const start = matches[index];
    const end = start + query.length;
    let revealed = false;
    const position = () => {
      if (!body.clientWidth || !body.clientHeight) return;
      const rects = measurePlainTextMatch(body, start, end);
      if (!revealed) body.setSelectionRange(start, end);
      const geometry = revealed ? { rects, visible: true } : revealPlainTextMatch(body, rects);
      revealed = geometry.visible;
      setDisplay({ ...geometry, cursor, scrollLeft: body.scrollLeft, scrollTop: body.scrollTop, width: body.clientWidth, height: body.clientHeight });
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(body);
    return () => observer.disconnect();
  }, [cursor, index, matches, ownerDocument, query]);

  return <section ref={root} className="plain-text-view" aria-label="TXT 文档" onFocus={onFocus}
    onCompositionStart={() => { composing.current = true; }}
    onCompositionEnd={() => { composing.current = false; }}
    onKeyDown={event => {
      if (!findOpen || event.defaultPrevented || composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
      const bareKey = !event.ctrlKey && !event.metaKey && !event.altKey;
      const close = bareKey && !event.shiftKey && event.key === 'Escape';
      const inputEnter = bareKey && event.key === 'Enter' && event.target === findInput.current;
      const previous = matchesShortcut(bindings, 'findPrevious', event.nativeEvent);
      if (!close && !inputEnter && !previous && !matchesShortcut(bindings, 'findNext', event.nativeEvent)) return;
      event.preventDefault();
      event.stopPropagation();
      if (close) closeFind();
      else moveMatch(previous || inputEnter && event.shiftKey ? -1 : 1);
    }}>
    <div className="plain-text-heading" role="toolbar" aria-label={label+' · TXT 文档操作'} data-document-toolbar={ownerId} data-toolbar-format="txt">
      {content && <button type="button" onClick={onSaveCopy} disabled={!!busy}>另存副本</button>}
      {content && <button type="button" aria-expanded={findOpen} aria-controls={findOpen ? findId : undefined}
        title={`在此 TXT 中查找（${shortcutLabel(bindings, 'find')}）`} onClick={findOpen ? closeFind : openFind}><Search size={14}/>查找</button>}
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
    {findOpen && <div id={findId} className="plain-text-find" role="search" aria-label="TXT 文内查找">
      <input ref={findInput} type="text" aria-label="查找 TXT 正文" placeholder="查找正文" value={input} maxLength={2000}
        onChange={event => {
          setInput(event.currentTarget.value);
          if (!composing.current && !(event.nativeEvent as InputEvent).isComposing) changeQuery(event.currentTarget.value);
        }}
        onCompositionEnd={event => {
          setInput(event.currentTarget.value);
          changeQuery(event.currentTarget.value);
        }}/>
      <button type="button" aria-label="上一处匹配" title="上一处（Shift+Enter）" disabled={!matches.length} onClick={() => moveMatch(-1)}><ArrowUp size={14}/></button>
      <button type="button" aria-label="下一处匹配" title="下一处（Enter）" disabled={!matches.length} onClick={() => moveMatch(1)}><ArrowDown size={14}/></button>
      <output role="status">{findStatus}{current && !current.visible && ' · 匹配位置超出正文显示范围'}</output>
      <button type="button" aria-label="关闭 TXT 查找" title="关闭（Esc）" onClick={closeFind}><X size={14}/></button>
    </div>}
    {error && <div className="plain-text-state">
      <p role="alert">{error}</p>
      <button type="button" onClick={() => onRead(request)} disabled={!!busy}>重新读取</button>
    </div>}
    {content && <div className="plain-text-body">
      <textarea ref={textarea} key={revision} className="plain-text-content" aria-label="TXT 正文" value={draft}
        onChange={event => { setCursor(undefined); onEdit(event.target.value); }}
        onScroll={event => {
          const { scrollLeft, scrollTop } = event.currentTarget;
          setDisplay(previous => previous && (previous.scrollLeft !== scrollLeft || previous.scrollTop !== scrollTop) ? { ...previous, scrollLeft, scrollTop } : previous);
        }} readOnly={busy === 'read'} wrap="off" spellCheck={false} />
      {current?.visible && <div className="plain-text-find-match" aria-hidden="true" style={{ width: current.width, height: current.height }}>
        {current.rects.map((rect, i) => <i key={i} style={{ left: rect.left - current.scrollLeft, top: rect.top - current.scrollTop,
          width: Math.max(1, rect.right - rect.left), height: rect.bottom - rect.top }}/>) }
      </div>}
    </div>}
  </section>;
}
