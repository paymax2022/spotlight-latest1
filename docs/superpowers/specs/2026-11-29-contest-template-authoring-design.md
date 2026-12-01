# P3b — Template authoring: slot canvas, text overlays, integration CI lane

**Goal:** let an admin place template geometry and write template text visually, in one console, and
have the pixels the pipeline produces agree with what the console showed.

**Companion to:** `2026-11-26-contest-photo-assets-and-jobs-design.md` (its §11 defers "drag-and-drop
editing" and "unifying the five rendering surfaces"), `2026-11-27-contest-template-studio-design.md`
(P3), and the open stack #1180 → #1181 → #1189.

**Architecture in one sentence:** the compositor's geometry math becomes one authored module that the
admin canvas consumes by vendored copy and byte-pin; the canvas is a pure interaction reducer drawn
over the template, with the server's real composite as its backdrop; overlay text becomes renderable
by making the font an explicit, environment-checked dependency instead of a name nobody has.

## 1. Why this is three PRs

The request bundles three independently shippable things, and they gate each other in one direction
only: the canvas needs the geometry module, overlays need the canvas to be draggable, and the CI lane
needs neither.

| # | Deliverable | Ships | Depends on | PR |
|---|---|---|---|---|
| B1 | Shared geometry module + drag-and-drop slot canvas (full editor) | visual slot authoring | P3 (#1189) | `#1190` |
| B2 | Text-overlay authoring + the pipeline honouring overlays + font determinism | visual text authoring | B1 (canvas) | `#1199` |
| B3 | CI lane for `frontend-web/tests/integration/**` with an anti-skip canary | proof, no product change | — (independent) | not opened |

Base for all three is the P3 head, so the chain is #1180 → #1181 → #1189 → #1190 → #1199. The predicted
numbers turned out to be exactly what this paragraph warned they were: `#1191` and `#1192` were consumed
by unrelated arcs (`feat(contestants): an optional video profile voters can watch` and
`fix(mobile): open the onboarding funnels the provider guard sealed`, both merged to `main`), and B2
opened at **#1199**. So the table's B2/B3 cells are the planned labels, and `gh pr view` is the only
source for the real ones — `gh pr list` topped out at 1189 when §1 was written. **Each PR gets its own
implementation plan**, because each one ends with a deliverable a reviewer can gate independently and B3
has no code dependency on the other two.
**Nothing merges here**: a merge to `main` is a production release in this repo.

## 2. Starting point (measured 2026-11-29, on `e164c6c71`)

- Console: `frontend-admin/app/admin/voting/templates/page.tsx` (808 L) and `TemplateStudio.tsx`
  (463 L); service `frontend-admin/src/services/contestTemplatesService.ts`. Placement today is ten
  numeric inputs (`page.tsx:700`: slotOrder, x, y, width, height, rotation, zIndex, scale,
  borderRadius, opacity) beside a 260 px template image with non-interactive boxes
  (`page.tsx:643-660`, `width: (s.width / t.width) * 100%`).
- The only real render is a manual upload → `…/[templateId]/preview/route.ts` →
  `frontend-web/src/server/template-studio/preview.ts` → `compositeImage`, shown as a 160 px image
  with `applied` + `decisions` (`TemplateStudio.tsx:394-423`).
- Renderer: `frontend-web/src/lib/rendering/imageCompositor.ts` — slots (crop→resize→rotate),
  underlays, `protectFace`, `chooseEncode`; pure geometry already separated at
  `src/lib/rendering/blend/placement.ts` (`Placement{source,target,faceOnCanvas,anchor,mode,scale}`,
  imported only by `composite.ts:107-126`, `imageCompositor.ts`, and three specs).
- Dependencies: **no** drag/canvas/gesture library exists in `frontend-admin` or `frontend-web`
  (censused), React 19.3.1 / Next 16.4.6.
- Overlays: table `public.template_text_overlays` (`20260405700000:135-152`) — `label`, `field_type`
  (default `'custom'`, the four allowed values live **only in a SQL comment**, no CHECK), `content`,
  `x`, `y`, `font_size` (24), `font_weight` ('bold'), `color` ('#FFFFFF'), `z_index` (10), RLS on,
  `updated_at` trigger. `mapOverlayRow` exists (`_shared.ts`), `duplicate_contest_template` copies all
  nine columns (`20272300000000:100-106`), and `compositeImage` accepts `textOverlays`
  (`:451`; sorted at `:471`, turned into composites at `:474-481` — note `:475`
  `.filter((o) => o.content?.trim())`, so **an overlay whose resolved content is empty is silently
  dropped**). **The table is read by the admin GETs and rendered by nothing.** Measured on the start
  commit (`git grep -n template_text_overlays e164c6c71 -- frontend-web/app/api`): the detail
  `[templateId]/route.ts:44,64` and the collection `contest-templates/route.ts:79,101` both select it and
  map it through `_shared.ts:71 mapOverlayRow`. No route wrote it, and no render path passed
  `textOverlays` to the compositor. The sentence this bullet originally carried — "no route reads or
  writes the table for the admin", credited to P3's spec (studio design §286, §294) — was wrong in both
  halves: P3 §11.1 says only "read by nothing **in the photo pipeline**", which is accurate, and the
  admin reads had shipped with the studio. The error cost more than accuracy: it made B2 look like it had
  to build a read side that already worked, and it hid that `page.tsx` was handed the rows and drew
  nothing, because `contestTemplatesService.ts` typed them `unknown[]` "not yet modeled client-side".
  What B2 adds is the writer, the render, and a third reader — the `photo-config-status` overlay census.
  Storage nothing honoured, until now.
- `template_slots.snap_to_grid` / `grid_size` (`20260405700000:126-127`) are stored, copied by
  duplicate, read by `mapSlotRow`, and round-tripped by the console's payload — `contestTemplatesService.ts:33-40`
  models both and `page.tsx:66-67` states them on a new slot, with the comment "the panel has no UI for
  them yet". Nothing anywhere edits them: three references in the whole admin, none an input. B1 is their
  first consumer.
- `ContestTemplate.textOverlays` is typed `unknown[]` in the admin service with the note "not yet modeled
  client-side (numeric slot editor only, per scope)" (`contestTemplatesService.ts:78-80`) — the exact hole
  B2 fills.
- CI: `_reusable-frontend-web.yml` runs `test:regression`, `test:money`, `tests/unit/config`,
  `tests/unit/contests tests/unit/voting`; `frontend-admin` gets a type-check + `check:mock-flags`
  only; `integration-verify.yml` boots bare `postgis/postgis:17-3.4`
  (`scripts/ci/start-postgres-service.sh`, `:62`) + prelude + 762 migrations, and its canary
  (`:113-184`, 19 test names ending at `:181`) proves the Go live-DB tests executed by name. All nine
  `frontend-web/tests/integration/**` specs read `NEXT_PUBLIC_SUPABASE_URL` +
  `SUPABASE_SERVICE_ROLE_KEY` and `describe.skipIf(!live)` (e.g.
  `voting/contest-template-storage.test.ts:147`), so in CI they self-skip to a silent no-op.

## 3. Defects this design fixes rather than builds on

1. **Overlay text cannot render in production.** `buildTextOverlaySVG`
   (`imageCompositor.ts:355-379`) emits `font-family="Arial, Helvetica, sans-serif"` at `:374`; the
   runtime image is `node:26-alpine` (`frontend-web/Dockerfile:4,9,36`) and its runtime stage installs
   nothing: it copies `public`, the standalone server and `.next/static` (`:45-47`), then `USER node`
   (`:52`), so the container has **no TrueType fonts and no fontconfig**. On a font-less
   system Pango substitutes or draws nothing. Nobody noticed because the **render** path never received
   `textOverlays` (§2): the admin GETs returned the rows in their JSON, `page.tsx` discarded them as
   `unknown[]`, and the composite drew no text — so even an author who inserted a row with SQL saw no
   trace of it, and no error about it, anywhere in the studio. Fixed in B2 (`14f72a14f` ships the font and
   the census, `1175fbd70` the family and the fill, `d103fe85c` the threading); after the fix the function
   sits at `imageCompositor.ts:382-436`.
2. **A column set with no writer.** `snap_to_grid`/`grid_size`: stored, duplicated, never settable.
3. **A test suite that reports green by skipping.** Nine live specs are in the tree, wired to an npm
   script no CI lane calls, and skip themselves when the env is absent — the exact "executed ≠ gated"
   failure this arc already named once.
4. **An operator string interpolated into markup.** `buildTextOverlaySVG` escaped `content` and pasted
   `color` straight into `fill="${overlay.color}"`. A row whose colour was `#000" onload="alert(1)`
   closed the attribute and opened another, and the only symptom was that the caption came out black:
   librsvg honoured the truncated `fill` and ignored the rest, so the corruption showed as a colour and
   never as an error. This is the one place in the pipeline where author JSON becomes markup rather than
   pixels, and it is now defended three times over — the validator (`template-studio/overlays.ts`,
   `HEX_COLOR`) refuses the write with a sentence, migration `20272400000000` adds a CHECK so the row
   cannot exist from any client, and the renderer substitutes `#FFFFFF` with a `console.warn` naming the
   row rather than drawing a document the author did not ask for. Substituting white is deliberate: text
   that silently disappears is indistinguishable from a broken pipeline, and the warning is what the
   studio's diagnostics surface. The same reasoning put the weight behind a two-value whitelist and the
   font family inside single quotes.

Each of 1–3 is fixed inside the PR that needs it (1 and 3 in B2/B3 respectively, 2 in B1), and each gets
a test that would have failed before the fix. Defect 4 was found while fixing 1 and closed in the same
commit as its own render-time defence (`1175fbd70`).

## 4. Decisions

**D1 — The canvas shows geometry exactly, never an invented blend.** Drag feedback is drawn from the
authored geometry module, so position, size, crop window, rotation, scale and z-order on screen are
the same numbers the compositor uses. Blend mode, face-thinning and contact shadows are **not**
simulated in CSS: `mix-blend-mode` is not sharp's integer arithmetic (proved while writing P2 §11.7),
and a preview that *looks* authoritative while being pixel-wrong is worse than one that admits it is a
layout view. The truth image is the server's own composite, and the canvas sits **over** it: after a
gesture ends, the backdrop refreshes from `…/preview` (debounced ~600 ms, coalesced, one in flight)
and the box layer is drawn on top of it. While a refresh is in flight the stale image is dimmed and
labelled "previous render".

Two facts about `…/preview` decide how that refresh has to be built (measured, not assumed): it reads
the template's **stored** slot rows (`preview/route.ts:100-112`, `SLOT_COLUMNS`), so a drag that has not
been saved would not appear in it; and it needs a `sample` file part (`preview.ts` `MAX_SAMPLE_BYTES`),
which the console holds in memory from the admin's own picker. So B1 (a) extends `PreviewOverrides` with
draft slots — a `slotsJson` part validated by `validateSlots`, which B1 Task 10 moved out of the PUT route
into `template-studio/slots.ts` for exactly this purpose (this sentence first credited the existing
`parseStudioSlotFields` (`authoring.ts:301`); reading it showed the truth — it validates the four art columns
and never looks at `x`, `width` or `zIndex`, so alone it would accept `x: "wide"` and composite a NaN box, and
its `row` holds only those columns, so the storage-shaped mapper is the route's own object literal, now
`toSlotRow`) — and (b) re-sends the same in-memory `File` on gesture-end. When no sample has been chosen the
canvas says so and draws on the template alone; it does not invent a placeholder face.

*Rejected:* auto-saving on every gesture so the stored rows match the screen (it would write rows the
admin has not committed, against a replace-semantics route, for every drag); CSS blend approximation (a
second source of visual truth); per-`pointermove` server calls (unusable latency, one storage object per
frame); a browser WebGL port of the engine (that is P4's unification, not an authoring tool).

**D2 — One authored geometry module, vendored into the admin and byte-pinned.** `shared/` cannot be
the home: each app is its own Railway Docker build context (`frontend-web/Dockerfile:6` copies
`package*.json`, `:33` copies `.`, `railway.json` sets `dockerfilePath: Dockerfile`), so a
repo-root package is invisible to both production images unless the owner changes each service's build
root — a deploy-config change that is not mine to make. Nor can `placement.ts` be copied as it stands:
it imports `sharp` at `:26` and three `@/src/...` type paths at `:27-29`, and the admin resolves `@` to
its own `./src`, so a verbatim copy would drag a native image library into the console and fail to
compile. So the shape is an **extraction**:

- new file `frontend-web/src/lib/rendering/blend/layout-core.ts`, **zero imports** — `Rect`,
  `LayoutParams` (just `subjectFill`), `PlacementSlot` (the six fields `planPlacement` reads),
  `SubjectMetricsCore` (the eight it reads), `PhotoMode`, `CanvasSize`, `Placement`, the three
  constants, `projectFace`, `resolveAnchor`, `planPlacement`, and the new `projectToScreen`. The
  declared shapes are structural subsets, so real `SlotConfig` / `BlendParams` / `SubjectMetrics` values
  stay assignable to them and nothing at the call sites changes.
- `placement.ts` keeps `resolvePhotoMode` (the sharp-dependent probe) and re-exports the core, so its two
  source importers (`blend/composite.ts`, `imageCompositor.ts`) and its three existing specs
  (`tests/unit/photo-jobs/blend/{placement,shadow}.test.ts`,
  `tests/unit/rendering/compositor-blend.test.ts` — censused) are untouched.
- `scripts/sync-template-layout.sh` copies `layout-core.ts` **byte-for-byte, no header** into
  `frontend-admin/src/lib/template-layout/vendor/layout-core.ts`, provenance living in that directory's
  `README.md`; `frontend-admin/tests/admin/contests/template-layout-sync.test.ts` (node env, `fs`)
  fails on any `cmp` difference, and a sibling assertion keeps the vendored file import-free — a future
  edit that adds `import sharp from 'sharp'` there fails the pin rather than the console. *Rejected:* hand-maintained duplicate (two
sources, which this arc keeps fixing); `@shared` alias (declared in `frontend-admin/tsconfig.json:29-31`
and empty — `git ls-files shared` prints 0 — and `frontend-web` has no such alias); the
`web-proxy` projection endpoint (a request per frame).

**D3 — The editor is a pure reducer; the component is thin.** Measured on this branch, `npx vitest run
tests/admin` in `frontend-admin` reports **4 files / 70 tests passing and 10 files dead at worker
start** — `undici/lib/interceptor/decompress.js:78` reads `.bind` off `zlib.createZstdDecompress`,
which does not exist on Node 22.14.0 (undici 8.12.3). The four survivors are the four that declare
`// @vitest-environment node`; the 31-assertion component spec `template-studio.test.tsx:1-20` says so
in its own header and asserts `renderToStaticMarkup` output instead of clicks. I probed it: a spec that
imports *only a type* from `@/types/modules` still cannot start a worker, so the break is jsdom's own
dependency chain rather than the app's imports — there is no DOM available to a test here, and no CI
lane runs admin vitest at all (`ci.yml:100-113` gives the admin a type-check and `check:mock-flags`
only). That settles the architecture: interaction logic that lived in event handlers would be untestable
by definition. So `frontend-admin/src/lib/template-layout/editor.ts` holds a state machine —
`reduce(state, action) → state` over `select / pointerdown / pointermove / pointerup / nudge / align /
addSlot / deleteSlot / setZ / undo / redo` — and returns committed slot rows plus guides. The React
component attaches pointer listeners, calls the reducer, and renders boxes from the projection; its
static markup is assertable the way P3's panel already is. Every interaction the "full editor" promises
is then a node-env unit test, and the component stays presentational, which is the boundary
`TemplateStudio.tsx` already documents for itself.

**D4 — Full editor interactions, all of them reducible.** Per the chosen scope the canvas supports:
drag-move (single or multi-select), resize from 8 handles with aspect lock on Shift, rotate handle
with 15° snap on Shift, scale, z-order (raise/lower/front/back + a strip), snap to grid honouring
`snap_to_grid`/`grid_size` per slot, alignment guides against the canvas edges, centre lines and other
slots' edges and centres, keyboard nudges (1 px, 10 px with Shift), add slot from the type palette,
delete slot, undo/redo over the draft, and click-to-select synced with the numeric form (both edit the
same draft, one direction of truth at a time). Snapping, guides and the selection model are pure
functions so they are testable; hit-testing is the only place geometry meets the DOM.

**D5 — Overlay text becomes real, in one PR, end to end.** B2 adds the authoring route, the UI, the
runner wiring and the font fix together, because each of the three alone ships something that lies:
an editor that writes rows nothing renders, or a renderer that draws in a font the container does not
have. The pipeline honours overlays by filling the `textOverlays` field of the two `CompositeInput`
objects the pipeline builds — the blend path at `blend/composite.ts:107-126` and the paste path at
`photo-jobs/runner.ts:270` — with rows read for the template, ordered by `z_index` as
`imageCompositor.ts:471` already expects.

**D6 — The font is a declared dependency of the render, checked at runtime.** `font-family` stops
being a wish. Primary approach: ship one open-licence TTF under
`frontend-web/public/assets/fonts/` (the repo already tracks `.ttf` files, so the pattern exists),
install it into the runtime image alongside `fontconfig`, and pin the SVG's `font-family` to that
family's exact name. `GET /api/admin/photo-config-status` gains a font census — the family it will
actually use, and a `blockers[]` entry when the environment cannot resolve it — which reuses the
blocker channel the studio already renders (`TemplateStudio.tsx:276-283`), so an admin is told "this
environment has no overlay font, text will not render" instead of getting blank pixels. The
equivalence probe that decides whether to switch approach is a **real render**: rasterise a known
string through the shipped path and assert ink inside the text box and no ink outside it; if
`fontconfig` installation cannot be made deterministic, the fallback is `@resvg/resvg-wasm` initialised
with the same TTF buffer (no system fonts at all), and the decision is recorded in the plan with the
measured output either way. The admin loads the same file via `@font-face` so DOM metrics match.

*Measured, after implementation (this section was a prediction; these are the numbers that decided it).*
Bare `node:26-alpine` — today's runtime image — is worse than "silently falls back": it has no
`/etc/fonts` and no font file at all, so fontconfig prints `Cannot load default config file` and the
probe painted an identical **324**-ink sliver for `Kumbh Sans`, for `Arial`, normal and bold. An
ink-exists assertion therefore cannot prove a *family* — tofu has ink too — which is why the census reads
`fc-match` instead of counting pixels. `@resvg/resvg-wasm` 2.6.2 was built and measured, then rejected:
with the same variable TTF loaded through `font.fontBuffers` it produced byte-identical rasters for
normal and bold, so adopting it would have made `font_weight` decorative while still passing every ink
test. In the image built from this branch's Dockerfile (`apk add --no-cache fontconfig`, install to
`/usr/local/share/fonts/kumbh`, `chmod -R a+rX`, `fc-cache -f`): before that RUN step the same probe
reported `fc-match: NOT PRESENT` and one **504**-ink sliver at `bbox=[11,117,148,128]` repeated across
kumbh-normal, kumbh-bold, arial-normal, a missing family and the overlay stack; after it, `fc-match
"Kumbh Sans"` answers `KumbhSans.ttf: "Kumbh Sans" "Regular"`, `fc-match "Kumbh Sans:bold"` answers
`"Bold"`, `fc-list | grep -ci kumbh` is **10**, and the drawn string measures **10,487** ink pixels normal
against **16,057** bold — as the runtime `node` user, so the cache is readable in production. Weight is
honoured by the shipped path. `fc-match "Arial"` resolves to Kumbh Sans as well, because there is no other
family in the image, which is a further reason the census asks about the family it ships rather than
trusting a substitute. Two consequences for the admin side: the TTF is *variable* (`fvar` and `gvar` are
both in its table directory), so the console's single `@font-face` declares `font-weight: 100 900`; and
`next/font/google` was removed from `frontend-admin/app/layout.tsx`, because it emits its own
`@font-face` for the same family name and two declarations make which outlines get drawn a function of
stylesheet order — a canvas that lies, in a way no test catches.

**D7 — Overlays follow the slot rules exactly, not new ones.** Same privilege gate
(`votes:manage`, before any query), same `uuidOr` gate before body parse, same **draft-only** write
rule (D6 of P3: published rows are the rows past renders came from), same replace-not-merge semantics
for `PUT …/overlays` with the "state every row you keep" warning the slot route already carries, same
`errorResponse` machine codes, and the response is a re-read of stored rows. A new additive migration
`20272400000000_template_text_overlay_rules.sql` puts the `field_type` allowed set into a CHECK
constraint so a value outside `contest_title | contestant_name | vote_count | custom` cannot be
inserted from anywhere, and the route validates first so the admin gets a sentence rather than a
`23514`.

**D8 — Dynamic fields resolve at render time, not at authoring time.** `field_type` other than
`custom` means the text comes from the contestant/contest at render (`contest_title`,
`contestant_name`, `vote_count`), so the canvas shows the author's `content` as a placeholder plus the
field's real-name badge, and the renderer substitutes. `vote_count` is only meaningful at share time:
the substitution table is a pure function (`resolveOverlayText(fieldType, content, ctx)`) with the
missing-context case defined — an unresolved dynamic field renders its `content` fallback, never an
empty string. That is not cosmetic: `imageCompositor.ts:475` filters out any overlay whose content is
blank, so an empty resolution silently renders **nothing** rather than an empty box, and a template
could publish a card with no title and no error.

**D9 — The CI lane runs the real Supabase and fails loudly if it does not.** A new
`frontend-integration-ci.yml`, triggered on `pull_request` (any base, so it works on this stacked
chain) and `workflow_dispatch`, that: boots Supabase locally with the CLI's own retry, waits for the
health endpoint, applies the repo's migrations, runs `npm run test:integration`, and then enforces an
**anti-skip canary** in the shape the repo already trusts (`integration-verify.yml:113-184`, which greps
`--- PASS` for each of 19 named tests and exits 1 on a miss): parse the
vitest JSON reporter, require the nine spec files to appear by name with ≥1 test each, and fail the job
if any skipped — that is what turns "green because nothing ran" red. The lane is deliberately **not
added to `.github/required-checks.txt`**: widening a required context changes branch protection for
every PR in the repo, which is an owner action (the file's own header says listing a check changes
nothing until `apply-branch-protection.sh` runs). B3 documents the command to make it required.
*Known risk, recorded with its mitigation:* `_reusable-migration-guard.yml:38-46` documents that
`supabase start` replay dies on duplicate 14-digit versions, which the version guard already prevents,
and this arc has seen runner image pulls fail on registry throttling
(`Data limit exceeded` on ECR, 2026-11-28) — so the pull/boot steps get the same retry shim
`scripts/ci/start-postgres-service.sh` uses. If `supabase start` proves unworkable in a runner, the
documented fallback is a `schedule:` nightly lane against the dev environment with the same canary, and
that outcome is reported, not hidden.

**D10 — File structure gets smaller, not bigger.** `page.tsx` is already 808 lines. B1 adds no logic
to it: the canvas lives in `frontend-admin/app/admin/voting/templates/SlotCanvas.tsx` with the state in
`src/lib/template-layout/{editor,snapping,guides,types}.ts`, and the vendored copy under
`src/lib/template-layout/vendor/`. B2 adds `OverlayLayer.tsx` and
`src/lib/template-layout/overlays.ts` in the admin, and
`frontend-web/src/server/template-studio/overlays.ts` beside the existing `preview.ts`.

*As built, two names differ.* B2 shipped `OverlayLayer.tsx` **and** `OverlayPanel.tsx` — the layer draws
the captions inside the canvas, the panel edits them, and splitting them is what makes the colour-buffer
rule testable as a component (`page.tsx` mounts both, and neither owns the other's state). There is no
`frontend-admin/src/lib/template-layout/overlays.ts`: the admin's rules arrive as the byte-identical
vendor copy `vendor/overlay-core.ts`, with the interaction state in `overlay-editor.ts`, because a
hand-written second rule module would be a third place the limits could drift. The honesty metric holds —
`page.tsx` went 808 → 923 in B1 and 923 → 1061 in B2, i.e. +138 lines of which the largest block is
preview wiring and the JSX mounts; the reducer, the panel and the layer are 362, 273 and 196 lines of
their own.

## 5. Data flow

```
numeric form ─┐
              ├─> draft (page state) ──> editor reducer ──> projected boxes (shared module) ──> canvas
canvas drag  ─┘                                    │
                                                   └─ gesture end ──> PUT …/slots (draft-only, replace)
                                                        └─> POST …/preview ──> compositeImage ──> backdrop URL
overlay form/drag ──> PUT …/overlays ──> template_text_overlays ──┐
                                                                  ├─> renderTemplate → resolveOverlayText
registration/job ──> template resolver (slots + overlays) ────────┘   → compositeImage(textOverlays)
```

## 6. Testing

- **B1:** `placement.ts` exports `planPlacement`, `resolvePhotoMode`, `Placement`, `CanvasSize`,
  `PhotoMode` and three constants (`:31-52`); its existing specs (`tests/unit/photo-jobs/blend/`) stay
  where they are. B1 adds `projectToScreen(placement, canvasPx)` to the authored module — the inverse
  the canvas needs — and its test asserts the round trip: a projected box fed back through
  `planPlacement` returns the same crop window. New node-env specs for the reducer
  (every action × the states it must refuse: locked row, unselected, multi-select), for snapping
  (grid on/off, per-slot `grid_size`), guides (edge/centre match tolerance, no guide when the gap is
  wide), undo/redo depth, and the byte-pin sync test. Every new admin spec carries
  `// @vitest-environment node`, which is what makes it runnable here (D3).
  One live proof against real sharp output that a
  dragged-and-saved slot lands where the canvas drew it — the same construction P3 used.
- **B2:** overlay route tests mirroring the slot route's existing pins (403 before any query,
  non-UUID 400, published-row 409/400, replace-not-merge), `resolveOverlayText` for all four field
  types plus the fallback, a Go live-DB test for the CHECK constraint and the duplicate-copy path, and
  the **ink test**: a composite with one overlay asserts non-background pixels inside the text box and
  background pixels outside it, which is the test that fails on `node:26-alpine` today.
- **B3:** the canary itself gets a test — feed it a vitest report with a skipped file and require it to
  fail, the way `test-staging-deploy-watch.sh` pins its own watcher.
- Laptop sweeps remain the evidence for `frontend-admin` components (no CI vitest lane there), and
  every number quoted in the PR bodies is one a command printed.
- **What the lanes actually run, read off the branch (not assumed).** The `frontend-web` job is
  `_reusable-frontend-web.yml`, whose vitest commands are `test:regression` (= `tests/unit/golden-path`),
  `test:money` (= `tests/unit/estate tests/unit/wallet tests/unit/tiers`), `tests/unit/config`, and
  `tests/unit/contests tests/unit/voting`, plus `contract:check`, `npx tsc --noEmit`, `npm run lint`
  (which is `eslint app components lib src` — the workflow header still calls it `next lint`) and
  `npm run build`. Two directories B2's own specs live in are in none of those lists:
  `tests/unit/photo-jobs` and `tests/unit/rendering` — `grep -rn "tests/unit/photo-jobs\|tests/unit/rendering"
  .github/workflows/` prints nothing. So a green tick on B2 proves the contract, type, lint, build and the
  contest/voting/config suites; it does **not** prove the resolver threading, the overlay-field table or the
  real-sharp ink render. Those are the laptop numbers in the commit messages, and B3's lane covers
  `tests/integration`, not these two directories.
- **One pre-existing red, reproduced verbatim on the base.**
  `frontend-web/tests/unit/registration/contest-admin-schedule-route.spec.ts` reports **2 failed | 6 passed**
  at `9485a1f6286f8d08aa7b6d73ff9cc5db1c1e12a7` — control run in a detached throwaway worktree at that
  commit against the same `node_modules` — and the same two names fail identically at this branch's head:
  `writes the schedule through to Postgres` (`expected 500 to be 404`) and `rejects a nonsense window with
  400, not a raw Postgres error` (`expected 500 to be 400`), both from `No "getRegistrationContestBySlug"
  export is defined on the "@/src/server/registration/store" mock`. The spec's `vi.mock` factory omits an
  export that `app/api/admin/contests/[slug]/route.ts` imports and calls, and neither file is in this
  branch's diff. It is recorded, not fixed: the directory is in no CI list, so nothing was ever gated by
  it, and a one-line mock export in an unrelated spec does not belong in B2's diff.

## 7. Boundaries carried from the arc

No merge to `main`; no deploy; no environment variable written (if B2's font install needs a runtime
package, it is a Dockerfile line, not a variable, and the exact `apk` command is reported); no write
to the shared local dev database — chain proofs use a scratch database created on the same server and
dropped at the end; migration `20272400000000` is applied to **no** environment by this work; TDD
red-first, with the red recorded before each fix; new dependencies only with the reason written down
(B3 may add the Supabase CLI in CI only; B2's fallback would add `@resvg/resvg-wasm`).

*How each held, checked against the branch rather than remembered.* Nothing was merged and nothing was
deployed: `feat/contest-template-overlays` is stacked on `feat/contest-template-canvas` and reaches no
environment on its own.
No environment variable was written anywhere — the diff adds no `process.env` read outside test files, and
the font is a Dockerfile RUN line (`apk add --no-cache fontconfig`, install to `/usr/local/share/fonts/kumbh`,
`chmod -R a+rX`, `fc-cache -f`), exactly as this section required. `@resvg/resvg-wasm` is **not** in either
`package.json` (`git diff --name-only` for the branch contains no package or lock file): measuring it is what
rejected it, so the arc spent no dependency. No migration was applied to development, staging or production;
the CHECK constraint was proven on a scratch database created on the same server and dropped
(`drop database if exists b2_t7_overlay_rules -> rc=0, 0 remaining`), so the shared local dev database was
read-only throughout. Every fix in this arc has its red recorded in the commit that carries it.

## 8. Out of scope (and where it goes)

The five rendering surfaces stay five (P4); the contestant-side editor and regeneration UX (P4);
mobile changes (P4); a browser-side engine with pixel parity (P4 or never); replacing the numeric form
(it stays — canvas and form edit one draft); a required-check widening for B3 (owner action, D9).

## 9. Acceptance

B1 done when: dragging a slot to (x, y) and saving produces a composite whose cutout lands inside the
box the canvas drew, measured against a real sharp render; the reducer suite covers every interaction
in D4; `snap_to_grid`/`grid_size` are settable and honoured; the byte-pin test fails if the two copies
diverge.
B2 done when: an admin can add, edit, reorder and delete text overlays including dynamic fields; a
saved overlay appears in the pipeline's final image with visible ink in the pinned font;
`photo-config-status` reports the font census and blocks when it is absent; the CHECK refuses an
unknown `field_type` at the database.
B3 done when: a PR run executes all nine integration specs against a real Supabase, and a deliberately
skipped file turns the lane red.

**B2 status against those four clauses, as of this branch.** (a) *Authoring*: add, edit, reorder and delete
work for all four field types, in the panel and on the canvas, with one validator and undo/redo — 292 admin
tests, and the panel's 33 including the typed-value buffer. (b) *Ink in the pinned font*: proven in a
container built from this branch's Dockerfile (the `fc-match` and 10,487-vs-16,057 ink measurements above)
and by unit-level ink assertions, **not** by a live production render — no image was rebuilt or deployed
here, so this clause closes when the owner redeploys `frontend-web`. (c) *Census and blocker*: implemented
and tested (`photo-config-status` reports `fonts` and `overlays`, and the blocker fires only on their
intersection); like (b), the reading is from the code, not from a running environment. (d) *The CHECK*:
refuses an unknown `field_type` on a real Postgres, proven by replay against a scratch database, and is
applied to no environment yet.
