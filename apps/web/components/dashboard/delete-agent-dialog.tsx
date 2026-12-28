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
      title={`Delete ${profile?.name ?? 'agent'}?`}
      description="This also deletes its instructions and memory."
      onConfirm={() => profile && onConfirm(profile)}
    />
  );
}
