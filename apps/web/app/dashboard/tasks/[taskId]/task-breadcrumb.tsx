'use client';

export function TaskBreadcrumb({ identifier, onBack }: { identifier: string | null; onBack?: () => void }) {
  if (!onBack && !identifier) return null;
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1 text-xs">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="shrink-0 cursor-pointer text-muted-foreground transition-colors hover:text-foreground"
        >
          Tasks
        </button>
      )}
      {onBack && identifier && (
        <span aria-hidden className="shrink-0 text-muted-foreground/50">
          ›
        </span>
      )}
      {identifier && <span className="truncate text-foreground">{identifier}</span>}
    </nav>
  );
}
