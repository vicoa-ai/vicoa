import { postInstanceMessage } from '@/lib/agent-instance-api';
import { uploadAttachment } from '@/lib/attachment-upload';
import { trackFirstMessageSent } from '@/lib/desktop-telemetry';
import { toast, type ToastOptions } from '@/lib/toast';

export interface NewSessionStart<R> {
  /** The `spawn-session` RPC, with the prompt that rides in it, if any. */
  spawn: (initialPrompt: string | undefined) => Promise<R>;
  /** Returns the session's id. */
  started: (result: R) => string;
  /** False when the session's row didn't arrive in time. */
  registered: (instanceId: string) => Promise<boolean>;
  prompt: string;
  /** Uploaded after the spawn: `POST /api/attachments` needs an `agent_instance_id`. */
  images: File[];
}

export type NewSessionOutcome<R> =
  | { refused: R }
  | { instanceId: string; openingMessageSent: boolean };

export async function startNewSession<R extends { error?: unknown }>(
  start: NewSessionStart<R>,
): Promise<NewSessionOutcome<R>> {
  // With images the prompt waits for the session and goes with them. No prompt
  // starts the session with no first message; don't inject a "Hi".
  const ridesInSpawn = start.images.length === 0 && !!start.prompt;
  const result = await start.spawn(ridesInSpawn ? start.prompt : undefined);
  if (result.error) return { refused: result };
  const instanceId = start.started(result);
  const registered = await start.registered(instanceId);

  if (start.images.length === 0) {
    if (ridesInSpawn && registered) trackFirstMessageSent();
    return { instanceId, openingMessageSent: ridesInSpawn };
  }
  if (!instanceId) return { instanceId, openingMessageSent: false };
  return { instanceId, openingMessageSent: await postWithImages(instanceId, start.prompt, start.images) };
}

async function uploadImage(instanceId: string, file: File): Promise<string | null> {
  try {
    return (await uploadAttachment(instanceId, file)).id;
  } catch (error) {
    console.error('Attachment upload failed:', error);
    return null;
  }
}

/** The session already exists, so a failed upload never stops the message going out. */
async function postWithImages(instanceId: string, prompt: string, images: File[]): Promise<boolean> {
  const uploaded = await Promise.all(images.map((file) => uploadImage(instanceId, file)));
  // Order is preserved so the images arrive as the user arranged them.
  const attachmentIds = uploaded.filter((id): id is string => id !== null);
  const failedCount = images.length - attachmentIds.length;
  let problem: { title: string; options: ToastOptions } | null = failedCount > 0
    ? {
        title: `Couldn't upload ${failedCount} image${failedCount > 1 ? 's' : ''}`,
        options: { description: `The session started without ${failedCount > 1 ? 'them' : 'it'}.` },
      }
    : null;

  let sent = false;
  if (attachmentIds.length > 0 || prompt) {
    try {
      // Empty content is valid when attachments ride along (matches the chat
      // input, which sends images with no text).
      await postInstanceMessage(instanceId, prompt, attachmentIds);
      sent = true;
    } catch (error) {
      console.error('Failed to send the first message:', error);
      problem = {
        title: "Couldn't send the first message",
        options: { description: 'The session started. Please resend it in the chat.' },
      };
    }
  }
  if (problem) toast.error(problem.title, problem.options);
  if (sent) trackFirstMessageSent();
  return sent;
}
