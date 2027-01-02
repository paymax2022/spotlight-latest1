// Photo slots. The prototype clips a sprite (`film-stills.png`, four 768×512
// cells); the spec rules that technique out of the shipped app (spec §3, "real
// photos … fill image slots"), so the same six slots are addressed by index and
// filled with film-production photography.
//
// Slot 0 is the home hero, and it has to be a STILL — a photograph with the
// design's copy painted over it. It used to carry the previous design's
// Cloudinary banner, which is not a still: it is a finished 1774×887 marketing
// image with its own eyebrow, its own headline ("Learn Film. Make Movies."), its
// own sub-copy, its own "Enroll Now" pill and four craft tiles baked into the
// pixels. Putting the Signature Studio hero copy on top of it rendered two hero
// banners in one box, each with a different promise and a different button. The
// approved concept has a camera crew there, so that is what slot 0 holds.
//
// This file is the single swap point: when the admin console starts serving a
// per-area / per-batch image URL, `stillFor` reads the field and the constants
// below become the fallback. Nothing else needs to change.

/** Unsplash CDN params keep a card thumb at ~768px instead of the original. */
function still(id: string): string {
  return `https://images.unsplash.com/${id}?auto=format&fit=crop&w=768&q=70`;
}

/**
 * Index matches the prototype sprite cell, so screens can keep design indexes.
 *
 * The hero is the only slot with type over it, so it was chosen on measured
 * legibility, not taste: cover-cropped to the hero's own 393×249 and sampled
 * across the `heroCopy` box, white on this frame is 14.6:1 at the median and
 * 4.8:1 on its brightest tenth. It therefore needs no veil that the design does
 * not already have (App.js:52 paints `s.heroTitle` straight onto the still).
 */
export const STILL_SLOTS: readonly string[] = [
  still('photo-1632187981988-40f3cbaeef5e'),          // 0 — crew on a lit set, hero
  still('photo-1524712245354-2c4e5e7121c0'),          // 1 — class in session, screenwriting
  still('photo-1485846234645-a62644f84728'),          // 2 — production set
  still('photo-1492691527719-9d1e07e534b4'),          // 3 — camera on set, cinematography
  still('photo-1598387993441-a364f854cfbd'),          // 4 — workshop
  still('photo-1501386761578-eac5c94b800a'),          // 5 — stage
];

export const HERO_STILL = STILL_SLOTS[0];

/**
 * Stable slot for a data-driven card. Hashing the key — rather than the list
 * position — means an area keeps its photo when the admin reorders the
 * catalogue, and two screens showing the same area agree on the image.
 *
 * The convention screens follow so "the same cohort looks the same everywhere":
 * a COHORT key is `areaSlug ?? batchId` (the offer's identity, which is what the
 * card links to), a CRAFT tile keys on `area.slug`, and the home hero is slot 0.
 */
export function stillFor(key: string | number): string {
  if (typeof key === 'number') {
    const n = Math.abs(Math.trunc(key));
    return STILL_SLOTS[n % STILL_SLOTS.length] ?? HERO_STILL;
  }
  let h = 0;
  for (let i = 0; i < key.length; i += 1) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return STILL_SLOTS[h % STILL_SLOTS.length] ?? HERO_STILL;
}
