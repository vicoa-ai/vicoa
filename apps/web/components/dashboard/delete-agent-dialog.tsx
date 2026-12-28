import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { TextSwap } from '@/components/ui/swap';
import { whatDeletingAgentDoes } from '@/lib/agent-delete';
import type { AgentProfile } from '@/lib/backend-api';
import { useAgentSchedule } from '@/lib/use-agent-schedule';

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
  const running = useAgentSchedule(profile).schedule.filter(({ enabled }) => enabled).length;
  return (
    <ConfirmDialog
      open={profile !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Delete ${profile?.name ?? 'agent'}?`}
      description={<TextSwap className="text-pretty">{whatDeletingAgentDoes(running)}</TextSwap>}
      onConfirm={() => profile && onConfirm(profile)}
    />
  );
}
