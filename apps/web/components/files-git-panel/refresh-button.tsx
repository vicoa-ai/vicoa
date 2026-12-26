'use client';

import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { cn } from '@/lib/utils';
import { TipButton } from './panel-parts';

/** Turns once per click: a refresh that finds nothing new changes nothing else. */
export function RefreshButton({ onClick, className = 'h-4 w-4' }: { onClick: () => void; className?: string }) {
  const [turns, setTurns] = useState(0);
  return (
    <TipButton
      label="Refresh"
      onClick={() => {
        setTurns((n) => n + 1);
        onClick();
      }}
    >
      <RefreshCw key={turns} className={cn(className, turns > 0 && 'motion-turn')} />
    </TipButton>
  );
}
