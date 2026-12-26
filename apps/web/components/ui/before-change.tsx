'use client';

import { Component, type ReactNode } from 'react';

interface BeforeChangeProps<Seen> {
  /** What to watch. */
  of: string | number | boolean;
  /** Looks at the page as it still is on screen, just before the new one lands. */
  read: () => Seen;
  /** Runs before the new page is painted, with what `read` saw. */
  play: (before: Seen) => void;
  children?: ReactNode;
}

/**
 * For motion that starts from where things were. A class because React hands
 * the moment before a commit touches the page only to `getSnapshotBeforeUpdate`.
 */
export class BeforeChange<Seen> extends Component<BeforeChangeProps<Seen>> {
  override getSnapshotBeforeUpdate(prev: BeforeChangeProps<Seen>): { seen: Seen } | null {
    return prev.of === this.props.of ? null : { seen: this.props.read() };
  }

  override componentDidUpdate(_prev: BeforeChangeProps<Seen>, _state: unknown, snapshot: { seen: Seen } | null): void {
    if (snapshot) this.props.play(snapshot.seen);
  }

  override render(): ReactNode {
    return this.props.children;
  }
}
