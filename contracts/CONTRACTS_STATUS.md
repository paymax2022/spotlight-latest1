# OpenAPI Contracts Status

**Last Updated:** 2026-08-10  
**Decision:** 5 authoritative contracts maintained in CI; 8 legacy contracts archived

---

## Authoritative Contracts (Validated in CI)

These contracts document the active Spotlight/Paymax fintech platform APIs and are validated by Redocly in CI pipelines.

| Contract | Module(s) | Status | Redocly | Notes |
|---|---|---|---|---|
| **openapi.yaml** | Finance, Admin, Payments, Maps | 🟡 Refactoring | 🟡 41 errors | Primary fintech contract; structural YAML issues in inline descriptions (unquoted commas). Needs incremental refactoring of description strings and path params. |
| **voting.openapi.yaml** | Spotlight Contests, Open Mic | 🟢 Active | ✅ Valid | Core Spotlight feature; 12 codebase references; frontend tests validated |
| **estate.openapi.yaml** | Estate, Community | 🟢 Active | ✅ Valid | P3 vertical lane; CI-validated in visitor-election-ci |
| **restaurant.openapi.yaml** | Restaurant, Delivery, Payouts | 🟡 In-Development | ✅ Valid | Major P3 vertical; active backend implementation |
| **doctor.openapi.yaml** | Telemedicine, Health | 🟢 Active | ✅ Valid | Validated in doctor-ci; P3 roadmap |

---

## Legacy / Archived Contracts (Excluded from CI)

These contracts represent abandoned, aspirational, or superseded features. They are NOT validated by Redocly in CI to avoid noise.

| Contract | Status | Reason | Recommendation |
|---|---|---|---|
| **academy.openapi.yaml** | ❌ Obsolete | Zero codebase references; STEM/academy module not currently prioritized | Archive; revisit if academy module is prioritized |
| **connect-phase1-safety.openapi.yaml** | ❌ Superseded | Connect module routes are now inline in backend/internal/app/router.go; separate contract no longer maintained | Remove; routes documented in code |
| **fractionalre.openapi.yaml** | ❌ Abandoned | Aspirational feature; zero active implementation | Archive; may be revived later as real-estate vertical |
| **intake.openapi.yaml** | ❌ Unused | No codebase references; unclear purpose | Archive or remove entirely |
| **invest.openapi.yaml** | ⚠️ Separate System | This is the Paymax Invest crypto/trading backend, not the Spotlight fintech platform | Keep separate; do not merge with Spotlight contracts. Validated separately if needed. |
| **nutrition.openapi.yaml** | ❌ Abandoned | No active implementation; aspirational nutrition/wellness module | Archive |
| **property.openapi.yaml** | ⚠️ Incomplete | Module exists but OpenAPI contract is incomplete; not actively maintained | Archive; can fix and re-enable when property module is prioritized |
| **transfers.openapi.yaml** | ❌ Redundant | Financial transfer endpoints are already documented in openapi.yaml | Merge into openapi.yaml and remove this file |

---

## CI Configuration

### Validated Contracts
Redocly validates ONLY these 5 contracts in CI pipelines:
```yaml
- contracts/openapi.yaml
- contracts/voting.openapi.yaml
- contracts/estate.openapi.yaml
- contracts/restaurant.openapi.yaml
- contracts/doctor.openapi.yaml
```

### Legacy Contracts
All other `.openapi.yaml` files in `/contracts/` are NOT validated by Redocly and must be explicitly excluded in CI rules.

---

## Known Issues

### contracts/openapi.yaml (Primary Fintech Contract)
**Status:** Refactoring in progress  
**Errors:** 41 structural errors reported by Redocly (OpenAPI 3.0.3)

**Issues:**
1. **Unquoted descriptions with special characters** (30+ occurrences)
   - Descriptions containing commas, colons, or arrows (→) are not quoted in flow-style objects
   - Example: `{ description: Not an estate admin, or content type/size rejected }` should be `{ description: "Not an estate admin, or content type/size rejected" }`
   - These cause YAML parser to treat description fragments as separate keys
   - STATUS 2026-12-06: `openapi.yaml` is quoted clean. The class was never confined to it -
     see "Flow descriptions split at a comma" below, which is now fixed and gated.

2. **Missing path parameter definition** (1 occurrence)
   - Path `/mobility/scheduled/{id}/cancel` is missing the `{id}` parameter in the operation definition

3. **Invalid operationId with URL-unsafe characters** (1 occurrence)
   - Some operationIds contain characters not allowed in URLs

**Recommended Fix Strategy:**
1. Batch-process inline descriptions to add quotes around values with special characters
2. Add missing path parameter definitions
3. Rename problematic operationIds to use only alphanumeric + underscore
4. Run `redocly lint contracts/openapi.yaml --config redocly.yaml` iteratively
5. Once fixed, merge openapi.yaml refactoring into the main fintech API contract

**Note:** The other 4 authoritative contracts (voting, estate, restaurant, doctor) already pass full Redocly validation with zero errors.

### Flow descriptions split at a comma (22 contracts) — FIXED 2026-12-06
**Status:** Closed by quoting, and now gated by `scripts/ci/check-openapi-flow-descriptions.py`.

A comma inside an unquoted value in a **flow-style** mapping is an entry separator, so this:

```yaml
'403': { description: PIN invalid, tier limit exceeded, or feature disabled }
```

parses as three entries - `description: "PIN invalid"` plus the two bare keys `tier limit
exceeded` and `or feature disabled`, each with a null value. `yaml.safe_load` reports success.
The published spec therefore carries a truncated description and two invented properties, which
is what Redocly prints as ``Property `or feature disabled' is not expected here``.

**Measured at main `1c7e098a3` on 2026-12-06:** 81 damaged flow mappings, 132 invented property
keys, 22 files, worst first: academy (13), health-vet-owner (10), transport (7), invest (6),
crypto-swaps (6), transfers (5). Zero of those 22 files are in the Redocly allowlist in
`.github/workflows/_reusable-openapi-validate.yml`, which is why this repository's
`openapi (validate all contracts)` lane was green while the publishing repository's copy of that
lane - it lints `contracts/*.yaml` with no allowlist - was red on every sync.

**Why the two existing passes missed it:** well-formedness (`yaml.safe_load` over all 46 files)
proves a file parses, never that the parse is the intent; and the structural pass reads a
6-file allowlist chosen when those files were the authoritative ones.

**The rule the guard enforces:** every entry of a flow mapping must have a value. A valueless
entry is a token that a stray comma turned into a property. This is deliberately not "a key
containing a space" - `BNPL`, `catalog` and `in kobo` are the same damage and have no space, and
the first draft of the guard walked straight past 4 such mappings.

**Scope note:** the guard catches the comma-split class only. It does not make the 22 files pass
`redocly lint`, and it does not cover the rare case where the split tail happens to look like a
`key: value` pair. Widening the Redocly allowlist toward all 46 contracts remains the separate,
larger job its own comment describes.

### `nullable` in contracts that declare OpenAPI 3.1 (3 contracts) — FIXED 2026-12-06
**Status:** Converted to the 3.1 form, and now gated by `scripts/ci/check-openapi-nullable-version.py`.

OpenAPI 3.1 is defined against JSON Schema 2020-12, which has no `nullable` keyword. In a document
that declares `openapi: 3.1.0`, `{type: string, nullable: true}` is therefore two statements: the
type is exactly `string`, and the keyword says nothing. A conforming validator reads a
**non-nullable** field, so the published contract means less than the author wrote. Redocly prints
the symptom as ``Property `nullable' is not expected here``.

**Measured on `f524dcbb6` on 2026-12-06:** 310 `nullable` keys in 3 of the 46 contracts - `academy`
(280), `transport` (23), `property` (7) - and every one sits in a file declaring `3.1.0`. The other
**471 keys, in 19 of the 30 files declaring `3.0.3`, are legal and stay**; all 471 hold scalar
`true`, and none of them is a field named `nullable`. The defect is the version declaration, not the
word, which is why the guard reads `openapi:` and compares it as a numeric tuple (`3.10.0` is 3.1+,
`3.0.9` is not).

**The conversion:** 308 sites became `type: [X, "null"]`. Two could not - `academy`
`TutorGradeResult.earning` and `transport` `ParcelDetail.courier` were
`{ allOf: [ { $ref: … } ], nullable: true }`, with no `type` to widen - so they became
`anyOf: [ { $ref: … }, { type: 'null' } ]`. Those two are the reason this section exists: the first
pass deleted the keyword and left the field non-nullable, `redocly lint` stayed silent about it, and
only the migration's leaf-map diff (dropped=310, type_arrays=308, ref_to_anyof=2, other_diffs=0)
forced every dropped `nullable` to name the leaf that carries the null.

**Proof that nothing else moved:** each contract was canonicalised to a flat leaf map (path ->
scalar text) and diffed against `f524dcbb6`. Only the three shapes above are allowed; any changed
description, reordered sibling or lost `$ref` fails the proof. Independently re-checked per site:
310 dropped `nullable` keys, 310 sites that still carry a `null` member, 0 lost. The 3.0.3
population was recounted after the change and is still 471.

**Verified with the CLI the pipeline installs** (`@redocly/cli@1.34.24`, uncapped): `academy`
280 -> 0, `transport` 23 -> 0, `property` 7 -> 0 errors, and all three now report
`Your API description is valid`. Two tooling facts worth knowing before trusting a Redocly number:
`ignore:` in `redocly.yaml` does **not** apply when a file is named directly on the command line
(the pre-fix content still reports its 280 errors at the ignored path), and 1.34.24 writes findings
to **stderr** while 2.46.0 writes them to stdout - a census that redirects `2>/dev/null` reports a
clean tree on the older CLI.

**The rule the guard enforces:** a mapping key `nullable` with a scalar value is rejected when the
document declares 3.1+, and is skipped when the value is a mapping (an author's column called
`nullable`) or when it sits under `example`, `examples`, `default` or `enum` (sample data, not a
schema; 18 contracts carry such blocks). An earlier draft skipped a scalar under `properties:`
instead - measured across all 46 contracts, that clause changed nothing (310 hits with it, 310
without), so it was dropped rather than kept as an unprovable way to hide a real hit. The
self-test (`scripts/ci/test-openapi-nullable-version.py`, 24 cases) pairs every rejection with the
accepted shape, pins the 471-key legal population so a walker that lost every hit cannot pass, and
was mutation-checked: six mutants of the guard - version rule off, version rule always on,
sample-data flag off, value-shape rule off, the three pre-fix contracts restored, 287 legal keys
deleted - each turn at least one case red, with the clean tree green.

---

## Operational Guidelines

1. **Adding new features**: When adding a new vertical lane or module, create a dedicated OpenAPI contract and add it to the authoritative list above.

2. **Fixing existing contracts**: The 5 authoritative contracts should have structural errors fixed to pass Redocly strict validation.

3. **Removing obsolete contracts**: Legacy contracts can be deleted or archived with a note. Do not keep them "just in case"—if they're not validated in CI, they become a maintenance burden.

4. **Separate systems**: The Paymax Invest system (invest.openapi.yaml) should maintain its own validation pipeline separate from Spotlight fintech contracts.

---

## Architecture Context

Per `docs/architecture/audit.md`, the Spotlight/Paymax platform consists of:

**P2 Foundation (Current):**
- Platform primitives (db, redis, queues, search)
- Finance core (ledger, wallet, KYC, tiers, transfers)
- Admin (RBAC, audit)

**P3+ Vertical Lanes:**
- FX (Eversend / VertoFX)
- Groups
- Events/Tickets
- Estate/Voting ✅ (has contract)
- Crowdfunding
- Restaurant/Delivery ✅ (has contract)
- Transport
- Telemedicine ✅ (has contract via doctor.openapi.yaml)
- Spotlight Integration ✅ (voting, estate)

Contracts should be created for each active lane. Legacy contracts represent lanes not yet prioritized or already completed.
