import type { CSSProperties } from 'react';
import type { PageLayout, WordSectionStories, WordStory, WordStoryRegion, WordStorySlot } from './previewTypes';

type PageKind = { number: number; first: boolean; oversized: boolean; parityKnown: boolean };

export function wordPageStorySlot(section: WordSectionStories, page: PageKind): WordStorySlot | undefined {
  if (section.pageVariantsReliable === false) return;
  if (section.titlePage && page.first) return page.oversized ? undefined : 'first';
  if (!section.evenAndOddPages) return 'default';
  if (!page.parityKnown || page.oversized) return;
  return page.number % 2 === 0 ? 'even' : 'default';
}

export function wordStoryBand(layout: PageLayout, region: WordStoryRegion, distance: number): CSSProperties | undefined {
  const edge = region === 'header' ? 'top' : 'bottom';
  const margin = layout[edge];
  if (!Number.isFinite(distance) || !Number.isFinite(margin)) return;
  const offset = Math.max(0, distance);
  if (offset >= margin) return;
  return { [edge]: offset, left: layout.left, right: layout.right, maxHeight: margin - offset };
}

export function wordStoryAt(stories: Record<string, WordStory> | undefined, id: string | undefined) {
  return id && stories && Object.hasOwn(stories, id) ? stories[id] : undefined;
}

export function wordStoryImages(images: WordStory['images']): Record<string, string> {
  return Object.fromEntries(Object.entries(images ?? {}).filter(([, source]) =>
    /^data:image\/(?:png|jpeg|gif);base64,/.test(source)));
}
