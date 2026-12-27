'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  type WheelEvent,
} from 'react';
import { AnnotationCommentField } from '@/components/dashboard/annotation-comment-field';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { elementQuote } from '@/lib/browser/page-quotes';
import { focusPage, getPage, outlineAt, readElement, scrollPage } from '@/lib/browser/pages';
import { currentComposer, type ComposerTarget } from '@/lib/composer-target';
import type { ElementOutline, PageArea, PageSpot } from '@/lib/desktop-browser';
import { useLeaveAnimation } from '@/lib/hooks/use-leave-animation';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { ScreenshotButton } from './screenshot-button';

/** So that the picture shows what the element sits in. */
const PICTURE_MARGIN_PX = 24;
const LABEL_HEIGHT_PX = 24;
/** A page may still glide this long after the wheel stops. */
const SCROLL_SETTLES_MS = 400;

interface Picked {
  composer: ComposerTarget;
  annotationId: string;
  pictureArea: PageArea;
}

const percent = (fraction: number) => `${fraction * 100}%`;

/** So that the label and the comment field of an element larger than the page
 *  stay in sight. */
function onScreen({ left, top, width, height }: PageArea): PageArea {
  const from = (at: number) => Math.min(1, Math.max(0, at));
  return {
    left: from(left),
    top: from(top),
    width: from(left + width) - from(left),
    height: from(top + height) - from(top),
  };
}

function withMargin({ left, top, width, height }: PageArea, layer: HTMLElement | null): PageArea {
  const x = PICTURE_MARGIN_PX / (layer?.clientWidth || Infinity);
  const y = PICTURE_MARGIN_PX / (layer?.clientHeight || Infinity);
  return { left: left - x, top: top - y, width: width + 2 * x, height: height + 2 * y };
}

function holds(area: PageArea, { x, y }: PageSpot): boolean {
  return x >= area.left && x <= area.left + area.width && y >= area.top && y <= area.top + area.height;
}

/**
 * Lies over a browser tab's page while an element is picked. The page gets none
 * of the pointer meanwhile, so nothing in it reacts, and the highlight is drawn
 * here, so it is in no picture of the page.
 */
export function ElementPicker({ id, picking, onClose }: { id: string; picking: boolean; onClose: () => void }) {
  const layerRef = useRef<HTMLDivElement>(null);
  const spotRef = useRef<PageSpot | null>(null);
  const askRef = useRef({ asking: false, again: false, movingUntil: 0 });
  const [outline, setOutline] = useState<ElementOutline | null>(null);
  const outlineRef = useRef(outline);
  outlineRef.current = outline;
  const [picked, setPicked] = useState<Picked | null>(null);
  const pickedRef = useRef(picked);
  pickedRef.current = picked;
  const [comment, setComment] = useState('');

  // On the way in, so that what is fading out keeps its text.
  useLayoutEffect(() => {
    if (!picking) return;
    spotRef.current = null;
    setOutline(null);
    setPicked(null);
    setComment('');
  }, [picking]);

  // One question at a time: the pointer moves faster than the page answers.
  const look = useCallback(async () => {
    const ask = askRef.current;
    ask.again = true;
    if (ask.asking) return;
    ask.asking = true;
    while (ask.again) {
      ask.again = false;
      const spot = spotRef.current;
      const found = spot && (await outlineAt(id, spot));
      if (pickedRef.current) break;
      if (spotRef.current !== null && found) spotRef.current = { ...spotRef.current, up: Math.min(spotRef.current.up, found.up) };
      setOutline(spotRef.current === null ? null : found);
      if (performance.now() < ask.movingUntil) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        ask.again = true;
      }
    }
    ask.asking = false;
  }, [id]);

  const spotOf = (event: { clientX: number; clientY: number }): PageSpot | null => {
    const box = layerRef.current?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return null;
    return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height, up: 0 };
  };

  const onPointerMove = (event: PointerEvent) => {
    if (picked) return;
    const spot = spotOf(event);
    const up = spotRef.current?.up ?? 0;
    const insideWidened = spot && up > 0 && outline && holds(outline.area, spot);
    if (insideWidened) return;
    spotRef.current = spot;
    void look();
  };

  const onPointerLeave = () => {
    if (picked) return;
    spotRef.current = null;
    setOutline(null);
  };

  const onWheel = (event: WheelEvent) => {
    const box = layerRef.current?.getBoundingClientRect();
    if (!box || picked) return;
    scrollPage(id, event.clientX - box.left, event.clientY - box.top, event.deltaX, event.deltaY);
    askRef.current.movingUntil = performance.now() + SCROLL_SETTLES_MS;
    void look();
  };

  const pick = async (more: boolean) => {
    const spot = spotRef.current;
    const composer = currentComposer();
    const { url } = getPage(id);
    if (!spot || !composer || url === null || picked) return;
    const element = await readElement(id, spot);
    if (!element || pickedRef.current) return;
    const annotationId = composer.addAnnotation(elementQuote(url, element), 'element');
    if (annotationId === null) {
      toast.error("Couldn't add the element");
      return;
    }
    if (more) return;
    setOutline(element);
    setPicked({ composer, annotationId, pictureArea: withMargin(element.area, layerRef.current) });
  };

  const close = () => {
    onClose();
    focusPage(id);
  };

  const widen = (by: 1 | -1) => {
    const spot = spotRef.current;
    if (!spot) return;
    spotRef.current = { ...spot, up: Math.max(0, spot.up + by) };
    void look();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (picked) return;
    if (event.key === 'Escape') close();
    else if (event.key === 'ArrowUp') widen(1);
    else if (event.key === 'ArrowDown') widen(-1);
    else if (event.key === 'Enter') void pick(event.shiftKey);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const discardComment = (event: Event) => {
    event.preventDefault();
    close();
  };

  const finish = (send: boolean) => {
    if (picked && (send || comment.trim())) picked.composer.commentAnnotation(picked.annotationId, comment, send);
    close();
  };

  const seen = outline && onScreen(outline.area);
  return (
    <Popover open={picking && picked !== null} onOpenChange={(open) => !open && finish(false)}>
      {picking && (
        <PickLayer
          ref={layerRef}
          onPointerMove={onPointerMove}
          onPointerLeave={onPointerLeave}
          onWheel={onWheel}
          onKeyDown={onKeyDown}
          onClick={(event) => void pick(event.shiftKey)}
          className={cn(!picked && 'cursor-crosshair')}
        >
          {outline && seen && (
            <>
              <PopoverAnchor asChild>
                <div
                  // Blue reads on a light page and on a dark one; the app's own
                  // accents are close to black or white.
                  className="motion-backdrop pointer-events-none absolute rounded-[2px] bg-blue-500/15 outline-2 -outline-offset-1 outline-blue-500"
                  style={{
                    left: percent(seen.left),
                    top: percent(seen.top),
                    width: percent(seen.width),
                    height: percent(seen.height),
                  }}
                />
              </PopoverAnchor>
              {!picked && <OutlineLabel outline={outline} area={seen} layer={layerRef.current} />}
            </>
          )}
        </PickLayer>
      )}
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={8}
        collisionPadding={8}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onEscapeKeyDown={discardComment}
        className="w-80 rounded-full border-0 bg-transparent p-0 shadow-none"
      >
        <AnnotationCommentField
          value={comment}
          onChange={setComment}
          onSubmit={finish}
          submitLabel="Add"
          label="Comment on the element"
          sendable={picked?.composer.sendsComments}
          action={
            picked && (
              <ScreenshotButton
                id={id}
                composer={picked.composer}
                label="Add a screenshot of the element"
                area={picked.pictureArea}
                once
              />
            )
          }
          className="shadow-lg"
        />
      </PopoverContent>
    </Popover>
  );
}

function PickLayer({
  ref,
  className,
  ...props
}: ComponentProps<'div'> & { ref: RefObject<HTMLDivElement | null> }) {
  useLeaveAnimation(ref, 'parent');
  useEffect(() => ref.current?.focus({ preventScroll: true }), [ref]);
  return (
    <div
      ref={ref}
      role="application"
      aria-label="Pick an element"
      tabIndex={-1}
      // Shift would select the app's own text up to here.
      onMouseDown={(event) => event.preventDefault()}
      onContextMenu={(event) => event.preventDefault()}
      className={cn('pointer-events-auto absolute inset-0 overflow-hidden outline-none', className)}
      {...props}
    />
  );
}

function OutlineLabel({
  outline: { tag, width, height },
  area,
  layer,
}: {
  outline: ElementOutline;
  area: PageArea;
  layer: HTMLElement | null;
}) {
  const above = area.top * (layer?.clientHeight ?? 0) >= LABEL_HEIGHT_PX;
  return (
    <div
      className="motion-backdrop pointer-events-none absolute flex max-w-full gap-1.5 whitespace-nowrap rounded bg-blue-600 px-1.5 py-0.5 font-mono text-[11px] text-white"
      style={{
        // So that it can't run out of the page.
        ...(area.left > 0.5 ? { right: percent(1 - area.left - area.width) } : { left: percent(area.left) }),
        top: percent(area.top),
        marginTop: above ? -LABEL_HEIGHT_PX : 4,
      }}
    >
      <span>{tag}</span>
      <span className="text-white/70">
        {width} × {height}
      </span>
    </div>
  );
}
