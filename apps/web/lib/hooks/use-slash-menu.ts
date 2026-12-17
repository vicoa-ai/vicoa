import { useCallback, useMemo, useState } from 'react';
import type { SlashCommand } from '@/lib/constants/slash-commands';
import { detectSlashCommand, slashCommandMatches } from '@/lib/slash-command-utils';

interface UseSlashMenuOptions {
  value: string;
  commands: SlashCommand[];
  /** Called when a command word is opened, to read the list again. */
  refetch: () => void;
}

export interface SlashMenu {
  wordOpen: boolean;
  open: boolean;
  matches: SlashCommand[];
  selectedIndex: number;
  /** Call on every edit: text that changes without it closes the menu. */
  track: (value: string, caret: number) => void;
  close: () => void;
  select: (index: number) => void;
  move: (step: 1 | -1) => void;
}

/**
 * The `/` menu of a composer: the commands matching the word being typed, and
 * which one is highlighted.
 */
export function useSlashMenu({ value, commands, refetch }: UseSlashMenuOptions): SlashMenu {
  const [word, setWord] = useState<{ value: string; query: string } | null>(null);
  const [highlighted, setHighlighted] = useState<string | null>(null);

  const query = word !== null && word.value === value ? word.query : null;
  const wordOpen = query !== null;
  const matches = useMemo(
    () => (query === null ? [] : commands.filter((command) => slashCommandMatches(command, query))),
    [commands, query],
  );
  const selectedIndex = Math.max(0, matches.findIndex(({ command }) => command === highlighted));

  const track = useCallback(
    (nextValue: string, caret: number) => {
      const next = detectSlashCommand(nextValue, caret);
      const first = next.active ? commands.find((command) => slashCommandMatches(command, next.query)) : undefined;
      setWord(next.active ? { value: nextValue, query: next.query } : null);
      // By name, not "row 0": a list that arrives late must not move another
      // command under an Enter already on its way.
      setHighlighted(first?.command ?? null);
      if (next.active && !wordOpen) refetch();
    },
    [commands, wordOpen, refetch],
  );
  const close = useCallback(() => setWord(null), []);
  const select = useCallback((index: number) => setHighlighted(matches[index]?.command ?? null), [matches]);
  const move = useCallback(
    (step: 1 | -1) => select((selectedIndex + step + matches.length) % matches.length),
    [select, selectedIndex, matches.length],
  );

  return useMemo(
    () => ({ wordOpen, open: matches.length > 0, matches, selectedIndex, track, close, select, move }),
    [wordOpen, matches, selectedIndex, track, close, select, move],
  );
}
