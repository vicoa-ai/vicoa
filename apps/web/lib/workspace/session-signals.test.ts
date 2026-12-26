import { describe, expect, it, vi } from 'vitest';
import { leaveWorkspacesIn, onWorkspaceFolderGone } from './session-signals';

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
