import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  postInstanceMessage: vi.fn(),
  uploadAttachment: vi.fn(),
  trackFirstMessageSent: vi.fn(),
  toastError: vi.fn(),
  listeners: new Set<(payload: unknown) => void>(),
}));
vi.mock('@/lib/agent-instance-api', () => ({ postInstanceMessage: mocks.postInstanceMessage }));
vi.mock('@/lib/attachment-upload', () => ({ uploadAttachment: mocks.uploadAttachment }));
vi.mock('@/lib/desktop-telemetry', () => ({ trackFirstMessageSent: mocks.trackFirstMessageSent }));
vi.mock('@/lib/toast', () => ({ toast: { error: mocks.toastError } }));
vi.mock('@/lib/ws-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ws-client')>()),
  getWsClient: () => ({
    subscribe: (listener: (payload: unknown) => void) => {
      mocks.listeners.add(listener);
      return () => mocks.listeners.delete(listener);
    },
  }),
}));

import { startNewSession, type NewSessionStart } from '@/lib/new-session-start';
import { RpcError, type UpdatePayload } from '@/lib/ws-client';

type Reply = Record<string, unknown>;

const order: string[] = [];
const spawnedWith: (string | undefined)[] = [];
const photo = new File(['p'], 'photo.png', { type: 'image/png' });
const sketch = new File(['s'], 'sketch.png', { type: 'image/png' });

function stored(instanceId: string, senderType = 'USER') {
  order.push(`stored ${senderType}`);
  const payload: UpdatePayload = {
    entity: 'messages',
    entity_id: `m-${order.length}`,
    event_id: `e-${order.length}`,
    body: {
      t: 'new-message',
      id: `m-${order.length}`,
      instance_id: instanceId,
      sender_type: senderType,
      sender_user_id: null,
      content: 'Fix the login page',
      created_at: null,
      requires_user_input: false,
      message_metadata: null,
    },
  };
  for (const listener of [...mocks.listeners]) listener(payload);
}

function start(overrides: Partial<NewSessionStart<Reply>> = {}): NewSessionStart<Reply> {
  return {
    spawn: async (initialPrompt) => (order.push('spawn'), spawnedWith.push(initialPrompt), { agent_instance_id: 'i1' }),
    started: (result) => (order.push('started'), String(result.agent_instance_id)),
    registered: async () => void order.push('registered'),
    prompt: 'Fix the login page',
    images: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  order.length = 0;
  spawnedWith.length = 0;
  mocks.listeners.clear();
  for (const mock of [mocks.postInstanceMessage, mocks.uploadAttachment, mocks.trackFirstMessageSent, mocks.toastError]) {
    mock.mockReset();
  }
  mocks.trackFirstMessageSent.mockImplementation(() => void order.push('track'));
  mocks.uploadAttachment.mockImplementation(async (_id: string, file: File) => (order.push('upload'), { id: `a-${file.name}` }));
  mocks.postInstanceMessage.mockImplementation(async () => void order.push('post'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a prompt that rides in the spawn', () => {
  it('counts as the first message once, when the session has registered and its prompt is stored', async () => {
    await expect(startNewSession(start())).resolves.toEqual({ instanceId: 'i1', openingMessageSent: true });
    expect(spawnedWith).toEqual(['Fix the login page']);
    expect(mocks.trackFirstMessageSent).not.toHaveBeenCalled();
    stored('i1', 'AGENT');
    stored('i1');
    stored('i1');
    expect(order).toEqual(['spawn', 'started', 'registered', 'stored AGENT', 'stored USER', 'track', 'stored USER']);
    expect(mocks.trackFirstMessageSent).toHaveBeenCalledTimes(1);
    expect(mocks.listeners.size).toBe(0);
    expect(mocks.postInstanceMessage).not.toHaveBeenCalled();
  });

  it('counts a prompt stored before the spawn answered, once the session registered', async () => {
    let arrive: () => void = () => {};
    const pending = startNewSession(
      start({
        spawn: async () => (stored('i1'), { agent_instance_id: 'i1' }),
        registered: () => new Promise((resolve) => (arrive = resolve)),
      }),
    );
    await vi.waitFor(() => expect(order).toEqual(['stored USER']));
    expect(mocks.trackFirstMessageSent).not.toHaveBeenCalled();
    arrive();
    await pending;
    expect(mocks.trackFirstMessageSent).toHaveBeenCalledTimes(1);
    expect(mocks.listeners.size).toBe(0);
  });

  it("is not counted for another session's message", async () => {
    await startNewSession(start());
    stored('i2');
    expect(mocks.trackFirstMessageSent).not.toHaveBeenCalled();
  });

  it('is not counted when the agent never starts and the prompt is never stored', async () => {
    vi.useFakeTimers();
    await expect(startNewSession(start())).resolves.toEqual({ instanceId: 'i1', openingMessageSent: true });
    stored('i1', 'AGENT');
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(mocks.listeners.size).toBe(0);
    stored('i1');
    expect(mocks.trackFirstMessageSent).not.toHaveBeenCalled();
  });
});

describe('a start with images', () => {
  it('counts once the post with text and images went out', async () => {
    const result = await startNewSession(start({ images: [photo, sketch] }));
    expect(result).toEqual({ instanceId: 'i1', openingMessageSent: true });
    expect(order).toEqual(['spawn', 'started', 'registered', 'upload', 'upload', 'post', 'track']);
    expect(spawnedWith).toEqual([undefined]);
    expect(mocks.postInstanceMessage).toHaveBeenCalledWith('i1', 'Fix the login page', ['a-photo.png', 'a-sketch.png']);
    expect(mocks.trackFirstMessageSent).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.listeners.size).toBe(0);
  });

  it('counts images sent with no text', async () => {
    await expect(startNewSession(start({ prompt: '', images: [photo] }))).resolves.toEqual({ instanceId: 'i1', openingMessageSent: true });
    expect(mocks.postInstanceMessage).toHaveBeenCalledWith('i1', '', ['a-photo.png']);
    expect(order.slice(-2)).toEqual(['post', 'track']);
    expect(mocks.trackFirstMessageSent).toHaveBeenCalledTimes(1);
  });

  it('counts a post that went out with the images that uploaded, and says which did not', async () => {
    mocks.uploadAttachment.mockImplementation(async (_id: string, file: File) => {
      if (file === sketch) throw new Error('413');
      return { id: `a-${file.name}` };
    });
    await expect(startNewSession(start({ images: [photo, sketch] }))).resolves.toEqual({ instanceId: 'i1', openingMessageSent: true });
    expect(mocks.postInstanceMessage).toHaveBeenCalledWith('i1', 'Fix the login page', ['a-photo.png']);
    expect(mocks.trackFirstMessageSent).toHaveBeenCalledTimes(1);
    expect(mocks.toastError.mock.calls).toEqual([
      ["Couldn't upload 1 image", { description: 'The session started without it.' }],
    ]);
  });

  it('is not counted when the post fails', async () => {
    mocks.postInstanceMessage.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(startNewSession(start({ images: [photo] }))).resolves.toEqual({ instanceId: 'i1', openingMessageSent: false });
    expect(mocks.trackFirstMessageSent).not.toHaveBeenCalled();
    expect(mocks.toastError.mock.calls).toEqual([
      ["Couldn't send the first message", { description: 'The session started. Please resend it in the chat.' }],
    ]);
  });

  it('sends nothing and counts nothing when every upload failed and there was no text', async () => {
    mocks.uploadAttachment.mockRejectedValue(new Error('offline'));
    await expect(startNewSession(start({ prompt: '', images: [photo, sketch] }))).resolves.toEqual({
      instanceId: 'i1',
      openingMessageSent: false,
    });
    expect(mocks.postInstanceMessage).not.toHaveBeenCalled();
    expect(mocks.trackFirstMessageSent).not.toHaveBeenCalled();
    expect(mocks.toastError.mock.calls).toEqual([
      ["Couldn't upload 2 images", { description: 'The session started without them.' }],
    ]);
  });

  it('still sends and counts the text when every upload failed', async () => {
    mocks.uploadAttachment.mockRejectedValue(new Error('offline'));
    await expect(startNewSession(start({ images: [photo] }))).resolves.toEqual({ instanceId: 'i1', openingMessageSent: true });
    expect(mocks.postInstanceMessage).toHaveBeenCalledWith('i1', 'Fix the login page', []);
    expect(mocks.trackFirstMessageSent).toHaveBeenCalledTimes(1);
  });
});

describe('a start that does not get going', () => {
  it('counts nothing when the daemon refuses the spawn', async () => {
    const refusal = { error: 'Agent not installed', error_code: 'agent_missing' };
    const steps = start({ spawn: async () => refusal });
    await expect(startNewSession(steps)).resolves.toEqual({ refused: refusal });
    expect(order).toEqual([]);
    expect(mocks.listeners.size).toBe(0);
    stored('i1');
    expect(mocks.trackFirstMessageSent).not.toHaveBeenCalled();
  });

  it.each(['no_handler', 'timeout', 'target_disconnected'])(
    'counts nothing when the spawn call throws (%s)',
    async (code) => {
      const err = new RpcError(code);
      await expect(startNewSession(start({ spawn: async () => Promise.reject(err) }))).rejects.toBe(err);
      await expect(startNewSession(start({ spawn: async () => Promise.reject(err), images: [photo] }))).rejects.toBe(err);
      expect(order).toEqual([]);
      expect(mocks.listeners.size).toBe(0);
      expect(mocks.uploadAttachment).not.toHaveBeenCalled();
      expect(mocks.trackFirstMessageSent).not.toHaveBeenCalled();
    },
  );

  it('counts nothing when waiting for the session throws', async () => {
    const err = new Error('socket closed');
    const steps = start({ registered: async () => Promise.reject(err) });
    await expect(startNewSession(steps)).rejects.toBe(err);
    await expect(startNewSession({ ...steps, images: [photo] })).rejects.toBe(err);
    expect(mocks.listeners.size).toBe(0);
    stored('i1');
    expect(mocks.postInstanceMessage).not.toHaveBeenCalled();
    expect(mocks.trackFirstMessageSent).not.toHaveBeenCalled();
  });

  it('counts nothing for a session started with no prompt and no images', async () => {
    await expect(startNewSession(start({ prompt: '' }))).resolves.toEqual({ instanceId: 'i1', openingMessageSent: false });
    expect(order).toEqual(['spawn', 'started', 'registered']);
    expect(spawnedWith).toEqual([undefined]);
    expect(mocks.listeners.size).toBe(0);
    expect(mocks.postInstanceMessage).not.toHaveBeenCalled();
    expect(mocks.trackFirstMessageSent).not.toHaveBeenCalled();
  });
});
