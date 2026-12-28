'use client';

import { useEffect, useRef, useState } from 'react';
import { HexColorInput, HexColorPicker } from 'react-colorful';

import { Collapse } from '@/components/ui/collapse';
import { AVATAR_SHAPE, PrincipalAvatar } from '@/components/ui/principal-avatar';
import {
  AGENT_CHARACTERS,
  AVATAR_BACKGROUNDS,
  AVATAR_BACKGROUND_IDS,
  backgroundColor,
  isCustomBackground,
  type AvatarBackground,
  type CustomBackground,
} from '@/lib/agent-characters';
import { cn } from '@/lib/utils';

export interface AgentLook {
  character: string;
  background: AvatarBackground;
}

const CHOICE =
  'cursor-pointer outline-none ring-offset-2 ring-offset-popover transition-shadow hover:ring-1 hover:ring-foreground/30 focus-visible:ring-2 focus-visible:ring-ring aria-checked:ring-2 aria-checked:ring-foreground';
const SWATCH = 'size-5 rounded-full disabled:cursor-not-allowed disabled:opacity-40';
const EVERY_COLOR =
  'conic-gradient(hsl(0 90% 78%), hsl(45 95% 74%), hsl(100 55% 74%), hsl(170 55% 70%), hsl(215 90% 78%), hsl(275 80% 82%), hsl(0 90% 78%))';

/** Each `onPick` can be a request, and a drag over the colours is dozens of them. */
const SETTLED_MS = 250;

/** The drawn characters, and the colour the chosen one stands on. `value` is
 *  null while the agent wears a photo or an emoji instead. */
export function AgentLookPicker({
  value,
  onPick,
}: {
  value: AgentLook | null;
  onPick: (look: AgentLook) => void;
}) {
  const [mixing, setMixing] = useState(false);
  const [mixed, setMixed] = useState<CustomBackground | null>(null);
  const unsent = useRef<{ timer: number; send: () => void } | null>(null);

  const dropUnsent = () => {
    if (unsent.current) window.clearTimeout(unsent.current.timer);
    unsent.current = null;
  };
  useEffect(
    () => () => {
      const last = unsent.current;
      dropUnsent();
      last?.send();
    },
    [],
  );

  const background = value && (mixed ?? value.background);
  const custom = background && isCustomBackground(background) ? background : null;

  const pick = (look: AgentLook) => {
    dropUnsent();
    setMixed(null);
    onPick(look);
  };
  const mix = (color: string) => {
    if (!value || !isCustomBackground(color)) return;
    dropUnsent();
    setMixed(color);
    const send = () => {
      unsent.current = null;
      onPick({ ...value, background: color });
    };
    unsent.current = { timer: window.setTimeout(send, SETTLED_MS), send };
  };

  return (
    <div className="space-y-4 p-3">
      <div role="radiogroup" aria-label="Character" className="grid grid-cols-8 gap-2">
        {AGENT_CHARACTERS.map(({ id, label, background: own }) => {
          const chosen = value?.character === id;
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={chosen}
              aria-label={label}
              title={label}
              onClick={() => pick({ character: id, background: custom ?? own })}
              className={cn(CHOICE, AVATAR_SHAPE.agent, 'size-8')}
            >
              <PrincipalAvatar
                principal={{ type: 'agent', id, name: label, character: id, background: chosen ? background : null }}
                size="md"
              />
            </button>
          );
        })}
      </div>
      <div>
        <div role="radiogroup" aria-label="Background" className="flex justify-between px-1.5">
          {AVATAR_BACKGROUND_IDS.map((id) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={background === id}
              aria-label={id}
              disabled={value === null}
              onClick={() => {
                if (!value) return;
                setMixing(false);
                pick({ ...value, background: id });
              }}
              className={cn(CHOICE, SWATCH)}
              style={{ backgroundColor: AVATAR_BACKGROUNDS[id] }}
            />
          ))}
          <button
            type="button"
            role="radio"
            aria-checked={custom !== null}
            aria-label="Custom color"
            title="Custom color"
            disabled={value === null}
            onClick={() => setMixing(!mixing)}
            className={cn(CHOICE, SWATCH, 'flex items-center justify-center')}
            style={{ backgroundImage: EVERY_COLOR }}
          >
            {custom && <span className="size-3 rounded-full" style={{ backgroundColor: custom }} />}
          </button>
        </div>
        <Collapse open={mixing && background !== null}>
          {background && (
            <div className="space-y-3 pt-4">
              <HexColorPicker
                color={backgroundColor(background)}
                onChange={mix}
                style={{ width: '100%', height: 148 }}
              />
              <HexColorInput
                prefixed
                color={backgroundColor(background)}
                onChange={mix}
                aria-label="Color code"
                spellCheck={false}
                className="w-full rounded-md bg-foreground/[0.05] px-2 py-1 text-center font-mono text-xs uppercase outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
            </div>
          )}
        </Collapse>
      </div>
    </div>
  );
}
