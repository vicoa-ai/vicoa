import { describe, expect, it } from 'vitest';
import { workspaceWidth } from './width';

describe('workspaceWidth', () => {
  it('folds below 900px and goes to a count below 640px', () => {
    expect(workspaceWidth(1440)).toBe('wide');
    expect(workspaceWidth(900)).toBe('wide');
    expect(workspaceWidth(899)).toBe('narrow');
    expect(workspaceWidth(640)).toBe('narrow');
    expect(workspaceWidth(639)).toBe('phone');
    expect(workspaceWidth(375)).toBe('phone');
  });
});
