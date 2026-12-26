'use client';

import { useRef, useState, type ReactNode } from 'react';
import { Collapse } from '@/components/ui/collapse';
import { FlipList } from '@/components/ui/flip-list';
import { SmoothHeight } from '@/components/ui/smooth-height';

/** One chip or attachment in the tray. */
export interface TrayItem {
  key: string;
  node: ReactNode;
  /** A line of its own, as wide as the tray. */
  wide?: boolean;
}

/**
 * What waits above a message box to be sent with it: quotes, files, folders.
 * The box grows and shrinks around it, and what is left closes up when one is
 * taken out. Folding shut, it still shows what it last held.
 */
export function ComposerTray({ items }: { items: TrayItem[] }) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [last, setLast] = useState(items);
  const has = items.length > 0;
  if (has && last !== items) setLast(items);
  const shown = has ? items : last;
  const order = shown.map((item) => item.key).join();
  return (
    <Collapse open={has} loose>
      <SmoothHeight of={order}>
        <FlipList listRef={rowRef} order={order}>
          <div ref={rowRef} inert={!has} className="flex items-center gap-2 pb-2 flex-wrap">
            {shown.map((item) => (
              <div key={item.key} data-flip={item.key} className={item.wide ? 'flex w-full min-w-0' : 'relative'}>
                {item.node}
              </div>
            ))}
          </div>
        </FlipList>
      </SmoothHeight>
    </Collapse>
  );
}
