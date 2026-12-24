import { useCallback, useMemo, useRef, useState, type RefObject } from 'react';
import type { ChipTextareaHandle } from '@/components/chip-textarea/chip-textarea';
import type { ChipDropdownControl, ConfigChip } from '@/components/dashboard/session-config-dropdown';
import {
  withAppCommands,
  type AppCommandAction,
  type SlashCommand,
} from '@/lib/constants/slash-commands';
import { keepMovedFocus } from '@/lib/menu-focus';
import { removeSlashCommand } from '@/lib/slash-command-utils';

/** A command that is false or missing isn't offered. */
export type AppCommandTargets = Record<ConfigChip, boolean> &
  Partial<Record<Exclude<AppCommandAction, ConfigChip>, () => void>>;

interface UseAppCommandsOptions {
  /** Catalog id of the agent `commands` belong to. */
  agentType: string;
  commands: SlashCommand[];
  /** Memoize it: the command list is rebuilt when it changes. */
  targets: AppCommandTargets;
  value: string;
  onChange: (value: string) => void;
  fieldRef: RefObject<ChipTextareaHandle | null>;
}

interface AppCommands {
  commands: SlashCommand[];
  /** Takes the command the caret is in out of the draft and runs it. */
  runCommand: (action: AppCommandAction, caret: number) => void;
  /** Runs the draft if it is one of these commands and nothing else; false when
   *  it isn't. */
  runTypedCommand: () => boolean;
  chipControls: Record<ConfigChip, ChipDropdownControl>;
}

function isConfigChip(action: AppCommandAction): action is ConfigChip {
  return action === 'model' || action === 'effort' || action === 'permissions';
}

export function useAppCommands({
  agentType,
  commands: agentCommands,
  targets,
  value,
  onChange,
  fieldRef,
}: UseAppCommandsOptions): AppCommands {
  const [openChip, setOpenChip] = useState<ConfigChip | null>(null);
  const returnCaretRef = useRef<number | null>(null);

  const focusField = useCallback(
    (caret: number) => {
      fieldRef.current?.focus();
      fieldRef.current?.setSelectionRange(caret, caret);
    },
    [fieldRef],
  );

  const commands = useMemo(
    () => withAppCommands(agentCommands, agentType, (action) => !!targets[action]),
    [agentCommands, agentType, targets],
  );

  const run = useCallback(
    (action: AppCommandAction, returnCaret: number) => {
      if (isConfigChip(action)) {
        returnCaretRef.current = returnCaret;
        setOpenChip(action);
        return;
      }
      // Before the command: a dialog it opens takes the focus over.
      requestAnimationFrame(() => {
        focusField(returnCaret);
        targets[action]?.();
      });
    },
    [targets, focusField],
  );

  const runCommand = useCallback(
    (action: AppCommandAction, caret: number) => {
      const { value: rest, cursor } = removeSlashCommand(value, caret);
      onChange(rest);
      run(action, cursor);
    },
    [value, onChange, run],
  );

  const runTypedCommand = useCallback(() => {
    const typed = commands.find(({ command }) => command === value.trim());
    if (!typed?.action) return false;
    onChange('');
    run(typed.action, 0);
    return true;
  }, [commands, value, onChange, run]);

  const chipControls = useMemo(() => {
    const controlFor = (chip: ConfigChip): ChipDropdownControl => ({
      open: openChip === chip,
      onOpenChange: (open) => {
        // Opened from the chip itself: the focus goes back to the chip.
        if (open) returnCaretRef.current = null;
        setOpenChip(open ? chip : null);
      },
      onCloseAutoFocus: (event) => {
        if (returnCaretRef.current !== null) focusField(returnCaretRef.current);
        keepMovedFocus(event);
      },
    });
    return { model: controlFor('model'), effort: controlFor('effort'), permissions: controlFor('permissions') };
  }, [openChip, focusField]);

  return { commands, runCommand, runTypedCommand, chipControls };
}
