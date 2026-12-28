'use client';

import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import {
  AGENT_CHARACTERS,
  AVATAR_BACKGROUNDS,
  AVATAR_BACKGROUND_IDS,
  type AvatarBackground,
} from '@/lib/agent-characters';
import { cn } from '@/lib/utils';

export interface AgentLook {
  character: string;
  background: AvatarBackground;
}

const CHOICE =
  'cursor-pointer rounded-full outline-none ring-offset-2 ring-offset-popover transition-shadow hover:ring-1 hover:ring-foreground/30 focus-visible:ring-2 focus-visible:ring-ring aria-checked:ring-2 aria-checked:ring-foreground';

/** The drawn characters, and the colour the chosen one stands on. `value` is
 *  null while the agent wears a photo or an emoji instead. */
export function AgentLookPicker({
  value,
  onPick,
}: {
  value: AgentLook | null;
  onPick: (look: AgentLook) => void;
}) {
  return (
    <div className="space-y-3 p-3">
      <div role="radiogroup" aria-label="Character" className="grid grid-cols-8 gap-2">
        {AGENT_CHARACTERS.map(({ id, label, background }) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={value?.character === id}
            aria-label={label}
            title={label}
            onClick={() => onPick({ character: id, background })}
            className={cn(CHOICE, 'size-8')}
          >
            <PrincipalAvatar principal={{ type: 'agent', id, name: label, character: id }} size="md" />
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label="Background" className="flex justify-between border-t border-border pt-3">
        {AVATAR_BACKGROUND_IDS.map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={value?.background === id}
            aria-label={id}
            disabled={value === null}
            onClick={() => value && onPick({ ...value, background: id })}
            className={cn(CHOICE, 'size-5 disabled:cursor-not-allowed disabled:opacity-40')}
            style={{ backgroundColor: AVATAR_BACKGROUNDS[id] }}
          />
        ))}
      </div>
    </div>
  );
}
