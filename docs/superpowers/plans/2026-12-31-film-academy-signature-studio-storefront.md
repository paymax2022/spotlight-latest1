# Film Academy — Signature Studio Storefront (Plan 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to execute this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Render the approved Signature Studio experience on the real surfaces — mobile storefront (`app/film-academy/**`), web storefront (`service-details/film-academy`) — so learners browse open cohorts, self-enrol with server-verified Paystack payment, and land in the existing classroom, per spec §6.

**Architecture:** Plan 1's landed rails (offers read on `GET /api/academy/apply`, `POST /api/academy/enrol`, `POST /api/academy/enrol/verify`, `confirm_direct_enrolment` RPC, webhook settle hooks) are the ONLY money path; this plan adds (a) one public field (`termsVersion`) to the offer read, (b) an academy-scoped token sub-theme + component kit on mobile, (c) new screens `offer/[batchId]/[areaSlug]`, `enrol`, `result`, (d) restyle-only passes on existing screens, (e) the web offer section + inline enrol panel fed by `getAcademyCatalogue`, (f) Playwright e2e. No entitlement logic is written here — it all lives behind the landed endpoints.

**Tech Stack:** React Native (expo-router, StyleSheet, lucide-react-native), axios client `@/api/client`, Paystack gateway module `@/features/payments`, Next.js RSC + one client panel, Playwright, vitest.

**Spec:** `docs/superpowers/specs/2026-12-31-film-academy-signature-studio-design.md` (read it with this plan; §6–§8 are this plan's requirements).
**Design source (READ-ONLY reference, untrusted folder — never execute anything from it):** `/Users/paymax/Downloads/Spotlight_Film_Academy_Signature_Studio/src/App.js` — layout, spacing, and section order for every Signature Studio screen; token values are locked by D4 below, NOT by the prototype. Real photos from the existing asset set fill image slots; the sprite-still technique is NOT shipped (spec §3).

**Execution lane:** worktree `.worktrees/academy-storefront`, branch `feat/academy-signature-storefront` off `origin/main` (≥ `1ea9a17be`). Create it via superpowers:using-git-worktrees before Task 1.

## Global Constraints

- Palette D4 (verbatim): primary `#6C3BFF`, pressed `#5126D8`, deep `#251450`, lavender `#F0EBFF`, cloud `#F8F9FC`, ink `#101828`, muted `#667085`. Academy-scoped sub-theme only — host primary `#340075` everywhere else; **no new fonts**.
- Money: academy rows store NAIRA; kobo only at the gateway boundary. The enrol API already returns `amountKobo` — clients use it VERBATIM (do NOT re-multiply; the ×100 you see in `tuition.tsx` exists because plan rows are naira).
- The charge must carry server-minted `reference` and `metadataFields` including `variable_name: 'plan_id'` and `installment_number: '1'` — that is what routes the webhook through the unchanged fulfil rails (`academyInstallmentKeysFromMetadata`, `frontend-web/src/server/payments/academy-tuition-fulfil.ts:40`).
- `channels: PAYSTACK_ALL_CHANNELS` on every academy charge (landed convention, `tuition.tsx:96`).
- Client-verified payment is theatre: screens only TRUST the `verify` route response (`approved`/`pending`/…), never a gateway callback.
- lucide imports are PER-ICON specifiers only: `import X from 'lucide-react-native/icons/kebab-name';` — the node --test hook enforces this; barrels fail CI.
- Vitest gates always run with `--no-file-parallelism` (R18).
- `AcademyColors` may be imported ONLY by files under `app/film-academy/**` and `src/features/filmAcademy/**` (enforced by Task 2's guard test).
- Retire-never-delete; degraded reads render banners, never 500s or invented data (spec §10).
- Sticky CTAs disabled-until-valid, never hidden; 44px hit targets; `accessibilityRole` on every kit part (spec §6).
- Mobile JS ships via app build/OTA, not CI (EAS lane disabled) — state it, don't work around it (spec §9.5).
- Never print `.env` secrets. Stage only exact named files. English commits, English prose. Plan-1 baseline red, out of scope: `contest-routes.spec.ts` time-bomb.

## Landed contracts this plan builds on (verified against main ≥ 1ea9a17be — do not re-derive, do not change)

`GET /api/academy/apply` → `directOffers: PublicDirectOffer[]`, `directOffersDegraded: boolean`, where (after Task 1)

```ts
interface PublicDirectOffer {
  offerId: string; batchId: string; areaSlug: string; areaLabel: string;
  enrolOpensAt: string | null; enrolClosesAt: string | null;
  fullPayPriceNgn: number;
  instalments: { count: number; frequency: 'weekly' | 'biweekly' | 'monthly' } | null;
  seatsLeft: number | null;          // capacity − paid; null = uncapped
  termsVersion: string | null;       // added by Task 1
}
```

`POST /api/academy/enrol` — auth required; body `{ batchId, areaSlug, paymentMode: 'full'|'instalments', fullName, email, phone, termsVersion }`; header `Idempotency-Key` (client mints a UUID per checkout attempt). 201 → `{ success: true, enrolmentId, applicationId, planId, paymentId, reference, amountKobo, resumed, paystackPublicKey }`. Failure body `{ success: false, error, code }`; `errorResponse` = `frontend-web/src/lib/api/responses.ts:40`. Codes/statuses: `invalid` 400 · `no_offer` 404 · `window_closed` 410 · `already_enrolled` 409 · `terms_stale` 409 (`directEnrol.ts:205-209`).

`POST /api/academy/enrol/verify` — body `{ enrolmentId }` → `{ success: true, status }`; **on 200, `status` is the raw RPC verdict** (`verify/route.ts:79` returns `settled.result === 'noop' ? 'approved' : settled.result`), so it can be `approved|sold_out|unpaid|not_found|failed|expired|flagged|captured_no_seat` — plus the row-short-circuit `approved` (`route.ts:26`). Row status outside {pending, failed, paid} returns 409 `{ success: false, error: 'This enrolment needs academy staff review' }` (`route.ts:27-28`). The client maps 200 statuses through the pure `mapVerifyStatus` (Task 4) into the four-value `EnrolVerdict`; nothing folds into a false 'pending'. Server vocabulary: `RpcEnrolmentResult = approved|noop|sold_out|unpaid|not_found|failed|expired|flagged|captured_no_seat` (`directEnrol.ts:391-393`).

Paystack init (both platforms): amount=`amountKobo`, email, `reference` from enrol, `channels: PAYSTACK_ALL_CHANNELS`, custom fields `plan_id` + `installment_number:'1'`. Mobile does this through `gateway.open({ email, amountKobo, domain: 'academy_direct_enrol', reference, channels, metadataFields, onSuccess, onCancel, onError })` (`usePaystackGateway`, args per `paystackGateway.ts` `PaystackChargeArgs`); web through `academyCheckoutConfig` (`frontend-web/src/lib/payments/academy-checkout.ts:42`) + `PaystackPop.newTransaction`.

Mobile idioms: `api` (axios) from `@/api/client`, `unwrap()` in `src/features/filmAcademy/api.ts`, `useAuthStore` from `@/store/authStore`, `getErrorMessage` from `@/utils/errorMapper`, `router` from `expo-router`. Web overview: `getAcademyCatalogue()` (`frontend-web/src/server/services/academy/catalogue.ts:100`) is the single read the page consumes.

## File map

| Area | Files | Responsibility |
|---|---|---|
| BFF | `frontend-web/src/server/services/academy/directEnrol.ts` (+1 field), `catalogue.ts`, `tests/unit/academy-direct/direct-offers-read.spec.ts` | expose `termsVersion`; carry offers into the web catalogue read |
| Tokens | `mobile-app/reactnative/src/constants/tokens.ts`, `frontend-web/app/service-details/film-academy/academy.module.css` | D4 sub-theme, both platforms |
| Kit | `mobile-app/reactnative/src/features/filmAcademy/components/` (13 + barrel) | shared Signature Studio parts |
| Client logic | `mobile-app/reactnative/src/features/filmAcademy/direct.ts`, `types.ts`, `api.ts`, `tests/unit/filmAcademy/direct-enrol.spec.ts` | offer lookup, copy, CTA decision, enrol/verify calls |
| Screens | `app/film-academy/offer/[batchId]/[areaSlug].tsx`, `enrol.tsx`, `result.tsx`; restyle `index.tsx`, `learn.tsx`, `path.tsx`, `status.tsx`, `tuition.tsx` | storefront UX |
| Web UX | `service-details/film-academy/DirectOffers.tsx`, `DirectEnrolPanel.tsx`, `page.tsx` | offer cards + inline enrol |
| E2E | `frontend-web/tests/e2e/academy/acad-008-direct-enrol.spec.ts` | spec §9.4 |

---
### Task 1: BFF — publish `termsVersion` on public direct offers

The learner must echo back the terms version the server will guard against (M-FR-2 in the
landed code), so the public read has to carry it. One field, one mapping line, one test each way.

**Files:**
- Modify: `frontend-web/src/server/services/academy/directEnrol.ts:113-119` (interface) and `:172-186` (map)
- Test: `frontend-web/tests/unit/academy-direct/direct-offers-read.spec.ts`

**Interfaces:**
- Produces: `PublicDirectOffer.termsVersion: string | null` — consumed by Tasks 4, 6, 10.

- [ ] **Step 1: Write the failing assertions.** In `direct-offers-read.spec.ts`, extend the open-offer fixture with `terms_version: 'v3'` (add the field to the fixture row builder) and assert:

```ts
expect(offers[0]).toMatchObject({ termsVersion: 'v3' });
```

Add one second case: a fixture offer row with `terms_version: null` surfaces `termsVersion: null` (the M-FR-2 "nothing to be stale against" path stays representable).

- [ ] **Step 2: Run it, confirm failure.**

```bash
cd frontend-web && npx vitest run tests/unit/academy-direct/direct-offers-read.spec.ts --no-file-parallelism
```
Expected: FAIL — `termsVersion` undefined ≠ `'v3'`.

- [ ] **Step 3: Implement.** In `directEnrol.ts` add `termsVersion: string | null;` to `PublicDirectOffer` (after `seatsLeft`) and in the `offers` map add:

```ts
termsVersion: o.terms_version,
```

(`DirectOfferRow` already types `terms_version: string | null` at `:30`.)

- [ ] **Step 4: Run, confirm pass; full suite once.**

```bash
npx vitest run tests/unit/academy-direct --no-file-parallelism
```
Expected: 7/7 files green (52+1 tests).

- [ ] **Step 5: Commit** (from the lane root)

```bash
git add frontend-web/src/server/services/academy/directEnrol.ts frontend-web/tests/unit/academy-direct/direct-offers-read.spec.ts
git commit -m "feat(academy): public direct offers carry their terms version for checkout echo"
```

---

### Task 2: Academy sub-theme tokens + containment guard

**Files:**
- Modify: `mobile-app/reactnative/src/constants/tokens.ts` (append)
- Modify: `frontend-web/app/service-details/film-academy/academy.module.css` (append a `:root`-scoped custom-property block — check first whether the file already defines `--academy-*` vars; if it does, ADD the missing ones only, keeping existing names)
- Test: `mobile-app/reactnative/tests/unit/filmAcademy/academy-theme.spec.ts` (runs under `npm run test:film-academy`)

**Interfaces:**
- Produces: `AcademyColors` (named export from `@/constants/tokens`) with keys `primary, pressed, deep, lavender, cloud, ink, muted`; CSS vars `--academy-primary` etc. Consumed by every kit component and screen.

- [ ] **Step 1: Write the failing test.**

```ts
// mobile-app/reactnative/tests/unit/filmAcademy/academy-theme.spec.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { AcademyColors } from '@/constants/tokens';

test('AcademyColors locks the D4 palette', () => {
  assert.deepEqual(AcademyColors, {
    primary: '#6C3BFF', pressed: '#5126D8', deep: '#251450',
    lavender: '#F0EBFF', cloud: '#F8F9FC', ink: '#101828', muted: '#667085',
  });
});

// D4: the sub-theme never leaks past the academy. Walk the two source roots
// and fail on any import of AcademyColors from elsewhere.
test('AcademyColors is imported only inside the academy surfaces', () => {
  const roots = ['app', 'src'];
  const allowed = (p: string) =>
    p.startsWith('app/film-academy/') || p.startsWith('src/features/filmAcademy/');
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) { walk(full); continue; }
      if (!/\.(ts|tsx)$/.test(name)) continue;
      const rel = full.split('/reactnative/')[1] ?? full;
      if (allowed(rel)) continue;
      if (readFileSync(full, 'utf8').includes('AcademyColors')) offenders.push(rel);
    }
  };
  for (const r of roots) if (existsSync(r)) walk(r);
  assert.deepEqual(offenders, []);
});
```

(CWD note: run from `mobile-app/reactnative/` so the relative walk is rooted there.)

- [ ] **Step 2: Run, confirm failure.** `cd mobile-app/reactnative && npm run test:film-academy` → FAIL `AcademyColors` undefined.

- [ ] **Step 3: Implement.** Append to `src/constants/tokens.ts`:

```ts
/**
 * Signature Studio sub-theme (spec D4). Academy-scoped ONLY: nothing outside
 * app/film-academy/** or src/features/filmAcademy/** may import this, and the
 * unit guard in tests/unit/filmAcademy/academy-theme.spec.ts enforces it.
 * The host brand primary stays #340075 everywhere else. No new fonts.
 */
export const AcademyColors = {
  primary: '#6C3BFF',
  pressed: '#5126D8',
  deep: '#251450',
  lavender: '#F0EBFF',
  cloud: '#F8F9FC',
  ink: '#101828',
  muted: '#667085',
} as const;
```

Append to `academy.module.css` (adapt names to the file's existing convention if any `--academy-` vars exist):

```css
/* Signature Studio sub-theme (spec D4) — academy-scoped; host tokens stay untouched. */
.academyTheme {
  --academy-primary: #6C3BFF;
  --academy-pressed: #5126D8;
  --academy-deep: #251450;
  --academy-lavender: #F0EBFF;
  --academy-cloud: #F8F9FC;
  --academy-ink: #101828;
  --academy-muted: #667085;
}
```

- [ ] **Step 4: Run, confirm pass** (`npm run test:film-academy`, all specs green) and `npm run typecheck` exit 0.

- [ ] **Step 5: Commit**

```bash
git add mobile-app/reactnative/src/constants/tokens.ts mobile-app/reactnative/tests/unit/filmAcademy/academy-theme.spec.ts frontend-web/app/service-details/film-academy/academy.module.css
git commit -m "feat(academy): signature studio sub-theme tokens with containment guard"
```

---
### Task 3: Mobile component kit (`src/features/filmAcademy/components/`)

Shared parts per spec §6. Every touchable sets `accessibilityRole`; every part has ≥44px hit
height; disabled CTAs stay VISIBLE. Layout language (radius 16 cards, 20 gutter, hero ratio) comes
from the prototype `src/App.js` — read its JSX/styles for proportions; colours/spacing tokens come
from `AcademyColors` only. All files below are complete; do not invent extra props.

**Files (create):** `Button.tsx`, `StickyBar.tsx`, `Chip.tsx`, `Tile.tsx`, `CohortCard.tsx`,
`OfferBanner.tsx`, `Notice.tsx`, `RowItem.tsx`, `ProgressMeter.tsx`, `ChoiceRow.tsx`, `CheckRow.tsx`,
`ResultState.tsx`, `EmptyState.tsx`, `index.ts` — all under `mobile-app/reactnative/src/features/filmAcademy/components/`.

**Interfaces (Produces — Tasks 5–9 import these names from `@/features/filmAcademy/components`):**

```ts
Button(props: { title: string; onPress?: () => void; disabled?: boolean; variant?: 'primary' | 'ghost'; testID?: string })
StickyBar(props: { children: React.ReactNode })
Chip(props: { label: string; icon?: React.ReactNode; tone?: 'default' | 'solid' })
Tile(props: { icon: React.ReactNode; size?: number })
CohortCard(props: { title: string; meta: string[]; priceNgn?: number | null; seatsLeft?: number | null; onPress?: () => void; testID?: string })
OfferBanner(props: { title: string; body: string; actionLabel?: string; onAction?: () => void })
Notice(props: { tone: 'info' | 'success' | 'warn'; text: string })
RowItem(props: { label: string; value: string; strong?: boolean })
ProgressMeter(props: { value: number; max: number })              // clamps 0..max
ChoiceRow(props: { label: string; sub?: string; selected: boolean; onPress: () => void })
CheckRow(props: { checked: boolean; onPress: () => void; label: string })
ResultState(props: { icon: React.ReactNode; tone: 'success' | 'pending' | 'fail'; title: string; body: string; children?: React.ReactNode })
EmptyState(props: { title: string; body: string; action?: React.ReactNode })
```

- [ ] **Step 1: Implement `Button.tsx`** (the pattern; the rest follow it):

```tsx
import React from 'react';
import { Pressable, Text, StyleSheet } from 'react-native';
import { AcademyColors } from '@/constants/tokens';

export function Button({ title, onPress, disabled, variant = 'primary', testID }: {
  title: string; onPress?: () => void; disabled?: boolean;
  variant?: 'primary' | 'ghost'; testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      onPress={onPress}
      disabled={disabled}
      testID={testID}
      style={({ pressed }) => [
        styles.base,
        variant === 'primary'
          ? [styles.primary, pressed && styles.primaryPressed]
          : styles.ghost,
        disabled && styles.disabled,
      ]}
    >
      <Text style={variant === 'primary' ? styles.primaryText : styles.ghostText}>{title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: { minHeight: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20 },
  primary: { backgroundColor: AcademyColors.primary },
  primaryPressed: { backgroundColor: AcademyColors.pressed },
  primaryText: { color: '#FFFFFF', fontWeight: '700', fontSize: 16 },
  ghost: { backgroundColor: AcademyColors.lavender },
  ghostText: { color: AcademyColors.primary, fontWeight: '700', fontSize: 16 },
  disabled: { opacity: 0.45 },
});
```

- [ ] **Step 2: Implement the remaining 12 parts.** Each one file, same imports discipline
  (per-icon lucide specifiers only where an icon is needed, e.g. `import Check from
  'lucide-react-native/icons/check';`). The non-obvious ones:

`StickyBar`: `View` with `style={{ backgroundColor: AcademyColors.cloud, borderTopWidth: 1, borderTopColor: AcademyColors.lavender, padding: 16, paddingBottom: 24 }}`, `accessibilityRole="none"`, children centred.

`Chip`: pill `View` (`borderRadius: 999`, `paddingHorizontal: 10`, `minHeight: 28`), tone `default` = lavender bg / primary text, `solid` = deep bg / white text; optional leading icon element.

`CohortCard`: `Pressable accessibilityRole="button"`, white card (radius 16, padding 16, subtle shadow), title bold ink, `meta.map` muted 13px lines, right column: `priceNgn != null` → `₦{formatNgn(priceNgn)}` — import `formatNgn` from `../direct` (Task 4 lands BEFORE consumers are wired; if executing strictly in order, inline the formatter here — Task 4 Step 3 closes the seam and replaces it; do not create a circular import); `seatsLeft != null` → `<Chip label={seatsLeft > 0 ? seatsLeft + ' seats left' : 'Sold out'} tone={seatsLeft > 0 ? 'default' : 'solid'} />`.

`OfferBanner`: deep-violet panel (`backgroundColor: AcademyColors.deep`, radius 20, padding 20, white title, lavender body), optional ghost `Button` right-aligned.

`Notice`: row with per-icon `Info`/`CheckCircle2`/`TriangleAlert` from `lucide-react-native/icons/*`; tone map: info lavender bg / primary text, success `#EAF6EC` bg / `#1E7A34` text, warn `#FDF3E7` bg / `#9A5B12` text; `accessibilityRole="alert"` on the container.

`ProgressMeter`: bar height 8, track lavender, fill `Math.round((clamped/max)*100)%` of width, `accessibilityRole="progressbar"` + `accessibilityValue={{ now: clamped, min: 0, max }}`; `clamped = Math.max(0, Math.min(value, max))`; max<=0 renders empty track.

`ChoiceRow`: `Pressable accessibilityRole="radio" accessibilityState={{ selected }}`, 44px min, leading circle (border primary when selected, fill primary with white check icon when selected), label ink 15px, sub muted 13px.

`CheckRow`: `Pressable accessibilityRole="checkbox" accessibilityState={{ checked }}`, square 22 radius 6, checked = primary fill + white `Check`, label ink wrapping (`flex: 1`).

`ResultState`: centred column — `<Tile>`-sized circle (72px; tone success `#EAF6EC`+`#1E7A34` icon `CheckCircle2`, pending lavender+`Clock` primary, fail `#FDECEC`+`#B42318` `XCircle`), title ink 20 bold, body muted, children (actions) `marginTop: 24`.

`EmptyState`: muted column, `title` ink 16 semibold, `body` muted, optional action node.

`index.ts`: named re-exports of all 13.

- [ ] **Step 3: Verify — compile + guard suites.**

```bash
cd mobile-app/reactnative && npm run typecheck && npm run test:film-academy
```
Expected: typecheck exit 0; existing + theme specs green. (Kit components are exercised for real by Tasks 5–9 and the Expo-web click-through; there is no RN render harness here — do NOT add one.)

- [ ] **Step 4: Commit**

```bash
git add mobile-app/reactnative/src/features/filmAcademy/components
git commit -m "feat(academy): signature studio component kit with accessibility and 44px targets"
```

---
### Task 4: Mobile client layer — `direct.ts`, types, api calls

**Files:**
- Create: `mobile-app/reactnative/src/features/filmAcademy/direct.ts`
- Modify: `src/features/filmAcademy/types.ts` (`FilmAcademyOverview` += `directOffers?: PublicDirectOffer[]; directOffersDegraded?: boolean`), `src/features/filmAcademy/api.ts` (pass-through in `getOverview` + two new calls)
- Test: `mobile-app/reactnative/tests/unit/filmAcademy/direct-enrol.spec.ts`

**Interfaces (Produces):**

```ts
// direct.ts
export interface PublicDirectOffer { offerId: string; batchId: string; areaSlug: string; areaLabel: string;
  enrolOpensAt: string | null; enrolClosesAt: string | null; fullPayPriceNgn: number;
  instalments: { count: number; frequency: 'weekly' | 'biweekly' | 'monthly' } | null;
  seatsLeft: number | null; termsVersion: string | null; }
export function findOffer(offers: PublicDirectOffer[], batchId: string, areaSlug: string): PublicDirectOffer | undefined
export function formatNgn(n: number): string                       // 25000 -> "25,000" (no symbol); callers add ₦
export function seatsLabel(seatsLeft: number | null): string        // "Unlimited seats" | "12 seats left" | "Sold out"
export type CtaMode = 'enrol' | 'enrol_full' | 'apply' | 'classroom';
export function ctaMode(args: { offer?: PublicDirectOffer; applied: boolean; entitled: boolean }): CtaMode
export function enrolCopyFor(code: string): { headline: string; body: string } // server enrol codes -> UI copy
export function newIdempotencyKey(): string // Hermes-safe uuid (never bare crypto.randomUUID)
export type EnrolVerdict = 'approved' | 'pending' | 'declined' | 'review'
export function mapVerifyStatus(status: string): EnrolVerdict // pure mapper for the raw RPC verdict in verify's 200
export interface EnrolAccepted { enrolmentId: string; reference: string; amountKobo: number; planId: string; paystackPublicKey: string }
export interface ApiFail extends Error { status: number; code?: string }
// api.ts (network calls; consumers import ONLY these two from '@/features/filmAcademy/api')
export function startDirectEnrolment(input: { batchId: string; areaSlug: string; paymentMode: 'full' | 'instalments';
  fullName: string; email: string; phone: string; termsVersion: string; idempotencyKey: string }): Promise<EnrolAccepted> // throws ApiFail
export function verifyDirectEnrolment(enrolmentId: string): Promise<EnrolVerdict>  // throws ApiFail; maps 200 status via mapVerifyStatus
```

- [ ] **Step 1: Write the failing spec** `tests/unit/filmAcademy/direct-enrol.spec.ts`:

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { findOffer, formatNgn, seatsLabel, ctaMode, enrolCopyFor, newIdempotencyKey, mapVerifyStatus } from '@/features/filmAcademy/direct';

const offer = { offerId: 'o1', batchId: 'b1', areaSlug: 'cinematography', areaLabel: 'Cinematography',
  enrolOpensAt: null, enrolClosesAt: null, fullPayPriceNgn: 250000, instalments: { count: 4, frequency: 'monthly' as const },
  seatsLeft: 12, termsVersion: 'v3' };

test('findOffer matches batch x area exactly', () => {
  assert.equal(findOffer([offer], 'b1', 'cinematography')?.offerId, 'o1');
  assert.equal(findOffer([offer], 'b1', 'directing'), undefined);
});
test('naira formatting is grouping-only (money stays server-owned)', () => {
  assert.equal(formatNgn(250000), '250,000');
  assert.equal(formatNgn(0), '0');
});
test('seats copy distinguishes uncapped, open, full', () => {
  assert.equal(seatsLabel(null), 'Unlimited seats');
  assert.equal(seatsLabel(12), '12 seats left');
  assert.equal(seatsLabel(0), 'Sold out');
});
test('CTA decision: entitled beats a live offer; offer beats apply; full blocks enrol', () => {
  assert.equal(ctaMode({ offer, applied: false, entitled: true }), 'classroom');
  assert.equal(ctaMode({ offer, applied: true, entitled: false }), 'enrol'); // re-entry to own checkout, server replays
  assert.equal(ctaMode({ offer: undefined, applied: true, entitled: false }), 'classroom');
  assert.equal(ctaMode({ offer: undefined, applied: false, entitled: false }), 'apply');
  assert.equal(ctaMode({ offer: { ...offer, seatsLeft: 0 }, applied: false, entitled: false }), 'enrol_full');
});
test('every landed enrol code has honest copy', () => {
  for (const code of ['invalid', 'no_offer', 'window_closed', 'already_enrolled', 'terms_stale']) {
    const c = enrolCopyFor(code);
    assert.ok(c.headline.length > 0 && c.body.length > 0, code);
  }
  assert.match(enrolCopyFor('already_enrolled').body, /classroom/i);
  assert.match(enrolCopyFor('terms_stale').body, /again/i);
});
test('idempotency keys are uuid-shaped and distinct on both branches of the guard', () => {
  const k1 = newIdempotencyKey(); const k2 = newIdempotencyKey();
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  assert.match(k1, uuid); assert.match(k2, uuid); assert.notEqual(k1, k2);
});
test('mapVerifyStatus routes every RPC verdict honestly — no terminal state folds into pending', () => {
  assert.equal(mapVerifyStatus('approved'), 'approved');
  assert.equal(mapVerifyStatus('noop'), 'approved');           // defensive: route maps noop→approved before the client sees it
  assert.equal(mapVerifyStatus('pending'), 'pending');
  assert.equal(mapVerifyStatus('unpaid'), 'pending');          // confirm rail transient — webhook may still settle
  assert.equal(mapVerifyStatus('failed'), 'declined');         // charge not captured — learner may retry
  assert.equal(mapVerifyStatus('expired'), 'declined');
  assert.equal(mapVerifyStatus('flagged'), 'review');
  assert.equal(mapVerifyStatus('captured_no_seat'), 'review');
  assert.equal(mapVerifyStatus('sold_out'), 'review');
  assert.equal(mapVerifyStatus('not_found'), 'review');
});
```

- [ ] **Step 2: Run, confirm failure** (`npm run test:film-academy` — module missing).

- [ ] **Step 3: Implement `direct.ts`.** `formatNgn` via `Intl` fallback-safe:

```ts
export function formatNgn(n: number): string {
  return Math.round(n).toLocaleString('en-NG', { useGrouping: true, maximumFractionDigits: 0 });
}
```

`ctaMode`:

```ts
export function ctaMode({ offer, applied, entitled }: { offer?: PublicDirectOffer; applied: boolean; entitled: boolean }): CtaMode {
  if (entitled) return 'classroom';
  if (offer) return offer.seatsLeft === 0 ? 'enrol_full' : 'enrol';
  return applied ? 'classroom' : 'apply';
}
```

`enrolCopyFor` — verbatim table (headline / body):

| code | headline | body |
|---|---|---|
| `invalid` | Check your details | Some required details are missing or invalid — fix them and try again. |
| `no_offer` | This offer is no longer listed | The cohort closed or was retired while you were checking out. |
| `window_closed` | Enrolment is not open | This cohort's enrolment window is not open right now. |
| `already_enrolled` | You are already enrolled | You have an active enrolment for this cohort — go to your classroom instead of paying again. |
| `terms_stale` | The terms have changed | Please review the terms again and continue. |
| (unknown) | Something went wrong | The server refused the enrolment. Quote the reference to support if money left your account. |

`newIdempotencyKey` — Hermes-safe, mirroring the repo's guarded-uuid idiom
(`src/features/health/api/symptomSearch.api.ts:337-338`); never call bare `crypto.randomUUID()`
on the mobile path (Hermes has no `crypto`):

```ts
export function newIdempotencyKey(): string {
  const c = globalThis.crypto as { randomUUID?: () => string } | undefined;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}
```

`verifyDirectEnrolment` in `api.ts` (idioms: shared axios `api`, `unwrap`, envelope `{success,error,code}` on failure). The route's 200 carries the raw RPC verdict — map it through the pure `mapVerifyStatus` you add to `direct.ts` right after `newIdempotencyKey`:

```ts
export type EnrolVerdict = 'approved' | 'pending' | 'declined' | 'review';
export function mapVerifyStatus(status: string): EnrolVerdict {
  if (status === 'approved' || status === 'noop') return 'approved';
  if (status === 'pending' || status === 'unpaid') return 'pending';
  if (status === 'failed' || status === 'expired') return 'declined';
  return 'review'; // sold_out | not_found | flagged | captured_no_seat: anomalies need staff, never a false terminal
}
```

```ts
export async function startDirectEnrolment(body: {
  batchId: string; areaSlug: string; paymentMode: 'full' | 'instalments';
  fullName: string; email: string; phone: string; termsVersion: string; idempotencyKey: string;
}): Promise<EnrolAccepted> {
  const { idempotencyKey, ...payload } = body;
  try {
    const res = await api.post('/api/academy/enrol', payload, { headers: { 'Idempotency-Key': idempotencyKey } });
    const b = unwrap<Record<string, unknown>>(res);
    return {
      enrolmentId: String(b.enrolmentId), reference: String(b.reference),
      amountKobo: Number(b.amountKobo), planId: String(b.planId),
      paystackPublicKey: String(b.paystackPublicKey ?? ''),
    };
  } catch (e) { throw asApiFail(e); }
}
export async function verifyDirectEnrolment(enrolmentId: string): Promise<EnrolVerdict> {
  try {
    const res = await api.post('/api/academy/enrol/verify', { enrolmentId });
    const b = unwrap<{ status?: string }>(res);
    return mapVerifyStatus(String(b?.status ?? 'pending')); // drift-guard: an unrecognised shape stays honest-pending, the result screen caps polling
  } catch (e) { throw asApiFail(e); }
}
```

`asApiFail(e)` in `direct.ts` maps an axios error to `ApiFail` (`status` from `e.response?.status ?? 0`, `code` from `(e.response?.data as any)?.code`) — import it in `api.ts`; keep `EnrolAccepted`/`ApiFail` types in `direct.ts` and have `api.ts` re-export nothing UI needs directly. `getOverview` gains:

```ts
directOffers: body?.directOffers ?? [],
directOffersDegraded: body?.directOffersDegraded ?? false,
```

Also close Task 3's seam: if `CohortCard.tsx` inlined its own naira formatter (Task 3 note), replace
the inline copy with `import { formatNgn } from '../direct';` and include that file in this task's
commit.

- [ ] **Step 4: Run green + typecheck**: `npm run test:film-academy && npm run typecheck`.

- [ ] **Step 5: Commit**

```bash
git add mobile-app/reactnative/src/features/filmAcademy/direct.ts mobile-app/reactnative/src/features/filmAcademy/api.ts mobile-app/reactnative/src/features/filmAcademy/types.ts mobile-app/reactnative/tests/unit/filmAcademy/direct-enrol.spec.ts
git commit -m "feat(academy): mobile direct-enrolment client layer with honest server-code copy"
```

---

### Task 5: Offer detail screen — `app/film-academy/offer/[batchId]/[areaSlug].tsx`

Data source: one `getOverview()` call (invariants: one catalogue read per public request); derive the offer with `findOffer`, its batch/area from the same payload. `entitled = application?.status in ('approved','enrolled')` for that batch (reuse the status field the hub already computes; `applied = overview.appliedBatchIds.includes(batchId)`).

**Files:** Create the route file. (expo-router typed routes regenerate on build; file naming with the two dynamic segments is the contract.)

- [ ] **Step 1: Implement the screen.** Structure (prototype cohort-detail section): hero image (existing academy photo for the area — reuse the image source `index.tsx` already uses for areas; no new assets), chip row `<dates · mode · price>` (`Chip`), tabs Overview / Curriculum / Instructor (local `useState`, content from the area/batch rows already in the payload; Curriculum shows `training_schedule`, Instructor a short line from `description` when present), and the sticky CTA:

```tsx
const mode = ctaMode({ offer, applied, entitled });
<StickyBar>
  {mode === 'enrol' && <Button title="Enrol & pay" onPress={() => router.push({ pathname: '/film-academy/enrol', params: { offerId: offer!.offerId } })} />}
  {mode === 'enrol_full' && <Button title="Sold out" disabled />}
  {mode === 'apply' && <Button title="Apply" variant="ghost" onPress={() => router.push('/film-academy/apply')} />}
  {mode === 'classroom' && <Button title="Go to classroom" onPress={() => router.push('/film-academy/learn')} />}
</StickyBar>
```

Missing offer (retired/deep-linked after close) renders `<EmptyState title="Offer unavailable" body="This cohort is not open for direct enrolment right now." action={<Button title="Back to academy" variant="ghost" onPress={() => router.back()} />} />`. `directOffersDegraded` renders `<Notice tone="warn" text="Live offer data is temporarily unavailable — enrolment is paused." />` above a disabled CTA.

- [ ] **Step 2: Gates:** `npm run typecheck` 0; `npm run test:film-academy` unchanged-green.

- [ ] **Step 3: Commit** `git add mobile-app/reactnative/app/film-academy/offer && git commit -m "feat(academy): signature studio cohort detail screen with CTA decision table"`

---

### Task 6: Checkout screen — `app/film-academy/enrol.tsx`

Params: `offerId`. Looks the offer up in `getOverview()`. Requires a signed-in account — if `useAuthStore.getState().user` is null, route to the same auth flow `apply.tsx` uses for guests (copy its guard verbatim) with return params.

- [ ] **Step 1: Implement.** Review section (`RowItem`: cohort, start date, amount due — full: `₦{formatNgn(fullPayPriceNgn)}`; instalments: `₦{formatNgn(fullPayPriceNgn / count)} × {count} · {frequency}` from `offer.instalments`), then per spec §6 exactly: terms `CheckRow` (label links nothing; version chip shows `offer.termsVersion ?? 'current'`), mode `ChoiceRow`s (Full payment / Instalments — second only when `offer.instalments`), and sticky `Button title="Pay ₦…" disabled={!termsChecked || !mode || busy}`.

Payment handler — THE critical ordering rules. Imports for the block:
`import { newIdempotencyKey, enrolCopyFor, formatNgn, type ApiFail } from '@/features/filmAcademy/direct';`
`import { startDirectEnrolment, verifyDirectEnrolment } from '@/features/filmAcademy/api';`
plus the gateway/hooks idioms copied from `tuition.tsx` (`usePaystackGateway`, `PAYSTACK_ALL_CHANNELS`).

```tsx
const paying = useRef(false); // double-tap lock (spec §8)
const idemKey = useRef<string | null>(null); // one key per checkout attempt, reset only on mode change
async function pay() {
  if (paying.current) return;
  paying.current = true; setBusy(true);
  try {
    const key = idemKey.current ||= newIdempotencyKey(); // ONE key per checkout attempt; retry reuses it and the server replays
    const acc = await startDirectEnrolment({
      batchId: offer.batchId, areaSlug: offer.areaSlug, paymentMode: mode,
      fullName: account.fullName ?? '', email: account.email ?? '', phone: account.phone ?? '',
      termsVersion: offer.termsVersion ?? '', idempotencyKey: key,
    });
    gatewayRef.current = acc.enrolmentId;
    gateway.open({
      email: account.email ?? '', amountKobo: acc.amountKobo,   // VERBATIM — already kobo
      domain: 'academy_direct_enrol', reference: acc.reference,
      channels: PAYSTACK_ALL_CHANNELS,
      metadataFields: [
        { display_name: 'Plan', variable_name: 'plan_id', value: acc.planId },
        { display_name: 'Instalment', variable_name: 'installment_number', value: '1' },
        { display_name: 'Purpose', variable_name: 'purpose', value: 'Film Academy direct enrolment' },
      ],
      onSuccess: () => finish(acc.enrolmentId),
      onCancel: () => { paying.current = false; setBusy(false); setNotice('Payment closed — nothing was charged. You can try again.'); },
      onError: (e) => { paying.current = false; setBusy(false);
        setNotice(`We could not complete the charge: ${e.message}. If money left your account, your reference is ${acc.reference} — quote it to support instead of paying again.`); },
    });
  } catch (e) {
    paying.current = false; setBusy(false);
    const fail = e as ApiFail;
    if (fail.code === 'already_enrolled') { router.replace({ pathname: '/film-academy/result', params: { enrolmentId: '', state: 'already_enrolled' } }); return; } // Task 7 maps the code via enrolCopyFor
    if (fail.code === 'terms_stale') { setTermsChecked(false); setNotice(enrolCopyFor('terms_stale').body); /* refresh overview so the new version shows */ void load(); return; }
    if (fail.code === 'window_closed' || fail.code === 'no_offer') { router.replace({ pathname: '/film-academy/result', params: { enrolmentId: '', state: fail.code } }); return; }
    setNotice(`${getErrorMessage(e)} Your payment may not have started — try again or contact support.`);
  }
}
async function finish(enrolmentId: string) {
  try { const st = await verifyDirectEnrolment(enrolmentId);
    router.replace({ pathname: '/film-academy/result', params: { enrolmentId, state: st } });
  } catch {
    router.replace({ pathname: '/film-academy/result', params: { enrolmentId, state: 'pending' } }); // sheet said paid; server truth is unproven -> honest pending, result screen keeps polling
  }
  paying.current = false;
}
```

Render `<gateway.Sheet />` next to the CTA (native WebView host — same as `tuition.tsx`).

- [ ] **Step 2: Gates** typecheck 0; suite green; grep-assert the guardrails you just wrote (mutation-proof of the *plan*, not the code): `grep -n "amountKobo: acc.amountKobo" app/film-academy/enrol.tsx` and `grep -c "paying.current" app/film-academy/enrol.tsx` ≥ 4.

- [ ] **Step 3: Commit** `git commit -am "feat(academy): direct-enrolment checkout screen on the shared paystack rails"` (stage exactly the one new file path instead of -am if other sessions' dirt is present — NEVER `git add -A`).

---

### Task 7: Result screen — `app/film-academy/result.tsx`

Params `enrolmentId`, `state ∈ 'approved' | 'pending' | 'declined' | 'review' | 'already_enrolled' | 'window_closed' | 'no_offer'`.

- [ ] **Step 1: Implement.** Map to `ResultState`: approved → tone success, title "You're in", body "Classroom unlocked.", actions `Button title="Go to classroom" → /film-academy/learn` + ghost "Done" → `router.dismiss()` to `/film-academy`. pending → tone pending, title "Confirming your payment", body "This usually takes a moment — we verify every payment with Paystack before unlocking.", plus auto re-verify: `useEffect` interval 15s calling `verifyDirectEnrolment`, clear on state change/unmount AND on `AppState` 'active' (once, not interval); re-verify only while pending — flip to approved on `approved`, and on `declined`/`review` stop polling and switch to those states; cap the interval at 40 ticks (~10 min) and settle into the pending display with a ghost "Back to academy" (honest: still confirming, webhook may settle it). declined → tone fail, title "Payment not completed", body "Paystack did not confirm this charge, so your seat was released. You can try again from the academy." + ghost "Back to academy". review (and the server-refused 409 from verify, which throws `ApiFail` — catch it into this same state) → tone fail, title "Needs staff review", body "Academy staff have been flagged — we'll email you." Codes `already_enrolled` / `window_closed` / `no_offer` render their `enrolCopyFor` headline/body as a fail/pending `ResultState` with a ghost "Back to academy".

- [ ] **Step 2: Gates** typecheck + suite green.

- [ ] **Step 3: Commit** `git commit -m "feat(academy): enrolment result states with honest pending re-verify"`
---

### Task 8: Storefront home restyle — `app/film-academy/index.tsx`

**Data unchanged; structure += featured offer; styling through the kit.** This is an edit of a
live, large screen — read it fully first, keep every existing section working.

- [ ] **Step 1:** Read `index.tsx` and the prototype home screen in `src/App.js` (hero + featured
  card + grid proportions). Then make exactly these changes:
  1. Hero block: adopt D4 tokens (`AcademyColors.deep` panel or gradient-free solid, white headline,
     lavender subline) — swap hardcoded colours, copy unchanged.
  2. Below the hero, insert the featured-offer strip:

```tsx
{overview.directOffersDegraded && (
  <Notice tone="warn" text="Live offer data is temporarily unavailable — enrolment is paused." />
)}
{featuredOffer && (
  <OfferBanner
    title={featuredOffer.areaLabel}
    body={`Enrol now · ₦${formatNgn(featuredOffer.fullPayPriceNgn)} · ${seatsLabel(featuredOffer.seatsLeft)}`}
    actionLabel="Enrol"
    onAction={() => router.push({ pathname: '/film-academy/offer/[batchId]/[areaSlug]', params: { batchId: featuredOffer.batchId, areaSlug: featuredOffer.areaSlug } })}
  />
)}
```

  with `const featuredOffer = overview.directOffers[0] ?? null;` and the `Notice`/`OfferBanner`/`formatNgn`/`seatsLabel` imports from the feature modules.
  3. Cohort cards: replace the local card JSX with `<CohortCard … />` wiring the same props the old
     JSX read (title/meta from batch rows; `priceNgn` from the existing pricing field; no seats for
     application-mode batches → omit `seatsLeft`).
  4. Craft grid: tiles via `<Tile>` + existing area labels/routes unchanged.
- [ ] **Step 2:** Gate: typecheck 0, suite green, then Expo web smoke: `cd mobile-app/reactnative && npx expo start --web` (or reuse the running 8083 server) — home renders hero → banner → cohorts → crafts; console shows no new warnings. Screenshot the home screen and compare section ORDER against the prototype home (colours need not match pixel-perfect; structure must).
- [ ] **Step 3: Commit** `git commit -m "feat(academy): storefront home carries the signature studio layout and featured offer"`

---

### Task 9: Restyle `learn.tsx`, `path.tsx`, `status.tsx`, `tuition.tsx`

**Restyle only — no data or logic changes** (spec §6). For each file: replace ad-hoc
buttons/cards/notices with the kit equivalents (`Button`, `Chip`, `RowItem`, `Notice`,
`ProgressMeter`, `ChoiceRow` where a selector exists), route all colours through
`AcademyColors`, keep every handler, query key and route intact.

- [ ] **Step 1:** Do the four files in one task, one commit each so a reviewer can reject one screen
  without blocking the others: `git commit -m "style(academy): <screen> adopts the signature studio kit"` per file.
- [ ] **Step 2:** Per file: typecheck 0, `npm run test:film-academy` green.
- [ ] **Step 3:** Design QA quick pass (spec §9.6): on the Expo-web build, screenshot each restyled
  screen; check muted-on-cloud and muted-on-white text at body size against D4 (muted `#667085` on
  cloud `#F8F9FC` ≈ 4.6:1 — acceptable for ≥16px/regular only if bolded ≥14px semibold or ≥18px
  regular; darken locally to `deep` where it fails and note it in the commit body); confirm no
  tap target below 44px; reduced-motion: ensure no animation was introduced.

---

### Task 10: Web storefront — catalogue, offer section, inline enrol panel

**Files:**
- Modify: `frontend-web/src/server/services/academy/catalogue.ts` + its `AcademyCatalogue` type; `app/service-details/film-academy/page.tsx`; `academy.module.css`
- Create: `app/service-details/film-academy/DirectOffers.tsx` (server component), `DirectEnrolPanel.tsx` (client component)

- [ ] **Step 1: Catalogue read.** In `getAcademyCatalogue()` add the seventh read, same client/deadline discipline:

```ts
import { listPublicDirectOffers, type PublicDirectOffer } from './directEnrol';
// …inside getAcademyCatalogue, after the formats read:
const direct = await listPublicDirectOffers(supabase).catch(() => ({ offers: [] as PublicDirectOffer[], degraded: true }));
```

Extend `AcademyCatalogue` with `directOffers: PublicDirectOffer[]; directOffersDegraded: boolean;` and return them. One catalogue read per request stays true (spec §10).

- [ ] **Step 2: Section component** `DirectOffers.tsx`:

```tsx
import type { PublicDirectOffer } from '@/src/server/services/academy/directEnrol';
import { DirectEnrolPanel } from './DirectEnrolPanel';

export function DirectOffers({ offers, degraded }: { offers: PublicDirectOffer[]; degraded: boolean }) {
  if (degraded) return <p className={styles.offerDegradedNote}>Live enrolment offers are temporarily unavailable.</p>;
  if (offers.length === 0) return null;
  return (
    <section className={styles.offerWall} aria-label="Direct enrolment offers">
      <h2>Enrol directly — pay online, start immediately</h2>
      <div className={styles.offerGrid}>
        {offers.map((o) => (
          <article key={o.offerId} className={styles.offerCard}>
            <h3>{o.areaLabel}</h3>
            <p className={styles.offerMeta}>
              {o.enrolClosesAt ? `Enrol closes ${new Date(o.enrolClosesAt).toLocaleDateString('en-NG', { day: 'numeric', month: 'short' })} · ` : ''}
              {o.seatsLeft == null ? 'Unlimited seats' : o.seatsLeft > 0 ? `${o.seatsLeft} seats left` : 'Sold out'}
            </p>
            <p className={styles.offerPrice}>₦{o.fullPayPriceNgn.toLocaleString('en-NG')}
              {o.instalments ? <span> or {o.instalments.count} × {o.instalments.frequency}</span> : null}
            </p>
            <DirectEnrolPanel offer={o} />
          </article>
        ))}
      </div>
    </section>
  );
}
```

`academy.module.css` additions: `.offerWall`, `.offerGrid` (auto-fit minmax(280px,1fr) gap 20),
`.offerCard` (radius 16, 1px lavender border, cloud bg), `.offerMeta` muted, `.offerPrice` ink 700,
`.offerDegradedNote` muted — all colours via the `--academy-*` vars from Task 2; apply
`.academyTheme` to the section wrapper.

- [ ] **Step 3: Client panel** `DirectEnrolPanel.tsx` — a "Enrol now" ghost→primary button that opens a
  small inline flow (details → terms `input[type=checkbox]` → mode radio pair → pay):
  fetch wrapper: `fetch('/api/academy/enrol', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': keyRef.current ||= crypto.randomUUID(), ...authHeaders() }, body: JSON.stringify({ batchId: offer.batchId, areaSlug: offer.areaSlug, paymentMode, fullName, email, phone, termsVersion: offer.termsVersion ?? '' }) })` — auth + `authHeaders()`/error-shape idioms: copy them from the existing `ApplyForm.tsx` paystack submit path verbatim (same session, same envelope), and the popup via `academyCheckoutConfig({ publicKey, email, amountKobo, reference, channels: PAYSTACK_ALL_CHANNELS, metadata: { custom_fields: [ { variable_name: 'plan_id', value: planId }, { variable_name: 'installment_number', value: '1' }, …] } })` then `PaystackPop.setup({ ...config, callback, onClose }).initiateFlow()` — mirror ApplyForm's setup call exactly for SDK bootstrap/script loading. `callback` → `fetch('/api/academy/enrol/verify', …)` → render the raw 200 `status` honestly: `approved` → "Confirmed — open your dashboard" link `/film-academy/dashboard`; `pending`/`unpaid` → spinner card re-verifying on `visibilitychange` + 15s interval (clear on unmount, cap ~40 ticks then stay pending with the reference quoted); `failed`/`expired` → "Payment not completed" copy with a try-again affordance; any other status (`sold_out`/`not_found`/`flagged`/`captured_no_seat`) and the 409 → staff-review copy — the same four-way split as mobile's `mapVerifyStatus`, inlined here since no cross-package import is allowed. Handle `!res.ok`: parse `{ error, code }`, reuse the §8 copy table (mirror `enrolCopyFor` as `enrolCopy` const inside the panel file — no cross-package import).
  Unauthenticated click: route to the same login path ApplyForm uses for guests.

- [ ] **Step 4: Mount** in `page.tsx` after the intakes/areas sections (before the footer CTA block),
  `import { DirectOffers } from './DirectOffers'`, `<DirectOffers offers={catalogue.directOffers} degraded={catalogue.directOffersDegraded} />`. `ApplyForm` and application-mode sections untouched.

- [ ] **Step 5: Gates** — `cd frontend-web && npx tsc --noEmit && npx vitest run tests/unit/academy-direct tests/unit/academy --no-file-parallelism` (catalogue has no new unit file; its logic is `listPublicDirectOffers`, already covered). Commit: `git commit -m "feat(academy): web storefront gains direct-offer wall with inline paystack enrolment"` (stage exactly the five file paths).

---

### Task 11: Web E2E — `tests/e2e/academy/acad-008-direct-enrol.spec.ts`

Pattern source: read `tests/e2e/academy/helpers.ts` + `acad-006-tuition-webhooks.spec.ts` (mocked
gateway, route fixtures). Mocks: stub `/api/academy/apply` payload to include one `directOffers` row
(+ a hidden `is_active=false` shape by simply omitting it — the server filter is unit-covered), stub
`/api/academy/enrol` (201 fixture incl. reference `academy-direct-e2e1`, amountKobo 25000000) and
`/api/academy/enrol/verify` (canned per scenario), `page.addInitScript` fake `PaystackPop` invoking
`callback({ reference })` on click (same fake acad-006 uses for the popup).

- [ ] **Step 1:** Write, run red (component names before selector tuning), implement to green:
  scenarios: (a) browse → offer card visible → terms + full + pay → verify approved → dashboard link shown;
  (b) verify returns pending → spinner card visible, then flip stub to approved → link appears without reload;
  (c) enrol stub 409 `already_enrolled` → "go to your classroom" copy;
  (d) `directOffers: []` + `directOffersDegraded: true` → unavailable note, no card;
  (e) regression: application flow untouched — existing acad-004/005 specs still green in the same run.
- [ ] **Step 2:** `npx playwright test tests/e2e/academy/ --no-file-parallelism` (or repo's existing invocation from `package.json` e2e script).
- [ ] **Step 3: Commit** `git commit -m "test(academy): e2e direct-enrolment journey on the web storefront"`

---

### Task 12: Full gates, matrix, and branch close

- [ ] **Step 1:** From the lane root: `cd frontend-web && npx vitest run tests/unit/academy-direct tests/unit/academy tests/unit/golden-path --no-file-parallelism` (expect 52+1 enrol-code count with Task 1's added assertions; contest time-bomb stays excluded) and `npx tsc --noEmit`; `cd ../mobile-app/reactnative && npm run test:film-academy && npm run typecheck`.
- [ ] **Step 2:** Mobile click-through on Expo web (8083 server or fresh `npx expo start --web`): home → offer → enrol (terms/mode) → gateway sheet opens (sandbox key) → cancel → result states; screenshots for the walkthrough commit body.
- [ ] **Step 3:** Append rows to `docs/superpowers/integration-status/academy-direct-enrolment.md`: storefront mobile / storefront web / E2E acad-008 / design QA, each `built + <evidence>`; sandbox end-to-end row stays NOT YET until the owner runs one real sandbox payment (spec §9.7 definition of done — this plan alone does not close it).
- [ ] **Step 4:** Commit the matrix; this plan's work then rides the standard train: finishing-a-development-branch menu, landing per owner choice.

---

## Plan self-review notes (author, 2026-12-31)

- Spec coverage: §5 reads/enrol/verify → landed + Task 1; §6 tokens (T2), kit (T3), five screen work items (T5–T9), web (T10); §8 client copies (T4 table, T7 states, T11 e2e); §9.2 (T1/T4), §9.4 (T11), §9.5 (T9/T12), §9.6 (T9 Step 3). §7 admin = Plan 2, deliberately absent. Deferred list respected: no lesson-tree, no sprite images, no reservations.
- Known seams an executor may need to widen: exact existing colour values in `index.tsx`/`tuition.tsx` at their heads (read-before-edit instructed); `training_schedule` field name in catalogue/batch rows (verify against `FilmAcademyOverview` before rendering); expo-router typed-route param naming for the two-segment offer route (if `typedRoutes` complains, pass params as the router-typed object shape the other dynamic academy routes already use — e.g. `lesson/[id]`).
