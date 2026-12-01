import type { PreviewContent } from './previewTypes';
import type { WordParagraphTransition } from './wordSession';

const graphemes = new Intl.Segmenter(undefined, {granularity:'grapheme'});

export function isWordSplitOffset(text:string, offset:number) {
  return Number.isSafeInteger(offset) && offset>0 && offset<text.length &&
    graphemes.segment(text).containing(offset)?.index===offset;
}

export function wordBodyParagraph(content: PreviewContent, address: string) {
  if (content.kind==='word') {
    for (const {blocks} of content.sections) {
      const found = blocks.find(block => block.paragraph?.editAddress===address)?.paragraph;
      if (found) return found;
    }
  }
}

export function wordSplitCaretMatches(transition: WordParagraphTransition, before: PreviewContent, after: PreviewContent) {
  const forward = transition.delta===1;
  const split = forward ? after : before;
  if (transition.caret===undefined) return wordBodyParagraph(split,`p/${transition.insertedIndex}`)?.editText==='';
  const leftAddress = forward ? transition.previousFocusAddress : transition.focusAddress;
  const rightAddress = forward ? transition.focusAddress : transition.previousFocusAddress;
  const whole = wordBodyParagraph(forward ? before : after,leftAddress)?.editText;
  const left = wordBodyParagraph(split,leftAddress)?.editText;
  const right = wordBodyParagraph(split,rightAddress)?.editText;
  const offset = forward ? transition.previousCaret : transition.caret;
  return whole!==undefined && !!left && !!right && whole===left+right && left.length===offset && isWordSplitOffset(whole,left.length);
}
