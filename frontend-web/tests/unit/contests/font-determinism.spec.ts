// @vitest-environment node
/**
 * Font determinism is a build property, not a code property, so this spec pins the build.
 *
 * Task 0 measured the failure in the image that ships: bare `node:26-alpine` has no
 * /etc/fonts, no `fc-list` and zero fonts, and librsvg printed
 * `Fontconfig error: Cannot load default config file: File not found` while rendering an
 * identical 324-ink sliver for "Kumbh Sans" and "Arial", normal and bold alike. That last
 * part is why an ink test alone proves nothing — tofu still has ink. So the claim B2 makes
 * ("font_family and font_weight are honoured") can only be gated on the artifacts that
 * produce it: the exact TTF bytes, the licence that must travel with them, the runtime
 * stage's install step, and the census route that reports the verdict from inside the
 * container.
 *
 * Nothing here renders pixels, because a laptop's fontconfig is not the image's. The
 * container probe in Task 0 Step 4 (and Task 4 Step 7's re-run against the built image) is
 * the measurement; this file is what stops that measurement from rotting.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OVERLAY_FONT_FAMILY } from '@/src/lib/rendering/overlay-core';
import { parseFontMatch, readFontCensus, TEMPLATE_FONT_SHA256 } from '@/src/lib/media/font-verify';

const ROOT = join(__dirname, '..', '..', '..');
const FONT = join(ROOT, 'public/assets/fonts/KumbhSans.ttf');
const DOCKERFILE = readFileSync(join(ROOT, 'Dockerfile'), 'utf8');

describe('the shipped template font', () => {
  it('is the exact file the container probe measured', () => {
    expect(existsSync(FONT)).toBe(true);
    expect(createHash('sha256').update(readFileSync(FONT)).digest('hex'))
      .toBe('f29b8814e682a1524c1b6cad866700c844c287c2df1f6d362dcaec4cc75dadf9');
    expect(statSync(FONT).size).toBe(118796);
  });

  it('travels with its licence', () => {
    const ofl = readFileSync(join(ROOT, 'public/assets/fonts/OFL.txt'), 'utf8');
    expect(ofl).toMatch(/SIL OPEN FONT LICENSE Version 1\.1/i);
    expect(ofl).toMatch(/Copyright/i);
  });

  it('is the first family in the stack the SVG asks for, and the name matches the file', () => {
    expect(OVERLAY_FONT_FAMILY.startsWith('"Kumbh Sans"')).toBe(true);
  });

  it('is registered with fontconfig in the runtime image, before the user drops to node', () => {
    expect(DOCKERFILE).toMatch(/apk add --no-cache fontconfig/);
    expect(DOCKERFILE).toMatch(/usr\/local\/share\/fonts\/kumbh/);
    expect(DOCKERFILE).toMatch(/fc-cache -f/);
    // Anchored on the instruction, not the string: this Dockerfile's own comment explains
    // the step by naming `USER node` and `fc-cache`, so a plain `indexOf` found the prose
    // first and reported the drop-to-node as happening before the install. A pin that reads
    // comments as build steps is a pin that passes for the wrong reason.
    const fontStep = DOCKERFILE.search(/^RUN apk add --no-cache fontconfig/m);
    const userStep = DOCKERFILE.search(/^USER node$/m);
    expect(fontStep).toBeGreaterThan(-1);
    expect(userStep).toBeGreaterThan(fontStep);
  });

  /**
   * Order matters more than presence: the install copies from /app/public, so a step placed
   * above the `COPY … /app/public ./public` line would fail the build with "No such file".
   * Asserted as an index comparison because both lines already exist for other reasons.
   */
  it('installs after the public assets reach the image', () => {
    const publicCopy = DOCKERFILE.indexOf('COPY --from=builder --chown=node:node /app/public ./public');
    const fontStep = DOCKERFILE.search(/^RUN apk add --no-cache fontconfig/m);
    expect(publicCopy).toBeGreaterThan(-1);
    expect(fontStep).toBeGreaterThan(publicCopy);
  });

  /**
   * The install belongs to the runtime stage only. Adding it to `deps`/`builder` would grow
   * two images that never render, and adding it before `FROM node:26-alpine AS runtime` would
   * be invisible in the shipped layer — so the check is positional rather than count-based.
   */
  it('lives in the runtime stage, not the builder', () => {
    const runtimeFrom = DOCKERFILE.indexOf('FROM node:26-alpine AS runtime');
    const fontStep = DOCKERFILE.search(/^RUN apk add --no-cache fontconfig/m);
    expect(runtimeFrom).toBeGreaterThan(-1);
    expect(fontStep).toBeGreaterThan(runtimeFrom);
    expect(DOCKERFILE.slice(0, runtimeFrom)).not.toMatch(/fontconfig/);
  });
});

/**
 * The container's answer is only useful if the route can read it. These are the lines Task 0
 * actually saw, pasted from the probe output rather than invented: the fixed image resolves
 * both weights, and the bare image prints a fontconfig error instead of a match.
 */
describe('the fc-match reader', () => {
  it('reads the family and style the fixed image printed', () => {
    const m = parseFontMatch('"Kumbh Sans"', '/usr/local/share/fonts/kumbh/KumbhSans.ttf: "Kumbh Sans" "Regular"');
    expect(m).toEqual({
      requested: '"Kumbh Sans"',
      family: 'Kumbh Sans',
      style: 'Regular',
      file: '/usr/local/share/fonts/kumbh/KumbhSans.ttf',
      matched: true,
      error: null,
    });
  });

  it('distinguishes the bold style, which is the half of the claim an ink test cannot make', () => {
    const bold = parseFontMatch('"Kumbh Sans:bold"', '/usr/local/share/fonts/kumbh/KumbhSans.ttf: "Kumbh Sans" "Bold"');
    const normal = parseFontMatch('"Kumbh Sans"', '/usr/local/share/fonts/kumbh/KumbhSans.ttf: "Kumbh Sans" "Regular"');
    expect(bold.family).toBe(normal.family);
    expect(bold.style).not.toBe(normal.style);
  });

  it('reports a substitute family as unmatched rather than as a green light', () => {
    // Exactly what bare `node:26-alpine` answers for any request once fontconfig exists but
    // the family does not: a real match, to the wrong font.
    const m = parseFontMatch('Arial', '/usr/share/fonts/ttf-dejavu/DejaVuSans.ttf: "DejaVu Sans" "Book"');
    expect(m.matched).toBe(false);
    expect(m.family).toBe('DejaVu Sans');
    expect(m.error).toBeNull();
  });

  it('reports an unparseable line instead of guessing from it', () => {
    const err = parseFontMatch('"Kumbh Sans"', 'Fontconfig error: Cannot load default config file: File not found');
    expect(err.matched).toBe(false);
    expect(err.family).toBeNull();
    expect(err.error).toContain('Cannot load default config file');

    const blank = parseFontMatch('"Kumbh Sans"', '');
    expect(blank.matched).toBe(false);
    expect(blank.error).toBe('no output');
  });
});

/**
 * Only the file-derived half of the census is asserted here, because the resolver half is
 * whatever this machine's fontconfig happens to be — and a test that passes on a laptop with
 * the family installed and fails in CI without it proves nothing about the shipped image. The
 * resolver verdict belongs to Task 4 Step 7's container probe; this pins the invariants that
 * must hold anywhere.
 */
describe('the census', () => {
  it('confirms the shipped file from the package root', () => {
    const c = readFontCensus(ROOT);
    expect(c.family).toBe('Kumbh Sans');
    expect(c.filePresent).toBe(true);
    expect(c.fileBytes).toBe(118796);
    expect(c.sha256Matches).toBe(true);
    expect(typeof c.toolAvailable).toBe('boolean');
    expect(Array.isArray(c.notes)).toBe(true);
  });

  it('can never claim completeness without the file', () => {
    const c = readFontCensus(join(ROOT, 'no-such-root'));
    expect(c.filePresent).toBe(false);
    expect(c.fileBytes).toBeNull();
    expect(c.sha256Matches).toBe(false);
    expect(c.complete).toBe(false);
  });

  it('says the tool is missing rather than throwing when fontconfig is absent', () => {
    // PATH is what `spawnSync` resolves through, so an empty PATH reproduces the bare image's
    // state on any machine without waiting for an alpine container.
    const saved = process.env.PATH;
    process.env.PATH = '/nonexistent-directory-for-this-test';
    try {
      const c = readFontCensus(ROOT);
      expect(c.toolAvailable).toBe(false);
      expect(c.complete).toBe(false);
      expect(c.normal.matched).toBe(false);
      expect(c.bold.matched).toBe(false);
      expect(c.notes.join(' ')).toContain('fontconfig is not installed');
    } finally {
      process.env.PATH = saved;
    }
  });

  it('names the exact bytes it is checking, so a silently swapped font cannot pass', () => {
    expect(TEMPLATE_FONT_SHA256).toBe('f29b8814e682a1524c1b6cad866700c844c287c2df1f6d362dcaec4cc75dadf9');
    expect(existsSync(FONT) && statSync(FONT).size).toBe(118796);
    expect(createHash('sha256').update(readFileSync(FONT)).digest('hex')).toBe(TEMPLATE_FONT_SHA256);
  });
});
