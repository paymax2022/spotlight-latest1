// Photo slots. The prototype clips a 2×3 sprite (`film-stills.png`); the spec
// rules that technique out of the shipped app (spec §3, "real photos … fill
// image slots"), so the same six slots are addressed by index and filled with
// the photography this project already owns — the Cloudinary brand banner and
// the gallery images seeded in migration 20260405400000.
//
// This file is the single swap point: when the admin console starts serving a
// per-area / per-batch image URL, `stillFor` reads the field and the constants
// below become the fallback. Nothing else needs to change.

const HERO = 'https://res.cloudinary.com/paymax/image/upload/v1792924527/Royal_Purple_Film_Academy_Hero_Banner_eahntm.png';

/** Unsplash CDN params keep a card thumb at ~768px instead of the original. */
function still(id: string): string {
  return `https://images.unsplash.com/${id}?auto=format&fit=crop&w=768&q=70`;
}

/** Index matches the prototype sprite cell, so screens can keep design indexes. */
export const STILL_SLOTS: readonly string[] = [
  HERO,                                              // 0 — hero, directing
  still('photo-1524712245354-2c4e5e7121c0'),         // 1 — class in session, screenwriting
  still('photo-1485846234645-a62644f84728'),         // 2 — production set
  still('photo-1492691527719-9d1e07e534b4'),         // 3 — camera on set, cinematography
  still('photo-1598387993441-a364f854cfbd'),         // 4 — workshop
  still('photo-1501386761578-eac5c94b800a'),         // 5 — stage
];

export const HERO_STILL = STILL_SLOTS[0];

/**
 * Stable slot for a data-driven card. Hashing the key — rather than the list
 * position — means an area keeps its photo when the admin reorders the
 * catalogue, and two screens showing the same area agree on the image.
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
