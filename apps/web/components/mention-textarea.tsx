'use client';

import {
  forwardRef,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { ChipTextarea, type ChipTextareaHandle } from '@/components/chip-textarea/chip-textarea';
import { useFileMentions } from '@/lib/hooks/use-file-mentions';
import { useReferenceCandidates } from '@/lib/hooks/use-references';
import { ReferenceSuggestions } from '@/components/dashboard/reference-suggestions';
import { detectReferenceQuery, detectTriggerToken } from '@/lib/composer-references';
import type { FileMention, ReferenceCandidate, ReferenceKind } from '@/lib/backend-api';
import { referenceMarkdown } from '@/lib/reference-links';
import { fileMentionText } from '@/lib/user-message-parts';
import { isImeComposing } from '@/lib/ime';
import { matchFileMentions, searchableFileMentions } from '@/lib/file-mention-match';
import { FileMentionRows } from '@/components/dashboard/file-mention-suggestions';

/** Keep in sync with the panel's `max-h-[320px]` class. */
const MENTION_PANEL_MAX_HEIGHT = 320;

export interface MentionTextareaProps {
  value: string;
  onChange: (value: string) => void;
  projectPath?: string;
  // Machine the project lives on. With it, mentions read the live daemon index
  // (so files the agent just created are mentionable); without it they read the
  // CLI-synced copy in the DB, which only refreshes when a session starts.
  machineId?: string | null;
  // Machine object when the caller has one — lets the store skip an RPC that
  // an older daemon can't serve. Optional; the store copes without it.
  machine?: { metadata?: Record<string, unknown> | null } | null;
  mentionsEnabled?: boolean;
  /**
   * Enable the `#` trigger: a picker over the user's own sessions, tasks and
   * automations. Off by default — only the surfaces that can act on a pick
   * (today, the session composer and the new-session prompt) turn it on.
   */
  referencesEnabled?: boolean;
  /** Session doing the referencing; dropped from the candidates. */
  referenceExcludeSessionId?: string | null;
  /** Any other item to leave out of the list (the task being edited). */
  referenceExclude?: { kind: ReferenceKind; id: string };
  /**
   * A `#` row was chosen. Its link (lib/reference-links) is already in the
   * text, drawn as a chip, by the time this fires: the caller's job is what
   * the reference means (its context block), not the text.
   */
  onReferencePick?: (item: ReferenceCandidate) => void;
  /** Reports either picker being open, so the caller can hide its own panel. */
  onMentionOpenChange?: (open: boolean) => void;
  // Increment to imperatively insert "@" at the cursor and open the mention
  // panel — the web counterpart of the mobile Add-to-chat sheet's "Mention
  // files" action. Each new value (vs. the previous render) triggers one insert.
  openMentionSignal?: number;
  /** The same imperative entry point for "#". */
  openReferenceSignal?: number;
  // Render the suggestion panel into a body portal, positioned above the
  // textarea. Needed inside scroll containers and dialogs, where the default
  // absolutely-positioned panel is clipped by an `overflow` ancestor. The
  // prompt boxes don't need it, so it stays opt-in.
  portalMentionPanel?: boolean;
  // Extra classes for the wrapper <div> around the field. The default
  // wrapper is content-height (`relative w-full`), so a `flex-1` on the
  // field alone can't grow it; pass e.g. `flex-1 min-h-0 flex flex-col`
  // here (and `h-full`/`flex-1` in `className`) to let it fill a flex column.
  containerClassName?: string;
  /** Classes for the editable field itself. */
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  onKeyDown?: (event: KeyboardEvent) => void;
  onPaste?: (event: ClipboardEvent) => void;
}

export const MentionTextarea = forwardRef<ChipTextareaHandle, MentionTextareaProps>(
  function MentionTextarea(
    {
      value,
      onChange,
      projectPath,
      machineId,
      machine,
      mentionsEnabled = true,
      referencesEnabled = false,
      referenceExcludeSessionId = null,
      referenceExclude,
      onReferencePick,
      onMentionOpenChange,
      openMentionSignal,
      openReferenceSignal,
      portalMentionPanel = false,
      containerClassName = '',
      className,
      placeholder,
      disabled,
      autoFocus,
      onKeyDown,
      onPaste,
    },
    ref
  ) {
    const fieldRef = useRef<ChipTextareaHandle | null>(null);
    const setField = useCallback(
      (handle: ChipTextareaHandle | null) => {
        fieldRef.current = handle;
        if (typeof ref === 'function') ref(handle);
        else if (ref) ref.current = handle;
      },
      [ref],
    );
    const containerRef = useRef<HTMLDivElement>(null);
    const fileListRef = useRef<HTMLDivElement>(null);

    const { files: fileMentions, refresh: refreshFileMentions } = useFileMentions({
      projectPath,
      machineId,
      machine,
      enabled: mentionsEnabled && !!projectPath,
    });

    // Stable scan slice — recomputes only when the file list changes, not on
    // every keystroke. Avoids re-allocating a 5k-element array per char.
    const searchableFiles = useMemo(() => searchableFileMentions(fileMentions), [fileMentions]);

    const [showFileMentions, setShowFileMentions] = useState(false);
    const [filteredFiles, setFilteredFiles] = useState<FileMention[]>([]);
    const [selectedFileIndex, setSelectedFileIndex] = useState(0);
    const lastSearchKeyRef = useRef<string | null>(null);
    const prevOpenSignalRef = useRef(openMentionSignal);
    const prevReferenceSignalRef = useRef(openReferenceSignal);
    const didRefreshMentionsRef = useRef(false);

    // `#` picker. The query doubles as the open flag: null = closed. There is
    // no local index to filter (sessions/tasks/automations live server-side),
    // so the hook debounces a request per keystroke instead.
    const [referenceQuery, setReferenceQuery] = useState<string | null>(null);
    const referenceStartRef = useRef(0);
    // A `#` the panel has given up on: a query with a space in it found
    // nothing (so the words after the `#` are the message, not a title), or
    // Escape closed it. Typing on from there keeps it shut; editing the query
    // back to something shorter, or another `#`, opens it again.
    const settledRef = useRef<{ start: number; query: string } | null>(null);
    const [selectedRefIndex, setSelectedRefIndex] = useState(0);
    const refListRef = useRef<HTMLDivElement>(null);
    const {
      items: referenceCandidates,
      answeredQuery,
      isLoading: referencesLoading,
      unavailable: referencesUnavailable,
    } = useReferenceCandidates({
      query: referenceQuery,
      excludeSessionId: referenceExcludeSessionId,
      enabled: referencesEnabled,
    });
    const referenceItems = useMemo(
      () =>
        referenceExclude
          ? referenceCandidates.filter(
              (r) => !(r.kind === referenceExclude.kind && r.id === referenceExclude.id),
            )
          : referenceCandidates,
      [referenceCandidates, referenceExclude],
    );
    const showReferences = referenceQuery !== null;

    useEffect(() => {
      if (referenceQuery === null || answeredQuery !== referenceQuery) return;
      if (referenceItems.length > 0 || !/\s/.test(referenceQuery)) return;
      settledRef.current = { start: referenceStartRef.current, query: referenceQuery };
      setReferenceQuery(null);
    }, [referenceQuery, answeredQuery, referenceItems.length]);

    const closeReferences = useCallback(() => {
      settledRef.current = { start: referenceStartRef.current, query: '' };
      setReferenceQuery(null);
    }, []);

    useEffect(() => {
      onMentionOpenChange?.(showFileMentions || showReferences);
    }, [showFileMentions, showReferences, onMentionOpenChange]);

    // One background refresh per mount, fired the first time the panel opens.
    // Mirrors the mobile policy in `agent_chat_model.dart`: the list on screen
    // keeps rendering while it runs, and the *next* `@` picks up whatever the
    // agent has created since. Refreshing on open rather than on every
    // keystroke keeps a monorepo scan off the typing path.
    useEffect(() => {
      if (!showFileMentions || didRefreshMentionsRef.current) return;
      didRefreshMentionsRef.current = true;
      refreshFileMentions();
    }, [showFileMentions, refreshFileMentions]);

    const focusField = useCallback(() => {
      fieldRef.current?.focus();
    }, []);

    const detectMention = useCallback(
      (masked: string, cursorIndex: number): boolean => {
        if (!mentionsEnabled) return false;
        const token = detectTriggerToken(masked, cursorIndex, '@');
        if (!token) return false;
        const searchText = token.query;

        // Skip the expensive fuzzy-match scan if the active search token hasn't
        // changed since the last keystroke (e.g., user moves the cursor inside
        // the token, or types a char that doesn't change the mention slice).
        const searchKey = `${token.start}:${searchText}`;
        if (searchKey === lastSearchKeyRef.current && showFileMentions) return true;
        lastSearchKeyRef.current = searchKey;

        const matches = matchFileMentions(searchableFiles, searchText);
        if (matches.length === 0) return false;
        startTransition(() => {
          setFilteredFiles(matches);
          setShowFileMentions(true);
          setSelectedFileIndex(0);
        });
        return true;
      },
      [searchableFiles, mentionsEnabled, showFileMentions]
    );

    /** Is the caret typing a `#` query? Opens/updates the reference panel.
     *
     * Cheap by construction: the panel's contents come from a debounced
     * request, so this only decides *which* query is live — there is no
     * per-keystroke scan the way `@` has over the file index.
     */
    const detectReference = useCallback(
      (masked: string, cursorIndex: number): boolean => {
        if (!referencesEnabled || referencesUnavailable) return false;
        const token = detectReferenceQuery(masked, cursorIndex);
        if (!token) return false;
        const settled = settledRef.current;
        if (settled && settled.start === token.start && token.query.startsWith(settled.query)) return false;
        referenceStartRef.current = token.start;
        setReferenceQuery(token.query);
        setSelectedRefIndex(0);
        return true;
      },
      [referencesEnabled, referencesUnavailable]
    );

    const handleChange = useCallback(
      (next: string) => {
        const field = fieldRef.current;
        const cursorIndex = field?.selectionStart ?? next.length;
        const masked = field?.maskedValue() ?? next;
        onChange(next);
        // `@` first: a `#` query runs on past spaces, so it can also cover an
        // `@` word being typed.
        const matched = detectMention(masked, cursorIndex);
        if (!matched && showFileMentions) setShowFileMentions(false);
        const matchedReference = !matched && detectReference(masked, cursorIndex);
        if (!matchedReference && showReferences) setReferenceQuery(null);
      },
      [onChange, detectMention, detectReference, showFileMentions, showReferences]
    );

    /** Type `trigger` at the caret; handleChange then opens its panel. */
    const insertTrigger = useCallback((trigger: '@' | '#') => {
      const field = fieldRef.current;
      if (!field) return;
      const start = field.selectionStart;
      const before = field.maskedValue().slice(0, start);
      const needsLeadingSpace = before.length > 0 && !/\s/.test(before[before.length - 1]);
      settledRef.current = null;
      field.replaceRange(start, field.selectionEnd, needsLeadingSpace ? ` ${trigger}` : trigger);
      // The menu this came from hands focus back to its button as it closes.
      requestAnimationFrame(() => field.focus());
    }, []);

    useEffect(() => {
      if (openMentionSignal === undefined || openMentionSignal === prevOpenSignalRef.current) {
        return;
      }
      prevOpenSignalRef.current = openMentionSignal;
      insertTrigger('@');
    }, [openMentionSignal, insertTrigger]);

    useEffect(() => {
      if (
        openReferenceSignal === undefined ||
        openReferenceSignal === prevReferenceSignalRef.current
      ) {
        return;
      }
      prevReferenceSignalRef.current = openReferenceSignal;
      insertTrigger('#');
    }, [openReferenceSignal, insertTrigger]);

    const pickReference = useCallback(
      (item: ReferenceCandidate) => {
        const inserted = referenceMarkdown(item);
        const field = fieldRef.current;
        if (field) {
          const caret = field.selectionStart;
          const masked = field.maskedValue();
          const token = detectReferenceQuery(masked, caret);
          const from = token ? token.start : caret;
          field.replaceRange(from, caret, masked.slice(caret).startsWith(' ') ? inserted : `${inserted} `);
        } else {
          onChange(`${value}${inserted} `);
        }
        setReferenceQuery(null);
        onReferencePick?.(item);
        focusField();
      },
      [value, onChange, onReferencePick, focusField]
    );

    const insertFileMention = useCallback(
      (filePath: string) => {
        const inserted = fileMentionText(filePath);
        const field = fieldRef.current;
        if (!field) {
          onChange(`${value}${inserted} `);
          return;
        }
        const caret = field.selectionStart;
        const masked = field.maskedValue();
        const token = detectTriggerToken(masked, caret, '@');
        const from = token ? token.start : caret;
        const to = token ? token.end : caret;
        field.replaceRange(from, to, masked.slice(to).startsWith(' ') ? inserted : `${inserted} `);
      },
      [value, onChange]
    );

    const handleKeyDown = useCallback(
      (e: KeyboardEvent) => {
        // While an IME is composing (e.g. Chinese Pinyin), Enter/Arrows/Escape
        // belong to the candidate window — they commit/navigate/cancel a
        // candidate, they don't send. Hand every key back to the field
        // natively: don't intercept the mention dropdown and don't delegate to
        // the parent's onKeyDown (which would send).
        if (isImeComposing(e)) return;

        if (showFileMentions) {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setSelectedFileIndex((prev) =>
              prev < filteredFiles.length - 1 ? prev + 1 : 0
            );
            return;
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            setSelectedFileIndex((prev) =>
              prev > 0 ? prev - 1 : filteredFiles.length - 1
            );
            return;
          }
          if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
            e.preventDefault();
            if (filteredFiles[selectedFileIndex]) {
              insertFileMention(filteredFiles[selectedFileIndex].path);
              setShowFileMentions(false);
              focusField();
            }
            return;
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            setShowFileMentions(false);
            return;
          }
        }

        if (showReferences) {
          // Arrows and Enter only belong to the panel while it has rows —
          // otherwise they stay caret movement and send, as the user expects
          // from a panel that is visibly saying "no matches".
          if (referenceItems.length > 0) {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSelectedRefIndex((prev) =>
                prev < referenceItems.length - 1 ? prev + 1 : 0
              );
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSelectedRefIndex((prev) =>
                prev > 0 ? prev - 1 : referenceItems.length - 1
              );
              return;
            }
            if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
              e.preventDefault();
              const item = referenceItems[selectedRefIndex];
              if (item) pickReference(item);
              return;
            }
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            closeReferences();
            return;
          }
        }
        onKeyDown?.(e);
      },
      [
        showFileMentions,
        filteredFiles,
        selectedFileIndex,
        insertFileMention,
        showReferences,
        referenceItems,
        selectedRefIndex,
        pickReference,
        closeReferences,
        focusField,
        onKeyDown,
      ]
    );

    useEffect(() => {
      if (showFileMentions && fileListRef.current) {
        const el = fileListRef.current.children[selectedFileIndex] as
          | HTMLElement
          | undefined;
        el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }, [selectedFileIndex, showFileMentions]);

    // Reference rows are one wrapper <div> each (the group heading rides
    // inside its group's first wrapper), so index maps straight to a child.
    useEffect(() => {
      if (!showReferences || !refListRef.current) return;
      const el = refListRef.current.children[selectedRefIndex] as
        | HTMLElement
        | undefined;
      el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, [selectedRefIndex, showReferences]);

    useEffect(() => {
      if (!showFileMentions && !showReferences) return;
      const closeAll = () => {
        setShowFileMentions(false);
        if (showReferences) closeReferences();
      };
      const handleEscape = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          closeAll();
        }
      };
      const handleClick = (e: MouseEvent) => {
        const target = e.target as Node;
        // The panel is a sibling of the container when portalled, so check it
        // too — otherwise this mousedown closes the list before the result's
        // click lands and selection silently does nothing.
        const inside =
          containerRef.current?.contains(target) || fileListRef.current?.contains(target);
        if (!inside) closeAll();
      };
      document.addEventListener('keydown', handleEscape);
      document.addEventListener('mousedown', handleClick);
      return () => {
        document.removeEventListener('keydown', handleEscape);
        document.removeEventListener('mousedown', handleClick);
      };
    }, [showFileMentions, showReferences, closeReferences]);

    // Viewport coordinates for the portalled panel: sits above the textarea
    // like the inline one, flipping below when there isn't room. Measured each
    // time the panel opens (and on the file list changing, which resizes it).
    const [portalPanelStyle, setPortalPanelStyle] = useState<React.CSSProperties>();
    const panelOpen =
      (showFileMentions && filteredFiles.length > 0) || showReferences;

    useEffect(() => {
      if (!portalMentionPanel || !panelOpen) return;
      const measure = () => {
        const rect = containerRef.current?.getBoundingClientRect();
        // Anchor vertically to the caret line, not the field edges: in a tall
        // expanded field the bottom can be far below the line being typed.
        const caret = fieldRef.current?.caretRect();
        if (!rect || !caret) return;
        const spaceAbove = caret.top;
        const openDown = spaceAbove < MENTION_PANEL_MAX_HEIGHT + 16;
        setPortalPanelStyle({
          left: rect.left,
          width: rect.width,
          maxHeight: Math.max(
            120,
            Math.min(
              MENTION_PANEL_MAX_HEIGHT,
              (openDown ? window.innerHeight - caret.bottom : spaceAbove) - 16,
            ),
          ),
          ...(openDown
            ? { top: caret.bottom + 8 }
            : { bottom: window.innerHeight - caret.top + 8 }),
        });
      };
      measure();
      window.addEventListener('resize', measure);
      window.addEventListener('scroll', measure, true);
      return () => {
        window.removeEventListener('resize', measure);
        window.removeEventListener('scroll', measure, true);
      };
      // `value` is included so the panel follows the caret as the token is
      // typed, not just when the match count changes.
    }, [portalMentionPanel, panelOpen, filteredFiles.length, referenceItems.length, value]);

    const panel = panelOpen && (
      <div
        ref={fileListRef}
        style={portalMentionPanel ? portalPanelStyle : undefined}
        className={
          portalMentionPanel
            ? 'fixed bg-popover border border-border rounded-lg shadow-lg overflow-y-auto z-50 max-h-[320px] custom-scrollbar'
            : 'absolute bottom-full left-0 right-0 mb-2 bg-popover border border-border rounded-lg shadow-lg overflow-y-auto z-50 max-h-[320px] custom-scrollbar'
        }
      >
        {showReferences ? (
          <ReferenceSuggestions
            items={referenceItems}
            selectedIndex={selectedRefIndex}
            isLoading={referencesLoading}
            onSelect={pickReference}
            onHover={setSelectedRefIndex}
            listRef={refListRef}
          />
        ) : (
        <FileMentionRows
          files={filteredFiles}
          selectedIndex={selectedFileIndex}
          onSelect={(file) => {
            insertFileMention(file.path);
            setShowFileMentions(false);
            focusField();
          }}
          onHover={setSelectedFileIndex}
        />
        )}
      </div>
    );

    return (
      <div ref={containerRef} className={`relative w-full ${containerClassName}`}>
        {portalMentionPanel
          ? panel && createPortal(panel, document.body)
          : panel}
        <ChipTextarea
          ref={setField}
          value={value}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onPaste={onPaste}
          placeholder={placeholder}
          disabled={disabled}
          autoFocus={autoFocus}
          className={className}
        />
      </div>
    );
  }
);
