import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import type { AgentProfile } from '@/lib/backend-api';

export function DeleteAgentDialog({
  profile,
  onClose,
  onConfirm,
}: {
  /** The agent to delete; null while nothing is asked. */
  profile: AgentProfile | null;
  onClose: () => void;
  onConfirm: (profile: AgentProfile) => void;
}) {
  return (
    <ConfirmDialog
      open={profile !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Delete agent"
      description={
        <>
          Delete{profile ? ` “${profile.name}”` : ''}? Its instructions and memory are deleted too, and its chat is
          archived. Sessions it started stay as they are, and automations that use it keep running with their saved
          configuration.
        </>
      }
      onConfirm={() => profile && onConfirm(profile)}
    />
  );
}
