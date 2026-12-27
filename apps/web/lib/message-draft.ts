export function messageDraftKey(instanceId: string): string {
  return `message-draft-${instanceId}`;
}

export function saveDraftForUnopenedChat(instanceId: string, text: string): void {
  try {
    sessionStorage.setItem(messageDraftKey(instanceId), text);
  } catch (err) {
    console.error('Failed to save draft to sessionStorage:', err);
  }
}
