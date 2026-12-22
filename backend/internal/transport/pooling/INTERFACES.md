# `internal/transport/pooling` — exported surface (WP-A)

WP-B / WP-C / WP-D code against **this file**, not against the implementation.
Every signature below is the real one; `quote_test.go` and `sweep_test.go` fail if
the behaviour drifts. Units: money is `int64` **kobo**, distance `int64`
**metres**, rate `int64` **basis points**. No exported function in this package
takes or returns a `float32`/`float64`.

The allocation rules are the oracle's (`RideSharing.mjs`), proven row by row
against `contracts/fixtures/ride-pooling-golden.json` (20 quote rows), all 1000
rows of `ride-pooling-sweep.json` and its checksum `1488749885`. Every ok sweep
fare row carries `initial` as well as `base`/`bonus`/`due`, and
`sweep_test.go:pinRoundingChain` re-derives
`initial = Prorate(F, d, D)` → `bonus = Prorate(initial, 2000, 10000)` →
`due = base + bonus` for all 2461 rows, so the half-up rule is pinned by 1000
cases rather than by the 20 golden rows alone (the golden
`TestQuote_RoundingGuard` big.Rat split remains the authority for the rule
itself).

## What this package does NOT do

- No DB, no network, no clock, no goroutines. It cannot read a balance, a trip, a
  wallet or a rate card.
- No state machine. Pool transitions, `state_version`, seat `UPDATE ... WHERE`,
  PIN checks and deadlines are **WP-C**. This package only supplies the refusal
  *codes* and the money numbers they are about.
- No coordinate projection. Converting lat/lng into `pickup_m`, `dropoff_m`,
  `offset_m`, `detour_s` is the routing adapter's job (WP-C); this package
  consumes already-projected integers.
- No settlement legs. D-15 says the pooling shares feed the live `Split` engine
  (`ProviderPct = 1.0`, `ServiceFeeKobo = CommissionKobo`,
  `TipKobo = PrimaryExcessKobo()`); that wiring is WP-D's.

## types.go

```go
const (
    BonusBps           int64 = 2000  // pinned by the migration CHECK; other values refused
    BpsDenominator     int64 = 10000
    MaxSafeKobo        int64 = 1<<53 - 1 // JS Number.MAX_SAFE_INTEGER; above it Quote refuses
    MaxJoiners         = 59        // untyped; seats_total CHECK bound 60, minus A
    DefaultMaxDetourM  int64 = 500       // §11 item 4
    DefaultMaxDetourS  int64 = 300       // §11 item 4
    JoinWindowCapSeconds int64 = 600     // §11 item 5
    JoinLeadSeconds      int64 = 180     // §11 item 5
)

type Role string            // "primary" | "joiner"
const (RolePrimary Role = "primary"; RoleJoiner Role = "joiner")

type MemberState string     // trip_pool_participants.state / ParticipantState
const (
    StatePending   MemberState = "PENDING"
    StateApproved  MemberState = "APPROVED"
    StateDeclined  MemberState = "DECLINED"
    StateWithdrawn MemberState = "WITHDRAWN"
    StateVoided    MemberState = "VOIDED"
)
func (s MemberState) Contributes() bool // true only for APPROVED

type Leg struct { RiderID string; State MemberState; PickupM, DropoffM int64 }

type QuoteInput struct {
    FareKobo, RouteLengthM, CommissionBps int64
    BonusBps       int64  // 0 = BonusBps; anything else is refused
    PrimaryRiderID string
    Joiners        []Leg  // MUST be immutable driver-approval order
}

type Share struct {
    RiderID string; Role Role; State MemberState; Contributes bool
    TravelledM, InitialKobo, ShareKobo, BonusKobo, DueKobo int64
}

type QuoteResult struct {
    FareKobo, RouteLengthM, CommissionBps, BonusBps int64
    PrimaryDueKobo int64   // what A pays; A never pays a bonus
    JoinerDueKobo  []int64 // due per contributing joiner, approval order
    Participants   []Share // primary first, then EVERY input joiner incl. history rows
    GrossKobo, CommissionKobo, NetKobo int64
    SoloReferenceKobo int64 // == F, see the caveat below
    Contributing, Excluded int
}
```

`Participants` is deliberately longer than `JoinerDueKobo`: a PENDING / DECLINED
row is present with every money field zero (`Contributes == false`) so a caller
can render the manifest without re-joining by rider ID. Never reindex
`Participants` by assumption — match on `RiderID` or use
`JoinerDueKobo[i]` ↔ `Participants[i+1]` for contributing rows only.

## quote.go

```go
func Prorate(amount, numerator, denominator int64) (int64, error)
```
Half-up `amount*numerator/denominator` in exact integer arithmetic
(`(a*n + d/2)/d`, the oracle's `prorate`). Refuses a negative operand or a zero
denominator with `INVALID_NUMBER`. This is the ONLY rounding primitive; do not
reimplement it.

```go
func SplitFare(fareKobo int64, distances []int64) ([]int64, error)
```
Splits `fareKobo` across `distances` ONCE: floor of each exact share, then the
residual kobo to the largest fractional remainders, ties to the **earlier index**
(input order = primary, then approval order). Result sums exactly to
`fareKobo`. Refuses an empty list, a non-positive distance (`INVALID_NUMBER`) and
any zero share (`ZERO_FARE`).

```go
func Quote(in QuoteInput) (*QuoteResult, error)
func PreviewQuote(in QuoteInput, candidate Leg) (*QuoteResult, *Share, error)
```
The allocation engine. `Quote` prices the manifest; `PreviewQuote` prices
"manifest + this candidate as if APPROVED" without touching `in`, which is what
`POST /mobility/pools/{id}/quote`, an invite preview and the join-visibility check
render. Rules, in order:

- `F` split ONCE across `[D, d1..dn]` (A's distance is the whole route) →
  `primary + Σ joiner.ShareKobo == F`, always exact.
- joiner `InitialKobo = Prorate(F, d, D)`; `BonusKobo = Prorate(Initial, 2000,
  10000)`; `DueKobo = ShareKobo + BonusKobo`; A's bonus is 0 and A's due is
  `primary`.
- `GrossKobo = F + Σ bonuses` (== `primary + Σ dues`).
- `CommissionKobo = Prorate(GrossKobo, commission_bps, 10000)` — applied ONCE to
  gross, never per leg. `NetKobo = Gross - Commission`.
- Non-APPROVED rows contribute nothing to any of the above.
- Refusals: `INVALID_NUMBER` (F < 1, D < 1, > `MaxSafeKobo` anywhere, bps < 0,
  more than `MaxJoiners` joiners), `INVALID_COMMISSION` (> 10000 bps),
  `INVALID_BONUS` (any rate but 2000), `ROUTE_MISMATCH` (bad leg geometry, via
  `ValidateLeg`), `ZERO_FARE` (a share would be 0).

`SoloReferenceKobo == FareKobo` — that is A's same-route solo price (§11 item 3).
A *joiner's* solo reference needs the rate card, which this package cannot read;
see `wpA-solo-reference.md`. Do not present `SoloReferenceKobo` as a joiner's
saving.

```go
func (q *QuoteResult) PrimaryExcessKobo() int64 // F - primary: D-15's TipKobo for A's leg
func (q *QuoteResult) CommissionDelta(heldKobo int64) int64 // CommissionKobo - trip_pools.reserved_kobo
func (q *QuoteResult) AssertInvariants() error  // call before any money moves
func (q *QuoteResult) ManifestDigest() string   // PoolQuote.checksum, see caveat
```

`AssertInvariants` re-proves the four fixture invariants on the built result
(`primary+Σbase == F`, `primary+Σdue == gross`, `F+Σbonus == gross`,
`net == gross-fee`, A's bonus 0, every contributing joiner > 0, history rows
exactly 0). It is a tripwire, not a validator: a failure means this package has
a bug.

`CommissionDelta` is signed: `> 0` means the driver must fund the difference
BEFORE the change is admitted (D-16), `< 0` means that much escrow is released.
A release is never refused — gate only on the positive case.

`ManifestDigest` is this package's own canonicalisation (FNV-1a/64, hex, over
`"F|D|bps|bonus|"` plus one `"role,rider,travelled,initial,base,bonus,due;"`
group per participant in `Participants` order). The contract has
`PoolQuote.checksum` as a string but never pins an algorithm
(`wpA-quote-checksum-hash.md`), so treat it as an opaque equality token for
"did the client render the table the server priced". Three clients must use
this function; do not recompute it elsewhere.

```go
func Funded(availableKobo int64, balanceKnown bool, requiredKobo int64) bool
const ChecksumModulo int64 = 2147483647
func ChecksumRound(prev, shareSum, dueSum, fee int64) (int64, error)
```

`Funded` is the oracle's `visible()`: the balance must be a KNOWN, integral kobo
value at or above the requirement; equality is enough; an unknown balance fails
CLOSED even when `requiredKobo == 0`; a negative requirement is impossible and
also fails closed. WP-B owns deciding *what* is required (D-4) and what counts as
`balanceKnown` (a failed or non-integral ledger read).

`ChecksumRound` is one fold step of the fixture's rounding checksum
`(prev*31 + shareSum + dueSum + fee) mod 2^31-1`, in fixture array order, so the
Go, Vitest and mobile runners agree on `1488749885`. It is a test/CI helper, not
a money path.

## Mapping to the wire schema, and what is NOT here

`PoolQuote` and `PoolParticipant` (`contracts/transport.openapi.yaml`
`components.schemas`) are handler DTOs. Cited by schema name, not line number:
inserting an enum member in that file moves every number below them.
This package fills, and only fills:

| contract field | source |
| --- | --- |
| `baseFareKobo` | `QuoteResult.FareKobo` |
| `routeLengthM` | `QuoteResult.RouteLengthM` |
| `grossKobo` | `QuoteResult.GrossKobo` |
| `commissionBps` | `QuoteResult.CommissionBps` |
| `commissionKobo` | `QuoteResult.CommissionKobo` |
| `netKobo` | `QuoteResult.NetKobo` |
| `primaryDueKobo` | `QuoteResult.PrimaryDueKobo` |
| `joinerDueKobo[]` | `QuoteResult.JoinerDueKobo` |
| `soloReferenceKobo` | `QuoteResult.SoloReferenceKobo` (== F; see the caveat above) |
| `checksum` | `QuoteResult.ManifestDigest()` |
| `participants[].role/state` | `Share.Role` / `Share.State` |
| `participants[].travelledM` | `Share.TravelledM` |
| `participants[].initialKobo/shareKobo/bonusKobo/dueKobo` | the four `Share` money fields |

The caller owns, and this package never invents: `commissionTier` (`PoolQuote`, admin fare table),
`reservedKobo` (`PoolQuote`, `trip_pools.reserved_kobo` — pass it to `CommissionDelta`),
`PoolParticipant.id/riderId/displayName/initials/pickupArea/dropoffArea/authorisedMaxKobo/
paymentMethod/settledAt/receiptRef/joinedAt/leftAt/decision/decidedBy/decidedAt`, and the pool
object. `pickupM`/`dropoffM` come from `JoinStops`, which the routing adapter fills.

There is deliberately no `float64`, no `time.Time` and no context in any signature here.

## route.go


```go
type StopKind string
const (StopPickup StopKind = "pickup"; StopDropoff StopKind = "dropoff")

type JoinStops struct {
    RiderID             string
    PickupM, DropoffM   int64
    PickupOffsetM, DropoffOffsetM int64 // metres off the directed route
    PickupDetourS, DropoffDetourS int64 // added seconds versus A's original ETA
}
func (s JoinStops) Leg(state MemberState) Leg // geometry-only view for Quote

type DetourLimits struct{ MaxOffsetM, MaxDetourS int64 } // zero = design default
func DefaultDetourLimits() DetourLimits                  // 500 m per stop, 300 s total

type RouteStop struct { RiderID string; Kind StopKind; ProjectedM, OffsetM, DetourS int64 }

type RouteAssessment struct {
    RouteLengthM int64
    Limits       DetourLimits // normalised, not the caller's zeros
    Stops        []RouteStop  // ordered along the route
    TotalDetourS, MaxOffsetM int64
    Joiners      int
    Feasible     bool
    Refusal      *Error
}

func ValidateLeg(routeLengthM, pickupM, dropoffM int64) error
func CheckJoin(routeLengthM int64, limits DetourLimits, manifest []JoinStops, candidate JoinStops) (*RouteAssessment, error)
func AssessRoute(routeLengthM int64, limits DetourLimits, manifest []JoinStops) (*RouteAssessment, error)
func JoinWindowSeconds(etaToAPickupSeconds int64) int64
```

- `ValidateLeg` is the geometry gate `0 <= pickup < dropoff <= routeLengthM`.
  Reversed travel, zero-length and outside-route all refuse with one rule
  (`ROUTE_MISMATCH` → `POOL_ROUTE_INFEASIBLE`, 422), matching the fixture's three
  `*_at_request` rows. `Quote` calls it for every contributing joiner, so a
  caller cannot bill a manifest it did not validate.
- `CheckJoin` / `AssessRoute` are the T05 cumulative case: **all** stops are
  re-summed at every admission, so a join that fitted alone can breach the
  budget after another join took minutes out of the route. Per-stop offsets are
  compared against `MaxOffsetM`, the sum of every stop's seconds against
  `MaxDetourS` (inclusive: exactly 300 s fits, 301 s does not). Negative reported
  offsets/seconds and an overflowed sum refuse too. Both always return a
  non-nil `*RouteAssessment`; on refusal `Feasible` is false and `Refusal`
  explains which stop and by how much.
- Stop order at an identical offset puts the **drop-off first**, so anything
  counting simultaneous riders off `Stops` does not see a phantom extra
  passenger.
- `JoinWindowSeconds` = `min(600, eta - 180)`, floored at 0. `eta <= 0` means
  "unknown ETA" and returns the 600 cap rather than an instant close. WP-C stores
  the resulting deadline; nothing here reads a clock.

## errors.go

```go
type ErrorCode string // contracts/transport.openapi.yaml → PoolErrorCode, verbatim
const (
    CodeNotFound                 ErrorCode = "POOL_NOT_FOUND"                   // 404
    CodeNotAuthorized            ErrorCode = "POOL_NOT_AUTHORIZED"              // 403
    CodeFull                     ErrorCode = "POOL_FULL"                        // 409
    CodeStaleVersion             ErrorCode = "POOL_STALE_VERSION"               // 409
    CodeStateConflict            ErrorCode = "POOL_STATE_CONFLICT"              // 409
    CodeExpired                  ErrorCode = "POOL_EXPIRED"                     // 409
    CodeRouteInfeasible          ErrorCode = "POOL_ROUTE_INFEASIBLE"            // 422
    CodePaymentMethodUnsupported ErrorCode = "POOL_PAYMENT_METHOD_UNSUPPORTED"  // 422
    CodeConsentRequired          ErrorCode = "POOL_CONSENT_REQUIRED"            // 422 (403 on /pooling/share)
    CodeCommissionUnfunded       ErrorCode = "POOL_COMMISSION_UNFUNDED"         // 402
    CodeEligibilityUnknown       ErrorCode = "POOL_ELIGIBILITY_UNKNOWN"         // 422
    CodeInviteInvalid            ErrorCode = "POOL_INVITE_INVALID"              // 410
)
func ErrorCodes() []ErrorCode // contract order; a guard test compares it to the enum
func (c ErrorCode) HTTPStatus() int

type Rule string // the oracle's refusal name, which the fixture records
const (
    RuleForbidden              Rule = "FORBIDDEN"
    RuleInvalidState           Rule = "INVALID_STATE"
    RuleDuplicateOrSelf        Rule = "DUPLICATE_OR_SELF"
    RuleRouteMismatch          Rule = "ROUTE_MISMATCH"
    RuleInsufficientCommission Rule = "INSUFFICIENT_COMMISSION"
    RuleInvalidBonus           Rule = "INVALID_BONUS"
    RuleInvalidCommission      Rule = "INVALID_COMMISSION"
    RuleInvalidNumber          Rule = "INVALID_NUMBER"
    RuleZeroFare               Rule = "ZERO_FARE"
    RuleNoPendingRequest       Rule = "NO_PENDING_REQUEST"
    RuleUnknownMember          Rule = "UNKNOWN_MEMBER"
    RuleFull                   Rule = "FULL" // oracle never emits it; D-6 does
)
func (r Rule) Code() ErrorCode

type Error struct {
    Code   ErrorCode
    Status int
    Rule   Rule   // "" for a code this package did not derive from a rule
    Reason string
    CurrentVersion    int64
    HasCurrentVersion bool
}
func (e *Error) Error() string
func (e *Error) Body() map[string]any          // {"error","code"[,"currentVersion"]}
func (e *Error) WithCurrentVersion(v int64) *Error
func NewError(code ErrorCode, format string, args ...any) *Error // WP-C's state-machine refusals
func AsError(err error) *Error                  // never nil for a non-nil error
```

`Body()` is the contract's `PoolingError` and carries no float. A handler should
answer `AsError(err).Status` with `AsError(err).Body()`.

The enum is narrower than the oracle's rule set, so two mappings are lossy by
necessity (filed as `wpA-pool-error-codes.md`). The third gap WP-A reported —
`INSUFFICIENT_COMMISSION` onto `POOL_ELIGIBILITY_UNKNOWN` — is **gone**: the
contract gained `POOL_COMMISSION_UNFUNDED`, so that rule now maps 1:1 and is no
longer listed here:

| Rule | Code | Why |
| --- | --- | --- |
| `ROUTE_MISMATCH` | `POOL_ROUTE_INFEASIBLE` | the fixture names the rule, the contract names the code |
| `DUPLICATE_OR_SELF`, `NO_PENDING_REQUEST`, `UNKNOWN_MEMBER`, `INVALID_STATE` | `POOL_STATE_CONFLICT` | no per-condition code |
| `ZERO_FARE`, `INVALID_BONUS`, `INVALID_COMMISSION`, `INVALID_NUMBER` | `POOL_ROUTE_INFEASIBLE` | quote-input refusals, closest available |
| `FULL` | `POOL_FULL` | D-6: reachable for us even though the oracle never emits it |

Statuses that appear under more than one code, cited by route name because the
yaml line numbers drift:

- `CodeConsentRequired` is **422 on `POST /mobility/pools/{id}/requests/{participantId}/decide`**
  (the recomputed due exceeds the rider's `authorisedMaxKobo`, so the higher charge
  needs fresh consent) and **403 on `POST /mobility/rides/{id}/pooling/share`** (A never
  consented to sharing). There is no consent-revision route.
- `CodeExpired` is **409 on `POST /mobility/pools/{id}/join`** and 410 once the pool row
  is gone.
- `CodeCommissionUnfunded` is **402 on `POST /mobility/pools/{id}/join`, on
  `POST /mobility/pools/{id}/requests/{participantId}/decide` and on
  `POST /driver/trips/{id}/accept-sharing`** — it is what
  `RuleInsufficientCommission` maps to, the caller who must fund the hold is the
  driver, and the app already renders 402 as a top-up CTA.
- `CodeEligibilityUnknown` stays **422** and means the balance **could not be read**
  (fail closed, `accept-sharing`), never "too small".

`HTTPStatus()` returns the money-route pairing; override `Error.Status` when a handler
needs the other one.
