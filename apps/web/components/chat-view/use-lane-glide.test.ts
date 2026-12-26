import { describe, expect, it } from 'vitest';
import { SUMMARY_CHAT_LANE } from '@/lib/session-summary';
import { laneOffset } from './use-lane-glide';

const FULL = { left: 0, right: 0 };

describe('laneOffset', () => {
  it('starts the chat where its middle was before the card took its column', () => {
    expect(laneOffset('center', FULL, SUMMARY_CHAT_LANE)).toBe(156);
    expect(laneOffset(undefined, FULL, SUMMARY_CHAT_LANE)).toBe(156);
  });

  it('comes back by the same way', () => {
    expect(laneOffset('center', SUMMARY_CHAT_LANE, FULL)).toBe(-156);
  });

  it('holds the find bar to the right edge and the prompt rail to the left', () => {
    expect(laneOffset('end', FULL, SUMMARY_CHAT_LANE)).toBe(336);
    expect(laneOffset('start', FULL, SUMMARY_CHAT_LANE)).toBe(-24);
  });
});
