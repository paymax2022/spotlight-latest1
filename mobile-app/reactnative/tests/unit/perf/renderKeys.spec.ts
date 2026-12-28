// Step 6 census tooling. The audit assumed two render defects; one of them turned out
// not to exist, and the way I found that out is the reason this spec exists.
//
// A regex sweep for `<FlatList` reported "5 lists missing keyExtractor". All five were
// `useRef<FlatList<Message>>(null)` — a TypeScript generic, not JSX. A false positive in a
// perf report is worse than no report, because it gets acted on. So both invariants here
// are decided on the AST: a JSX opening element named FlatList, not an identifier that
// merely appears inside a type annotation.
//
// The defect that IS real: a nested `.map` whose child carries the OUTER index as its key.
// `blocks.map((b, i) => … b.items.map((it, j) => <View key={i}>)` gives every item of one
// block the same key, which is React's duplicate-key case — reconciliation then reuses a
// sibling it has no reason to reuse. This is decidable statically: the key identifier's
// binding is a parameter of an enclosing map callback, and the innermost callback binds its
// own index that the element never references.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanKeys } from '../../../scripts/perf/scan-rn-keys.mjs';

/* ------------------------------------------------- lists without a keyExtractor */

test('a FlatList without keyExtractor is reported, and one with it is not', () => {
  const missing = scanKeys(`
    const A = () => <FlatList data={rows} renderItem={({ item }) => <Row t={item} />} />;
  `, 'a.tsx');
  assert.equal(missing.lists.length, 1);
  assert.equal(missing.lists[0].hasKeyExtractor, false);

  const ok = scanKeys(`
    const A = () => <FlatList data={rows} keyExtractor={(r) => r.id} renderItem={({ item }) => <Row t={item} />} />;
  `, 'b.tsx');
  assert.equal(ok.lists[0].hasKeyExtractor, true);
});

test('a generic mention of FlatList in a type annotation is not a list element', () => {
  // The exact shape that produced the earlier false positive.
  const r = scanKeys(`
    const ref = useRef<FlatList<Message>>(null);
    const list = items as Array<SectionList<Item, Header>>;
    const render = () => <View ref={ref} />;
  `, 'c.tsx');
  assert.equal(r.parsed, 1, 'a vacuous pass on a parse failure would prove nothing');
  assert.deepEqual(r.errors, []);
  assert.equal(r.lists.length, 0, 'no JSX list was opened, so nothing may be counted');
});

test('keyExtractor passed as a spread or a variable is not counted as missing', () => {
  const r = scanKeys(`
    const A = () => <SectionList {...commonProps} renderItem={renderItem} />;
  `, 'd.tsx');
  assert.equal(r.lists[0].hasKeyExtractor, null, 'undecidable from the element, so it must not be called a defect');
});

/* --------------------------------------------------- duplicate keys from nesting */

test('an inner map reusing the outer index as key is a collision', () => {
  const r = scanKeys(`
    const A = () => (
      <View>
        {blocks.map((b, i) => (
          <View key={i}>
            {b.items.map((it, j) => (
              <Text key={i}>{it.label}</Text>
            ))}
          </View>
        ))}
      </View>
    );
  `, 'nested.tsx');
  assert.equal(r.collisions.length, 1, 'the inner <Text> carries the outer index');
  assert.equal(r.collisions[0].keyName, 'i');
  assert.equal(r.collisions[0].innerIndex, 'j', 'which is exactly the name the inner map bound and dropped');
});

test('the same file with the inner index used is clean', () => {
  const r = scanKeys(`
    const A = () => (
      <View>
        {blocks.map((b, i) => (
          <View key={i}>
            {b.items.map((it, j) => (
              <Text key={\`\${i}-\${j}\`}>{it.label}</Text>
            ))}
          </View>
        ))}
      </View>
    );
  `, 'fixed.tsx');
  assert.deepEqual(r.collisions, [], 'a composite key is unique per row');
});

test('a flat list keyed by its own index is debt, not a collision', () => {
  const r = scanKeys(`
    const A = () => <View>{rows.map((row, i) => <Row key={i} row={row} />)}</View>;
  `, 'flat.tsx');
  assert.deepEqual(r.collisions, [], 'nothing is nested, so keys cannot collide with a sibling');
  assert.equal(r.indexKeys.length, 1, 'but it is counted, because the ratchet needs the number');
});

test('a key taken from an unrelated outer variable is not guessed about', () => {
  // `i` bound by a for-loop or an outer component is out of scope for this rule; reporting
  // it would train people to ignore the guard.
  const r = scanKeys(`
    const A = ({ items, i }) => <View>{items.map((it) => <Text key={i}>{it}</Text>)}</View>;
  `, 'prop.tsx');
  assert.deepEqual(r.collisions, []);
  assert.equal(r.indexKeys.length, 0, 'and it is not an index key either');
});

/* ------------------------------------------------------------- counting honesty */

test('totals describe what was parsed, and a syntax error is surfaced not swallowed', () => {
  const r = scanKeys(`const A = () => <View>{xs.map((x, i) => <B key={i} />)}</View>;`, 'e.tsx');
  assert.equal(r.files, 1);
  assert.equal(r.parsed, 1);
  assert.equal(r.indexKeys.length, 1);
  assert.equal(r.errors.length, 0);

  const bad = scanKeys('const A = (() => < broken', 'broken.tsx');
  assert.equal(bad.parsed, 0);
  assert.equal(bad.errors.length, 1, 'an unparsed file must show up, or a census of 0 means nothing');
  assert.equal(bad.indexKeys.length, 0);
});
