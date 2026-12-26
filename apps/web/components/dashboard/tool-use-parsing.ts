/**
 * Pure parsing/summarizing of agent tool-use message content.
 * Ported from the instance page's former inline formatUsingToolMessage /
 * formatToolPattern helpers; kept JSX-free so it is unit-testable.
 */

export type ToolUseAgentType = 'claude' | 'codex' | 'opencode';

export interface ParsedToolUse {
  toolName: string;
  toolDescription: string;
  remainingContent: string;
  isMultilineDescription: boolean;
}

/** Cheap first-line screen for "is this a tool-use message at all". */
export function isToolUseContent(content: string): boolean {
  const trimmed = content.trim();
  return (
    trimmed.startsWith('Using tool:') ||
    trimmed.startsWith('🔧 Using tool:') ||
    trimmed.startsWith('🔧') ||
    trimmed.startsWith('**Exec:**') ||
    (content.includes('✏️ Applying patch to') && content.includes('file (+'))
  );
}

/** Full parse; null when the content isn't a recognizable tool-use message. */
export function parseToolUse(content: string, agentType: ToolUseAgentType): ParsedToolUse | null {
  let processedContent = content;

  // Codex appends status lines; keep only the part before them.
  if (agentType === 'codex') {
    const lines = processedContent.split('\n');
    const statusIndex = lines.findIndex((line) => /\*\*Status:\*\*/.test(line.trim()));
    if (statusIndex !== -1) {
      processedContent = lines.slice(0, statusIndex).join('\n');
    }
  }

  if (!isToolUseContent(processedContent)) return null;
  return formatToolPattern(processedContent);
}

const TOOL_HEADER = String.raw`(?:🔧\s*)?Using tool:\s*(?:\*\*)?((?:[^*-]|-(?=\w))+?)(?:\*\*)?`;
const TOOL_HEADER_LINE = new RegExp(String.raw`${TOOL_HEADER}(?:\s+-\s*(.+))?$`);
const TOOL_HEADER_MULTILINE = new RegExp(String.raw`${TOOL_HEADER}(?:\s+-\s*([\s\S]*))?$`);

function formatToolPattern(content: string): ParsedToolUse | null {
  const lines = content.split('\n');
  const firstLine = lines[0].trim();

  let toolName = '';
  let toolDescription = '';
  let isMultilineDescription = false;
  let remainingContent = lines.length > 1 ? lines.slice(1).join('\n').trim() : '';

  // Parse codex pattern like "**Exec:** `command`"
  const codexMatch = firstLine.match(/\*\*Exec:\*\*\s*(.*)/);
  if (codexMatch) {
    toolName = 'Exec';
    toolDescription = codexMatch[1]?.replace(/bash -lc |zsh -lc /, '') || '';

    if (toolDescription.startsWith('`') && !toolDescription.endsWith('`')) {
      // Opening backtick but not closing on the same line — multiline command.
      isMultilineDescription = true;
      const fullMatch = content.match(/\*\*Exec:\*\*\s*([\s\S]*)/);
      if (fullMatch) {
        toolDescription = fullMatch[1].replace(/bash -lc |zsh -lc /, '');
        remainingContent = '';
      }
    }

    if (toolDescription.startsWith('`ls')) {
      toolName = 'List';
    } else if (
      toolDescription.startsWith('`rg') ||
      toolDescription.startsWith('`ripgrep') ||
      toolDescription.startsWith('`grep')
    ) {
      toolName = 'Search';
    } else if (/sed\s+-n\s+'(\d+),(\d+)p'/.test(toolDescription)) {
      toolName = 'Read';
    } else if (/<<\s*'([^']+)'/.test(toolDescription)) {
      // Heredoc command like `python - <<'PY'`
      if (!isMultilineDescription) {
        toolDescription += '`';
        remainingContent = formatHeredocInContent(content);
      }
    }

    return { toolName, toolDescription, remainingContent, isMultilineDescription };
  }

  // Codex git-patch output: "✏️ Applying patch to 1 file (+12 -3)"
  if (firstLine.includes('✏️ Applying patch to') && firstLine.includes('file (+')) {
    toolName = 'Edited';
    const patchMatch = firstLine.match(/✏️ Applying patch to \d+ file \(([^)]+)\)/);
    if (patchMatch) {
      toolDescription = patchMatch[1] || '';
      if (lines.length > 2) {
        const fileName = lines[1].trim().replace('└ ', '');
        toolDescription = `\`${fileName}\` ${toolDescription}`;
        remainingContent = lines
          .slice(2)
          .filter((line) => !line.startsWith(`**${fileName}`))
          .join('\n')
          .trim();
      }
    }
    return { toolName, toolDescription, remainingContent, isMultilineDescription };
  }

  // Standard patterns: "Using tool: **Edit** - `/path`", "🔧 Using tool: Bash - `cmd`"
  const match = firstLine.match(TOOL_HEADER_LINE);
  if (!match) return null;

  toolName = match[1]?.trim() || '';
  toolDescription = match[2]?.trim() || '';

  if (toolDescription.startsWith('`') && !toolDescription.endsWith('`')) {
    isMultilineDescription = true;
    const fullContentMatch = content.match(TOOL_HEADER_MULTILINE);
    if (fullContentMatch && fullContentMatch[2]) {
      toolDescription = fullContentMatch[2].trim();
      remainingContent = '';
    }
  }

  if (toolName === 'TodoWrite') {
    toolName = 'Todos';
  }

  return { toolName, toolDescription, remainingContent, isMultilineDescription };
}

/** Wrap heredoc bodies (`cmd <<'PY' … PY`) in a code fence. */
function formatHeredocInContent(content: string): string {
  if (content.includes('<<') && /<<\s*'([^']+)'/.test(content)) {
    const heredocMatch = content.match(/<<\s*'([^']+)'/);
    if (heredocMatch) {
      const delimiter = heredocMatch[1] || '';
      const lines = content.split('\n');
      let startIndex = -1;
      let endIndex = -1;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].includes(`<<'${delimiter}'`)) {
          startIndex = i + 1;
        } else if (lines[i].trim().startsWith(delimiter) && startIndex !== -1) {
          endIndex = i;
          break;
        }
      }
      if (startIndex !== -1 && endIndex !== -1) {
        const newLines = [...lines];
        newLines.splice(startIndex, 0, '```');
        newLines.splice(endIndex + 1, 0, '```');
        return newLines.join('\n');
      }
    }
  }
  return content;
}

export interface ToolUseSummary {
  name: string;
  /** One-line description with backticks stripped ('' when hidden, e.g. Todos). */
  description: string;
  /** Basename when the description is a single path-like token. */
  fileName: string | null;
  fullPath: string | null;
  /** "+N -M" when the agent reported line counts. */
  diffStat: string | null;
  /** There is hidden content (code block / output) beyond the summary line. */
  hasDetail: boolean;
}

/**
 * Derive "+N -M" from fenced code blocks in the detail content (diff-style
 * lines starting with a single +/-). Null when the blocks don't look like a
 * diff at all — e.g. a Write tool dumping raw file content.
 */
export function computeDiffStatFromContent(content: string): string | null {
  if (!content.includes('```')) return null;
  let additions = 0;
  let deletions = 0;
  let inFence = false;
  for (const line of content.split('\n')) {
    if (line.trimStart().startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) continue;
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
  }
  if (additions === 0 && deletions === 0) return null;
  return `+${additions} -${deletions}`;
}

/**
 * Header label for a run of tool uses: distinct tool actions in first-use
 * order, deduped, each with its count — commands run, or distinct files
 * touched ("a file"/"N files"), or MCP calls made. The whole label is
 * sentence-cased: only the very first letter is capitalized, later segments
 * stay lowercase.
 * e.g. "Run 2 commands, edit 2 files, read a file". Falls back to
 * "N tool uses" when nothing parses.
 */
export function describeToolRun(
  contents: string[],
  agentType: ToolUseAgentType,
  options?: { excludeFileEdits?: boolean },
): string {
  interface ToolAggregate {
    name: string;
    count: number;
    files: Set<string>;
    hasFile: boolean;
    /** Distinct command text, for shell tools — an ACP agent cards a command
     *  twice, once as it starts and once with its output, and that is still
     *  one command. */
    commands: Set<string>;
  }
  const order: ToolAggregate[] = [];
  const byName = new Map<string, ToolAggregate>();
  for (const content of contents) {
    const parsed = parseToolUse(content, agentType);
    if (!parsed) continue;
    const summary = summarizeToolUse(parsed);
    // Edits are surfaced as their own file chips, so callers can drop them from
    // the run label and keep only the other actions ("Run a command", …).
    if (options?.excludeFileEdits && editedFilesOf(parsed).length > 0) continue;
    const key = isMcpToolName(summary.name) ? MCP_TOOL_PREFIX : summary.name;
    let aggregate = byName.get(key);
    if (!aggregate) {
      aggregate = { name: key, count: 0, files: new Set(), hasFile: false, commands: new Set() };
      byName.set(key, aggregate);
      order.push(aggregate);
    }
    aggregate.count += 1;
    aggregate.commands.add(summary.description);
    if (summary.fullPath) {
      aggregate.hasFile = true;
      aggregate.files.add(summary.fullPath);
    }
  }
  if (order.length === 0) {
    // Excluding edits from an all-edit run leaves nothing to label.
    return options?.excludeFileEdits ? '' : `${contents.length} tool uses`;
  }
  const segments = order.map((aggregate) => {
    // Shell tools read better as an action than a name; count the commands run.
    if (isShellToolName(aggregate.name)) {
      const commands = aggregate.commands.size;
      return commands > 1 ? `Run ${commands} commands` : 'Run a command';
    }
    if (isMcpToolName(aggregate.name)) {
      return aggregate.count > 1 ? `Make ${aggregate.count} MCP calls` : 'Make an MCP call';
    }
    // File tools count the distinct files they touched.
    if (aggregate.hasFile) {
      return aggregate.files.size > 1
        ? `${aggregate.name} ${aggregate.files.size} files`
        : `${aggregate.name} a file`;
    }
    return aggregate.name;
  });
  // Sentence case: keep the first segment as-is, lowercase the rest's leads.
  return segments
    .map((segment, index) => (index === 0 ? segment : lowerFirst(segment)))
    .join(', ');
}

/** Lowercase only the first character, leaving the rest untouched. */
function lowerFirst(text: string): string {
  return text ? text[0].toLowerCase() + text.slice(1) : text;
}

/**
 * Distinct tool names in a run, in first-use order — used to choose the single
 * icon that stands in for a collapsed tool-use group. Mirrors describeToolRun's
 * parse loop but returns the raw names instead of a human-readable label.
 */
export function toolNamesInRun(contents: string[], agentType: ToolUseAgentType): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const content of contents) {
    const parsed = parseToolUse(content, agentType);
    if (!parsed) continue;
    const { name } = summarizeToolUse(parsed);
    if (name && !seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

/** True for the shell tools: Claude's Bash, codex's Exec, and the ACP
 *  wrapper's Execute (the `execute` kind every ACP agent's shell maps to). */
export function isShellToolName(name: string): boolean {
  const normalized = name.toLowerCase().replace(/[^a-z]/g, '');
  return normalized === 'bash' || normalized === 'exec' || normalized === 'execute';
}

const MCP_TOOL_PREFIX = 'mcp__';

function isMcpToolName(name: string): boolean {
  return name.startsWith(MCP_TOOL_PREFIX);
}

/** True for the tools that create or modify a file (Edit/Write/MultiEdit/
 *  NotebookEdit, plus codex's "Edited" patch) — as opposed to Read/Search/Bash. */
export function isFileEditToolName(name: string): boolean {
  const normalized = name.toLowerCase().replace(/[^a-z]/g, '');
  return (
    normalized === 'edit' ||
    normalized === 'edited' ||
    normalized === 'write' ||
    normalized === 'multiedit' ||
    normalized === 'notebookedit'
  );
}

/**
 * The label to show for a file: the path relative to the project root when the
 * file lives under it, otherwise the basename. Handles absolute paths (strip
 * the root prefix) and paths the agent already reported relative to its cwd
 * (shown as-is, since the cwd is the project root). Falls back to the basename
 * for absolute paths outside the project or when the root is unknown.
 */
export function relativizeFilePath(
  fullPath: string | null,
  fileName: string,
  projectPath?: string | null,
): string {
  if (!fullPath) return fileName;
  const isAbsolute = fullPath.startsWith('/') || /^[A-Za-z]:[\\/]/.test(fullPath);
  if (projectPath) {
    const root = projectPath.replace(/\/+$/, '');
    if (fullPath === root) return fileName;
    if (fullPath.startsWith(`${root}/`)) return fullPath.slice(root.length + 1);
  }
  // Already relative to the agent's cwd (= project root) — keep it, drop "./".
  if (!isAbsolute) return fullPath.replace(/^\.\//, '');
  // Absolute path outside the project, or unknown project — just the basename.
  return fileName;
}

export interface EditedFileSummary {
  /** The editing tool's display name ("Edit", "Write", "MultiEdit", "Edited", "Delete"). */
  toolName: string;
  fileName: string;
  fullPath: string;
  /** "+N -M" when known (reported or derived from the diff), else null. */
  diffStat: string | null;
  /** Fenced diff/code content to preview on hover ('' when there is none). */
  diffContent: string;
  deleted: boolean;
}

const ROOTED_PATH = /^(?:~?\/|[A-Za-z]:[\\/])/;

/** An ACP title such as `Writing to src/a.ts` is not a path, so one with spaces
 *  must be rooted. */
function editedPath(description: string): string | null {
  const path = /^`([^`]+)`/.exec(description.trim())?.[1].trim();
  if (!path) return null;
  if (ROOTED_PATH.test(path)) return path;
  return !/\s/.test(path) && /[\\/]|\.\w+$/.test(path) ? path : null;
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * Codex sends the bare file text in a diff fence, where a Markdown list item
 * would otherwise count as a removed line. A body in another fence may be a
 * shortened preview, so its stat is unknown.
 */
function wholeFileDiffStat(content: string, sign: '+' | '-'): string | null {
  const lines = content.split('\n');
  const open = lines.findIndex((line) => line.startsWith('```'));
  const close = lines.findLastIndex((line) => line.startsWith('```'));
  if (open < 0 || close <= open) return null;
  const body = lines.slice(open + 1, close);
  const isDiff =
    body.some((line) => line.startsWith('@@ ')) || body.every((line) => line === '' || line.startsWith(sign));
  if (isDiff) return computeDiffStatFromContent(content);
  if (!lines[open].startsWith('```diff')) return null;
  return sign === '+' ? `+${body.length} -0` : `+0 -${body.length}`;
}

function fileChange(
  toolName: string,
  fullPath: string,
  diffContent: string,
  editStat: string | null,
): EditedFileSummary {
  const deleted = toolName === 'Delete';
  const whole = deleted || toolName === 'Write';
  return {
    toolName,
    fileName: baseName(fullPath),
    fullPath,
    diffStat: whole ? wholeFileDiffStat(diffContent, deleted ? '-' : '+') : editStat,
    diffContent,
    deleted,
  };
}

// The daemon's card for one Codex patch over several files
// (`_render_file_change` in codex/item_renderer.py).
const PATCHED_FILE = /(➕|❌|✏️)\s*`([^`]+)`/gu;
const PATCH_TOOL_NAMES = new Map([
  ['➕', 'Write'],
  ['❌', 'Delete'],
]);

function patchedFiles(parsed: ParsedToolUse): EditedFileSummary[] {
  const files = [...parsed.toolDescription.matchAll(PATCHED_FILE)].map(([, glyph, path]) => ({ glyph, path }));
  const body = `\n${parsed.remainingContent}`;
  const starts = files.map(({ path }) => body.indexOf(`\n**${path}**\n`));
  return files.map(({ glyph, path }, index) => {
    const start = starts[index];
    const next = starts.slice(index + 1).find((other) => other > start);
    const diff = start < 0 ? '' : body.slice(start + `\n**${path}**\n`.length, next).trim();
    return fileChange(PATCH_TOOL_NAMES.get(glyph) ?? 'Edit', path, diff, computeDiffStatFromContent(diff));
  });
}

function editedFilesOf(parsed: ParsedToolUse): EditedFileSummary[] {
  if (parsed.toolName === 'ApplyPatch') return patchedFiles(parsed);
  if (parsed.toolName !== 'Delete' && !isFileEditToolName(parsed.toolName)) return [];
  const summary = summarizeToolUse(parsed);
  const path = summary.fullPath ?? editedPath(parsed.toolDescription);
  return path ? [fileChange(summary.name, path, parsed.remainingContent, summary.diffStat)] : [];
}

export function editedFilesFromContent(content: string, agentType: ToolUseAgentType): EditedFileSummary[] {
  const parsed = parseToolUse(content, agentType);
  return parsed ? editedFilesOf(parsed) : [];
}

/** `+N -M` + `+P -Q` → `+(N+P) -(M+Q)`; a side that is unknown is skipped. */
function addDiffStats(a: string | null, b: string | null): string | null {
  const parse = (stat: string | null) => {
    const m = stat ? /^\+(\d+)\s+-(\d+)$/.exec(stat) : null;
    return m ? { plus: Number(m[1]), minus: Number(m[2]) } : null;
  };
  const x = parse(a);
  const y = parse(b);
  if (!x) return y ? b : null;
  if (!y) return a;
  return `+${x.plus + y.plus} -${x.minus + y.minus}`;
}

/**
 * The files a run edited, one entry per file in first-edit order. An agent
 * usually touches the same file several times in a run (an Edit per hunk, a
 * Write then a fix-up), and listing every message as its own chip repeated the
 * file over and over. Repeats fold into the first entry: its tool label stays
 * (so a chip doesn't flip between "Edit" and "Write" as a live run streams),
 * the `+N -M` stats add up across the known ones, and the diff bodies are
 * concatenated so the hover preview shows the whole run's changes to it.
 * `fileKey` gives every spelling of a path (absolute, relative) the same key.
 */
export function editedFilesInRun(
  contents: string[],
  agentType: ToolUseAgentType,
  fileKey: (path: string) => string = (path) => path,
): EditedFileSummary[] {
  const byPath = new Map<string, EditedFileSummary>();
  for (const edit of contents.flatMap((content) => editedFilesFromContent(content, agentType))) {
    const key = fileKey(edit.fullPath);
    const seen = byPath.get(key);
    byPath.set(
      key,
      seen
        ? {
            ...seen,
            diffStat: addDiffStats(seen.diffStat, edit.diffStat),
            diffContent: [seen.diffContent, edit.diffContent].filter((diff) => diff.trim()).join('\n\n'),
            deleted: edit.deleted,
          }
        : edit,
    );
  }
  return [...byPath.values()];
}

export function summarizeToolUse(parsed: ParsedToolUse): ToolUseSummary {
  const firstLine = parsed.isMultilineDescription
    ? parsed.toolDescription.replace(/^`/, '').trimStart().split('\n')[0]
    : parsed.toolDescription;
  let description = firstLine.replace(/`/g, '').trim();

  let diffStat: string | null = null;
  const diffMatch = description.match(/\+\d+\s+-\d+\s*$/);
  if (diffMatch) {
    diffStat = diffMatch[0].trim();
    description = description.slice(0, diffMatch.index).trim();
  }
  if (diffStat === null) {
    // Not reported by the agent — derive it from the diff code block.
    diffStat = computeDiffStatFromContent(parsed.remainingContent);
  }

  let fileName: string | null = null;
  let fullPath: string | null = null;
  if (description && !/\s/.test(description) && description.includes('/')) {
    fullPath = description;
    const parts = description.replace(/\/+$/, '').split('/');
    fileName = parts[parts.length - 1] || description;
  }

  if (parsed.toolName === 'Todos') {
    description = '';
  }

  return {
    name: parsed.toolName,
    description,
    fileName,
    fullPath,
    diffStat,
    hasDetail: Boolean(parsed.remainingContent) || parsed.isMultilineDescription,
  };
}

