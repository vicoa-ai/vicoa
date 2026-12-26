import { describe, expect, it } from 'vitest';
import {
  computeDiffStatFromContent,
  describeToolRun,
  editedFilesFromContent,
  editedFilesInRun,
  isFileEditToolName,
  isToolUseContent,
  parseToolUse,
  relativizeFilePath,
  summarizeToolUse,
} from './tool-use-parsing';

describe('isToolUseContent', () => {
  it('recognizes the tool-use prefixes', () => {
    expect(isToolUseContent('Using tool: **Edit** - `/a/b.ts`')).toBe(true);
    expect(isToolUseContent('🔧 Using tool: Bash - `ls`')).toBe(true);
    expect(isToolUseContent('**Exec:** `ls -la`')).toBe(true);
    expect(isToolUseContent('✏️ Applying patch to 1 file (+3 -1)\n└ a.ts')).toBe(true);
    expect(isToolUseContent('Here is my plan:')).toBe(false);
  });
});

describe('parseToolUse', () => {
  it('parses the standard Using tool pattern with a path and code block', () => {
    const content = 'Using tool: **Edit** - `/Users/n/proj/file.tsx`\n```diff\n- a\n+ b\n```';
    const parsed = parseToolUse(content, 'claude')!;
    expect(parsed.toolName).toBe('Edit');
    expect(parsed.toolDescription).toBe('`/Users/n/proj/file.tsx`');
    expect(parsed.remainingContent).toContain('```diff');
    expect(parsed.isMultilineDescription).toBe(false);
  });

  it('keeps a hyphen inside the tool name', () => {
    const bare = parseToolUse('🔧 Using tool: mcp__issue-tracker__list_issues', 'claude')!;
    expect(bare.toolName).toBe('mcp__issue-tracker__list_issues');
    expect(bare.toolDescription).toBe('');

    const described = parseToolUse('🔧 Using tool: mcp__issue-tracker__search - `is:open - stale`', 'claude')!;
    expect(described.toolName).toBe('mcp__issue-tracker__search');
    expect(described.toolDescription).toBe('`is:open - stale`');

    const multiline = parseToolUse('🔧 Using tool: mcp__issue-tracker__search - `is:open\nlabel:bug`', 'claude')!;
    expect(multiline.toolName).toBe('mcp__issue-tracker__search');
    expect(multiline.toolDescription).toBe('`is:open\nlabel:bug`');
  });

  it('renames TodoWrite to Todos', () => {
    const parsed = parseToolUse('Using tool: TodoWrite - Todo List\n- [ ] a', 'claude')!;
    expect(parsed.toolName).toBe('Todos');
  });

  it('classifies codex Exec commands', () => {
    expect(parseToolUse('**Exec:** `ls -la`', 'codex')!.toolName).toBe('List');
    expect(parseToolUse('**Exec:** `rg -n foo`', 'codex')!.toolName).toBe('Search');
    expect(parseToolUse("**Exec:** `sed -n '1,20p' a.py`", 'codex')!.toolName).toBe('Read');
  });

  it('strips codex status lines before parsing', () => {
    const content = 'Using tool: **Bash** - `pwd`\n**Status:** running\nnoise';
    const parsed = parseToolUse(content, 'codex')!;
    expect(parsed.remainingContent).toBe('');
  });

  it('returns null for non-tool content', () => {
    expect(parseToolUse('Just some text', 'claude')).toBeNull();
  });
});

describe('describeToolRun', () => {
  it('dedupes in first-use order, counts commands/files, and sentence-cases', () => {
    const contents = [
      'Using tool: **Bash** - `ls -la`',
      'Using tool: **Edit** - `/p/a.ts`\n```diff\n+ x\n```',
      'Using tool: **Bash** - `pwd`',
      'Using tool: **Edit** - `/p/b.ts`\n```diff\n+ y\n```',
      'Using tool: **Read** - `/p/c.ts`\n```\nz\n```',
    ];
    expect(describeToolRun(contents, 'claude')).toBe('Run 2 commands, edit 2 files, read a file');
  });

  it('counts an ACP command once although it is carded twice', () => {
    // The ACP wrapper posts "Execute - `cmd`" when a command starts and again
    // with its output; that is one command, phrased like a Bash one.
    const contents = [
      '🔧 Using tool: Execute - `ls -la`',
      '🔧 Using tool: Execute - `ls -la`\ntotal 8\n-rw-r--r-- text.txt',
      '🔧 Using tool: Execute - `pwd`',
      '🔧 Using tool: Search - `hello`',
    ];
    expect(describeToolRun(contents, 'opencode')).toBe('Run 2 commands, search');
  });

  it('labels a single shell call as "Run a command"', () => {
    expect(describeToolRun(['Using tool: **Bash** - `pwd`'], 'claude')).toBe('Run a command');
  });

  it('counts MCP calls together, across tools and servers', () => {
    const contents = [
      '🔧 Using tool: Bash - `pwd`',
      '🔧 Using tool: mcp__issue-tracker__list_issues',
      '🔧 Using tool: mcp__calendar__list_events - `standup`',
      '🔧 Using tool: Read - `/p/c.ts`',
    ];
    expect(describeToolRun(contents, 'claude')).toBe('Run a command, make 2 MCP calls, read a file');
  });

  it('counts an MCP call with a path argument as a call, not a file', () => {
    const contents = ['🔧 Using tool: mcp__drive__get_file - `/docs/plan.md`'];
    expect(describeToolRun(contents, 'claude')).toBe('Make an MCP call');
  });

  it('says "a file" when the same path is touched repeatedly', () => {
    const contents = [
      'Using tool: **Edit** - `/p/a.ts`\n```diff\n+ x\n```',
      'Using tool: **Edit** - `/p/a.ts`\n```diff\n- x\n```',
    ];
    expect(describeToolRun(contents, 'claude')).toBe('Edit a file');
  });

  it('falls back to a count when nothing parses', () => {
    expect(describeToolRun(['plain', 'text'], 'claude')).toBe('2 tool uses');
  });

  it('drops edit segments when excludeFileEdits is set', () => {
    const contents = [
      'Using tool: **Bash** - `ls -la`',
      'Using tool: **Edit** - `/p/a.ts`\n```diff\n+ x\n```',
      'Using tool: **Read** - `/p/c.ts`\n```\nz\n```',
    ];
    expect(describeToolRun(contents, 'claude', { excludeFileEdits: true })).toBe(
      'Run a command, read a file',
    );
  });

  it('returns an empty label when an all-edit run excludes edits', () => {
    const contents = [
      'Using tool: **Edit** - `/p/a.ts`\n```diff\n+ x\n```',
      'Using tool: **Write** - `/p/b.ts`\n```diff\n+ y\n```',
    ];
    expect(describeToolRun(contents, 'claude', { excludeFileEdits: true })).toBe('');
  });
});

describe('computeDiffStatFromContent', () => {
  it('counts +/- lines inside fences, ignoring +++/--- headers', () => {
    const content = '```diff\n--- a.ts\n+++ b.ts\n+ one\n+ two\n- three\n ctx\n```';
    expect(computeDiffStatFromContent(content)).toBe('+2 -1');
  });

  it('returns null for non-diff blocks and fence-less content', () => {
    expect(computeDiffStatFromContent('```\nconst a = 1;\n```')).toBeNull();
    expect(computeDiffStatFromContent('plain text + more - less')).toBeNull();
  });
});

describe('summarizeToolUse', () => {
  it('extracts basename + full path for file tools', () => {
    const parsed = parseToolUse('Using tool: **Edit** - `/Users/n/proj/file.tsx`\n```\nx\n```', 'claude')!;
    const summary = summarizeToolUse(parsed);
    expect(summary.fileName).toBe('file.tsx');
    expect(summary.fullPath).toBe('/Users/n/proj/file.tsx');
    expect(summary.hasDetail).toBe(true);
  });

  it('extracts a diff stat from codex patch messages', () => {
    const content = '✏️ Applying patch to 1 file (+12 -3)\n└ src/a.ts\n```\npatch\n```';
    const summary = summarizeToolUse(parseToolUse(content, 'codex')!);
    expect(summary.diffStat).toBe('+12 -3');
    expect(summary.fileName).toBe('a.ts');
    expect(summary.name).toBe('Edited');
  });

  it('keeps plain commands as description without a file name', () => {
    const summary = summarizeToolUse(parseToolUse('Using tool: **Bash** - `ls -la /tmp`', 'claude')!);
    expect(summary.fileName).toBeNull();
    expect(summary.description).toBe('ls -la /tmp');
    expect(summary.hasDetail).toBe(false);
  });

  it('computes a diff stat from the code block when not reported', () => {
    const content =
      'Using tool: **Edit** - `/Users/n/p/a.ts`\n```diff\n- old line\n- gone\n+ new line\n  ctx\n```';
    const summary = summarizeToolUse(parseToolUse(content, 'claude')!);
    expect(summary.diffStat).toBe('+1 -2');
  });

  it('hides the description for Todos', () => {
    const summary = summarizeToolUse(parseToolUse('Using tool: TodoWrite - Todo List\n- [ ] x', 'claude')!);
    expect(summary.description).toBe('');
    expect(summary.hasDetail).toBe(true);
  });
});

describe('isFileEditToolName', () => {
  it('matches the file-editing tools and nothing else', () => {
    for (const name of ['Edit', 'edit', 'Write', 'MultiEdit', 'Edited']) {
      expect(isFileEditToolName(name)).toBe(true);
    }
    for (const name of ['Read', 'Bash', 'Exec', 'Search', 'Todos', '']) {
      expect(isFileEditToolName(name)).toBe(false);
    }
  });
});

describe('relativizeFilePath', () => {
  const root = '/Users/n/proj';
  it('strips the project root from an absolute path under it', () => {
    expect(relativizeFilePath('/Users/n/proj/src/a.ts', 'a.ts', root)).toBe('src/a.ts');
  });
  it('keeps an already-relative path as-is (minus "./")', () => {
    expect(relativizeFilePath('src/a.ts', 'a.ts', root)).toBe('src/a.ts');
    expect(relativizeFilePath('./src/a.ts', 'a.ts', root)).toBe('src/a.ts');
  });
  it('falls back to the basename for an absolute path outside the project', () => {
    expect(relativizeFilePath('/etc/hosts', 'hosts', root)).toBe('hosts');
  });
  it('falls back to the basename when the project root is unknown', () => {
    expect(relativizeFilePath('/Users/n/proj/src/a.ts', 'a.ts', null)).toBe('a.ts');
  });
  it('tolerates a trailing slash on the root', () => {
    expect(relativizeFilePath('/Users/n/proj/a.ts', 'a.ts', '/Users/n/proj/')).toBe('a.ts');
  });
});

describe('editedFilesFromContent', () => {
  it('summarizes an Edit into basename, path, stat and diff body', () => {
    const content = 'Using tool: **Edit** - `/Users/n/p/a.ts`\n```diff\n- old\n+ new\n```';
    const [edit] = editedFilesFromContent(content, 'claude');
    expect(edit.toolName).toBe('Edit');
    expect(edit.fileName).toBe('a.ts');
    expect(edit.fullPath).toBe('/Users/n/p/a.ts');
    expect(edit.diffStat).toBe('+1 -1');
    expect(edit.diffContent).toContain('```diff');
  });

  it('handles codex patch (Edited) messages', () => {
    const content = '✏️ Applying patch to 1 file (+12 -3)\n└ src/a.ts\n```\npatch\n```';
    const [edit] = editedFilesFromContent(content, 'codex');
    expect(edit.toolName).toBe('Edited');
    expect(edit.fileName).toBe('a.ts');
    expect(edit.diffStat).toBe('+12 -3');
  });

  it('counts a whole file sent as bare text in a diff fence', () => {
    const write = 'Using tool: Write - `/p/notes.md`\n\n```diff\n# Notes\n- one\n- two\n```';
    expect(editedFilesFromContent(write, 'codex')[0]).toMatchObject({ diffStat: '+3 -0', deleted: false });
    const remove = 'Using tool: Delete - `/p/old.md`\n\n```diff\n# Old\n+ one\n```';
    expect(editedFilesFromContent(remove, 'codex')[0]).toMatchObject({ diffStat: '+0 -2', deleted: true });
  });

  it('counts a written file whose lines carry signs, or that came as a patch', () => {
    const signed = 'Using tool: **Write** - `/p/a.md`\n\n```diff\n+ # A\n+ - one\n```';
    expect(editedFilesFromContent(signed, 'claude')[0].diffStat).toBe('+2 -0');
    const patch = 'Using tool: Write - `/p/a.ts`\n```diff\n@@ -0,0 +1,2 @@\n+a\n+b\n```';
    expect(editedFilesFromContent(patch, 'opencode')[0].diffStat).toBe('+2 -0');
  });

  it('leaves the stat of a written file unknown when its body may be cut', () => {
    const write = 'Using tool: Write - `/p/a.md`\n```md\n- one\n- two\n```';
    expect(editedFilesFromContent(write, 'opencode')[0].diffStat).toBeNull();
  });

  it('reads every file of a patch over several files, each with its own diff', () => {
    const content = [
      '🔧 Using tool: ApplyPatch - ➕ `/p/a.py`, ❌ `/p/b.py`, ✏️ `/p/c.py`',
      '**/p/a.py**\n```diff\na\n```',
      '**/p/b.py**\n```diff\nb\nb\n```',
      '**/p/c.py**\n```diff\n@@ -1 +1 @@\n-old\n+new\n```',
    ].join('\n\n');
    const files = editedFilesFromContent(content, 'codex');
    expect(files.map((f) => [f.toolName, f.fileName, f.diffStat, f.deleted])).toEqual([
      ['Write', 'a.py', '+1 -0', false],
      ['Delete', 'b.py', '+0 -2', true],
      ['Edit', 'c.py', '+1 -1', false],
    ]);
    expect(files[1].diffContent).toBe('```diff\nb\nb\n```');
  });

  it('takes a path with spaces only when it is rooted', () => {
    expect(editedFilesFromContent('Using tool: **Edit** - `/p/My Docs/a.md`', 'claude')[0].fileName).toBe('a.md');
    expect(editedFilesFromContent('Using tool: Edit - `C:\\My Docs\\a.md`', 'opencode')[0].fileName).toBe('a.md');
    expect(editedFilesFromContent('Using tool: Edit - `README.md`', 'opencode')[0].fullPath).toBe('README.md');
    expect(editedFilesFromContent('Using tool: Edit - `Writing to src/a.ts`', 'opencode')).toEqual([]);
  });

  it('returns nothing for non-edit tools and unparseable content', () => {
    expect(editedFilesFromContent('Using tool: **Read** - `/p/a.ts`\n```\nx\n```', 'claude')).toEqual([]);
    expect(editedFilesFromContent('Using tool: **Bash** - `ls`', 'claude')).toEqual([]);
    expect(editedFilesFromContent('plain text', 'claude')).toEqual([]);
  });
});

describe('editedFilesInRun', () => {
  const edit = (path: string, diff: string) => `Using tool: **Edit** - \`${path}\`\n\`\`\`diff\n${diff}\n\`\`\``;

  it('lists each file once, in first-edit order, skipping non-edits', () => {
    const files = editedFilesInRun(
      [
        edit('/p/a.ts', '+ 1'),
        'Using tool: **Bash** - `pnpm test`',
        edit('/p/b.ts', '+ 1'),
        'Using tool: **Read** - `/p/a.ts`\n```\nx\n```',
        edit('/p/a.ts', '- 1'),
        edit('/p/a.ts', '+ 1\n+ 2'),
      ],
      'claude',
    );
    expect(files.map((f) => f.fullPath)).toEqual(['/p/a.ts', '/p/b.ts']);
  });

  it('folds repeated edits: stats add up and the diffs concatenate', () => {
    const [a] = editedFilesInRun([edit('/p/a.ts', '- old\n+ new'), edit('/p/a.ts', '+ 1\n+ 2')], 'claude');
    expect(a.diffStat).toBe('+3 -1');
    expect(a.diffContent).toBe('```diff\n- old\n+ new\n```\n\n```diff\n+ 1\n+ 2\n```');
  });

  it('keeps the first tool label and sums only the known stats', () => {
    // A Write dumps the file body (no +/- lines, so no stat); the fix-up Edit
    // that follows has one. The chip stays "Write" and shows the edit's stat.
    const files = editedFilesInRun(
      ['Using tool: **Write** - `/p/new.ts`\n```ts\nexport {};\n```', edit('/p/new.ts', '+ 1')],
      'claude',
    );
    expect(files).toHaveLength(1);
    expect(files[0].toolName).toBe('Write');
    expect(files[0].diffStat).toBe('+1 -0');
  });

  it('marks a file by its last change, and joins two spellings of its path', () => {
    const remove = 'Using tool: Delete - `src/a.ts`';
    const key = (path: string) => path.replace('/p/', '');
    const files = editedFilesInRun([edit('/p/src/a.ts', '+ 1'), remove], 'codex', key);
    expect(files.map((f) => [f.fullPath, f.deleted])).toEqual([['/p/src/a.ts', true]]);
    const [again] = editedFilesInRun([remove, edit('/p/src/a.ts', '+ 1')], 'codex', key);
    expect(again.deleted).toBe(false);
  });

  it('handles codex reported stats across repeated patches', () => {
    const patch = (stat: string) => `✏️ Applying patch to 1 file (${stat})\n└ src/a.ts\n\`\`\`\npatch\n\`\`\``;
    const [a] = editedFilesInRun([patch('+12 -3'), patch('+1 -1')], 'codex');
    expect(a.fileName).toBe('a.ts');
    expect(a.diffStat).toBe('+13 -4');
  });
});
