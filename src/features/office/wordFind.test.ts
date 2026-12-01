import { describe, expect, it } from 'vitest';
import type { WordBlock, WordDocument, WordParagraph } from './previewTypes';
import { WORD_FIND_QUERY_LIMIT, wordFindIndex, wordFindMatches } from './wordFind';

const paragraph = (...runs: WordParagraph['runs']): WordParagraph => ({runs,heading:0,before:0,after:0,left:0,right:0,
  firstLine:0,fixedLineHeight:false,keepNext:false,fontSize:14});
const layout = {width:816,height:1056,top:96,right:96,bottom:96,left:96};
const term = (text: string) => paragraph({text});
const table: WordBlock = {table:{columns:[120,140],rows:[{cells:[
  {span:1,paragraphs:[term('表格资料'),term('资料索引')]}, {span:1,paragraphs:[term('旧资料')]},
]}]}};
const document: WordDocument = {kind:'word',images:{},warnings:[],sections:[{layout,blocks:[
  {paragraph:paragraph({text:'正文资'},{text:'料资料'})},{pageBreak:'before'},table,
]},{layout,blocks:[{paragraph:term('远页资料')},{paragraph:paragraph({text:'分'},{lineBreak:true},{text:'隔'},{image:'0'},{text:'断'})}]}],
stories:{one:{blocks:[{paragraph:term('页眉资料')}]}},};

describe('Word document find', () => {
  it('counts adjacent formatted runs and repeated occurrences in one source paragraph',()=>{
    const result=wordFindMatches(wordFindIndex(document),'资料');
    expect(result.targets.slice(0,2)).toEqual([{section:0,block:0},{section:0,block:0}]);
    expect(result.limited).toBe(false);
  });

  it('keeps body and table occurrences in section, block, row, cell and paragraph order',()=>{
    expect(wordFindMatches(wordFindIndex(document),'资料').targets).toEqual([
      {section:0,block:0},{section:0,block:0},
      {section:0,block:2,table:{row:0,cell:0,paragraph:0}},
      {section:0,block:2,table:{row:0,cell:0,paragraph:1}},
      {section:0,block:2,table:{row:0,cell:1,paragraph:0}},
      {section:1,block:0},
    ]);
  });

  it('excludes stories and never combines body blocks, table cells, images or line breaks into matches',()=>{
    for (const query of ['页眉','资料表格','资料索引旧','分隔','隔断']) {
      expect(wordFindMatches(wordFindIndex(document),query).targets).toEqual([]);
    }
  });

  it('indexes displayed runs even when the edit baseline describes more or different text',()=>{
    const content={...document,sections:[{layout,blocks:[
      {paragraph:{...term('first part'),editText:'the entire other source paragraph'}},
      {paragraph:{...term('hidden run'),editText:''}},
    ]}]};
    const index=wordFindIndex(content);
    expect(wordFindMatches(index,'first part').targets).toEqual([{section:0,block:0}]);
    expect(wordFindMatches(index,'the entire').targets).toEqual([]);
    expect(wordFindMatches(index,'hidden run').targets).toEqual([]);
  });

  it('matches literal case-sensitive text with non-overlapping occurrences',()=>{
    const index=[{target:{section:0,block:0},text:'Aa aa aaa .+'}];
    expect(wordFindMatches(index,'aa').targets).toHaveLength(2);
    expect(wordFindMatches(index,'.+').targets).toHaveLength(1);
  });

  it('caps stored matches and distinguishes an exact cap from a larger result set',()=>{
    const entries=(size:number)=>[{target:{section:0,block:0},text:'字'.repeat(size)}];
    expect(wordFindMatches(entries(10000),'字').limited).toBe(false);
    const larger=wordFindMatches(entries(10001),'字');
    expect(larger.limited).toBe(true);
    expect(larger.targets).toHaveLength(10000);
  });

  it('does not search an empty query or accept oversized input through a programmatic path',()=>{
    const index=wordFindIndex(document);
    expect(wordFindMatches(index,'').targets).toHaveLength(0);
    expect(wordFindMatches(index,'a'.repeat(WORD_FIND_QUERY_LIMIT+1)).targets).toHaveLength(0);
  });
});
