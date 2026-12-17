'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChipTextareaHandle } from '@/components/chip-textarea/chip-textarea';
import { MentionTextarea } from '@/components/mention-textarea';
import { SlashCommandSuggestions } from '@/components/dashboard/slash-command-suggestions';
import { useSlashCommands } from '@/lib/hooks/use-slash-commands';
import { useSlashMenu } from '@/lib/hooks/use-slash-menu';
import { applySlashCommandSelection, commandInsertText } from '@/lib/slash-command-utils';
import type { MentionTextareaProps } from '@/components/mention-textarea';

const SLASH_PANEL_MAX_HEIGHT = 320;

interface MentionPromptFieldProps {
  value: string;
  onChange: (value: string) => void;
  /** Catalog id of the agent whose command/skill set to offer. Defaults to Claude. */
  agentType?: string;
  machineId?: string | null;
  projectPath?: string;
  machine?: { metadata?: Record<string, unknown> | null } | null;
  /** Enables `@` file mentions (needs a project path). */
  mentionsEnabled?: boolean;
  /** Enables the `/` slash-command menu. */
  commandsEnabled?: boolean;
  /** Enables `#` references; see MentionTextarea for these two. */
  referencesEnabled?: boolean;
  referenceExclude?: MentionTextareaProps['referenceExclude'];
  placeholder?: string;
  /** Classes for the editable field. */
  className?: string;
  /** Classes for the outermost wrapper (e.g. to flex-grow inside a column). */
  wrapperClassName?: string;
  /** Classes for the `MentionTextarea`'s own container div. */
  containerClassName?: string;
  autoFocus?: boolean;
}

/**
 * A description/prompt textarea with `@` file mentions, `/` slash commands +
 * skills and, where turned on, `#` references, sharing the exact fuzzy-file
 * index, command index and reference search the chat composer uses.
 *
 * `@` is delegated wholesale to `MentionTextarea`; this component layers the
 * slash menu on top (mutually exclusive with the mention panel) and reuses the
 * chat composer's prefix-detection and insertion semantics. Both suggestion
 * panels render into a body portal so the field works inside dialogs and
 * scroll containers without being clipped.
 *
 * Used by the task dialog description and the automation prompt.
 */
export function MentionPromptField({
  value,
  onChange,
  agentType = 'claude',
  machineId,
  projectPath,
  machine,
  mentionsEnabled = true,
  commandsEnabled = true,
  referencesEnabled = false,
  referenceExclude,
  placeholder,
  className,
  wrapperClassName,
  containerClassName,
  autoFocus,
}: MentionPromptFieldProps) {
  // No `machine` here on purpose: passing it gates the live `scan-commands`
  // RPC on the daemon advertising the `command-index` capability in its stored
  // metadata, which is unreliable (only register/agent-scan persist it — the
  // heartbeat drops the write). A false-negative silently demotes to the REST
  // DB copy, a per-(user, agent) row that isn't scoped to `projectPath`, so the
  // repo's project-local skills go missing. Mirrors the chat composer, which
  // skips the gate; a daemon too old to answer is the store's to handle. (The
  // `machine` prop is still used below for the `@`-mention capability gate.)
  const { commands, refetch } = useSlashCommands({
    agentType,
    machineId,
    projectPath,
    enabled: commandsEnabled,
  });

  const slashMenu = useSlashMenu({ value, commands, refetch });
  const { track: trackSlashWord, close: closeSlashMenu } = slashMenu;
  const [panelStyle, setPanelStyle] = useState<React.CSSProperties>();

  const containerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<ChipTextareaHandle>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Caret the slash menu is anchored to (the "/word" the query came from), so
  // selection replaces the right word even after a suggestion click blurs the
  // field; live selectionStart wins while it's still focused.
  const slashCaretRef = useRef(0);
  const currentCaret = useCallback(
    () => textareaRef.current?.selectionStart ?? slashCaretRef.current,
    [],
  );

  // Same caret-aware "/"-command detection as the chat composer: the panel opens
  // when the caret is inside a "/command" word (start of input or after
  // whitespace) and filters by that word alone — so a draft or a typed argument
  // no longer suppresses it.
  const handleChange = useCallback(
    (next: string) => {
      onChange(next);
      if (!commandsEnabled) return;
      const caret = textareaRef.current?.selectionStart ?? next.length;
      slashCaretRef.current = caret;
      trackSlashWord(next, caret);
    },
    [commandsEnabled, onChange, trackSlashWord],
  );

  const insertSelected = useCallback(() => {
    const cmd = slashMenu.matches[slashMenu.selectedIndex];
    if (!cmd) return;
    const { value: next, cursor } = applySlashCommandSelection(value, commandInsertText(cmd), currentCaret());
    onChange(next);
    closeSlashMenu();
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(cursor, cursor);
      }
    });
  }, [slashMenu.matches, slashMenu.selectedIndex, value, onChange, currentCaret, closeSlashMenu]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (!slashMenu.open) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        slashMenu.move(1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        slashMenu.move(-1);
      } else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        insertSelected();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeSlashMenu();
      }
    },
    [slashMenu, insertSelected, closeSlashMenu],
  );

  // Keep the highlighted row in view during keyboard nav.
  useEffect(() => {
    if (!slashMenu.open || !listRef.current) return;
    const el = listRef.current.children[slashMenu.selectedIndex] as HTMLElement | undefined;
    el?.scrollIntoView({ block: 'nearest' });
  }, [slashMenu.selectedIndex, slashMenu.open]);

  // Close on outside click / Escape (the portalled panel is a body sibling, so
  // check it as well as the field).
  useEffect(() => {
    if (!slashMenu.wordOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      const inside =
        containerRef.current?.contains(target) || listRef.current?.contains(target);
      if (!inside) closeSlashMenu();
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeSlashMenu();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onEsc);
    };
  }, [slashMenu.wordOpen, closeSlashMenu]);

  // Position the portalled slash panel next to the caret line, flipping below
  // when there isn't room above — mirrors `MentionTextarea`'s portal placement.
  useEffect(() => {
    if (!slashMenu.open) return;
    const measure = () => {
      const rect = containerRef.current?.getBoundingClientRect();
      const caret = textareaRef.current?.caretRect();
      if (!rect || !caret) return;
      const spaceAbove = caret.top;
      const openDown = spaceAbove < SLASH_PANEL_MAX_HEIGHT + 16;
      setPanelStyle({
        left: rect.left,
        width: rect.width,
        maxHeight: Math.max(
          120,
          Math.min(
            SLASH_PANEL_MAX_HEIGHT,
            (openDown ? window.innerHeight - caret.bottom : spaceAbove) - 16,
          ),
        ),
        ...(openDown ? { top: caret.bottom + 8 } : { bottom: window.innerHeight - caret.top + 8 }),
      });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [slashMenu.open, slashMenu.matches.length, value]);

  return (
    <div ref={containerRef} className={`relative w-full ${wrapperClassName ?? ''}`}>
      <SlashCommandSuggestions
        commands={slashMenu.matches}
        selectedIndex={slashMenu.selectedIndex}
        listRef={listRef}
        onSelect={(cmd) => {
          const { value: next, cursor } = applySlashCommandSelection(value, commandInsertText(cmd), currentCaret());
          onChange(next);
          closeSlashMenu();
          requestAnimationFrame(() => {
            const el = textareaRef.current;
            if (el) {
              el.focus();
              el.setSelectionRange(cursor, cursor);
            }
          });
        }}
        onHover={slashMenu.select}
        portal
        panelStyle={panelStyle}
      />
      <MentionTextarea
        ref={textareaRef}
        value={value}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onMentionOpenChange={(open) => {
          if (open) closeSlashMenu();
        }}
        projectPath={projectPath}
        machineId={machineId}
        machine={machine}
        mentionsEnabled={mentionsEnabled}
        referencesEnabled={referencesEnabled}
        referenceExclude={referenceExclude}
        portalMentionPanel
        containerClassName={containerClassName}
        placeholder={placeholder}
        className={className}
        autoFocus={autoFocus}
      />
    </div>
  );
}
