import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export default {
  plugins: {
    '@tailwindcss/postcss': {},
    // An absolute path: Turbopack can't find a relative one.
    [join(here, 'scripts/postcss-older-browsers.cjs')]: {},
  },
};
