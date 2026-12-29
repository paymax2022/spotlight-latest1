// Guards for the port itself: the rules the design kit would have quietly broken if
// it had been dropped in as-is. These read source, not behaviour, because what they
// protect is a constraint the runtime cannot check (a hard-coded colour compiles
// fine, and a mistyped icon path only fails when Metro bundles).

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const FEATURE = join(ROOT, 'src/features/events');

const PORTED = [
  'design/tokens.ts', 'design/art.ts', 'design/discovery.ts',
  'components/EventArt.tsx', 'components/EventHero.tsx', 'components/EventCard.tsx',
  'components/EventRow.tsx', 'components/Chip.tsx', 'components/Section.tsx',
  'components/QuickChipRail.tsx', 'components/CategoryRail.tsx', 'components/DateStrip.tsx',
  'components/OrganiserCta.tsx', 'components/Skeleton.tsx', 'components/TicketPass.tsx',
];

// Comments are where the kit's raw CSS values are legitimately *discussed* (the
// token map records that #6136ee became the brand purple), so strip them before
// looking for values that would actually paint.
function codeOf(rel: string): string {
  return readFileSync(join(FEATURE, rel), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

test('the ported files all exist', () => {
  for (const rel of PORTED) assert.ok(existsSync(join(FEATURE, rel)), `missing ${rel}`);
});

test('no ported file hard-codes a colour — every value comes from tokens', () => {
  // The module rule (`DESIGN-Mobile.md`): module palettes are built on
  // `@/constants/tokens`, never re-declared. A hex or rgba literal here means a
  // colour that the app's palette does not own and dark mode cannot remap.
  for (const rel of PORTED) {
    const code = codeOf(rel);
    const hex = code.match(/(['"`])#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\1/g) ?? [];
    const rgba = code.match(/rgba?\(/g) ?? [];
    assert.deepEqual(hex, [], `${rel} declares hex colours ${hex.join(', ')}`);
    assert.deepEqual(rgba, [], `${rel} declares an rgba() colour; add a token in constants/tokens.ts instead`);
  }
});

test('photo scrims come from the shared token file', () => {
  const tokens = readFileSync(join(ROOT, 'src/constants/tokens.ts'), 'utf8');
  for (const name of ['scrimTop', 'scrimMid', 'scrimBottom']) {
    assert.match(tokens, new RegExp(`${name}:\\s*'rgba\\(`), `Colors.${name} is missing`);
  }
  for (const rel of ['components/EventHero.tsx', 'components/OrganiserCta.tsx', 'components/TicketPass.tsx']) {
    const code = codeOf(rel);
    if (code.includes('LinearGradient')) {
      assert.match(code, /Colors\.scrim/, `${rel} paints a gradient without a scrim token`);
    }
  }
});

test('the placeholder art replaces the emoji cover, and the sprite is where the code says', () => {
  for (const rel of ['components/EventCard.tsx', 'components/EventRow.tsx', 'components/TicketPass.tsx', 'components/EventHero.tsx']) {
    const code = codeOf(rel);
    assert.match(code, /EventArt/, `${rel} should draw art through EventArt`);
    assert.equal(code.includes('eventCoverEmoji'), false, `${rel} still renders the emoji fallback`);
    assert.equal(code.includes('eventBannerColor'), false, `${rel} still paints a flat banner colour`);
  }
  const asset = readFileSync(join(FEATURE, 'components/EventArt.tsx'), 'utf8').match(/require\('([^']+)'\)/);
  assert.ok(asset, 'EventArt must require the sprite so Metro bundles it');
  assert.ok(existsSync(join(FEATURE, 'components', asset![1])), `EventArt requires a missing file: ${asset![1]}`);
});

test('the kit affordances the backend cannot serve stay unported', () => {
  // - a verified-organiser tick: no verified field exists on Event, the OpenAPI
  //   contract or the admin types (EVTA-D009 records the missing entity);
  // - "Spotlight Exclusive": no exclusivity/curation column;
  // - a distance/nearby claim: EventSummary carries no coordinates.
  const joined = PORTED.map(codeOf).join('\n');
  for (const banned of ['BadgeCheck', 'verified(', 'Spotlight Exclusive', 'Exclusive', ' km ', 'nearby', 'Nearby']) {
    assert.equal(joined.includes(banned), false, `the port renders "${banned}", which no field backs`);
  }
});

test('every lucide icon the events module imports is a real published icon', () => {
  // lucide-react-native has no `icons/` directory on disk; the path resolves through
  // the package's `exports` map to dist/esm/icons/*.mjs. A typo in one of these
  // strings is a bundler error at build time, so check it here instead.
  const iconsDir = join(ROOT, 'node_modules/lucide-react-native/dist/esm/icons');
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name));
      else if (/\.(tsx|ts)$/.test(entry.name)) files.push(join(dir, entry.name));
    }
  };
  walk(FEATURE);
  walk(join(ROOT, 'app/events'));

  let checked = 0;
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/from\s+'lucide-react-native\/icons\/([a-z0-9-]+)'/g)) {
      checked++;
      assert.ok(
        existsSync(join(iconsDir, `${m[1]}.mjs`)),
        `${file.slice(ROOT.length + 1)} imports the icon "${m[1]}", which lucide-react-native does not ship`,
      );
    }
  }
  assert.ok(checked > 20, `only ${checked} icon imports found — the scan is probably not matching`);
});

test('money stays in kobo: no ported file divides a price by hand', () => {
  // formatNaira is the single place minor units become ₦ text. A `/ 100` anywhere in
  // the module is either a float in the money path or a second formatter.
  for (const rel of PORTED) {
    const code = codeOf(rel);
    assert.equal(/\/\s*100\b/.test(code), false, `${rel} converts minor units inline`);
  }
  const cards = ['components/EventCard.tsx', 'components/EventRow.tsx', 'components/EventHero.tsx'];
  for (const rel of cards) {
    assert.match(codeOf(rel), /formatNaira/, `${rel} renders a price without the shared formatter`);
  }
});
