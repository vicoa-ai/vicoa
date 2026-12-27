import { describe, expect, it } from 'vitest';
import { thumbnailSize } from '@/components/chat-attachments';

describe('thumbnailSize', () => {
  it('fits a picture in the box in proportion, by whichever side is over', () => {
    expect(thumbnailSize(1200, 750)).toEqual({ width: 240, height: 150 });
    expect(thumbnailSize(1280, 1707)).toEqual({ width: 150, height: 200 });
    expect(thumbnailSize(1600, 500)).toEqual({ width: 240, height: 75 });
  });

  it('leaves a small picture at its own size', () => {
    expect(thumbnailSize(32, 32)).toEqual({ width: 32, height: 32 });
  });

  it('keeps a sliver visible', () => {
    expect(thumbnailSize(10, 8000)).toEqual({ width: 1, height: 200 });
  });

  it('is null when the size is not known', () => {
    expect(thumbnailSize(undefined, undefined)).toBeNull();
    expect(thumbnailSize(0, 100)).toBeNull();
  });
});
