import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { Principal } from '@/lib/principals';
import { PrincipalAvatar } from './principal-avatar';

const draw = (principal: Principal, plain = false) =>
  renderToStaticMarkup(<PrincipalAvatar principal={principal} plain={plain} />);

describe('PrincipalAvatar', () => {
  const picture = { avatarImageUri: '/avatar', updatedAt: null };

  it.each([
    ['drawn character', {}, false],
    ['drawn character without a disc', {}, true],
    ['uploaded image', picture, false],
    ['uploaded image without a disc', picture, true],
  ])('draws an agent as a rounded square: %s', (_, look, plain) => {
    const html = draw({ type: 'agent', id: 'a-1', name: 'Scout', ...look }, plain);
    expect(html).toContain('rounded-[28%]');
    expect(html).not.toContain('rounded-full');
  });

  it.each(['user', 'team'] as const)('draws a %s as a circle', (type) => {
    for (const look of [{}, picture]) {
      const html = draw({ type, id: 'p-1', name: 'Mei', ...look });
      expect(html).toContain('rounded-full');
      expect(html).not.toContain('rounded-[28%]');
    }
  });
});
