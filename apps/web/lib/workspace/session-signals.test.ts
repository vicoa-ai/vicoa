import { describe, expect, it, vi } from 'vitest';
import { defaultLayout } from './layout';
import {
  arrived,
  arriveInPlaceOf,
  arrivesInPlaceOf,
  arrivesWithPanel,
  arriveWithPanel,
  leaveWorkspacesIn,
  onOpenUrlRequest,
  onWorkspaceFolderGone,
  requestOpenUrl,
} from './session-signals';

describe('arriveWithPanel', () => {
  it('hands the panel to the session it was started beside, once', () => {
    const panel = defaultLayout('page');
    arriveWithPanel('s1', panel);
    expect(arrivesWithPanel('s2')).toBeNull();
    expect(arrivesWithPanel('s1')).toBe(panel);
    arrived();
    expect(arrivesWithPanel('s1')).toBeNull();
  });
});

describe('arriveInPlaceOf', () => {
  it('names the chat a new one took the place of, once', () => {
    arriveInPlaceOf('new', 'old');
    expect(arrivesInPlaceOf('other')).toBeNull();
    expect(arrivesInPlaceOf('new')).toBe('old');
    arrived();
    expect(arrivesInPlaceOf('new')).toBeNull();
  });
});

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
