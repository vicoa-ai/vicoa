/** Upload response from POST /api/attachments — doubles as the optimistic
 * message_metadata.attachments entry at send time. Non-image files carry no
 * width/height. */
export interface ChatUploadedAttachment {
  id: string;
  mime_type: string;
  size_bytes: number;
  width?: number | null;
  height?: number | null;
  filename?: string | null;
}

/** An attachment belongs to a single message, so sending one again takes a copy. */
export function uploadAgain(
  instanceId: string,
  attachments: readonly { id: string; filename?: string | null; mime_type?: string }[],
): Promise<ChatUploadedAttachment[]> {
  return Promise.all(
    attachments.map(async ({ id, filename, mime_type }) => {
      const response = await fetch(`/api/attachments/${id}`);
      if (!response.ok) throw new Error(`download failed (${response.status})`);
      const bytes = await response.blob();
      return uploadAttachment(instanceId, new File([bytes], filename ?? 'attachment', { type: mime_type ?? bytes.type }));
    }),
  );
}

export async function uploadAttachment(instanceId: string, file: File): Promise<ChatUploadedAttachment> {
  const formData = new FormData();
  formData.append('agent_instance_id', instanceId);
  formData.append('file', file);
  const response = await fetch('/api/attachments', { method: 'POST', body: formData });
  if (!response.ok) throw new Error(`upload failed (${response.status})`);
  return response.json();
}
