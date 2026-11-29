// @vitest-environment node
/**
 * Task 5 — the compositor draws operator text, so it is the one place in this
 * pipeline where stored JSON becomes markup rather than pixels.
 *
 * Every pixel assertion here is deliberately *family-agnostic*, and that is the
 * load-bearing design decision. Neither the runner's container nor this
 * developer machine is guaranteed to resolve the same face: the shipped image has
 * exactly one family installed (Dockerfile's font step), a macOS box has the
 * system stack, and an ubuntu runner has whatever fontconfig finds. So these
 * tests measure *where* ink lands and *how much* of it there is, never *which
 * glyph shapes* came out — the baseline anchor holds under any substituted
 * family, and so does the size ordering. A test that asserted "the 'V' is 22px
 * wide" would be a second source of truth about a font and would fail on the
 * next base-image bump for reasons nobody caused.
 *
 * The face itself is pinned where it can be pinned honestly: the SVG
 * *document*, not the raster. `expect(svg).toContain('Kumbh Sans')` is a claim
 * about what the renderer asks fontconfig for, which is true on a machine with no
 * fonts installed at all. Whether fontconfig answers is Task 4's container census
 * (`readFontCensus`), measured against the image that actually ships — the two
 * surfaces together say "we ask for the right face" and "the image can resolve
 * it", and neither one pretends to prove the other.
 *
 * The last group is the injection. `content` was escaped from the start; `color`
 * was interpolated raw into `fill="${overlay.color}"`, so one double quote in a
 * stored row closed the attribute and opened another. That is fixed at three
 * layers (validator Task 2, CHECK Task 7, substitution here), and this file
 * covers the last one, because the last one is what stands between a
 * hand-written row — or a row that predates the migration — and a document that
 * executes. The white-ink test is the same story told in pixels: the refusal has
 * to *draw something visible* rather than silently vanish, which is why that case
 * uses a dark template.
 */
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildTextOverlaySVG, compositeImage } from '@/src/lib/rendering/imageCompositor';
import type { TextOverlayConfig } from '@/src/lib/rendering/imageCompositor';

const CANVAS = { width: 800, height: 600 };
const WHITE = [255, 255, 255];
/** The template's own field colour in `holedTemplate`-style tests that need contrast. */
const MIDNIGHT = [32, 40, 80];

/** Anything further than this from the background counts as drawn, ignoring AA halos. */
const INK_THRESHOLD = 24;

async function solidPng(rgb: number[]): Promise<Buffer> {
  return sharp({
    create: {
      width: CANVAS.width,
      height: CANVAS.height,
      channels: 4,
      background: { r: rgb[0], g: rgb[1], b: rgb[2], alpha: 255 },
    },
  }).png().toBuffer();
}

interface InkReport {
  count: number;
  /** Half-open-free bounding box: the first and last row/column that hold ink. */
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  /** The pixel furthest from the background, for colour assertions. */
  strongest: { x: number; y: number; rgb: number[]; dev: number };
}

async function scanInk(png: Buffer, bg: number[]): Promise<InkReport> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const report: InkReport = {
    count: 0,
    minX: Number.POSITIVE_INFINITY,
    maxX: -1,
    minY: Number.POSITIVE_INFINITY,
    maxY: -1,
    strongest: { x: -1, y: -1, rgb: [0, 0, 0], dev: -1 },
  };
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const i = (y * info.width + x) * info.channels;
      const rgb = [data[i], data[i + 1], data[i + 2]];
      const dev = Math.max(Math.abs(rgb[0] - bg[0]), Math.abs(rgb[1] - bg[1]), Math.abs(rgb[2] - bg[2]));
      if (dev > report.strongest.dev) report.strongest = { x, y, rgb, dev };
      if (dev <= INK_THRESHOLD) continue;
      report.count += 1;
      if (x < report.minX) report.minX = x;
      if (x > report.maxX) report.maxX = x;
      if (y < report.minY) report.minY = y;
      if (y > report.maxY) report.maxY = y;
    }
  }
  return report;
}

/** Counts ink pixels that fall outside the half-open rectangle — the "none outside" measure. */
async function outsideCount(
  png: Buffer,
  bg: number[],
  box: { x0: number; x1: number; y0: number; y1: number },
): Promise<number> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let n = 0;
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const i = (y * info.width + x) * info.channels;
      const dev = Math.max(
        Math.abs(data[i] - bg[0]),
        Math.abs(data[i + 1] - bg[1]),
        Math.abs(data[i + 2] - bg[2]),
      );
      if (dev <= INK_THRESHOLD) continue;
      if (x < box.x0 || x >= box.x1 || y < box.y0 || y >= box.y1) n += 1;
    }
  }
  return n;
}

const overlay = (over: Partial<TextOverlayConfig> = {}): TextOverlayConfig => ({
  id: 'o1',
  label: 'Title',
  field_type: 'custom',
  content: 'VOTE',
  x: 200,
  y: 100,
  font_size: 48,
  font_weight: 'bold',
  color: '#1A1A1A',
  z_index: 1,
  ...over,
});

/** Renders one overlay over a flat field, with no slots, so every ink pixel came from text. */
async function renderOverlay(over: Partial<TextOverlayConfig>, bg = WHITE) {
  const out = await compositeImage({
    templateBytes: await solidPng(bg),
    templateWidth: CANVAS.width,
    templateHeight: CANVAS.height,
    slots: [],
    textOverlays: [overlay(over)],
  });
  return { result: out, ink: await scanInk(out.buffer, bg) };
}

const countNear = async (png: Buffer, target: number[], tolerance: number, bg = WHITE) => {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let n = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    const onField = data[i] === bg[0] && data[i + 1] === bg[1] && data[i + 2] === bg[2];
    if (onField) continue;
    if (
      Math.abs(data[i] - target[0]) <= tolerance &&
      Math.abs(data[i + 1] - target[1]) <= tolerance &&
      Math.abs(data[i + 2] - target[2]) <= tolerance
    ) n += 1;
  }
  return n;
};

afterEach(() => vi.restoreAllMocks());

describe('compositeImage with text overlays', () => {
  it('paints the string inside the region the overlay asked for, and nowhere else', async () => {
    const { result, ink } = await renderOverlay({ content: 'VOTE', x: 200, y: 100, font_size: 48 });
    expect(ink.count).toBeGreaterThan(0);

    // Generous on purpose: 5em of advance and 1.1em of ascender survive any
    // substitution, so a failure here means the coordinates were ignored, not
    // that a different font is a little wider.
    const box = { x0: 190, x1: 200 + 5 * 48, y0: 100 - 1.1 * 48, y1: 100 + 0.5 * 48 };
    expect(await outsideCount(result.buffer, WHITE, box)).toBe(0);
    expect(ink.minX).toBeGreaterThanOrEqual(box.x0);
    expect(ink.maxX).toBeLessThan(box.x1);
    expect(ink.minY).toBeGreaterThanOrEqual(box.y0);
    expect(ink.maxY).toBeLessThan(box.y1);
  });

  it('treats y as the baseline: the last inked row sits at y, not below it', async () => {
    const { ink } = await renderOverlay({ content: 'VOTE', y: 100 });
    // 'VOTE' has no descenders, so the bottom of the ink is the baseline plus the
    // antialiased row under it. A transform-origin bug (y read as the glyph box's
    // top, or as its centre) moves this by tens of pixels, which is why the bound
    // is tight enough to be a real claim and loose enough to survive a substitution.
    expect(Math.abs(ink.maxY - 100)).toBeLessThanOrEqual(8);
  });

  it('renders font_size 96 taller than font_size 24', async () => {
    const small = await renderOverlay({ font_size: 24 });
    const large = await renderOverlay({ font_size: 96 });
    const smallHeight = small.ink.maxY - small.ink.minY + 1;
    const largeHeight = large.ink.maxY - large.ink.minY + 1;
    expect(small.ink.count).toBeGreaterThan(0);
    expect(large.ink.count).toBeGreaterThan(small.ink.count);
    // Ratio, not absolute pixels: 4x the size must give well over 2x the height
    // under any family, and a clamp bug (everything drawn at one size) gives ~1x.
    expect(largeHeight).toBeGreaterThan(smallHeight * 2);
  });

  it('honours font_weight: bold uses more ink than normal for the same string', async () => {
    const bold = await renderOverlay({ font_weight: 'bold', content: 'MMM', font_size: 72 });
    const normal = await renderOverlay({ font_weight: 'normal', content: 'MMM', font_size: 72 });
    expect(bold.ink.count).toBeGreaterThan(normal.ink.count);
  });

  it('draws the higher z_index last, whichever order the rows arrive in', async () => {
    const render = async (first: Partial<TextOverlayConfig>, second: Partial<TextOverlayConfig>) => {
      const out = await compositeImage({
        templateBytes: await solidPng(WHITE),
        templateWidth: CANVAS.width,
        templateHeight: CANVAS.height,
        slots: [],
        textOverlays: [overlay({ content: 'X', x: 300, y: 300, font_size: 120, ...first }), overlay({ content: 'X', x: 300, y: 300, font_size: 120, ...second })],
      });
      const { data, info } = await sharp(out.buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      let red = 0;
      let blue = 0;
      for (let i = 0; i < data.length; i += info.channels) {
        if (data[i] > 180 && data[i + 1] < 90 && data[i + 2] < 90) red += 1;
        if (data[i + 2] > 180 && data[i] < 90 && data[i + 1] < 90) blue += 1;
      }
      return { red, blue };
    };

    // Array order deliberately contradicts z order: if the compositor ever stops
    // sorting, the *first* entry ends up on top and these two verdicts swap.
    const zWins = await render({ id: 'top', color: '#0000FF', z_index: 9 }, { id: 'bottom', color: '#FF0000', z_index: 1 });
    expect(zWins.blue).toBeGreaterThan(zWins.red);

    const flipped = await render({ id: 'top', color: '#FF0000', z_index: 9 }, { id: 'bottom', color: '#0000FF', z_index: 1 });
    expect(flipped.red).toBeGreaterThan(flipped.blue);
  });

  it('paints the colour it was given', async () => {
    const out = await compositeImage({
      templateBytes: await solidPng(WHITE),
      templateWidth: CANVAS.width,
      templateHeight: CANVAS.height,
      slots: [],
      textOverlays: [overlay({ color: '#FFD166', content: 'MMMM', font_size: 96 })],
    });
    const exact = await countNear(out.buffer, [255, 209, 102], 8);
    expect(exact).toBeGreaterThan(20);
  });

  it('skips a row whose content is blank, so a cleared field leaves no stray ink', async () => {
    const { ink } = await renderOverlay({ content: '   ' });
    expect(ink.count).toBe(0);
  });

  it('substitutes a malformed colour with white ink rather than drawing nothing', async () => {
    // Dark field: `#FFFFFF` is visible against it, so this proves the refusal
    // *renders*. On a white template the same substitution would be a no-op and
    // the test would pass for the wrong reason.
    const { ink } = await renderOverlay({ color: '#000" onload="alert(1)' }, MIDNIGHT);
    expect(ink.count).toBeGreaterThan(0);
    expect(ink.strongest.rgb).toEqual([255, 255, 255]);
  });
});

describe('buildTextOverlaySVG', () => {
  const build = (over: Partial<TextOverlayConfig> = {}) =>
    buildTextOverlaySVG(overlay(over), CANVAS.width, CANVAS.height).toString('utf8');

  it('escapes the operators text, so a tag in a title is ink rather than markup', () => {
    const svg = build({ content: 'a<b>&"' });
    expect(svg).toContain('a&lt;b&gt;&amp;&quot;');
    expect(svg).not.toContain('<b>');
  });

  it('refuses a colour that is not #rrggbb instead of interpolating it', () => {
    const svg = build({ color: '#000" onload="alert(1)' });
    expect(svg).not.toContain('onload');
    expect(svg).not.toContain('alert');
    expect(svg).toContain('fill="#FFFFFF"');
  });

  it('warns when it substitutes, so a refused colour is never a silent render', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    build({ id: 'o7', color: 'red' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/overlay .*o7.* color .*red.* is not a #rrggbb value/i);
  });

  it('keeps a valid colour verbatim', () => {
    expect(build({ color: '#FFD166' })).toContain('fill="#FFD166"');
  });

  it('asks fontconfig for the shipped family, not Arial', () => {
    const svg = build();
    // Single-quoted attribute: the family list itself contains double quotes, and
    // `font-family="..."` would close on the first one.
    expect(svg).toContain(`font-family='"Kumbh Sans"`);
    expect(svg).not.toContain('Arial');
  });

  it('maps only the two weights the validator allows', () => {
    expect(build({ font_weight: 'bold' })).toContain('font-weight="bold"');
    expect(build({ font_weight: 'normal' })).toContain('font-weight="normal"');
    // Anything else in a hand-written row must not become an SVG attribute value.
    expect(build({ font_weight: 'bold" onload="alert(1)' })).not.toContain('onload');
  });
});
