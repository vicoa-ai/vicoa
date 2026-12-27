import { WorkingSpinner } from '@/components/dashboard/working-spinner';

/** As the sidebar row marks a session. */
export function SessionMarks({ working, unread }: { working: boolean; unread: boolean }) {
  if (working) {
    return (
      <span className="flex shrink-0 text-muted-foreground" aria-label="Working" title="Working">
        <WorkingSpinner size={13} />
      </span>
    );
  }
  if (!unread) return null;
  return (
    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400" aria-label="Awaiting input" title="Awaiting input" />
  );
}
