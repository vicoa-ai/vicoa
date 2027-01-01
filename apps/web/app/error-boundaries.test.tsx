import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The boundaries are called as plain functions to read the element tree they
// return, so their one hook (the PostHog report) must not need a renderer.
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useEffect: () => {},
}));
vi.mock('posthog-js', () => ({ default: { capture: vi.fn() } }));
vi.mock('@/components/dashboard/page-header-lead', () => ({ OpenSidebarButton: () => null }));

import GlobalError from './global-error';
import DashboardError from './dashboard/error';
import MarketingError from './(marketing)/error';

type BoundaryProps = { error: Error & { digest?: string }; reset: () => void };
type Boundary = (props: BoundaryProps) => ReactNode;

function textOf(children: ReactNode): string {
  if (typeof children === 'string') return children;
  if (Array.isArray(children)) return children.map(textOf).join('');
  return '';
}

function findReloadClick(node: ReactNode): (() => void) | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findReloadClick(child);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const props = (node as ReactElement<{ children?: ReactNode; onClick?: () => void }>).props;
  if (typeof props.onClick === 'function' && textOf(props.children).trim() === 'Reload') {
    return props.onClick;
  }
  return findReloadClick(props.children ?? null);
}

function clickReload(boundary: Boundary, error: Error) {
  const reset = vi.fn();
  const reload = vi.fn();
  const click = findReloadClick(boundary({ error, reset }));
  expect(click).toBeTypeOf('function');
  vi.stubGlobal('window', { location: { reload, pathname: '/dashboard' } });
  click!();
  return { reset, reload };
}

function chunkLoadError(): Error {
  const error = new Error('Loading chunk 549 failed.\n(missing: https://vicoa.ai/_next/static/chunks/549-0d1f.js)');
  error.name = 'ChunkLoadError';
  return error;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each([
  ['global', GlobalError as Boundary],
  ['dashboard', DashboardError as Boundary],
  ['marketing', MarketingError as Boundary],
])('the %s error screen', (_name, boundary) => {
  it('loads the page again when a chunk failed to load', () => {
    const { reset, reload } = clickReload(boundary, chunkLoadError());
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reset).not.toHaveBeenCalled();
  });

  it('renders the segment again for any other error', () => {
    const { reset, reload } = clickReload(boundary, new Error('boom'));
    expect(reset).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });
});
