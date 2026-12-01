import { describe, expect, it } from 'vitest';
import type { PageLayout, WordSectionStories } from './previewTypes';
import { wordPageStorySlot, wordStoryAt, wordStoryBand, wordStoryImages } from './wordPageStories';

const options: WordSectionStories = { titlePage:true, evenAndOddPages:true, headerDistance:32, footerDistance:40 };
const layout: PageLayout = { width:600, height:800, top:90, right:60, bottom:100, left:45 };
const page = { number:4, first:false, oversized:false, parityKnown:true };

describe('Word read-only page stories', () => {
  it('gives each section’s first page precedence over even or odd pages', () => {
    expect(wordPageStorySlot(options,{...page,first:true})).toBe('first');
    expect(wordPageStorySlot(options,page)).toBe('even');
    expect(wordPageStorySlot(options,{...page,number:5})).toBe('default');
  });

  it('uses the ordinary story when both variant switches are off', () => {
    expect(wordPageStorySlot({...options,titlePage:false,evenAndOddPages:false},
      {...page,first:true,oversized:true,parityKnown:false})).toBe('default');
  });

  it('does not guess a slot in a backend-marked unreliable section', () => {
    expect(wordPageStorySlot({...options,pageVariantsReliable:false},page)).toBeUndefined();
  });

  it('leaves special slots blank for an oversized page or when earlier pages could shift parity', () => {
    expect(wordPageStorySlot(options,{...page,first:true,oversized:true})).toBeUndefined();
    expect(wordPageStorySlot(options,{...page,parityKnown:false})).toBeUndefined();
    expect(wordPageStorySlot(options,{...page,first:true,parityKnown:false})).toBe('first');
  });

  it('looks up only the chosen internal identifier, keeping explicit empty parts and missing slots distinct', () => {
    const empty = {blocks:[]};
    expect(wordStoryAt({empty},'empty')).toBe(empty);
    expect(wordStoryAt({empty},'missing')).toBeUndefined();
    expect(wordStoryAt({empty},'constructor')).toBeUndefined();
  });

  it('keeps both story bands inside their own margins at the declared position', () => {
    expect(wordStoryBand(layout,'header',32)).toEqual({top:32,left:45,right:60,maxHeight:58});
    expect(wordStoryBand(layout,'footer',40)).toEqual({bottom:40,left:45,right:60,maxHeight:60});
    expect(wordStoryBand(layout,'header',90)).toBeUndefined();
    expect(wordStoryBand(layout,'footer',Infinity)).toBeUndefined();
  });

  it('does not load non-raster or external image payloads from a story', () => {
    expect(wordStoryImages({ good:'data:image/png;base64,AA==', link:'https://example.invalid/pixel',
      vector:'data:image/svg+xml;base64,AA==' })).toEqual({good:'data:image/png;base64,AA=='});
  });
});
