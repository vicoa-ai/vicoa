import type { FileEntry } from './rpc';

export function joinPath(dir: string, name: string): string {
  if (!dir) return name;
  return `${dir}/${name}`;
}

export function parentPath(path: string): string {
  const i = path.lastIndexOf('/');
  if (i < 0) return '';
  return path.slice(0, i);
}

/**
 * Root-first directory prefixes of `dirPath`. 'a/b/c' -> ['a','a/b','a/b/c'];
 * '' -> []; 'a' -> ['a']. Empty segments (leading/trailing/double slashes) are
 * dropped. Used to expand the tree from the root down to a nested directory.
 */
export function ancestorPaths(dirPath: string): string[] {
  const parts = dirPath.split('/').filter((p) => p.length > 0);
  const out: string[] = [];
  let acc = '';
  for (const p of parts) {
    acc = acc ? `${acc}/${p}` : p;
    out.push(acc);
  }
  return out;
}

export type TreeRow =
  | {
      path: string;
      name: string;
      type: 'dir';
      depth: number;
      expanded: boolean;
      loading: boolean;
    }
  | {
      path: string;
      name: string;
      type: 'file';
      depth: number;
      size: number;
    };

type Listings = ReadonlyMap<string, FileEntry[] | null | undefined>;

export function flattenTree(listings: Listings, expanded: ReadonlySet<string>): TreeRow[] {
  const out: TreeRow[] = [];

  const walk = (dirPath: string, depth: number): void => {
    const entries = listings.get(dirPath);
    if (!entries) return;
    for (const entry of entries) {
      const childPath = joinPath(dirPath, entry.name);
      if (entry.type === 'dir') {
        const isExpanded = expanded.has(childPath);
        const childListing = listings.get(childPath);
        const loading = isExpanded && (childListing === undefined || childListing === null);
        out.push({
          path: childPath,
          name: entry.name,
          type: 'dir',
          depth,
          expanded: isExpanded,
          loading,
        });
        if (isExpanded && Array.isArray(childListing)) {
          walk(childPath, depth + 1);
        }
      } else {
        out.push({
          path: childPath,
          name: entry.name,
          type: 'file',
          depth,
          size: entry.size ?? 0,
        });
      }
    }
  };

  walk('', 0);
  return out;
}

export type TreeKeyAction = { focus: string } | { toggle: string };

export function treeKeyAction(rows: readonly TreeRow[], path: string, key: string): TreeKeyAction | null {
  const index = rows.findIndex((row) => row.path === path);
  const row = rows[index];
  if (!row) return null;
  const focusAt = (i: number): TreeKeyAction | null => {
    const target = rows[i];
    return target && i !== index ? { focus: target.path } : null;
  };
  switch (key) {
    case 'ArrowDown':
      return focusAt(index + 1);
    case 'ArrowUp':
      return focusAt(index - 1);
    case 'Home':
      return focusAt(0);
    case 'End':
      return focusAt(rows.length - 1);
    case 'ArrowRight': {
      if (row.type !== 'dir') return null;
      if (!row.expanded) return { toggle: path };
      return (rows[index + 1]?.depth ?? 0) > row.depth ? focusAt(index + 1) : null;
    }
    case 'ArrowLeft': {
      if (row.type === 'dir' && row.expanded) return { toggle: path };
      const parent = parentPath(path);
      return parent ? focusAt(rows.findIndex((r) => r.path === parent)) : null;
    }
    default:
      return null;
  }
}

/** `path` under `root`, with the separator the root uses. */
export function absolutePath(root: string, path: string): string {
  const windows = root.includes('\\');
  const separator = windows ? '\\' : '/';
  const base = root.endsWith(separator) ? root.slice(0, -1) : root;
  return `${base}${separator}${windows ? path.replaceAll('/', '\\') : path}`;
}
