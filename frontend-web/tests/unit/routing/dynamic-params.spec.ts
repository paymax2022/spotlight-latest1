/**
 * Dynamic-route `params` contract.
 *
 * Why this exists: in Next 16 `params` is a `Promise` (the synchronous form was a
 * Next 15 compatibility shim and is gone), so a page that reads `params.slug`
 * without awaiting it sees `undefined` for every request. On this app that made all
 * twenty `/services/<slug>` pages 404 in production — verified twice, not inferred.
 * Live: `curl https://www.spotlightng.com/services/stem-innovation-contest` answers 404
 * with Next's own body and `x-nextjs-cache: HIT` / `x-nextjs-prerender: 1`, and so do all
 * twenty slugs the hub links. Inside the images, as a single-variable contrast: the
 * pre-fix build `fw-prune` writes all twenty documents under
 * `.next/server/app/services/*.html` at 20,772–20,823 B, each carrying "This page could
 * not be found" and the *generic* site title, against that build's own
 * `.next/server/app/_not-found.html` (19,480 B) — so `notFound()` ran at build time for
 * slugs that are present in `serviceBySlug` and in `generateStaticParams`. The fixed
 * build `fw-img2` writes the same twenty files at 44,537–46,380 B with per-service titles
 * (`<title>Contest & Voting Management Platform | …`), and the two builds differ in
 * nothing else under `app/`, `src/`, `components/`, `lib/` except this slice's files.
 *
 * `next.config.mjs` sets `typescript.ignoreBuildErrors: true`, so the wrong annotation
 * (`params: { slug: string }`) never failed the build, and `/services` links to all
 * twenty of these URLs, so nothing in CI noticed a dead click target.
 *
 * Two layers of test, because each catches what the other cannot:
 *  - the runtime case proves the actual behavior (a Promise resolves to a real page);
 *  - the census is the only way to cover every dynamic folder without importing
 *    twenty heavy server components into one vitest process.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../../..');
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');

// The page under test renders the shared chrome, which pulls in the whole client
// bundle. Stubbed here so the assertion is about `params`, not about Layout.
vi.mock('@/components/layout/Layout', () => ({
  default: ({ children }: { children: unknown }) => children,
}));
vi.mock('@/src/components/spotlight/ServicePageTemplate', () => ({
  default: (props: unknown) => ({ __template: props }),
}));

/** Every `app/**\/[seg]/**\/page.(tsx|jsx|js)` in the repo. */
function dynamicPages(dir = 'app', out: string[] = []): string[] {
  for (const entry of readdirSync(path.join(root, dir))) {
    const rel = path.join(dir, entry);
    const abs = path.join(root, rel);
    if (statSync(abs).isDirectory()) {
      dynamicPages(rel, out);
      continue;
    }
    if (/^page\.(tsx|jsx|js)$/.test(entry) && rel.includes('[')) out.push(rel);
  }
  return out;
}

/**
 * Every top-level exported function's source, as `name → text`. `generateMetadata`
 * needs the same treatment as the page: it destructures `params` too, and its failure
 * mode is a wrong `<title>` rather than a 404, which is easier to miss.
 */
function exportedFunctions(text: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const re = /^export\s+(?:default\s+)?(?:async\s+)?function\s+(\w+)/gm;
  let m: RegExpExecArray | null;
  const starts: Array<[string, number, boolean]> = [];
  while ((m = re.exec(text))) starts.push([m[1], m.index, /async/.test(m[0])]);
  // A default-exported arrow component (`export default function` is covered above).
  starts.forEach(([name, i, isAsync], idx) => {
    const end = idx + 1 < starts.length ? starts[idx + 1][1] : text.length;
    out.push([`${name}${isAsync ? '' : ' (sync)'}`, text.slice(i, end)]);
  });
  return out;
}

/**
 * Does the function take `params` and read it the supported way?
 *
 * The annotation is deliberately not required: `app/apply/[slug]/page.js` and
 * `app/service-details/[slug]/page.js` are plain JavaScript, where `await params` is
 * all the contract there is. Requiring a JSDoc type would flag correct code and push
 * future edits toward dropping the check.
 */
function readsParamsCorrectly(src: string): boolean {
  if (!/\{\s*params\s*[,}]/.test(src)) return true; // doesn't use params at all
  const awaited = /await\s+params\b/.test(src) || /use\(\s*params\s*\)/.test(src);
  const isAsync = /^export\s+default\s+async\s+function|export\s+async\s+function/.test(src.trim());
  return awaited && isAsync;
}

describe('dynamic route params contract', () => {
  it('finds the dynamic pages it claims to inspect', () => {
    const files = dynamicPages();
    // Census denominator. If this shrinks to 0 the glob broke, and every assertion
    // below would pass on an empty list.
    expect(files.length).toBeGreaterThan(10);
    expect(files).toContain(path.join('app/services/[slug]', 'page.tsx'));
  });

  it('awaits params in every exported function of every dynamic page', () => {
    const offenders: string[] = [];
    for (const rel of dynamicPages()) {
      for (const [name, src] of exportedFunctions(read(rel))) {
        if (!readsParamsCorrectly(src)) offenders.push(`${rel}#${name}`);
      }
    }
    expect(offenders, `params read without awaiting: ${offenders.join(', ')}`).toEqual([]);
  });

  it('renders a real service page when params is the Promise Next hands over', async () => {
    const mod = await import('../../../app/services/[slug]/page');
    const Template = (await import('@/src/components/spotlight/ServicePageTemplate'))
      .default;
    const element = (await mod.default({
      params: Promise.resolve({ slug: 'film-academy-production' }),
    } as never)) as { props?: { children?: unknown } };
    // Before the fix this line was unreachable: `notFound()` throws NEXT_NOT_FOUND.
    expect(element).toBeTruthy();
    // One JSX child is an element, not an array — normalise before searching.
    const children = ([] as unknown[]).concat((element as { props?: { children?: unknown } }).props?.children ?? []);
    const hit = children.find((c) => c && (c as { type: unknown }).type === Template);
    expect(hit, 'the page must render the service template').toBeTruthy();
    expect((hit as { props: { service?: { slug?: string } } }).props?.service?.slug).toBe(
      'film-academy-production',
    );
  });

  it('still 404s an unknown slug', async () => {
    const mod = await import('../../../app/services/[slug]/page');
    let digest: string | undefined;
    try {
      await mod.default({ params: Promise.resolve({ slug: 'no-such-service' }) } as never);
    } catch (thrown) {
      digest = (thrown as { digest?: string })?.digest;
    }
    // notFound() throws a digest object, not an Error. In Next 16 the digest is
    // 'NEXT_HTTP_ERROR_FALLBACK;404' — asserted as measured, not as older docs say.
    expect(digest).toBe('NEXT_HTTP_ERROR_FALLBACK;404');
  });
});
