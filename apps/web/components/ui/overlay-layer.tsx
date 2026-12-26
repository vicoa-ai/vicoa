'use client';

import { useRef, type ReactNode, type RefObject } from 'react';
import { useLeaveAnimation } from '@/lib/hooks/use-leave-animation';

/** The full-window layer under a modal: a dimmed backdrop that closes it, and
 *  the modal as children (give it `motion-dialog`). Mount it only while the
 *  modal is open: unmounting is what plays the exit. */
export function OverlayLayer({
  ref,
  onDismiss,
  children,
}: {
  ref?: RefObject<HTMLDivElement | null>;
  onDismiss: () => void;
  children: ReactNode;
}) {
  const ownRef = useRef<HTMLDivElement>(null);
  const layerRef = ref ?? ownRef;
  useLeaveAnimation(layerRef);
  return (
    <div ref={layerRef} className="fixed inset-0 z-50">
      <div className="motion-backdrop fixed inset-0 bg-background/80 backdrop-blur-sm" onClick={onDismiss} />
      {children}
    </div>
  );
}
