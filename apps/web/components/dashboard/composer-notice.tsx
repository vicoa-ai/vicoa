import type { ReactNode } from 'react';
import { Info, Loader2, Pause, TriangleAlert } from 'lucide-react';

type ComposerNoticeTone = 'info' | 'paused' | 'progress' | 'warning';

export interface ComposerNoticeCopy {
  tone: ComposerNoticeTone;
  title: string;
  /** Only for a reason or a next step the title doesn't already give. */
  description?: ReactNode;
}

const ICON: Record<ComposerNoticeTone, ReactNode> = {
  info: <Info className="size-4 text-muted-foreground" aria-hidden />,
  paused: <Pause className="size-4 text-muted-foreground" aria-hidden />,
  progress: <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />,
  warning: <TriangleAlert className="size-4 text-warning" aria-hidden />,
};

/**
 * Why the composer below can't be used yet. Colour in the icon only: a tinted
 * bar outshouts the page, and these states mostly clear by themselves.
 */
export function ComposerNotice({
  tone,
  title,
  description,
  actions,
}: ComposerNoticeCopy & { actions?: ReactNode }) {
  return (
    <div
      role="status"
      className="motion-fade-in flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-2xl border border-border/50 bg-composer px-4 py-3 font-mono shadow-sm"
    >
      <div className="flex min-w-56 flex-1 items-start gap-3">
        <span className="mt-0.5 shrink-0">{ICON[tone]}</span>
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm text-foreground">{title}</p>
          {description && <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}
