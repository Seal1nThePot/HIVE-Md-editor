import { useRef, useState, type RefObject } from 'react';
import { ArrowDown, ArrowUp, X } from '../../shared/icons';
import { WORD_FIND_QUERY_LIMIT } from './wordFind';
import { wordInputIsComposing } from './WordInlineEditor';

export function WordFindBar({ id, input, query, count, active, limited, composing, onQuery, move, close }: {
  id:string; input:RefObject<HTMLInputElement | null>; query:string; count:number; active:number; limited:boolean;
  composing:RefObject<boolean>; onQuery:(value:string)=>void; move:(direction:-1|1)=>void; close:()=>void;
}) {
  const [text,setText] = useState('');
  const status = !query ? '输入要查找的文字' : !count ? '没有匹配项' : `${active+1} / ${count}${limited ? '+' : ''}`;
  return <div id={id} className="word-find-bar" role="search" aria-label="Word 文内查找" onKeyDown={event => {
    if (wordInputIsComposing(event,composing.current)) return;
    if (event.key==='Escape' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    if (event.target===input.current && event.key==='Enter' && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      event.stopPropagation();
      move(event.shiftKey ? -1 : 1);
    }
  }}>
    <input ref={input} aria-label="查找 Word 正文和表格" placeholder="查找正文和表格" maxLength={WORD_FIND_QUERY_LIMIT}
      value={text} onChange={event => {
        setText(event.currentTarget.value);
        if (!composing.current) onQuery(event.currentTarget.value);
      }} onCompositionStart={() => { composing.current=true; }} onCompositionEnd={event => {
        composing.current=false;
        setText(event.currentTarget.value);
        onQuery(event.currentTarget.value);
      }}/>
    <button type="button" aria-label="上一处匹配" title="上一处（Shift+Enter）" disabled={!count} onClick={() => move(-1)}>
      <ArrowUp size={14}/>
    </button>
    <button type="button" aria-label="下一处匹配" title="下一处（Enter）" disabled={!count} onClick={() => move(1)}>
      <ArrowDown size={14}/>
    </button>
    <output role="status" title={limited ? '可浏览前 10,000 处匹配' : undefined}>{status}</output>
    <button type="button" aria-label="关闭 Word 查找" title="关闭（Esc）" onClick={close}><X size={14}/></button>
  </div>;
}
