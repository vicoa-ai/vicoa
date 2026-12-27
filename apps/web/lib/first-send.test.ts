import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  importNow: vi.fn(),
  postInstanceMessage: vi.fn(),
  getInstanceDetail: vi.fn(),
  resumeSession: vi.fn(),
  recordReferences: vi.fn(),
  uploadAttachment: vi.fn(),
  saveDraftForUnopenedChat: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock('@/lib/session-import-queue', () => ({ importNow: mocks.importNow }));
vi.mock('@/lib/agent-instance-api', () => ({
  postInstanceMessage: mocks.postInstanceMessage,
  getInstanceDetail: mocks.getInstanceDetail,
}));
vi.mock('@/lib/session-resume', () => ({
  resumeSession: mocks.resumeSession,
  isWithinResumeGrace: () => true,
}));
vi.mock('@/lib/backend-api', () => ({ getBackendAPI: () => ({ recordReferences: mocks.recordReferences }) }));
vi.mock('@/lib/attachment-upload', () => ({ uploadAttachment: mocks.uploadAttachment }));
vi.mock('@/lib/message-draft', () => ({ saveDraftForUnopenedChat: mocks.saveDraftForUnopenedChat }));
vi.mock('@/lib/desktop-telemetry', () => ({ trackFirstMessageSent: vi.fn() }));
vi.mock('@/lib/toast', () => ({ toast: { error: mocks.toastError } }));

import { importAndSend, isAwaitingFirstReply, type FirstSend } from '@/lib/first-send';
import { getMessageStore } from '@/lib/message-store';
import { DaemonError } from '@/lib/session-import';

const item = { machineId: 'm1', agent: 'claude', nativeId: 'n1' };
const send: FirstSend = { message: 'Go on', files: [], taskIds: [] };
const order: string[] = [];

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  order.length = 0;
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.importNow.mockImplementation(async () => (order.push('import'), 'i1'));
  mocks.postInstanceMessage.mockImplementation(async () => void order.push('post'));
  mocks.getInstanceDetail.mockImplementation(async (id: string) => ({ id, status: 'COMPLETED', messages: [] }));
  mocks.resumeSession.mockImplementation(async () => void order.push('resume'));
  mocks.recordReferences.mockResolvedValue(undefined);
});

describe('importAndSend', () => {
  it('imports, posts, then brings the agent back', async () => {
    mocks.uploadAttachment.mockResolvedValue({ id: 'file-1' });
    const file = new File(['x'], 'x.txt');
    await expect(importAndSend(item, { message: 'Go on', files: [file], taskIds: ['t1'] })).resolves.toBe('i1');
    expect(order).toEqual(['import', 'post', 'resume']);
    expect(mocks.uploadAttachment).toHaveBeenCalledWith('i1', file);
    expect(mocks.postInstanceMessage).toHaveBeenCalledWith('i1', 'Go on', ['file-1']);
    expect(mocks.recordReferences).toHaveBeenCalledWith('i1', ['t1']);
    expect(isAwaitingFirstReply('i1')).toBe(true);
    getMessageStore().patchInstance('i1', { status: 'AWAITING_INPUT' });
    expect(isAwaitingFirstReply('i1')).toBe(false);
  });

  it('sends nothing when the import fails, and says why', async () => {
    mocks.importNow.mockRejectedValue(new DaemonError('The session file is gone'));
    await expect(importAndSend(item, send)).resolves.toBeNull();
    expect(mocks.postInstanceMessage).not.toHaveBeenCalled();
    expect(mocks.toastError.mock.calls).toEqual([
      ["Couldn't import the session", { description: 'The session file is gone' }],
    ]);
  });

  it('leaves a message that did not get through as the draft of the imported session', async () => {
    mocks.postInstanceMessage.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(importAndSend(item, send)).resolves.toBe('i1');
    expect(mocks.saveDraftForUnopenedChat).toHaveBeenCalledWith('i1', 'Go on');
    expect(mocks.resumeSession).not.toHaveBeenCalled();
    expect(mocks.toastError.mock.calls).toEqual([["Couldn't send message"]]);
  });

  it('says the message is saved when the agent does not come back', async () => {
    mocks.importNow.mockResolvedValue('i2');
    mocks.resumeSession.mockRejectedValue(new Error('No agent on this machine.'));
    await expect(importAndSend(item, send)).resolves.toBe('i2');
    expect(isAwaitingFirstReply('i2')).toBe(false);
    expect(mocks.toastError.mock.calls[0][1].description).toBe(
      'No agent on this machine. Your message is saved. Resume the session from its menu to deliver it.',
    );
    expect(mocks.saveDraftForUnopenedChat).not.toHaveBeenCalled();
  });
});
