import type { WordDocument, WordParagraph } from './previewTypes';

export const WORD_FIND_QUERY_LIMIT = 256;
const WORD_FIND_MATCH_LIMIT = 10_000;

export type WordFindTarget = {
  section: number;
  block: number;
  table?: { row:number; cell:number; paragraph:number };
};

type WordTextTarget = { target:WordFindTarget; text:string };

export function wordFindIndex(document: WordDocument): WordTextTarget[] {
  const entries: WordTextTarget[] = [];
  function add(target: WordFindTarget, paragraph: WordParagraph) {
    if (paragraph.editText === '') return;
    const text = paragraph.runs.map(run => run.lineBreak || run.image !== undefined ? '\n' : run.text ?? '').join('');
    if (text) entries.push({target,text});
  }
  document.sections.forEach(({blocks},section) => blocks.forEach(({paragraph,table},block) => {
    if (paragraph) add({section,block},paragraph);
    table?.rows.forEach(({cells},row) => cells.forEach(({paragraphs},cell) => paragraphs.forEach((item,paragraph) => {
      add({section,block,table:{row,cell,paragraph}},item);
    })));
  }));
  return entries;
}

export function wordFindMatches(entries: WordTextTarget[], query: string) {
  const targets: WordFindTarget[] = [];
  if (!query || query.length > WORD_FIND_QUERY_LIMIT) return {targets,limited:false};
  for (const {target,text} of entries) {
    for (let index=text.indexOf(query);index>=0;index=text.indexOf(query,index+query.length)) {
      if (targets.length===WORD_FIND_MATCH_LIMIT) return {targets,limited:true};
      targets.push(target);
    }
  }
  return {targets,limited:false};
}
