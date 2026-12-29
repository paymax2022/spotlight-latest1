# Events & Tickets — the Spotlight React Kit port

Records what the supplied `Spotlight_React_Kit` design package became in the mobile
app, which of its values map onto which app tokens, and — the part that matters most
when someone reads this in six months — **where the kit was deliberately not
followed, and why.**

Source package: `~/Downloads/Spotlight_React_Kit/` (`SpotlightEvents.html`,
`styles.css`, `app.js`, `spotlight.mjs`, `build.cjs`, `test.cjs`, `icons.json`, five
concept layout sheets in `concepts/`, three licence files in `licenses/`). It is
downloaded third-party material: it was **read and adapted**, never executed from inside
its own directory, and it is not vendored as a dependency.

Branch: `feat/events-tickets-design` (from `89c546288`). Not merged, not released.

## Scope as agreed

Four decisions were taken before any code was written, and every choice below follows
from them.

| Question | Decision |
| --- | --- |
| Which surface? | **Mobile RN app only** (`mobile-app/reactnative`). The live api/hooks/flags stay as they are; this is a presentation port, not a rewrite. |
| Which layout? | **One flagship: Signature** (concept `04_Signature`), applied to the existing screens rather than adding variants. |
| What about the photography? | **Sprite as placeholder art.** `assets/events/kit-sprite.webp`, cropped per tile; a real `banner_url` always wins. |
| Typography? | **Keep Plus Jakarta Sans**, already bundled via `@expo-google-fonts`. The kit's Manrope/Playfair were not added. |

## What changed

Under `mobile-app/reactnative/src/features/events/` (all new unless marked *rewritten*,
which means the screen already had a version of this component):

| File | The kit block it ports |
| --- | --- |
| `design/tokens.ts` | the `#phone` custom-property block → `EventsInk`, `CATEGORY_TONE`, `EventRadius`, `EventSpacing`, `EventShadow`, `EventType` |
| `design/art.ts` | `.art:before` background-position maths (pure, no binary imports) |
| `design/discovery.ts` | `.chips`, `.dates`, and the date/price label formatting |
| `components/EventArt.tsx` | `.art` — the crop primitive every other surface uses |
| `components/EventHero.tsx` | `.hero` + `.dots` + `.badge` + `.fav` + `.buy` |
| `components/EventCard.tsx` (*rewritten*) | `.card` (rail card: cover, datebox, state badge, title, meta, price) |
| `components/EventRow.tsx` | `.item` (list row: 82×88 thumb, title, venue, price) |
| `components/Chip.tsx` · `QuickChipRail.tsx` | `.chip` · `.chips` |
| `components/CategoryRail.tsx` | `.categories` / `.category` |
| `components/DateStrip.tsx` | `.dates` |
| `components/Section.tsx` | `.title` (eyebrow + heading + optional action) |
| `components/OrganiserCta.tsx` | `.organise` / `foot()` |
| `components/Skeleton.tsx` | the same composition, pulsing, while the query is loading |
| `components/TicketPass.tsx` (rewritten) | `.pass` + `.tear` |

Rewritten screens: `app/events/index.tsx` (the Signature composition),
`app/events/[id].tsx`, `app/events/following.tsx`, `app/events/my-tickets.tsx`,
`app/events/organiser/[id].tsx`, `app/events/checkout/tiers.tsx`. Shared addition:
three photo scrim colours in `src/constants/tokens.ts` (`scrimTop`/`scrimMid`/
`scrimBottom`) so gradients over photography are tokens, not local literals.

Home order is the kit's Signature branch of `home()` (`app.js`), section for section:
`head + search + heroBlock + chips + categories + trending + extras` —
`trending()` became the sorted card rail, and `extras()` became pick-a-day, the
more-events rows and the organiser CTA. What else `extras()` puts in Lagos (a map shelf,
"Friends are going", "Campus picks", "Ticket offers") is the part this API cannot serve,
so it stayed behind.

## Token map

The kit hardcodes hex; this module may not — the rule is stated in the module itself
(`src/features/events/constants/events.constants.ts`: module-scoped colours are built on
the base design tokens, never hardcoded hex), and `DESIGN-Mobile.md` owns the palette and
elevation levels those tokens name. Every kit value below resolves to an app token
instead.

| Kit | Value | App | Why not the literal |
| --- | --- | --- | --- |
| `--accent` | `#6136ee` | `Colors.primary` (`#340075`) | the app ships one accent family; a second violet reads as a different product |
| `--ink` | `#111525` | `Colors.onSurface` | palette-owned |
| `--muted` | `#5e6473` | `Colors.onSurfaceVariant` | palette-owned |
| `--paper` | `#fff` | `Colors.surfaceContainerLowest` | palette-owned |
| `--surface` | `#f4f5f8` | `Colors.surfaceContainerLow` | palette-owned |
| `--edge` | `#e9e9f0` | `Colors.outlineVariant` | palette-owned |
| `--pad` | `18px` | `Spacing.containerMargin` (20) | one gutter across the app beats a 2px difference |
| radii `14/18/23/26/15/40px` | — | `EventRadius` = `Radius.md/lg/xl/full` | radii take the token that keeps the hierarchy monotone (thumb < cover < hero < sheet), not the nearest pixel |
| `tone0..tone5` | six hex pairs | `CATEGORY_TONE` over `iconBg*` tokens | colour is bound to the **server category**, so Music is the same violet on the rail, a card and the detail screen |
| photo scrims | `rgba(16,9,26,…)`, `#0d0a14…` | `Colors.scrimTop/Mid/Bottom` | RN gradients need explicit stops; they share `onSurface` ink (`#0B1C30`) so they sit in the palette |
| `.headline` 1.93rem / h1 1.86rem | — | `EventType` over `Typography.headlineMd/Lg` | two display slots needed restating; both keep the scale's `-0.02em` tracking rule |

## Geometry kept from the kit

Measured in the app as dp, straight from `styles.css`:

hero `clamp(290, 37vh, 365)` · card `65% / max 290` · cover `148` · datebox `43×48`
at `11/11` · list thumb `82×88` · detail art `215` · pass head `165` · date cell
`48×66` · category tile `50×50` + `7` gap · controls `min 46` · CTA row gap `9` ·
pager dots `6` idle / `21` active in a `31` band · organiser block radius `22`,
inner width `83%`, padding `25`.

One intentional deviation: the kit's `.chip` is 38px tall. `Chip` renders the pill at
44 (`EventSpacing.tap`) because iOS and Android both ask for a 44dp target and the kit
enforces the same rule elsewhere with `.tap{min-height:44px}` — the smaller number was
only ever a visual, not a touch size.

## The placeholder-art system

React Native has no `background-position`, so the crop is structural rather than
cosmetic: `EventArt` measures its own box with `onLayout`, then renders one oversized
square image shifted by whole tiles inside a clipped container — the same result the
kit reaches with `background-size: 300% 300%` and a `scale(1.015)`.

- `artTile(eventId, category)` picks the tile, so an event keeps the same photograph
  across hero, card, row, detail and pass, and categories bias toward tiles that read
  as that kind of event (`music → [0,4,7]`, `tech → [8,3]`, …).
- List thumbs overscan at `1.11` instead of `1.015` — at 82dp the seam is visible
  otherwise.
- A banner that fails to decode falls back to the sprite (`onError`, per-URL).
- **`banner_url` always wins.** The sprite is a fallback, not a skin.

Licensing: the kit ships OFL-1.1 for its fonts and ISC for its icons and **no licence
for its images**. See `mobile-app/reactnative/assets/events/README.md` — prototype
artwork only, never a store listing, marketing asset, or a real event's photography.

## Honesty ledger

The kit is a demo: it draws what a finished product *would* have. Where a claim had no
field behind it, the affordance was dropped or replaced. This is the section to
re-read before "just adding" anything from the concept sheets.

| Kit element | Backend reality | What the port does |
| --- | --- | --- |
| `.verified` organiser tick | no verified field on `Event`, the OpenAPI contract or the admin types (`EVTA-D009` records the missing entity) | **not ported** |
| "Spotlight Exclusive" hero badge | no exclusivity/curation column | the real `EVENT_STATE_BADGE` label (`On sale`, `Live now`, `Pending`, `Ended`, …), with `Sold out` taking the corner when `sold_out` is true |
| `.fav` heart on every card | `EventSummary` carries no like state | heart only on the hero, and only when a like target is actually available |
| "Nearby" chip + `1.2 km` labels | `EventSummary` has no coordinates | **not ported**; no distance text anywhere |
| "Trending" / "For You" chips | no popularity or ranking signal | **not ported** |
| "Free" / "Campus" / "Online" chips | no ticket-price filter, venue-type or online flag in `EventQuery` | **not ported**; `discovery.spec.ts` bans these words in chip labels |
| quick chips | — | rebuilt from predicates the endpoint really serves: Any date · Today · This weekend · This month · Soonest · Latest · Cheapest · Dearest |
| `.dots` counts, strip dots, `N going` | only what the current page returns | dots derive from served rows only; nothing claims a count the response did not carry |
| pass eyebrow "DEMO PASS · NO ADMISSION" | this QR opens a real door | the tier name |
| tear-line QR **glyph** | rotating credential with a 30s RotateTTL | the real `QrCodeView` token plus the credential id for a manual fallback |
| flat pastel "banner" tiles + emoji covers | organiser art exists on `Event`, never on `EventSummary` | `EventArt`; no invented brand colour per category |
| a fixed promo PNG as the old home hero (`res.cloudinary.com/paymax/…Unforgettable_Nigerian_events…`) | one marketing image for every event, unrelated to any row | removed; art is keyed to the event, per surface |
| Manrope + Playfair Display | app already ships Plus Jakarta Sans everywhere else | not added (one brand voice; a second sans+serif pair would fight it) |
| `.dark` palette | no `useColorScheme` in `app/` or `src/` | deferred — theming is an app-wide change, not an events change |

Names: the rebuilt home screen's eyebrow and the organiser CTA say **Spotlight**, and the
"Paymax" string that was user-visible there is gone with the rewrite. Other events
surfaces still say it (`checkout/review.tsx`, `checkout/success.tsx`,
`ticket/[id].tsx`, `wallet/withdraw.tsx`, and the refund copy in
`events.constants.ts`). Those are one mechanical find-and-replace owned by the separate
brand-consolidation branch — rewording them here would make the two branches collide for
no design reason.

Provenance: the kit's own README states the images are "original generated artwork for
this prototype" and that no transaction, admission credential or location request occurs
in it — which is exactly why the ledger above exists.

Money stays kobo. `formatNaira(kobo)` is the only formatter, and
`designKit.spec.ts` fails any ported file that divides by 100 inline.

## Feature flags still gate the affordances

The layout does not assume commerce exists. `EVENTS_COMMERCE_ENABLED` hides the city
field, the hero buy row and the orders/refunds/support ledger;
`EVENTS_TICKETING_DEPTH_ENABLED`, `EVENTS_CARD_CHECKOUT_ENABLED`,
`EVENTS_COMPS_ENABLED`, `EVENTS_TEAM_ROLES_ENABLED`, `EVENTS_EDIT_LIFECYCLE_ENABLED`
and `EXPO_PUBLIC_EVENTS_SOCIAL` keep their existing meaning inside those surfaces.
With every flag off the screen is still a coherent discovery feed: search, hero,
chips, categories, rail, day strip, rows, organiser CTA.

## Verification

- `npm run test:events` → **88 pass / 0 fail** (53 pre-existing + 35 new:
  `art.spec.ts` 10, `discovery.spec.ts` 17, `designKit.spec.ts` 8).
- `npm run test:openmic` → **139 pass / 0 fail** (untouched neighbour suite).
- `npx tsc --noEmit -p tsconfig.json` → **exit 0**. The project resolves with
  `moduleResolution: "bundler"`, so every `lucide-react-native/icons/<name>` specifier
  was validated against the package's `exports` map by the typecheck itself.
- `designKit.spec.ts` guards, by reading source, the four ways this port could rot
  quietly: a hard-coded colour reappearing, an unportable kit claim sneaking back in,
  an icon path that Metro cannot resolve, and a hand-rolled `/ 100` money conversion.
- **Not verified:** a live render. `npx expo export --platform web` cannot bundle from
  a nested git worktree whose `node_modules` is a symlink — the CLI computes the
  project root as `/Users/paymax/Documents/spotlight/main/` and then looks for
  `expo-router/entry.js` four levels above it, so it fails before reaching any app
  module. This is an environment artefact, not a defect in the diff (the same file
  exists at the resolved main-tree path). Review on a device/simulator from a real
  checkout before merging, with the events screens opened in both loading and
  populated states.

## Follow-ups

1. **Ask the backend for a banner on the list contract.** `EventSummary` has no image
   column, so discovery rows fall back to sprite tiles. The fix is a `banner_url` on
   the list response (or a detail prefetch) — *not* reusing this sheet (see the
   licensing note).
2. **EVTA-D009**: an organiser-verification entity would let the kit's tick be ported
   honestly.
3. Like state on list rows would let the heart move onto cards.
4. Coordinates on the list response unlock a real "Nearby"; a popularity signal unlocks
   "Trending". Both are cheap to add *once the predicate exists*.
5. The other four concept sheets — `01 Pulse`, `02 City Guide`, `03 Circles`,
   `05 Near Me` — stay unpicked, along with Manrope/Playfair and the kit's `.dark`
   palette. `05 Near Me` in particular needs coordinates before it can be honest.
   This branch ports one layout well rather than five thinly.
6. The kit's own `README.md` describes a standalone HTML demo (query-parameter concept
   switching, browser storage for drafts and saved IDs, a calendar export that assumes a
   two-hour event). None of that is this app — treat the package as visual direction,
   and its `app.js` as a geometry reference, not an integration map.
