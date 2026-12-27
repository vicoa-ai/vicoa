'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type RefObject,
} from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CircleAlert,
  Code,
  ExternalLink,
  Globe,
  Link as LinkIcon,
  Minus,
  MonitorSmartphone,
  MoreHorizontal,
  MoveHorizontal,
  Plus,
  RotateCw,
  Search,
  Smartphone,
  SquareMousePointer,
  Tablet,
  X,
  ZoomIn,
} from 'lucide-react';
import { ChatFindBar } from '@/components/dashboard/chat-find-bar';
import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import { TipButton } from '@/components/files-git-panel/panel-parts';
import { Button } from '@/components/ui/button';
import { Collapse, CollapseOf } from '@/components/ui/collapse';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { IconSwap } from '@/components/ui/icon-swap';
import { Kbd } from '@/components/ui/kbd';
import { RollingNumber } from '@/components/ui/rolling-number';
import { TooltipProvider } from '@/components/ui/tooltip';
import { displayAddress, hostLabel, isLoopbackUrl, parseAddress } from '@/lib/browser/address';
import { eventChord, pageCommand } from '@/lib/browser/keys';
import { errorsQuote } from '@/lib/browser/page-quotes';
import { PAGE_WIDTH_PX, pageColumn, type PageWidth } from '@/lib/browser/page-width';
import {
  attachPageViewport,
  findInPage,
  focusPage,
  loadPage,
  openLocalhostOnThisComputer,
  openPage,
  releasePage,
  remeasurePages,
  runPageCommand,
  setPageWidth,
  showPage,
  stopFinding,
  stopPage,
  takePageErrors,
  useBrowserPage,
  type BrowserPage,
  type PageViewer,
} from '@/lib/browser/pages';
import { currentComposer, onComposersChange, type ComposerTarget } from '@/lib/composer-target';
import { getDesktopBrowserBridge } from '@/lib/desktop-browser';
import { ADDRESS_BAR_ATTR, BROWSER_TAB_ATTR, comboKeycaps, isMacPlatform } from '@/lib/desktop-shortcuts';
import { useFadeOnChange } from '@/lib/hooks/use-fade-on-change';
import { openExternalUrl } from '@/lib/open-external';
import { useLocalMachineId } from '@/lib/use-is-local-machine';
import { machineLabeler, useMachines } from '@/lib/use-machines';
import { cn } from '@/lib/utils';
import { ElementPicker } from './element-picker';
import { ScreenshotButton } from './screenshot-button';
import { ToolRow } from './tab-bodies';
import type { TabBodyProps, TabLabelProps } from './tab-kinds';
import { useBodyCovered, useGroupId, useWorkspace } from './workspace-context';

const PROBE_EVERY_MS = 1_000;

export function BrowserLabel({ tab }: TabLabelProps) {
  const page = useBrowserPage(tab.ref.kind === 'browser' ? tab.ref.browserId : '');
  return (
    <>
      {page.loading ? (
        <span className="flex shrink-0 text-muted-foreground" aria-label="Loading">
          <WorkingSpinner size={13} />
        </span>
      ) : page.icon ? (
        // eslint-disable-next-line @next/next/no-img-element -- a data URL has nothing to optimise
        <img src={page.icon} alt="" className="h-3.5 w-3.5" />
      ) : (
        <Globe className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      )}
      <span className="min-w-0 truncate">{page.title || (page.url ? hostLabel(page.url) : 'Browser')}</span>
    </>
  );
}

/** `localhost` in what an agent says is the session's machine, which may not be
 *  this computer, where the browser runs. */
function useSessionElsewhere(): { elsewhere: boolean; known: boolean } {
  const { machineId } = useWorkspace().identity;
  const { id: localId, resolved } = useLocalMachineId();
  return { elsewhere: machineId !== null && localId !== null && machineId !== localId, known: resolved };
}

function useOpenOnceServerIsUp(id: string, waitingFor: string | null): void {
  useEffect(() => {
    if (waitingFor === null) return;
    let stopped = false;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void getDesktopBrowserBridge()
        ?.isUp(waitingFor)
        .then((up) => {
          if (!up || stopped) return;
          stopped = true;
          openPage(id, waitingFor);
        });
    }, PROBE_EVERY_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [id, waitingFor]);
}

function usePageKeysOutsideThePage(
  id: string,
  rootRef: RefObject<HTMLElement | null>,
  addressRef: RefObject<HTMLInputElement | null>,
): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || !rootRef.current?.contains(target)) return;
      const command = pageCommand(eventChord(event), isMacPlatform());
      if (command === null || (command === 'address' && target === addressRef.current)) return;
      event.preventDefault();
      runPageCommand(id, command);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [id, rootRef, addressRef]);
}

export function BrowserTabBody({ tab }: TabBodyProps) {
  const id = tab.ref.kind === 'browser' ? tab.ref.browserId : '';
  const ws = useWorkspace();
  const groupId = useGroupId();
  const covered = useBodyCovered();
  const page = useBrowserPage(id);
  const { elsewhere, known } = useSessionElsewhere();
  const isOnOtherMachine = (url: string) => isLoopbackUrl(url) && elsewhere && !page.localhostIsThisComputer;
  const outOfReach = page.url !== null && isOnOtherMachine(page.url) && !page.live;
  const deciding = page.url !== null && isLoopbackUrl(page.url) && !known;

  const rootRef = useRef<HTMLDivElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [find, setFind] = useState<{ open: boolean; asked: number }>({ open: false, asked: 0 });
  const closeFind = useCallback(() => setFind((prev) => (prev.open ? { ...prev, open: false } : prev)), []);
  const [picking, setPicking] = useState(false);
  const stopPicking = useCallback(() => setPicking(false), []);

  const wsRef = useRef(ws);
  wsRef.current = ws;
  useEffect(() => {
    const viewer: PageViewer = {
      focusAddress: () => {
        addressRef.current?.focus();
        addressRef.current?.select();
      },
      openFind: () => setFind((prev) => ({ open: true, asked: prev.asked + 1 })),
      pickElement: () => {
        closeFind();
        setPicking((prev) => !prev && currentComposer() !== null);
      },
      openTab: (url, background) => wsRef.current.newBrowser(groupId, { here: true, url, background }),
      // The page is drawn outside this tab (BrowserLayer), so the focus it takes
      // never reaches the tab's group: pass it on.
      onFocus: () => rootRef.current?.dispatchEvent(new FocusEvent('focusin', { bubbles: true })),
      onNavigate: () => {
        closeFind();
        stopPicking();
      },
    };
    return showPage(id, viewer);
  }, [id, groupId, closeFind, stopPicking]);

  const crashed = page.failure?.kind === 'crashed';
  const loads = page.url !== null && !page.live && !crashed && !outOfReach && !deciding;
  useEffect(() => {
    if (loads) loadPage(id);
  }, [id, loads]);

  useOpenOnceServerIsUp(id, page.failure?.kind === 'not-running' && !page.loading ? page.url : null);
  usePageKeysOutsideThePage(id, rootRef, addressRef);

  const go = (url: string) => {
    if (isOnOtherMachine(url)) releasePage(id);
    openPage(id, url);
    focusPage(id);
  };

  const viewportRef = useCallback(
    (el: HTMLDivElement | null) => {
      if (id) attachPageViewport(id, el);
    },
    [id],
  );
  // A layout change can move this box without resizing it.
  const { layout } = ws;
  useEffect(() => {
    remeasurePages();
  }, [layout]);

  const content = page.url === null ? 'blank' : outOfReach ? 'out-of-reach' : (page.failure?.title ?? 'page');
  useFadeOnChange(bodyRef, content === 'page' ? null : content);

  return (
    <TooltipProvider delayDuration={300}>
      <div ref={rootRef} {...{ [BROWSER_TAB_ATTR]: '' }} tabIndex={-1} className="flex h-full flex-col outline-none">
        <Toolbar id={id} page={page} picking={picking} addressRef={addressRef} onGo={go} />
        <div className={cn('relative min-h-0 flex-1 transition-colors', content === 'page' && page.width && 'bg-foreground/[0.05]')}>
          <div ref={bodyRef} className="h-full w-full">
            {content === 'page' && !covered && (
              <div ref={viewportRef} className="absolute inset-y-0" style={pageColumn(page.width)} />
            )}
            {content === 'blank' && <BlankTab />}
            {content === 'out-of-reach' && page.url !== null && <OutOfReach id={id} url={page.url} />}
            {content !== 'out-of-reach' && page.failure && (
              <PageMessage
                title={page.failure.title}
                detail={
                  page.failure.kind === 'failed'
                    ? page.failure.reason
                    : page.failure.kind === 'not-running'
                      ? 'This page opens by itself once the server is up.'
                      : null
                }
                action={crashed ? 'Reload' : 'Try again'}
                busy={page.loading}
                onAction={() => runPageCommand(id, 'reload')}
              />
            )}
          </div>
          {/* Both over the page, which is drawn at z-45. */}
          <div className="pointer-events-none absolute inset-y-0 z-[46]" style={pageColumn(page.width)}>
            <ElementPicker id={id} picking={picking && content === 'page' && !covered} onClose={stopPicking} />
          </div>
          <div className="pointer-events-none absolute inset-0 z-[46] [&>*]:pointer-events-auto">
            {find.open && <PageFindBar id={id} found={page.found} asked={find.asked} onClose={closeFind} />}
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}

function Toolbar({
  id,
  page,
  picking,
  addressRef,
  onGo,
}: {
  id: string;
  page: BrowserPage;
  picking: boolean;
  addressRef: RefObject<HTMLInputElement | null>;
  onGo: (url: string) => void;
}) {
  const hasPage = page.live && page.painted && !page.failure;
  const composer = useSyncExternalStore(onComposersChange, currentComposer, () => null);
  return (
    <ToolRow>
      <TipButton label="Back" disabled={!page.canGoBack} extraClass="cursor-pointer" onClick={() => runPageCommand(id, 'back')}>
        <ArrowLeft className="h-4 w-4" />
      </TipButton>
      <TipButton label="Forward" disabled={!page.canGoForward} extraClass="cursor-pointer" onClick={() => runPageCommand(id, 'forward')}>
        <ArrowRight className="h-4 w-4" />
      </TipButton>
      <TipButton
        label={page.loading ? 'Stop' : 'Reload'}
        disabled={page.url === null}
        extraClass="cursor-pointer"
        onClick={() => (page.loading ? stopPage(id) : runPageCommand(id, 'reload'))}
      >
        <IconSwap active={page.loading} from={<RotateCw className="h-4 w-4" />} to={<X className="h-4 w-4" />} />
      </TipButton>
      <AddressBar id={id} url={page.url} inputRef={addressRef} onGo={onGo} />
      <CollapseOf axis="x" value={hasPage ? page.width : null}>
        {(width) => (
          <button
            type="button"
            title="Fit the panel"
            onClick={() => setPageWidth(id, null)}
            className="cursor-pointer whitespace-nowrap rounded px-1.5 py-1 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <RollingNumber value={PAGE_WIDTH_PX[width]} suffix=" px" />
          </button>
        )}
      </CollapseOf>
      <Collapse axis="x" open={hasPage && Math.round(page.zoom * 100) !== 100}>
        <button
          type="button"
          title="Reset zoom"
          onClick={() => runPageCommand(id, 'zoom-reset')}
          className="cursor-pointer rounded px-1.5 py-1 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <RollingNumber value={Math.round(page.zoom * 100)} suffix="%" />
        </button>
      </Collapse>
      <ErrorsButton id={id} page={page} composer={hasPage ? composer : null} />
      <TipButton
        label="Add an element to the chat"
        active={picking}
        disabled={!hasPage || !composer}
        extraClass="cursor-pointer"
        onClick={() => runPageCommand(id, 'pick')}
      >
        <SquareMousePointer className="h-4 w-4" />
      </TipButton>
      <ScreenshotButton id={id} composer={hasPage ? composer : null} label="Add a screenshot to the chat" />
      <PageMenu id={id} page={page} hasPage={hasPage} />
    </ToolRow>
  );
}

function selectAllOnFirstClick(event: MouseEvent<HTMLInputElement>): void {
  if (document.activeElement === event.currentTarget) return;
  event.preventDefault();
  event.currentTarget.focus();
}

function AddressBar({
  id,
  url,
  inputRef,
  onGo,
}: {
  id: string;
  url: string | null;
  inputRef: RefObject<HTMLInputElement | null>;
  onGo: (url: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const editing = draft !== null;
  // Selected only once the full address has taken the short one's place.
  useLayoutEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing, inputRef]);
  return (
    <input
      ref={inputRef}
      {...{ [ADDRESS_BAR_ATTR]: '' }}
      value={draft ?? (url ? displayAddress(url) : '')}
      onMouseDown={selectAllOnFirstClick}
      onFocus={() => setDraft(url ?? '')}
      onBlur={() => setDraft(null)}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter') {
          const next = parseAddress(e.currentTarget.value);
          if (next === null) return;
          e.preventDefault();
          e.currentTarget.blur();
          onGo(next);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.currentTarget.blur();
          if (url !== null) focusPage(id);
        }
      }}
      placeholder="Search or enter an address"
      aria-label="Address"
      spellCheck={false}
      autoComplete="off"
      autoCapitalize="off"
      className="h-7 min-w-0 flex-1 rounded-md bg-foreground/[0.05] px-2.5 font-mono text-xs text-foreground transition-colors placeholder:text-muted-foreground hover:bg-foreground/[0.07] focus:bg-foreground/[0.08] focus:outline-none"
    />
  );
}

function ErrorsButton({ id, page, composer }: { id: string; page: BrowserPage; composer: ComposerTarget | null }) {
  const add = async () => {
    const errors = await takePageErrors(id);
    if (errors.length > 0 && page.url !== null) composer?.addAnnotation(errorsQuote(page.url, errors), 'errors');
  };
  return (
    <Collapse axis="x" open={page.newErrorCount > 0 && composer !== null}>
      <TipButton
        label={page.newErrorCount === 1 ? 'Add the console error to the chat' : 'Add the console errors to the chat'}
        extraClass="flex cursor-pointer items-center gap-1 text-red-600 hover:text-red-600 dark:text-red-400 dark:hover:text-red-400"
        onClick={() => void add()}
      >
        <CircleAlert className="h-4 w-4" />
        <span className="font-mono text-[11px]">
          <RollingNumber value={Math.max(1, page.newErrorCount)} />
        </span>
      </TipButton>
    </Collapse>
  );
}

function PageMenu({ id, page, hasPage }: { id: string; page: BrowserPage; hasPage: boolean }) {
  const [copied, setCopied] = useState(false);
  const { url } = page;
  const copyAddress = async () => {
    if (url === null) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard refused (the window lost the focus): nothing to undo.
    }
  };
  const devToolsKeys = isMacPlatform()
    ? comboKeycaps({ code: 'KeyI', meta: true, alt: true, shift: false })
    : comboKeycaps({ code: 'KeyI', meta: true, alt: false, shift: true });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="More actions"
          disabled={url === null}
          className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[14rem] text-xs">
        <DropdownMenuItem
          className="text-xs"
          disabled={!hasPage}
          // The menu gives the focus back to its button as it closes.
          onSelect={() => setTimeout(() => runPageCommand(id, 'find'), 0)}
        >
          <Search className="size-3.5" />
          Find in page
          <Kbd className="ml-auto" keys={comboKeycaps({ code: 'KeyF', meta: true, alt: false, shift: false })} />
        </DropdownMenuItem>
        <div className="flex items-center gap-2 px-2 py-0.5 text-foreground">
          <ZoomIn className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="flex-1">Zoom</span>
          <ZoomButton label="Zoom out" disabled={!hasPage} onClick={() => runPageCommand(id, 'zoom-out')}>
            <Minus className="h-3.5 w-3.5" />
          </ZoomButton>
          <button
            type="button"
            title="Reset zoom"
            disabled={!hasPage}
            onClick={() => runPageCommand(id, 'zoom-reset')}
            className="w-12 cursor-pointer rounded py-1 text-center font-mono text-[11px] tabular-nums hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RollingNumber value={Math.round(page.zoom * 100)} suffix="%" />
          </button>
          <ZoomButton label="Zoom in" disabled={!hasPage} onClick={() => runPageCommand(id, 'zoom-in')}>
            <Plus className="h-3.5 w-3.5" />
          </ZoomButton>
        </div>
        <div className="flex items-center gap-2 px-2 py-0.5 text-foreground">
          <MonitorSmartphone className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="flex-1">Width</span>
          <WidthButton label={`Phone, ${PAGE_WIDTH_PX.phone} px`} id={id} width="phone" page={page} disabled={!hasPage}>
            <Smartphone className="h-3.5 w-3.5" />
          </WidthButton>
          <WidthButton label={`Tablet, ${PAGE_WIDTH_PX.tablet} px`} id={id} width="tablet" page={page} disabled={!hasPage}>
            <Tablet className="h-3.5 w-3.5 rotate-90" />
          </WidthButton>
          <WidthButton label="Fit the panel" id={id} width={null} page={page} disabled={!hasPage}>
            <MoveHorizontal className="h-3.5 w-3.5" />
          </WidthButton>
        </div>
        <DropdownMenuItem className="text-xs" disabled={!hasPage} onSelect={() => runPageCommand(id, 'devtools')}>
          <Code className="size-3.5" />
          Developer tools
          <Kbd className="ml-auto" keys={devToolsKeys} />
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="text-xs"
          onSelect={(e) => {
            e.preventDefault();
            void copyAddress();
          }}
        >
          <IconSwap active={copied} from={<LinkIcon className="size-3.5" />} to={<Check className="size-3.5" />} />
          {copied ? 'Copied' : 'Copy address'}
        </DropdownMenuItem>
        <DropdownMenuItem className="text-xs" onSelect={() => url !== null && openExternalUrl(url)}>
          <ExternalLink className="size-3.5" />
          Open in default browser
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function WidthButton({
  label,
  id,
  width,
  page,
  disabled,
  children,
}: {
  label: string;
  id: string;
  width: PageWidth | null;
  page: BrowserPage;
  disabled: boolean;
  children: React.ReactNode;
}) {
  const chosen = page.width === width;
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={chosen}
      title={label}
      disabled={disabled}
      onClick={() => setPageWidth(id, width)}
      className={cn(
        'cursor-pointer rounded p-1 transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40',
        chosen ? 'bg-foreground/[0.1] text-foreground' : 'text-muted-foreground',
      )}
    >
      {children}
    </button>
  );
}

function ZoomButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="cursor-pointer rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
    >
      {children}
    </button>
  );
}

function PageFindBar({
  id,
  found,
  asked,
  onClose,
}: {
  id: string;
  found: BrowserPage['found'];
  asked: number;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  useEffect(() => () => stopFinding(id), [id]);
  return (
    <ChatFindBar
      label="Find in page"
      query={query}
      focusToken={asked}
      onQueryChange={(next) => {
        setQuery(next);
        findInPage(id, next, 'first');
      }}
      matchCount={found?.total ?? null}
      activeOrdinal={found?.active ?? 0}
      onNext={() => findInPage(id, query, 'next')}
      onPrev={() => findInPage(id, query, 'previous')}
      onClose={() => {
        onClose();
        focusPage(id);
      }}
    />
  );
}

function BlankTab() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 pb-[12vh] text-center">
      <Globe className="h-6 w-6 text-muted-foreground/60" strokeWidth={1.5} />
      <p className="max-w-[20rem] text-balance text-xs text-muted-foreground">
        Enter any address above. Links in a chat or a terminal can open here too.
      </p>
    </div>
  );
}

function OutOfReach({ id, url }: { id: string; url: string }) {
  const { machineId } = useWorkspace().identity;
  const { machines } = useMachines();
  const machine = machineLabeler(machines)(machineId) ?? 'another computer';
  const host = hostLabel(url);
  return (
    <PageMessage
      title={`${host} is on ${machine}`}
      detail="The browser on this computer can't reach it."
      action={`Open ${host} on this computer`}
      onAction={() => openLocalhostOnThisComputer(id)}
    />
  );
}

function PageMessage({
  title,
  detail,
  action,
  busy = false,
  onAction,
}: {
  title: string;
  detail: string | null;
  action: string;
  busy?: boolean;
  onAction: () => void;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 px-6 pb-[12vh] text-center" role="status">
      <p className="max-w-full break-words text-sm text-foreground">{title}</p>
      {detail && <p className="max-w-[24rem] text-balance text-xs text-muted-foreground">{detail}</p>}
      <Button variant="outline" size="sm" className="mt-3 cursor-pointer" disabled={busy} onClick={onAction}>
        {action}
      </Button>
    </div>
  );
}
