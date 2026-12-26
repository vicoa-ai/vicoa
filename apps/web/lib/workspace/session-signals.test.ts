import { describe, expect, it, vi } from 'vitest';
import { leaveWorkspacesIn, onOpenUrlRequest, onWorkspaceFolderGone, requestOpenUrl } from './session-signals';

describe('leaveWorkspacesIn', () => {
  it('reaches a workspace in the deleted folder only, while it is open', () => {
    const inside = vi.fn();
    const outside = vi.fn();
    const close = onWorkspaceFolderGone('mac:/code/fix/app', inside);
    onWorkspaceFolderGone('mac:/code/app', outside);

    leaveWorkspacesIn({ machineId: 'mac', path: '/code/fix/app' }, '/next');
    expect(inside.mock.calls).toEqual([['/next']]);
    expect(outside).not.toHaveBeenCalled();

    close();
    leaveWorkspacesIn({ machineId: 'mac', path: '/code/fix/app' }, '/next');
    expect(inside).toHaveBeenCalledTimes(1);
  });
});

describe('requestOpenUrl', () => {
  it('says whether a workspace took the address, so the caller can open it elsewhere', () => {
    expect(requestOpenUrl('http://localhost:3000/')).toBe(false);

    const refuses = onOpenUrlRequest(() => false);
    expect(requestOpenUrl('http://localhost:3000/')).toBe(false);
    refuses();

    const open = vi.fn(() => true);
    const stop = onOpenUrlRequest(open);
    expect(requestOpenUrl('http://localhost:3000/')).toBe(true);
    expect(open.mock.calls).toEqual([['http://localhost:3000/']]);
    stop();
    expect(requestOpenUrl('http://localhost:3000/')).toBe(false);
  });
});
