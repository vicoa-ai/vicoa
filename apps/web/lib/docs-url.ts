export const DEFAULT_DOC_SLUG = 'index';

export function docSlugFromPath(path: string) {
  return path.replace(/\.mdx$/, '');
}

/** Canonical path for a slug: `index` -> /docs, `agents/index` -> /docs/agents. */
export function getDocUrl(slug: string) {
  const canonical = slug.replace(new RegExp(`(^|/)${DEFAULT_DOC_SLUG}$`), '');
  return canonical ? `/docs/${canonical}` : '/docs';
}
