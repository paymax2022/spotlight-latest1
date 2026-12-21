import path from 'node:path';
import { defineConfig, type Plugin } from 'vitest/config';

const root = path.resolve(__dirname);
const src = path.resolve(__dirname, 'src');

/**
 * `tsconfig.json` maps `@/*` to two roots — `./*` then `./src/*` — and an alias list cannot express
 * that: `{ find: '@', replacement: src }` answers every `@/…` id with a `src` path, so anything that
 * lives at the project root is invisible to a test. `app/vote/[contestSlug]/[contestantSlug]/layout`
 * imports `@/components/layout/SiteChrome`, and root `components/` is exactly such a file, so no unit
 * test could import that route.
 *
 * An alias plugin resolves before any `resolveId` hook runs, so this replaces the alias entries
 * rather than layering on top of them. The order is deliberate:
 *
 * 1. `@/src/…` goes to `<root>/src/…` — the same file the old `@/src` alias produced.
 * 2. `@/…` tries `<root>/src/…` first, so every specifier that used to resolve still resolves to
 *    exactly the file it used to hit, including the ones present in both trees, such as
 *    `@/components/admin/*`.
 * 3. Only a specifier that fails under `src` falls back to the project root, so the ids whose answer
 *    changes are the ones that previously threw ERR_MODULE_NOT_FOUND.
 */
function tsconfigPaths(): Plugin {
  return {
    name: 'frontend-web:tsconfig-paths',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (source !== '@' && !source.startsWith('@/')) return null;
      const candidates: string[] = [];
      if (source === '@/src' || source.startsWith('@/src/')) {
        candidates.push(path.join(src, source.slice(6)));
      } else {
        const relative = source.slice(2);
        candidates.push(path.join(src, relative), path.join(root, relative));
      }
      for (const candidate of candidates) {
        try {
          const hit = await this.resolve(candidate, importer, { ...options, skipSelf: true });
          if (hit) return hit;
        } catch {
          // A candidate that cannot be probed is simply not the answer; the next one or the normal
          // failure path decides.
        }
      }
      return null;
    },
  };
}

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts', 'tests/unit/**/*.spec.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts'],
    },
  },
});
