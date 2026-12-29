import { createSearchAPI } from 'fumadocs-core/search/server';
import { docs } from '@/.source/index';
import { toDocsSearchIndexes } from '@/lib/docs-search';

// The docs search dialog (fumadocs-ui's RootProvider) fetches /api/search?query=.
export const { GET } = createSearchAPI('advanced', {
  indexes: toDocsSearchIndexes(docs),
});
