import { describe, expect, it } from 'vitest';
import { cssTimeMs } from './layout-motion';

describe('cssTimeMs', () => {
  it('reads a token as written and as the build rewrites it', () => {
    expect(cssTimeMs('320ms')).toBe(320);
    expect(cssTimeMs(' .32s')).toBe(320);
    expect(cssTimeMs('1ms')).toBe(1);
  });

  it('is no time at all when the token is missing', () => {
    expect(cssTimeMs('')).toBe(0);
  });
});
