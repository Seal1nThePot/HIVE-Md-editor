import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import type { WordEditorModel, WordSelection } from './wordEditorTypes';

export function wordInputIsComposing(event: KeyboardEvent, composing: boolean) {
  return composing || event.nativeEvent.isComposing || event.keyCode === 229;
}

export function wordSelection(element: HTMLElement): WordSelection | undefined {
  const selection = element.ownerDocument.getSelection();
  if (!selection?.rangeCount) return;
  return offsetsIn(element, selection.getRangeAt(0));
}

function offsetsIn(element: HTMLElement, range: AbstractRange): WordSelection | undefined {
  if (!element.contains(range.startContainer) || !element.contains(range.endContainer)) return;
  const prefix = element.ownerDocument.createRange();
  prefix.selectNodeContents(element);
  prefix.setEnd(range.startContainer, range.startOffset);
  const start = prefix.toString().length;
  prefix.setEnd(range.endContainer, range.endOffset);
  return { start, end: prefix.toString().length };
}

export function selectWordText(element: HTMLElement, offsets?: WordSelection) {
  const document = element.ownerDocument;
  const range = document.createRange();
  range.selectNodeContents(element);
  if (offsets) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let offset = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const end = offset + (node.textContent?.length ?? 0);
      if (offsets.start >= offset && offsets.start <= end) range.setStart(node, offsets.start - offset);
      if (offsets.end <= end) {
        range.setEnd(node, Math.max(0, offsets.end - offset));
        break;
      }
      offset = end;
    }
  }
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

export function WordInlineEditor({ editor, children }: { editor: WordEditorModel; children: ReactNode }) {
  const element = useRef<HTMLSpanElement>(null);
  const composing = useRef(false);
  const original = useRef(children);
  const initialSelection = useRef(editor.draft?.selection);
  const inputRange = useRef<WordSelection | undefined>(undefined);
  const inserting = useRef(false);

  useLayoutEffect(() => {
    const field = element.current;
    if (!field) return;
    field.focus({ preventScroll: true });
    selectWordText(field, initialSelection.current);
    const beforeInput = (event: InputEvent) => {
      if (inserting.current) return;
      if (event.inputType === 'insertParagraph' || event.inputType === 'insertLineBreak') {
        if (!event.isComposing) event.preventDefault();
        return;
      }
      if (inputRange.current && composing.current) return;
      const range = event.getTargetRanges()[0];
      inputRange.current = range ? offsetsIn(field, range) : undefined;
    };
    field.addEventListener('beforeinput', beforeInput);
    return () => field.removeEventListener('beforeinput', beforeInput);
  }, []);

  const locked = editor.busy || editor.retryPending;
  function insert(field: HTMLSpanElement, value: string) {
    if (locked) return;
    const range = wordSelection(field);
    const owner = field.ownerDocument;
    const lines = value.split('\n');
    inserting.current = true;
    try {
      lines.forEach((line, index) => {
        if (index > 0) {
          // A final placeholder makes Chromium insert one literal LF even at the end of the paragraph.
          if (field.lastChild?.nodeName !== 'BR') field.append(owner.createElement('br'));
          owner.execCommand('insertLineBreak');
        }
        if (line) owner.execCommand('insertText', false, line);
      });
    } finally { inserting.current = false; }
    editor.change(field.textContent ?? '', range);
    inputRange.current = undefined;
  }
  return <span ref={element} className="word-inline-editor" role="textbox" aria-label="段落文本"
    aria-keyshortcuts="Enter Shift+Enter Escape" aria-multiline="true" aria-readonly={locked || undefined} tabIndex={0}
    contentEditable={locked ? false : 'plaintext-only'} suppressContentEditableWarning
    onCompositionStart={() => { composing.current = true; editor.compose(true); }}
    onCompositionEnd={event => {
      composing.current = false;
      editor.compose(false, event.currentTarget.textContent ?? '', inputRange.current);
      inputRange.current = undefined;
    }}
    onInput={event => {
      if (!inserting.current && !composing.current && !(event.nativeEvent as InputEvent).isComposing) {
        editor.change(event.currentTarget.textContent ?? '', inputRange.current);
        inputRange.current = undefined;
      }
    }}
    onKeyDown={event => {
      if (wordInputIsComposing(event, composing.current || editor.composing)) return;
      if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) {
          if (event.shiftKey) insert(event.currentTarget, '\n');
          else void editor.apply();
        }
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        editor.cancel();
      }
    }}
    onPaste={event => {
      const text = event.clipboardData.getData('text/plain');
      if (!/[\r\n\t]/.test(text)) return;
      event.preventDefault();
      if (!composing.current && !editor.composing) insert(event.currentTarget, text.replace(/\r\n?/g, '\n').replace(/\t+/g, ' '));
    }}
    onDrop={event => event.preventDefault()}>{original.current}<br aria-hidden="true"/></span>;
}
