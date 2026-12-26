'use client';

import { useLayoutEffect, type RefObject } from 'react';

const isExit = (animation: Animation): animation is CSSAnimation =>
  animation instanceof CSSAnimation && animation.animationName.endsWith('-out');

/**
 * Plays an overlay's exit after React has unmounted it.
 *
 * Call it from the component that renders the overlay's outermost node, so that
 * closing unmounts this component. Everything that reacts to the close (state
 * resets, the keyboard stack, focus) still happens at once; only the detached
 * node stays on screen, inert, until the `-out` animations in styles/motion.css
 * end. That also covers a caller which renders `{open && <SomeDialog open />}`.
 *
 * `within: 'parent'` is for something placed in the box it opened in (a find
 * bar), rather than over the window: it leaves from there.
 */
export function useLeaveAnimation(ref: RefObject<HTMLElement | null>, within: 'window' | 'parent' = 'window'): void {
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    return () => {
      const parent = node.parentElement;
      const scrolled = [...node.querySelectorAll('*')]
        .filter((el) => el.scrollTop > 0 || el.scrollLeft > 0)
        .map((el) => ({ el, top: el.scrollTop, left: el.scrollLeft }));

      queueMicrotask(() => {
        // Still in the page: StrictMode's rehearsal, or a suspended boundary.
        if (node.isConnected) return;
        const place = within === 'parent' ? parent : document.body;
        if (!place?.isConnected) return;
        node.dataset.leaving = '';
        node.inert = true;
        // Shortcut handlers look for an open dialog by role.
        for (const el of node.querySelectorAll('[role]')) el.removeAttribute('role');
        place.appendChild(node);
        for (const { el, top, left } of scrolled) el.scrollTo({ top, left, behavior: 'instant' });

        const exits = node.getAnimations({ subtree: true }).filter(isExit);
        void Promise.allSettled(exits.map((exit) => exit.finished)).then(() => node.remove());
      });
    };
  }, [ref, within]);
}
