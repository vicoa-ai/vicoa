'use client';

import { useEffect, useRef, useState, type DragEvent } from 'react';
import { FolderPlus } from 'lucide-react';

import { collectComposerDrop, composerDropKind, type CollectedDrop } from '@/lib/chat-drop';
import { registerComposer, type ComposerTarget } from '@/lib/composer-target';
import { droppedMention } from '@/lib/mention-drag';

/**
 * A panel around a composer that takes drops: files and images to attach, and
 * a reference or file dragged out of a chat or the file tree. `dragging` is
 * whether one is over it, for `ComposerDropOverlay`. While it takes drops, it
 * is also a composer the side panel can add to (lib/composer-target.ts).
 */
export function useComposerDropZone({
  enabled,
  inUse = false,
  onDropFiles,
  onDropMention,
  onAddAnnotation,
  onCommentAnnotation,
  sendsComments = false,
}: {
  enabled: boolean;
  /** The chat in use, when several are on screen. */
  inUse?: boolean;
  onDropFiles: (drop: CollectedDrop) => void;
  /** A mention let go outside the composer's text, which places its own. */
  onDropMention: (text: string) => void;
  onAddAnnotation: ComposerTarget['addAnnotation'];
  onCommentAnnotation: ComposerTarget['commentAnnotation'];
  sendsComments?: boolean;
}) {
  const [dragging, setDragging] = useState(false);
  // Enter and leave fire for every child the pointer crosses.
  const depthRef = useRef(0);

  const addRef = useRef({ onDropFiles, onDropMention, onAddAnnotation, onCommentAnnotation });
  addRef.current = { onDropFiles, onDropMention, onAddAnnotation, onCommentAnnotation };
  useEffect(() => {
    if (!enabled) return;
    return registerComposer({
      inUse,
      sendsComments,
      addMention: (text) => addRef.current.onDropMention(text),
      addFiles: (files) => addRef.current.onDropFiles({ files, folderPaths: [] }),
      addAnnotation: (quote, subject) => addRef.current.onAddAnnotation(quote, subject),
      commentAnnotation: (id, comment, send) => addRef.current.onCommentAnnotation(id, comment, send),
    });
  }, [enabled, inUse, sendsComments]);

  // A drag that ends outside the panel (Escape, dropped elsewhere, or dragged
  // back to the file explorer) never fires our own leave or drop. An OS file
  // drag that leaves without dropping fires no `drop` or `dragend` here
  // either: the one event it does fire is a window `dragleave` with no
  // `relatedTarget` (a move between two elements always names the one entered).
  useEffect(() => {
    if (!dragging) return;
    const reset = () => {
      depthRef.current = 0;
      setDragging(false);
    };
    const onWindowDragLeave = (e: globalThis.DragEvent) => {
      if (!e.relatedTarget) reset();
    };
    window.addEventListener('drop', reset);
    window.addEventListener('dragend', reset);
    window.addEventListener('dragleave', onWindowDragLeave);
    return () => {
      window.removeEventListener('drop', reset);
      window.removeEventListener('dragend', reset);
      window.removeEventListener('dragleave', onWindowDragLeave);
    };
  }, [dragging]);

  const kindOf = (e: DragEvent) => (enabled ? composerDropKind(e.dataTransfer) : null);

  const handlers = {
    onDragEnter: (e: DragEvent) => {
      if (!kindOf(e)) return;
      e.preventDefault();
      depthRef.current += 1;
      setDragging(true);
    },
    onDragOver: (e: DragEvent) => {
      if (!kindOf(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    },
    onDragLeave: (e: DragEvent) => {
      if (!kindOf(e)) return;
      depthRef.current -= 1;
      if (depthRef.current > 0) return;
      depthRef.current = 0;
      setDragging(false);
    },
    onDrop: (e: DragEvent) => {
      const kind = kindOf(e);
      if (!kind) return;
      depthRef.current = 0;
      setDragging(false);
      if (kind === 'files') {
        e.preventDefault();
        // Snapshots the transfer synchronously, then resolves across awaits.
        void collectComposerDrop(e.dataTransfer).then(onDropFiles);
        return;
      }
      const text = e.defaultPrevented ? null : droppedMention(e.dataTransfer);
      if (!text) return;
      e.preventDefault();
      onDropMention(text);
    },
  };

  return { dragging, handlers };
}

/** Drawn over the panel while something it takes is dragged over it. It lets
 *  the pointer through, so a mention can still be let go at a place in the
 *  text, and stays light enough to see that text beneath. */
export function ComposerDropOverlay() {
  return (
    <div className="motion-fade-in pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-muted-foreground/50 bg-muted-foreground/[0.12]">
      <div
        role="status"
        className="flex items-center gap-2 rounded-full border border-menu-border bg-menu px-4 py-2 text-sm font-medium leading-none text-menu-foreground shadow-lg"
      >
        <FolderPlus className="size-4 shrink-0" aria-hidden />
        Drop to attach
      </div>
    </div>
  );
}
