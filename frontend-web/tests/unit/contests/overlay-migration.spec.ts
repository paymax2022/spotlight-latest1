/**
 * B2 Task 7 — the text invariants of the overlay rules migration.
 *
 * Read as text, not replayed: replaying needs a live Postgres, and that proof lives in
 * Task 7 Step 3 (a scratch database, created and dropped) and in
 * `backend/tests/voting/template_overlay_rules_live_db_test.go`, which is what CI runs
 * against a real database. What belongs here is the short list of properties that would
 * survive a merge and break a deploy, plus the one relationship the migration's whole
 * argument rests on and that nothing else in the repository checks:
 *
 * - the file is additive, so a red `migrate` leg stays impossible — and it is additive in
 *   the narrow sense of *constraining nothing that exists*, which is why every constraint
 *   is `NOT VALID` and every add is wrapped in an `if not exists` guard (a bare
 *   `ADD CONSTRAINT` makes a re-apply fail the whole push);
 * - the constraints are complete: six names, each guarded, each documented. Set equality
 *   rather than a count, so a seventh constraint that arrives without either the guard or
 *   the `COMMENT` cannot pass by being in the right neighbourhood; and
 * - **the database's ranges are wider than the editor's**, asserted against
 *   `OVERLAY_LIMITS` itself rather than against the numbers copied into a comment. That is
 *   the invariant the migration defends in prose: a CHECK tighter than the writer is a
 *   CHECK that turns a legacy row into a 500 inside `duplicate_contest_template`. If a
 *   later task tightens an editor limit past a database bound, this test goes red here
 *   rather than in an operator's face.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { OVERLAY_LIMITS } from '@/src/lib/rendering/overlay-core';

// Four levels: tests/unit/contests/ → frontend-web → repo root. Measured, because a wrong
// depth is ENOENT at collection time rather than an assertion failure.
const PATH = '../../../../supabase/migrations/20272400000000_template_text_overlay_rules.sql';
const sql = readFileSync(fileURLToPath(new URL(PATH, import.meta.url)), 'utf8');

const CONSTRAINTS = [
  'template_text_overlays_field_type_check',
  'template_text_overlays_font_weight_check',
  'template_text_overlays_color_check',
  'template_text_overlays_font_size_check',
  'template_text_overlays_content_length_check',
  'template_text_overlays_label_length_check',
] as const;

/** The SQL with `--` line comments removed, i.e. what the guard workflow actually scans. */
const executable = sql.split('\n').map((line) => line.replace(/--.*$/, '')).join('\n');

/** The body of one constraint's `DO` block, from its `ADD CONSTRAINT` to the `END $$;`. */
function addBlock(name: string): string {
  const start = executable.toLowerCase().indexOf(`add constraint ${name.toLowerCase()}`);
  expect(start, `${name} is added`).toBeGreaterThan(-1);
  const rest = executable.slice(start);
  const end = rest.toLowerCase().indexOf('end $$;');
  return rest.slice(0, end).toLowerCase();
}

describe('template overlay rules migration', () => {
  it('occupies the next version slot alone', () => {
    // The failure this prevents is invisible at replay and expensive at deploy: `db push`
    // keys on the 14-digit version, so two files sharing one prefix means one of them is
    // applied, recorded, and the other silently skipped — so the claim is checked against the
    // directory listing, not just against this file's own name.
    const dir = fileURLToPath(new URL('../../../../supabase/migrations', import.meta.url));
    const version = PATH.split('/').pop()!.slice(0, 14);
    expect(version).toBe('20272400000000');
    const sameVersion = readdirSync(dir).filter((f) => f.startsWith(version));
    expect(sameVersion, `files sharing version ${version}`).toEqual([PATH.split('/').pop()]);
    // And it took the *next free slot*: the header's slotting argument is "highest existing is
    // 20272300000000", so the claim that survives the rest of this repository's history is that
    // the named predecessor is really there and nothing was ever slotted between it and this
    // file. The assertion here used to be "and it is the newest", which was true the day this
    // landed and false for every migration added after it — `20272500000001_business_registry_tasks`
    // reddened this spec from a package that changes nothing about overlay rules.
    const all = readdirSync(dir)
      .map((f) => f.slice(0, 14))
      .filter((v) => /^[0-9]{14}$/.test(v))
      .map(Number);
    const PREVIOUS_HIGHEST = 20272300000000;
    expect(all, `no migration occupies version ${PREVIOUS_HIGHEST}`).toContain(PREVIOUS_HIGHEST);
    const between = all.filter((v) => v > PREVIOUS_HIGHEST && v < Number(version));
    expect(between, `versions slotted between ${PREVIOUS_HIGHEST} and ${version}`).toEqual([]);
  });

  it('is additive only', () => {
    // The same vocabulary the studio-migration test uses, run on the comment-stripped
    // text so it is the executable statement list being judged, not the prose.
    expect(executable).not.toMatch(/\b(drop\s+(table|column|type|schema|index|function|constraint|policy)|alter\s+\w+\s+drop|rename\s+(column|to|database)|delete\s+from|truncate)\b/i);
    expect(executable).not.toMatch(/create\s+(unique\s+)?index/i);   // no new indexes, no new rules about uniqueness
    expect(executable).not.toMatch(/set\s+not\s+null/i);             // widening only; a NOT NULL on a live table is a scan
  });

  it('constrains one table and touches no other', () => {
    const targets = [...executable.matchAll(/alter table\s+([\w."]+)/gi)].map((m) => m[1]!.toLowerCase().replace(/"/g, ''));
    expect(new Set(targets)).toEqual(new Set(['public.template_text_overlays']));
    expect(targets.length).toBe(CONSTRAINTS.length);
  });

  it('adds every constraint by name, exactly once', () => {
    const added = [...executable.matchAll(/add constraint\s+(\w+)/gi)].map((m) => m[1]!.toLowerCase());
    expect(added.slice().sort()).toEqual([...CONSTRAINTS].sort());
  });

  it('guards each add and documents each constraint', () => {
    for (const name of CONSTRAINTS) {
      // The guard: `if not exists (select 1 from pg_constraint where … conname = name)`.
      const guard = executable.toLowerCase().match(/if not exists\s*\([\s\S]*?\)/g) ?? [];
      expect(guard.some((g) => g.includes(`conname  = '${name}'`.toLowerCase()) || g.includes(`conname = '${name}'`)),
        `${name} is guarded by a pg_constraint existence test`).toBe(true);
      expect(executable, `${name} has a COMMENT ON CONSTRAINT`).toMatch(
        new RegExp(`comment on constraint ${name} on public\\.template_text_overlays is`, 'i'));
    }
  });

  it('leaves every constraint NOT VALID, without exception', () => {
    // One un-NOT-VALID add would make the migration a full table scan plus a rewrite lock on
    // a table whose legacy rows nobody has read, and would fail the push on the first
    // hand-written `color = '#fff'`. Checked per block, so the sixth cannot borrow the
    // first one's `not valid`.
    // Match the whole shape of one add — name, CHECK expression, then `NOT VALID;` — rather
    // than counting the phrase. Counting it fails on this file's own text: four of the six
    // COMMENT bodies below repeat "NOT VALID" to explain the choice to a reader, and prose is
    // not a statement. Capturing the names makes it a set equality instead, so an add that
    // loses its `NOT VALID` cannot borrow an earlier block's — it simply stops matching and
    // the list comes up short.
    const adds = [...executable.matchAll(/add constraint\s+(\w+)\s+check\s*\(([\s\S]*?)\)\s*not valid;/gi)]
      .map((m) => m[1]!.toLowerCase());
    expect(adds.slice().sort()).toEqual([...CONSTRAINTS].sort());
    for (const name of CONSTRAINTS) expect(addBlock(name), name).toContain('not valid');
  });

  it('states the field types the renderer knows and both weights', () => {
    const fieldTypes = addBlock('template_text_overlays_field_type_check');
    for (const type of ['contest_title', 'contestant_name', 'vote_count', 'custom']) {
      expect(fieldTypes, type).toContain(`'${type}'`);
    }
    expect(addBlock('template_text_overlays_font_weight_check')).toMatch(/in\s*\(\s*'normal'\s*,\s*'bold'\s*\)/);
  });

  it('refuses a colour the compositor would not interpolate', () => {
    // Anchored, six digits, either case — the exact shape `HEX_COLOR` in overlay-core tests,
    // so a widening here would let through a value that renders as the default white.
    expect(addBlock('template_text_overlays_color_check')).toMatch(/color\s*~\s*'\^#\[0-9a-fa-f\]\{6\}\$'/i);
    const sample = ['#FFFFFF', '#1a1a1a', '#ffd166'];
    for (const ok of sample) expect(ok).toMatch(/^#[0-9a-fA-F]{6}$/);
    for (const bad of ['#FFF', '#GGGGGG', 'white', '#FFFFFF80', '']) expect(bad).not.toMatch(/^#[0-9a-fA-F]{6}$/);
  });

  it('keeps the database strictly wider than the editor on every numeric bound', async () => {
    const font = addBlock('template_text_overlays_font_size_check').match(/font_size between (\d+) and (\d+)/);
    expect(font, 'a BETWEEN on font_size').not.toBeNull();
    const [dbMin, dbMax] = [Number(font![1]), Number(font![2])];
    expect(dbMin).toBeLessThanOrEqual(OVERLAY_LIMITS.fontSizeMin);
    expect(dbMax).toBeGreaterThanOrEqual(OVERLAY_LIMITS.fontSizeMax);
    // Zero would be a legal SQL integer and an invisible SVG glyph, so the floor is still a
    // floor — the width is about the *ceiling*, not about allowing nonsense.
    expect(dbMin).toBeGreaterThan(0);

    const content = addBlock('template_text_overlays_content_length_check').match(/char_length\(content\)\s*<=\s*(\d+)/);
    expect(content, 'a char_length cap on content').not.toBeNull();
    expect(Number(content![1])).toBeGreaterThanOrEqual(OVERLAY_LIMITS.contentMaxChars);

    const label = addBlock('template_text_overlays_label_length_check').match(/char_length\(label\) between (\d+) and (\d+)/);
    expect(label, 'a BETWEEN on label length').not.toBeNull();
    // The one bound the editor also enforces, so "wider" here means the ceiling only: the
    // minimum is 1 because a caption with no name cannot be selected in the studio.
    expect(Number(label![1])).toBe(1);
    expect(Number(label![2])).toBeGreaterThanOrEqual(60);
  });

  it('says, in the file itself, that it is applied to no environment by this branch', () => {
    // The boundary the whole B2 arc runs inside: `ops-db-push` is the owner's call, and a
    // reader of the migration should not have to open the PR to learn that.
    expect(sql).toMatch(/Applied to no environment/i);
  });
});
