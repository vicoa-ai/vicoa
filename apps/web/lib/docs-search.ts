import type { AdvancedIndex } from 'fumadocs-core/search/server';
import { docSlugFromPath, getDocUrl } from './docs-url';

export interface DocSearchEntry {
  info: { path: string };
  title: string;
  description?: string;
  structuredData: AdvancedIndex['structuredData'];
}

export function toDocsSearchIndexes(entries: readonly DocSearchEntry[]): AdvancedIndex[] {
  return entries.map((entry) => {
    const url = getDocUrl(docSlugFromPath(entry.info.path));
    return {
      id: url,
      url,
      title: entry.title,
      description: entry.description,
      structuredData: entry.structuredData,
    };
  });
}
