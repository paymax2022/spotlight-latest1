/**
 * Byte-identical images under `frontend-web/public`, pinned by content hash.
 *
 * Why this is a payload problem and not a disk-space problem: a raw `<img>` under two
 * different URLs is two downloads of the same pixels. The browser's HTTP cache keys on
 * the URL, and `/_next/image` derivatives are keyed on `url=` too, so `/assets/voting/
 * stage.webp` and `/assets/img/season-2/stage.jpg` — the same 224,292 bytes — are paid
 * for twice by a visitor who sees both pages. Consolidating onto one path is therefore a
 * precondition for the cross-page saving, and this ratchet is what keeps the ledger
 * honest while the rest of the families are still open.
 *
 * The allowlist is a *full member set* per group, not a per-path exemption, so both
 * directions fail: adding a copy is unlisted, and removing one leaves a stale entry that
 * says the file still exists. Groups below 20,000 B are out of scope (see the threshold
 * note on MIN_SIZE) — this file is about the megabytes a visitor downloads, not about
 * tidiness.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../../..');
const PUBLIC = path.join(root, 'public');
const IMAGE_EXT = /\.(webp|jpe?g|png|gif|avif|svg)$/i;

/** The census floor: 20 kB is where a duplicate stops being an icon and starts being a
 *  photo. Measured over 132 files; the sub-20 kB remainder is ~5 kB per group and is not
 *  worth a maintainer's attention. */
const MIN_SIZE = 20_000;

/**
 * Every known duplicate family, keyed by the path that survives, with the exact set of
 * other files that currently carry the same bytes. `why` names the consumer that keeps
 * the copy alive, because "it is a duplicate" is not a reason to delete it — a legacy
 * template or a prod database row may be reading that URL.
 */
const KNOWN_DUPLICATE_GROUPS: Record<string, { why: string; copies: string[] }> = {
  'assets/img/season-2/house.jpg': {
    why: 'about page + legacy Pricing1 each host their own name for the mansion photo; /about is on the optimizer, Pricing1 is a legacy template',
    copies: ['assets/img/about/shape-yvonne-1.jpg', 'assets/img/shape/yvonne-1.jpg'],
  },
  'assets/img/season-2/stage.jpg': {
    why: 'four more names for the finale photo (about, voting, stem-contest, legacy Pricing1); three of them are bare <img> fetches, so a visitor who walks /season-2 then /voting pays 224,292 B twice',
    copies: [
      'assets/img/about/stage.webp',
      'assets/img/shape/cover.jpg',
      'assets/voting/stage.webp',
      'service-details/stem-contest/photo-spotlight-stage.webp',
    ],
  },
  'assets/img/about/supporters-larry.jpg': {
    why: 'legacy ProjectSlider1 reads /assets/img/supporters/larry.jpg, which is allowlisted as a bare img in raw-image-reference.spec.ts',
    copies: ['assets/img/supporters/larry.jpg'],
  },
  'assets/img/landing/community/supporters-william.jpg': {
    why: 'three names (about/stem-contest/slider family) for one supporter photo',
    copies: ['assets/img/supporters/william.jpg', 'service-details/stem-contest/supporters-william.jpg'],
  },
  'assets/img/landing/community/supporters-bucci.jpg': {
    why: 'three names (stem-contest + legacy slider) for one supporter photo',
    copies: ['assets/img/supporters/bucci.jpg', 'service-details/stem-contest/supporters-bucci.jpg'],
  },
  'assets/img/landing/community/supporters-ay.jpg': {
    why: 'four names for one supporter photo, incl. the legacy ProjectSlider1 copy',
    copies: [
      'assets/img/about/supporters-ay.jpg',
      'assets/img/supporters/ay.jpg',
      'service-details/stem-contest/supporters-ay.jpg',
    ],
  },
  'assets/img/landing/community/supporters-faze.jpeg': {
    why: 'three names for one supporter photo',
    copies: ['assets/img/about/supporters-faze.jpeg', 'assets/img/supporters/faze.jpeg'],
  },
  'assets/img/landing/community/supporters-banks.jpg': {
    why: '/sponsor reads /assets/img/supporters/banks.jpg as a bare img',
    copies: ['assets/img/supporters/banks.jpg'],
  },
  'assets/img/landing/community/supporters-charles.jpg': {
    why: 'legacy ProjectSlider1 copy',
    copies: ['assets/img/supporters/charles.jpg'],
  },
  'assets/img/landing/community/slider-wazobia.jpg': {
    why: 'four names for one brand logo, incl. the legacy BrandSlider1 copy',
    copies: [
      'assets/img/about/slider-wazobia.jpg',
      'assets/img/slider/wazobia.jpg',
      'service-details/stem-contest/slider-wazobia.jpg',
    ],
  },
  'assets/img/landing/community/slider-clicknaija.jpg': {
    why: 'three names for one brand logo',
    copies: ['assets/img/about/slider-clicknaija.jpg', 'assets/img/slider/clicknaija.jpg'],
  },
  'assets/img/about/slider-ravetv.png': {
    why: 'three names for one brand logo, incl. the legacy BrandSlider1 copy',
    copies: ['assets/img/slider/ravetv.png', 'service-details/stem-contest/slider-ravetv.png'],
  },
};

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const abs = path.join(dir, entry);
    // Public-relative, which is the same root the served URL uses: a ledger keyed on
    // `assets/img/…` must not silently fail to match `public/assets/img/…`.
    const rel = path.relative(PUBLIC, abs).split(path.sep).join('/');
    if (statSync(abs).isDirectory()) walk(abs, out);
    else if (IMAGE_EXT.test(entry)) out.push(rel);
  }
  return out;
}

/** One place where a public-relative ledger path becomes a file, so the walk and every
 *  stat/read below agree on the root. They previously disagreed (root- vs public-relative)
 *  and the ledger simply never matched anything. */
const file = (rel: string) => path.join(PUBLIC, rel);

/**
 * Grouped by byte size first, then hashed. Two files with identical content necessarily
 * have identical size, so the hash is only paid for candidates that could collide — the
 * difference between hashing 380 files and hashing the ~20 that share a size.
 */
function duplicateGroups(): Map<string, string[]> {
  const bySize = new Map<number, string[]>();
  for (const rel of walk(PUBLIC)) {
    const size = statSync(file(rel)).size;
    if (size < MIN_SIZE) continue;
    bySize.set(size, [...(bySize.get(size) ?? []), rel]);
  }
  const groups = new Map<string, string[]>();
  for (const candidates of bySize.values()) {
    if (candidates.length < 2) continue;
    for (const rel of candidates) {
      const digest = createHash('md5').update(readFileSync(file(rel))).digest('hex');
      groups.set(digest, [...(groups.get(digest) ?? []), rel]);
    }
  }
  for (const [digest, members] of [...groups]) {
    if (members.length < 2) groups.delete(digest);
  }
  return groups;
}

describe('public/ duplicate-image ledger', () => {
  const groups = duplicateGroups();
  const scanned = walk(PUBLIC).filter((r) => statSync(file(r)).size >= MIN_SIZE);

  it('reads a census large enough to be meaningful', () => {
    // A broken walk would report zero groups and look like a clean bill of health. This
    // denominator is the proof the scan ran, and it is the number the performance report
    // quotes, so it has to be measured here rather than remembered.
    expect(scanned.length, 'images >= 20 kB scanned').toBeGreaterThan(100);
    expect(groups.size).toBeGreaterThan(0);
  });

  it('has no duplicate family that is not on the ledger', () => {
    const ledger = new Map<string, string[]>();
    for (const [canonical, entry] of Object.entries(KNOWN_DUPLICATE_GROUPS)) {
      ledger.set([canonical, ...entry.copies].sort().join('|'), [canonical, ...entry.copies]);
    }
    const unlisted: string[] = [];
    for (const members of groups.values()) {
      const key = [...members].sort().join('|');
      if (!ledger.has(key)) unlisted.push(...members.map((m) => `      ${m}`).concat(['  --']));
    }
    expect(unlisted, `unlisted byte-identical groups:\n${unlisted.join('\n')}`).toEqual([]);
  });

  it('keeps no ledger entry that the tree has outgrown', () => {
    const present = new Set<string>();
    for (const members of groups.values()) for (const m of members) present.add(m);
    const stale = Object.entries(KNOWN_DUPLICATE_GROUPS)
      .flatMap(([canonical, entry]) => [canonical, ...entry.copies])
      .filter((p) => !present.has(p));
    expect(
      stale,
      `ledger lists these as a duplicate, but they are now unique or gone:\n${stale.map((s) => `      ${s}`).join('\n')}`,
    ).toEqual([]);
  });

  it('charges the deferred families no more than the measured redundant bytes', () => {
    // The number the report publishes. It can only move down, and each point it moves
    // down should come with a deletion in the same change.
    const redundant = [...groups.values()].reduce(
      (sum, members) => sum + statSync(file(members[0])).size * (members.length - 1),
      0,
    );
    // 4,473,847 measured with the five /assets/reality-tv-show/ copies and
    // /assets/img/landing/film-academy.jpg present. After this slice removes six files the
    // expected figure is 4,473,847 - 850,152 - 368,184 = 3,255,511.
    expect(redundant).toBeLessThanOrEqual(3_255_511);
  });
});
