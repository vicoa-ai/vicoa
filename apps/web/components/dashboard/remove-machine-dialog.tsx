'use client';

import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { getBackendAPI, refusalReason, type MachineSummary } from '@/lib/backend-api';
import { machineDisplayName } from '@/lib/machine-display';
import { announceMachineRoom } from '@/lib/machine-limit';
import { toast } from '@/lib/toast';

export function RemoveMachineDialog({
  machine,
  onClose,
  onRemoved,
}: {
  machine: MachineSummary | null;
  onClose: () => void;
  onRemoved: (machine: MachineSummary) => void;
}) {
  const [removing, setRemoving] = useState(false);
  // The name stays in the sentence while the dialog fades out.
  const lastName = useRef('');
  useEffect(() => {
    if (machine) lastName.current = machineDisplayName(machine);
  }, [machine]);
  const name = machine ? machineDisplayName(machine) : lastName.current;

  const remove = async () => {
    if (!machine || removing) return;
    setRemoving(true);
    try {
      await getBackendAPI(true).deleteMachine(machine.machine_id);
      onRemoved(machine);
      onClose();
      announceMachineRoom();
    } catch (error) {
      toast.error("Couldn't remove machine", { description: refusalReason(error) });
    } finally {
      setRemoving(false);
    }
  };

  return (
    <Dialog open={machine !== null} onOpenChange={(open) => !open && !removing && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remove machine</DialogTitle>
          <DialogDescription>
            Remove “{name}” from your account? Its sessions stay in your history, and its
            automations are paused. If its daemon reconnects, the machine is added again.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={removing} onClick={onClose}>
            Cancel
          </Button>
          <Button
            data-dialog-confirm
            type="button"
            variant="destructive"
            disabled={removing}
            onClick={() => void remove()}
          >
            {removing ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Removing
              </>
            ) : (
              'Remove'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
