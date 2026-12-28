// Step 6's measured outcome is a negative: the render defects the audit assumed are not
// there. 223 list elements, all with a keyExtractor; zero nested-index key collisions; and
// the 119 `key={i}` sites are overwhelmingly fixed-length static rows (skeletons, five
// rating stars, a calendar grid) or stateless text — the bulk-payout preview keys by
// position, but its rows hold no input and no focus, so nothing can attach to the wrong row.
//
// Getting to that answer is the reason for this file. The first pass used a regex and
// reported "5 FlatLists missing keyExtractor"; all five were `useRef<FlatList<Message>>(null)`.
// The second pass used line proximity and reported a nested-key collision in Lecture.tsx;
// the inner map there says `key={j}`. Both false positives came from matching text instead
// of syntax, and both would have been "fixed".
//
// So this guard pins what the AST decides, and it pins the denominator too: a census whose
// files failed to parse reports 0 defects, which reads exactly like success.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { scanTree, scanKeys } from '../../../scripts/perf/scan-rn-keys.mjs';

const ROOT = path.resolve(import.meta.dirname, '../../..');

// Measured 2026-12-17 on the tree with Steps 1-5 landed. Raise a number only by deleting a
// defect, never by adding one; PERFORMANCE_BUDGETS.md §1 rule 2.
const BASELINE = {
  minFiles: 3000,
  lists: 223,
  missingKeyExtractor: 0,
  collisions: 0,
  maxIndexKeys: 119,
};

const census = scanTree(path.join(ROOT, 'app'));
const src = scanTree(path.join(ROOT, 'src'));
const all = {
  files: census.files + src.files,
  parsed: census.parsed + src.parsed,
  errors: [...census.errors, ...src.errors],
  lists: [...census.lists, ...src.lists],
  indexKeys: [...census.indexKeys, ...src.indexKeys],
  collisions: [...census.collisions, ...src.collisions],
};

test('the census actually saw the code (a blind walk would report a clean app)', () => {
  assert.ok(all.files >= BASELINE.minFiles, `walked only ${all.files} files — wrong root?`);
  assert.equal(all.errors.length, 0, `unparsed files hide defects: ${JSON.stringify(all.errors.slice(0, 3))}`);
  assert.equal(all.parsed, all.files);
});

test('every list element supplies a keyExtractor', () => {
  const missing = all.lists.filter((l) => l.hasKeyExtractor === false);
  assert.equal(missing.length, BASELINE.missingKeyExtractor,
    missing.map((m) => `${m.file}:${m.line}`).join(', '));
  // spread props make this undecidable rather than absent; the tool must say so, not guess
  assert.equal(all.lists.filter((l) => l.hasKeyExtractor === null).length, 0,
    'a new spread-props list would silently leave this guard unable to tell');
  assert.equal(all.lists.length, BASELINE.lists, 'the list count moved — re-read the diff, this is the denominator for the row above');
});

test('no element is keyed by an enclosing map index inside a nested map', () => {
  assert.deepEqual(all.collisions, [],
    all.collisions.map((c) => `${c.file}:${c.line} key={${c.keyName}} (inner binds ${c.innerIndex})`).join('\n'));
});

test('index keys are ratcheted down, never up', () => {
  assert.ok(all.indexKeys.length <= BASELINE.maxIndexKeys,
    `${all.indexKeys.length} index keys vs baseline ${BASELINE.maxIndexKeys} — `
    + 'a new one needs a stable identity, or a written reason if the rows truly have none');
});

test('the guard can see a defect when one is introduced', () => {
  // Proves the four assertions above are wired to the parser and not to a cached number:
  // the same scanTree() over a snippet with a bad list and a collision must find both.
  const r = scanKeys(`
    const A = () => (
      <View>
        {blocks.map((b, i) => (
          <View key={i}>
            <FlatList data={b.rows} renderItem={({ item }) => <Row label={item} />} />
            {b.items.map((it, j) => (
              <Text key={i}>{it}</Text>
            ))}
          </View>
        ))}
      </View>
    );
  `, 'probe.tsx');
  assert.equal(r.lists[0].hasKeyExtractor, false, 'the list without an extractor');
  assert.equal(r.collisions.length, 1, 'the inner map keyed by the outer index');
  assert.equal(r.collisions[0].innerIndex, 'j');
});
