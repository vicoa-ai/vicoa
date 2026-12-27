'use client';

import type { ComponentType } from 'react';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { cn } from '@/lib/utils';

/**
 * The open sidebar and its rail of icons are one layout: putting it away only
 * moves the edge in over the labels, and every icon stays where it is. The
 * sidebar sets `--sidebar-full` to its open width; the `rail:` variant
 * (globals.css) styles what is inside it while only the rail shows.
 */

/** The open sidebar's width less its 1px edge, in the rail too: the content is
 *  covered, not re-wrapped. */
export const STAYS_PUT = 'w-[calc(var(--sidebar-full)-1px)]';
export const NOT_IN_RAIL = 'transition-[opacity,visibility] rail:invisible rail:opacity-0';
/** Each sidebar adds a fixed width, what an open row leaves for its label, so the
 *  label doesn't re-wrap as the edge passes. */
export const RAIL_LABEL = 'flex shrink-0 items-center text-left transition-opacity rail:opacity-0';

export interface NavRowLook {
  rowClassName: string;
  iconClassName: string;
  labelClassName: string;
  selectedClassName: string;
}

export function NavRow({
  icon: Icon,
  label,
  title = label,
  selected = false,
  keys = null,
  className,
  rowClassName,
  iconClassName,
  labelClassName,
  selectedClassName,
  ...button
}: NavRowLook & {
  icon: ComponentType<{ className?: string }>;
  label: string;
  title?: string;
  selected?: boolean;
  keys?: string[] | null;
  className?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      variant="subtle"
      title={title}
      className={cn(rowClassName, selected && selectedClassName, className)}
      {...button}
    >
      <Icon className={iconClassName} />
      <span className={labelClassName}>
        {label}
        {keys && <Kbd className="ml-auto" keys={keys} />}
      </span>
    </Button>
  );
}

/** An icon only the rail has, standing for something only the open sidebar shows;
 *  it fades in as that fades out. `className` places it. */
export function RailButton({
  icon: Icon,
  label,
  selected = false,
  className,
  onClick,
  rowClassName,
  iconClassName,
  selectedClassName,
}: Omit<NavRowLook, 'labelClassName'> & {
  icon: ComponentType<{ className?: string }>;
  label: string;
  selected?: boolean;
  className: string;
  onClick: () => void;
}) {
  return (
    <div
      className={cn(
        'invisible absolute left-2 w-[39px] opacity-0 transition-[opacity,visibility] duration-(--motion-press) rail:visible rail:opacity-100 rail:delay-(--motion-surface-out) rail:duration-(--motion-swap)',
        className,
      )}
    >
      <Button
        variant="subtle"
        className={cn(rowClassName, 'my-0', selected && selectedClassName)}
        onClick={onClick}
        title={label}
        aria-label={label}
      >
        <Icon className={iconClassName} />
      </Button>
    </div>
  );
}
