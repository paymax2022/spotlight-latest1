# Events artwork — placeholder only

`kit-sprite.webp` is a 1254×1254 contact sheet of nine 418×418 Nigerian
event/lifestyle photographs, supplied in the `Spotlight_React_Kit` design package
as `events.webp`. It is vendored byte-for-byte (411,536 bytes) so the app can crop
the same tiles the design mock-ups show.

## How it is used

`src/features/events/components/EventArt.tsx` crops one tile per surface:

- the tile index comes from `artTile(eventId, category)` in
  `src/features/events/design/art.ts`, so an event always shows the same tile
  across the hero, cards, rows, detail and pass, and categories bias toward tiles
  that read as that kind of event;
- React Native has no `background-position`, so the crop is structural: one
  oversized image shifted by whole tiles inside a clipped box, centred and
  square-cropped the way the kit's `.art:before` is (`scale(1.015)`, or 1.11 inside
  a list thumb, to hide the seam);
- `banner_url` **always wins**. Any event that carries real organiser art renders
  that instead of a tile, which is why the sprite is a fallback and not a skin.

## Licensing — read before shipping

The kit ships licences for its fonts (`Manrope.txt`, `Playfair.txt`, both
SIL OFL 1.1) and its icons (`Lucide.txt`, ISC). **It ships no licence for the
images.** Its own README describes them as "original generated artwork for this
prototype", alongside a statement that the demo makes no real bookings and that its
QR symbol is decorative — so the sheet is concept art with no grant attached, not
stock photography with a cleared one. Until a licence or a replacement shoot exists,
this sheet is:

- prototype artwork, not production imagery;
- not to be used on any screen that is presented to real users as a buying
  decision, or in any store listing, marketing asset or press material;
- not to be treated as documentation of a real event, venue, artist or attendee.

The repo's provenance note in `src/features/events/design/art.ts` repeats this so
the constraint survives the folder being deleted.

## Replacing it

Drop real, licensed per-event images in here, keep `EventArt`'s API, and pass
`bannerUrl` from the query that has the column. `EventSummary` (discovery rows)
carries no image field at all, so the tile stays visible on the feed until either
the list endpoint grows a banner column or the feed prefetches detail — do not
solve that by reusing this sheet.
