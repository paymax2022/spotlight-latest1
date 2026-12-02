import { describe, expect, it } from 'vitest';
import {
  HEX_COLOR,
  OVERLAY_FIELD_TYPES,
  OVERLAY_FONT_FAMILY,
  OVERLAY_FONT_WEIGHTS,
  OVERLAY_LIMITS,
  overlayLabelFor,
  resolveOverlayText,
} from '@/src/lib/rendering/overlay-core';

/**
 * The rules every overlay consumer shares, asserted once here rather than re-derived in
 * the validator, the compositor, the preview and the admin's inputs.
 *
 * `resolveOverlayText` is the only function in the file, and its tests are the interesting
 * ones: each field is asked twice, once with live data and once without, because the
 * without case is the one that decides whether a portrait comes out with a caption or with
 * a hole in it. The answer is always the author's placeholder, never the empty string.
 */
describe('overlay-core', () => {
  it('publishes the four field types the DDL comment names, and nothing else', () => {
    expect([...OVERLAY_FIELD_TYPES].sort()).toEqual(
      ['contest_title', 'contestant_name', 'custom', 'vote_count'].sort(),
    );
    expect([...OVERLAY_FONT_WEIGHTS]).toEqual(['normal', 'bold']);
  });

  it('ships a family stack whose first name is the font the container must resolve', () => {
    expect(OVERLAY_FONT_FAMILY).toBe('"Kumbh Sans", "DejaVu Sans", sans-serif');
  });

  it('accepts only 6-digit hex, because the value is interpolated into an SVG attribute', () => {
    for (const good of ['#FFFFFF', '#0a3d91', '#FFD166']) expect(HEX_COLOR.test(good)).toBe(true);
    for (const bad of ['#FFF', 'white', '#000" onload="alert(1)', 'url(x)', '', '#GGGGGG', '#0000000']) {
      expect(HEX_COLOR.test(bad)).toBe(false);
    }
  });

  it('draws custom text exactly as typed', () => {
    expect(resolveOverlayText({ field_type: 'custom', content: 'Grand Finale' }, {})).toBe('Grand Finale');
    expect(resolveOverlayText({ field_type: 'custom', content: '  ' }, { contestTitle: 'Ignored' })).toBe('  ');
  });

  it('prefers the live contest title and falls back to the placeholder', () => {
    expect(
      resolveOverlayText({ field_type: 'contest_title', content: 'Contest title' }, { contestTitle: 'Open Mic S4' }),
    ).toBe('Open Mic S4');
    expect(
      resolveOverlayText({ field_type: 'contest_title', content: 'Contest title' }, {}),
    ).toBe('Contest title');
    expect(
      resolveOverlayText({ field_type: 'contest_title', content: 'Contest title' }, { contestTitle: '   ' }),
    ).toBe('Contest title');
    expect(
      resolveOverlayText({ field_type: 'contest_title', content: 'Contest title' }, { contestTitle: null }),
    ).toBe('Contest title');
  });

  it('trims the live value but not the authored placeholder', () => {
    expect(
      resolveOverlayText({ field_type: 'contestant_name', content: 'Name' }, { contestantName: '  Bello  ' }),
    ).toBe('Bello');
    expect(
      resolveOverlayText({ field_type: 'contestant_name', content: '  Name  ' }, {}),
    ).toBe('  Name  ');
  });

  it('renders a real tally when the caller has one, and the placeholder when it does not', () => {
    expect(resolveOverlayText({ field_type: 'vote_count', content: '1,204 votes' }, { voteCount: 0 })).toBe('0');
    expect(resolveOverlayText({ field_type: 'vote_count', content: '1,204 votes' }, { voteCount: 42 })).toBe('42');
    expect(resolveOverlayText({ field_type: 'vote_count', content: '1,204 votes' }, {})).toBe('1,204 votes');
    expect(
      resolveOverlayText({ field_type: 'vote_count', content: '1,204 votes' }, { voteCount: Number.NaN }),
    ).toBe('1,204 votes');
  });

  it('never throws on a field type the editor does not know', () => {
    expect(resolveOverlayText({ field_type: 'sponsor_logo', content: 'x' }, { contestTitle: 'T' })).toBe('x');
    expect(resolveOverlayText({} as any, {})).toBe('');
  });

  it('states its limits as data so editor inputs and the writer cannot drift', () => {
    expect(OVERLAY_LIMITS).toMatchObject({
      maxRows: 12,
      contentMaxChars: 120,
      fontSizeMin: 8,
      fontSizeMax: 240,
    });
  });

  it('tells the operator that vote_count is reserved, in the console’s own copy', () => {
    expect(overlayLabelFor('contestant_name')).toMatch(/stage name/i);
    expect(overlayLabelFor('vote_count')).toMatch(/cached per template version/i);
    expect(overlayLabelFor('nope')).toBe(overlayLabelFor('custom'));
  });
});
