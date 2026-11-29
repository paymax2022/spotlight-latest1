/**
 * Ask the container what it would actually render.
 *
 * A unit test can prove the Dockerfile says the right things; only the running process
 * knows whether `apk add fontconfig` and `fc-cache` survived the layer cache. `fc-match`
 * is the same resolver librsvg consults, so its answer is the renderer's answer.
 *
 * Every failure mode returns a value rather than throwing: this runs inside an admin
 * status route, and a container with no fontconfig must say "fontconfig is not installed",
 * not 500. No prompt says "fix it by hand" more clearly than a 500 on the page you use to
 * find out what is broken.
 *
 * Why this is not a build-time check: Task 0 measured three environments, and they
 * disagreed. Bare `node:26-alpine` rendered an identical 324-ink sliver for every family
 * and weight (there is no fontconfig and no font in the image); the same image with
 * `apk add fontconfig` plus this TTF answered `"Kumbh Sans" "Regular"` and `"Kumbh Sans"
 * "Bold"` and produced measurably different ink (7341 vs 11881 vs 13948 for a missing
 * family); and this developer machine, with the family installed by hand, answered like
 * the fixed image. So the ink test alone is necessary but not sufficient — tofu has ink
 * too — and the only verdict worth shipping is one taken inside the running container.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const TEMPLATE_FONT_FILE = 'public/assets/fonts/KumbhSans.ttf';
export const TEMPLATE_FONT_SHA256 = 'f29b8814e682a1524c1b6cad866700c844c287c2df1f6d362dcaec4cc75dadf9';
export const TEMPLATE_FONT_FAMILY = 'Kumbh Sans';

export interface FontMatch {
  requested: string;
  family: string | null;
  style: string | null;
  file: string | null;
  matched: boolean;
  error: string | null;
}

export interface FontCensus {
  family: string;
  filePresent: boolean;
  fileBytes: number | null;
  sha256Matches: boolean;
  toolAvailable: boolean;
  normal: FontMatch;
  bold: FontMatch;
  /** True only when the shipped file is the measured one *and* fontconfig resolves both weights. */
  complete: boolean;
  notes: string[];
}

/**
 * `fc-match` prints `path: "Family" "Style"`; an unparseable line is reported, not guessed.
 *
 * Exported for the same reason the census is: the route's verdict is only as good as this
 * parse, and a container that prints a warning line before the match (fontconfig does exactly
 * that when its cache is stale) has to surface as `matched: false` with the text attached, not
 * as a green light built from `undefined`.
 */
export function parseFontMatch(requested: string, stdout: string): FontMatch {
  const line = stdout.trim().split('\n')[0] ?? '';
  const m = /^(.*?):\s*"([^"]*)"\s*"([^"]*)"/.exec(line);
  if (!m) return { requested, family: null, style: null, file: null, matched: false, error: line || 'no output' };
  const [, file, family, style] = m;
  return { requested, family, style, file: file.trim(), matched: family === TEMPLATE_FONT_FAMILY, error: null };
}

function probe(requested: string): FontMatch {
  try {
    const run = spawnSync('fc-match', [requested], { encoding: 'utf8', timeout: 2000 });
    if (run.error || run.status !== 0) {
      const reason = run.error ? run.error.message : `fc-match exited ${String(run.status)}`;
      return { requested, family: null, style: null, file: null, matched: false, error: reason };
    }
    return parseFontMatch(requested, run.stdout ?? '');
  } catch (err) {
    return { requested, family: null, style: null, file: null, matched: false, error: String(err) };
  }
}

/** Reads the file and asks fontconfig, in that order: the file check costs nothing and names
 *  the likelier cause when the resolver is right but the image is a stale build. */
export function readFontCensus(root = process.cwd()): FontCensus {
  const notes: string[] = [];
  const abs = join(root, TEMPLATE_FONT_FILE);
  const filePresent = existsSync(abs);
  let fileBytes: number | null = null;
  let sha256Matches = false;
  if (filePresent) {
    try {
      fileBytes = statSync(abs).size;
      sha256Matches = createHash('sha256').update(readFileSync(abs)).digest('hex') === TEMPLATE_FONT_SHA256;
    } catch (err) {
      notes.push(`the font file exists but could not be read: ${String(err)}`);
    }
  }
  const availability = spawnSync('fc-match', ['sans'], { encoding: 'utf8', timeout: 2000 });
  const toolAvailable = !availability.error && availability.status === 0;
  if (!toolAvailable) {
    notes.push('fontconfig is not installed in this container, so family and weight are decided by librsvg’s fallback');
  }
  const normal = probe(`"${TEMPLATE_FONT_FAMILY}"`);
  const bold = probe(`"${TEMPLATE_FONT_FAMILY}:bold"`);
  if (normal.matched && bold.matched && bold.style === normal.style) {
    notes.push('fontconfig answers the same style for normal and bold, so font_weight is decorative in this container');
  }
  return {
    family: TEMPLATE_FONT_FAMILY,
    filePresent,
    fileBytes,
    sha256Matches,
    toolAvailable,
    normal,
    bold,
    complete: filePresent && sha256Matches && toolAvailable && normal.matched && bold.matched,
    notes,
  };
}
