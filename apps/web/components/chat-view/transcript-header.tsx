import type { CSSProperties } from 'react';
import { Loader2 } from 'lucide-react';

/**
 * The row above the oldest loaded message. Both modes are the same height, so
 * a page starting to load doesn't push the rows on screen down.
 */
export function TranscriptHeader({ mode, style }: { mode: 'spinner' | 'spacer'; style?: CSSProperties }) {
  if (mode === 'spacer') return <div className="h-6" style={style} />;
  return (
    <div
      role="status"
      aria-label="Loading earlier messages"
      className="flex h-6 items-center justify-center text-muted-foreground"
      style={style}
    >
      <Loader2 className="h-3.5 w-3.5 animate-spin" />
    </div>
  );
}
