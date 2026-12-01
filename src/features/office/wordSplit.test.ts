import { describe, expect, it } from 'vitest';
import type { WordDocument, WordParagraph } from './previewTypes';
import { parseWordTransition, type WordParagraphTransition, type WordRequest } from './wordSession';
import { isWordSplitOffset, wordSplitCaretMatches } from './wordSplit';

const actionId='11111111-1111-4111-8111-111111111111';
const split: WordRequest = { kind:'splitParagraph',actionId,generation:1,args:{address:'p/0',offset:4} };
const forward: WordParagraphTransition = { actionId,fromGeneration:1,toGeneration:2,previousFocusAddress:'p/0',
  focusAddress:'p/1',insertedIndex:1,delta:1,previousCaret:4,caret:0 };
const reverse: WordParagraphTransition = { ...forward,fromGeneration:2,toGeneration:3,previousFocusAddress:'p/1',
  focusAddress:'p/0',delta:-1,previousCaret:0,caret:4 };

function document(...values:string[]): WordDocument {
  const layout={width:816,height:1056,top:96,right:96,bottom:96,left:96};
  const word=(editText:string,index:number):WordParagraph=>({editText,editAddress:'p/'+index,runs:[{text:editText}],heading:0,
    before:0,after:0,left:0,right:0,firstLine:0,fixedLineHeight:false,keepNext:false,fontSize:14});
  return {kind:'word',sections:[{layout,blocks:values.map((value,index)=>({paragraph:word(value,index)}))}],images:{},warnings:[]};
}

describe('Word paragraph splits',()=>{
  it('uses only internal grapheme boundaries in UTF-16',()=>{
    const text='中e\u0301👩‍🚀文';
    expect(Array.from({length:text.length+1},(_,index)=>index).filter(index=>isWordSplitOffset(text,index))).toEqual([1,3,8]);
    expect(isWordSplitOffset('甲\n乙',2)).toBe(true);
    expect(isWordSplitOffset('甲乙',1.5)).toBe(false);
  });

  it('accepts the exact forward split and its reverse caret transition',()=>{
    expect(parseWordTransition(JSON.stringify(forward),split,2)).toEqual(forward);
    expect(parseWordTransition(JSON.stringify(reverse),{kind:'undo',actionId,generation:2},3)).toEqual(reverse);
  });

  it.each([
    { previousCaret:undefined }, { caret:undefined }, { previousCaret:3 }, {caret:1}, { previousCaret:4.5 },
    { actionId:'wrong' }, { focusAddress:'p/0' }, { insertedIndex:0 },
  ])('rejects a malformed or unrelated caret map (%o)',changes=>{
    expect(parseWordTransition(JSON.stringify({...forward,...changes}),split,2)).toBeUndefined();
  });

  it('rejects unexpected split carets on ordinary insertion requests',()=>{
    expect(parseWordTransition(JSON.stringify(forward),{kind:'insertParagraph',actionId,generation:1,
      args:{address:'p/0',side:'after'}},2)).toBeUndefined();
  });

  it('confirms both paragraphs and the cut position from the applied text frames',()=>{
    const whole=document('左边文字右边文字'), separate=document('左边文字','右边文字');
    expect(wordSplitCaretMatches(forward,whole,separate)).toBe(true);
    expect(wordSplitCaretMatches(reverse,separate,whole)).toBe(true);
    expect(wordSplitCaretMatches({...reverse,caret:3},separate,whole)).toBe(false);
    expect(wordSplitCaretMatches(forward,whole,document('左边文字','其他文字'))).toBe(false);
  });

  it('recognizes a caret-free mapping only for the working frame containing a genuinely blank insertion',()=>{
    const plain={...forward,previousCaret:undefined,caret:undefined};
    expect(wordSplitCaretMatches(plain,document('原文'),document('原文',''))).toBe(true);
    expect(wordSplitCaretMatches(plain,document('原文字'),document('原文','字'))).toBe(false);
  });
});
